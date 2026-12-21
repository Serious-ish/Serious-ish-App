// Where the staging tools run (RL-001): the local stack or the staging project, never production.
//
// Three checks stand between these tools and production:
//   1. The production project ref is refused by name, before anything connects.
//   2. Only a project listed in STAGING_REFS is accepted; any other ref is refused.
//   3. Every SQL batch starts with a guard, in the same transaction, that checks the database's
//      own marker: a comment on the database that says which environment it is. Staging is marked
//      once by hand (see README "Staging data"); the local stack is marked by supabase/seed.sql.
//      Production is never marked, so a batch that somehow reached it would stop before any write.
//
// Sign-in uses the Supabase CLI login (`supabase login`), so no database password is needed. The
// project's secret key is fetched for each run and kept in memory only.

import { execFileSync } from 'node:child_process';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

export const PRODUCTION_REFS = ['owqljrsfycuuqwhzglix'];
export const STAGING_REFS = ['zlxekbykyfkdnrmpsjvq'];
export const MARKERS = { local: 'serious-ish:local', staging: 'serious-ish:staging' };
export const MARK_STAGING_SQL = `comment on database postgres is '${MARKERS.staging}';`;

const MANAGEMENT_API = 'https://api.supabase.com/v1';

// Reads --local or --project <ref> from the command line. Throws with the reason on anything else.
export function chooseTarget(argv) {
  const local = argv.includes('--local');
  const at = argv.indexOf('--project');
  const ref = at === -1 ? undefined : argv[at + 1];
  if (at !== -1 && (!ref || ref.startsWith('--')))
    throw new Error('--project needs a project ref.');
  if (local === (ref !== undefined)) {
    throw new Error('Choose one target: --local, or --project <staging project ref>.');
  }
  if (local) return { kind: 'local', name: 'the local stack', marker: MARKERS.local };
  if (PRODUCTION_REFS.includes(ref)) {
    throw new Error(
      `Refusing to run: ${ref} is the production project. These tools are for staging only.`,
    );
  }
  if (!STAGING_REFS.includes(ref)) {
    throw new Error(
      `Refusing to run: ${ref} is not a known staging project (${STAGING_REFS.join(', ')}).`,
    );
  }
  return { kind: 'staging', ref, name: `staging (${ref})`, marker: MARKERS.staging };
}

// The first statement of every batch: stops the transaction unless the database carries the marker.
export function guardSql(marker) {
  return `do $guard$
begin
  if coalesce((select shobj_description(d.oid, 'pg_database') from pg_database d
                where d.datname = current_database()), '') <> '${marker}' then
    raise exception 'NOT_A_TEST_DATABASE: this database is not marked ${marker}';
  end if;
end
$guard$;`;
}

// Opens the target: `read` for lookups (read-only on staging), `write` for changes (one
// transaction that starts with the guard), the project's API with its secret key, and the auth
// setting that holds staging's test phone numbers.
export async function connect(target) {
  return target.kind === 'local' ? connectLocal(target) : connectStaging(target);
}

function connectLocal(target) {
  const status = JSON.parse(
    execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json', '--agent', 'no'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
  const db = postgres(status.DB_URL, { max: 1, onnotice: () => {} });
  return {
    target,
    read: (query) => db.unsafe(query),
    write: async (body) => {
      await db.unsafe(`begin;\n${guardSql(target.marker)}\n${body}\ncommit;`);
    },
    api: client(status.API_URL, status.SECRET_KEY ?? status.SERVICE_ROLE_KEY),
    testNumbers: null,
    close: () => db.end(),
  };
}

async function connectStaging(target) {
  const token = accessToken();
  const call = async (path, init = {}) => {
    const response = await fetch(`${MANAGEMENT_API}/projects/${target.ref}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`Supabase ${path.split('?')[0]} ${response.status}: ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const keys = await call('/api-keys?reveal=true');
  const secret =
    keys.find((key) => key.type === 'secret')?.api_key ??
    keys.find((key) => key.name === 'service_role')?.api_key;
  if (!secret) throw new Error('Could not read the staging secret key.');
  return {
    target,
    read: (query) =>
      call('/database/query/read-only', { method: 'POST', body: JSON.stringify({ query }) }),
    write: async (body) => {
      await call('/database/query', {
        method: 'POST',
        body: JSON.stringify({ query: `begin;\n${guardSql(target.marker)}\n${body}\ncommit;` }),
      });
    },
    api: client(`https://${target.ref}.supabase.co`, secret),
    // Supabase only accepts the numbers together with the date they stop working.
    testNumbers: {
      read: async () => {
        const config = await call('/config/auth');
        return { numbers: config.sms_test_otp ?? '', validUntil: config.sms_test_otp_valid_until };
      },
      write: (numbers, validUntil) =>
        call('/config/auth', {
          method: 'PATCH',
          body: JSON.stringify({ sms_test_otp: numbers, sms_test_otp_valid_until: validUntil }),
        }),
    },
    close: async () => {},
  };
}

function client(url, key) {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// The Supabase CLI login: SUPABASE_ACCESS_TOKEN if set, otherwise the token `supabase login` keeps
// in the macOS keychain.
function accessToken() {
  if (process.env.SUPABASE_ACCESS_TOKEN) return process.env.SUPABASE_ACCESS_TOKEN;
  try {
    const stored = execFileSync('security', ['find-generic-password', '-s', 'Supabase CLI', '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const prefix = 'go-keyring-base64:';
    return stored.startsWith(prefix)
      ? Buffer.from(stored.slice(prefix.length), 'base64').toString('utf8')
      : stored;
  } catch {
    throw new Error(
      'No Supabase login found. Run `pnpm exec supabase login`, or set SUPABASE_ACCESS_TOKEN.',
    );
  }
}

// Checks the marker before any other work, so a missing marker gets a clear message.
export async function checkMarker(connection) {
  const [row] = await connection.read(
    "select shobj_description(oid, 'pg_database') as marker from pg_database where datname = current_database()",
  );
  if (row?.marker !== connection.target.marker) {
    const hint =
      connection.target.kind === 'local'
        ? 'Run `pnpm db:reset` so supabase/seed.sql marks the local database.'
        : `Mark staging once in its SQL Editor:\n  ${MARK_STAGING_SQL}`;
    throw new Error(
      `Refusing to run: ${connection.target.name} is not marked as a test database.\n${hint}`,
    );
  }
}

// Runs work with at most `limit` jobs at once.
export async function inBatches(items, limit, work) {
  const results = [];
  for (let start = 0; start < items.length; start += limit) {
    results.push(...(await Promise.all(items.slice(start, start + limit).map(work))));
  }
  return results;
}

// SQL text literal for values the scripts build themselves.
export const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
