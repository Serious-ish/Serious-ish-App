// Changing the phone or email on an account (FT-066; PRD H2; Security & Access 2.4 and 2.5), with a
// real session, the real database and Supabase Auth; only Twilio and Resend are stand-ins. The rules
// themselves are in supabase/tests/safety/101_change_contact.test.sql.
//
// Run with `pnpm db:test:api` while the local stack is running and the functions are served.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  changedNotice,
  createChangeContactHandler,
  databaseContactStore,
  sessionOf,
  type LogEntry,
} from '../../functions/_shared/change-contact.ts';
import type { Email } from '../../functions/_shared/ops-alerts.ts';
import { phoneCodeKeys } from '../../functions/_shared/phone-code.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/^[^{]*/, ''),
) as Record<string, string>;
const API_URL = local.API_URL!;
const PUBLISHABLE_KEY = local.PUBLISHABLE_KEY ?? local.ANON_KEY!;

const db = postgres(local.DB_URL!, { max: 2, onnotice: () => {} });
const server = createClient(API_URL, local.SECRET_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const signedOut = () =>
  createClient(API_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

const OLD = '14165550171';
const NEW = '14165550172';
const PASSWORD = 'Change-contact-123456';
const email = `change-contact-${randomUUID()}@example.test`;
const newEmail = `change-contact-${randomUUID()}@example.test`;

const texts: { to: string; body: string }[] = [];
const emails: { to: string; email: Email }[] = [];
const logs: LogEntry[] = [];
let sendingWorks = true;
const handler = createChangeContactHandler({
  keys: await phoneCodeKeys(Buffer.alloc(32, 7).toString('base64')),
  store: databaseContactStore(server),
  userFor: async (token) => {
    const { data, error } = await server.auth.getUser(token);
    return error || !data.user ? null : { id: data.user.id, phone: data.user.phone || null };
  },
  text: async (to, body) => {
    if (sendingWorks) texts.push({ to, body });
    return sendingWorks ? { ok: true } : { ok: false, code: 'http_500' };
  },
  email: async (to, message) => {
    if (sendingWorks) emails.push({ to, email: message });
    return sendingWorks ? { ok: true } : { ok: false, code: 'http_500' };
  },
  log: (entry) => logs.push(entry),
});

let token = '';
let userId = '';
async function call(body: object, bearer = token) {
  const res = await handler(
    new Request('http://local/change-contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
    retryAfter: res.headers.get('retry-after'),
  };
}
const texted = () => /^([0-9]{6}) is your/.exec(texts.at(-1)!.body)![1]!;
const emailed = () => /^([0-9]{6})$/m.exec(emails.at(-1)!.email.text)![1]!;
const other = (code: string) => (code === '000000' ? '111111' : '000000');
const contact = async () => {
  const [row] = await db`select phone, email from auth.users where id = ${userId}`;
  return { ...row };
};

async function clearMine() {
  await db`delete from public.members where id in (select id from auth.users
             where phone in (${OLD}, ${NEW}) or email like 'change-contact-%@example.test')`;
  await db`delete from auth.users where phone in (${OLD}, ${NEW})
             or email like 'change-contact-%@example.test'`;
}

describe('changing the phone or email', () => {
  before(async () => {
    await clearMine();
    await db`delete from private.phone_code_misses`;
    const created = await server.auth.admin.createUser({
      email,
      phone: OLD,
      password: PASSWORD,
      email_confirm: true,
      phone_confirm: true,
    });
    assert.equal(created.error, null);
    userId = created.data.user!.id;
    // Going live has its own rules and tests, so the status is set directly.
    await db.begin(async (sql) => {
      await sql`set local session_replication_role = replica`;
      await sql`insert into public.members (id, status) values (${userId}, 'active')
                on conflict (id) do update set status = 'active'`;
    });
    const signIn = await signedOut().auth.signInWithPassword({ email, password: PASSWORD });
    assert.equal(signIn.error, null);
    token = signIn.data.session!.access_token;
  });
  after(async () => {
    try {
      await clearMine();
    } finally {
      await db.end();
    }
  });

  it('needs the member’s own live session', async () => {
    const body = { action: 'send', step: 'current', channel: 'phone' };
    assert.deepEqual((await call(body, 'not-a-token')).body, { code: 'NOT_ALLOWED' });
    assert.equal((await call(body, PUBLISHABLE_KEY)).status, 401);
    assert.match(sessionOf(token)!, /^[0-9a-f-]{36}$/);
    assert.equal(sessionOf('nonsense'), null);
  });

  it('refuses a malformed request', async () => {
    for (const body of [
      {},
      { action: 'send', step: 'new', channel: 'phone', value: '+447700900123' },
      { action: 'send', step: 'new', channel: 'email' },
      { action: 'check', step: 'current', channel: 'phone', code: '1234' },
    ]) {
      assert.deepEqual(await call(body), {
        status: 400,
        body: { code: 'INVALID_REQUEST' },
        retryAfter: null,
      });
    }
  });

  it('asks for proof first (A17)', async () => {
    const res = await call({ action: 'send', step: 'new', channel: 'phone', value: `+${NEW}` });
    assert.equal(res.status, 403);
    assert.deepEqual(res.body, { code: 'CONTACT_PROOF_REQUIRED' });
    assert.equal(texts.length, 0);
  });

  it('a code that cannot be sent is dropped, so it can be asked for again at once (A08)', async () => {
    sendingWorks = false;
    try {
      const res = await call({ action: 'send', step: 'current', channel: 'phone' });
      assert.deepEqual([res.status, res.body.code], [503, 'SMS_UNAVAILABLE']);
    } finally {
      sendingWorks = true;
    }
  });

  it('proves it with a code to the current phone, once, with a minute between codes', async () => {
    assert.equal((await call({ action: 'send', step: 'current', channel: 'phone' })).status, 200);
    assert.equal(texts.at(-1)!.to, `+${OLD}`);
    const soon = await call({ action: 'send', step: 'current', channel: 'phone' });
    assert.deepEqual([soon.status, soon.body.code], [429, 'PHONE_CODE_TOO_SOON']);
    assert.ok(Number(soon.retryAfter) > 0 && Number(soon.retryAfter) <= 60);

    const check = { action: 'check', step: 'current', channel: 'phone' };
    const code = texted();
    assert.equal((await call({ ...check, code: other(code) })).body.code, 'PHONE_CODE_WRONG');
    const right = await call({ ...check, code });
    assert.equal(right.status, 200);
    const minutes = (Date.parse(right.body.proven_until as string) - Date.now()) / 60_000;
    assert.ok(minutes > 9 && minutes < 11, 'the proof lasts 10 minutes');
    assert.equal((await call({ ...check, code })).body.code, 'PHONE_CODE_WRONG', 'used');
  });

  it('changes the phone only with the code sent to the new one, and tells the old one', async () => {
    const target = { step: 'new', channel: 'phone', value: `+${NEW}` };
    assert.equal((await call({ ...target, action: 'send' })).status, 200);
    assert.equal(texts.at(-1)!.to, `+${NEW}`);
    const code = texted();
    assert.equal((await call({ ...target, action: 'check', code: other(code) })).status, 400);
    assert.deepEqual(await contact(), { phone: OLD, email }, 'a wrong code changes nothing');

    assert.equal((await call({ ...target, action: 'check', code })).status, 200);
    assert.deepEqual(await contact(), { phone: NEW, email });
    assert.deepEqual(texts.at(-1), { to: `+${OLD}`, body: changedNotice('phone', 'x').sms });
    assert.doesNotMatch(texts.at(-1)!.body, /[0-9]/, 'the notice never says the new number');
  });

  it('changes the email the same way, and the session goes on working', async () => {
    const target = { step: 'new', channel: 'email', value: newEmail.toUpperCase() };
    assert.equal((await call({ ...target, action: 'send' })).status, 200);
    assert.equal(emails.at(-1)!.to, newEmail);
    const code = emailed();
    assert.ok(emails.at(-1)!.email.html!.includes(`>${code}<`));
    assert.equal(
      (await call({ ...target, action: 'check', code: other(code) })).body.code,
      'EMAIL_CODE_WRONG',
    );
    assert.equal((await call({ ...target, action: 'check', code })).status, 200);
    assert.deepEqual(await contact(), { phone: NEW, email: newEmail });
    assert.equal(emails.at(-1)!.to, email, 'the old address is told');
    assert.equal(emails.at(-1)!.email.subject, 'Your Serious-ish email address was changed');
    // Supabase Auth reads the account back and signs in with the new details.
    assert.equal((await server.auth.getUser(token)).data.user!.email, newEmail);
    const again = await signedOut().auth.signInWithPassword({
      email: newEmail,
      password: PASSWORD,
    });
    assert.equal(again.error, null);
  });

  it('cannot be done through Supabase Auth instead', async () => {
    const { data } = await signedOut().auth.signInWithPassword({
      email: newEmail,
      password: PASSWORD,
    });
    const res = await server.auth.admin.updateUserById(data.user!.id, { phone: OLD });
    assert.notEqual(res.error, null);
    assert.deepEqual(await contact(), { phone: NEW, email: newEmail });
  });

  it('never logs a phone, an email or a code', () => {
    assert.ok(logs.length > 0);
    assert.doesNotMatch(JSON.stringify(logs), /1416555|@|\b[0-9]{6}\b/);
  });
});
