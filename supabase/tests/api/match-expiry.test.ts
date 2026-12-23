// The match window under real concurrency (FT-036). Two first messages, or a message and the expiry
// job, that reach the database at the same moment need separate connections, so they are tested here
// (supabase/tests/safety/103_match_expiry.test.sql covers the single-connection cases).
//
// Messages are written the way send_message (FT-042) will write them: an insert into public.messages,
// which the database's own triggers check against the window.
//
// Run with `pnpm db:test:api` while the local stack is running (`pnpm db:start`).

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import postgres from 'postgres';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json', '--agent', 'no'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
) as Record<string, string>;

const db = postgres(local.DB_URL!, { max: 12, onnotice: () => {} });
const members: string[] = [];

async function addMember(): Promise<string> {
  const id = randomUUID();
  await db`insert into auth.users (id, aud, role, email, created_at, updated_at)
           values (${id}, 'authenticated', 'authenticated', ${`expiry-test-${id}@example.test`}, now(), now())`;
  await db`insert into public.members (id, status) values (${id}, 'active')
           on conflict (id) do update set status = 'active'`;
  members.push(id);
  return id;
}

// A match between two new members, ending after the given number of milliseconds.
async function addMatch(endsInMs: number): Promise<{ id: string; low: string; high: string }> {
  const [a, b] = [await addMember(), await addMember()];
  const [low, high] = a < b ? [a, b] : [b, a];
  const [row] = await db`
    insert into public.matches (member_low_id, member_high_id, window_hours, expires_at)
    values (${low}, ${high}, 24, now() + ${`${endsInMs} milliseconds`}::interval)
    returning id`;
  return { id: row!.id as string, low, high };
}

const say = (match: string, sender: string) =>
  db`insert into public.messages (match_id, sender_id, body, client_request_id)
     values (${match}, ${sender}, 'hi', ${randomUUID()})`.then(
    () => 'sent' as const,
    (error: { message?: string }) => error.message ?? 'failed',
  );

const matchRow = async (id: string) => {
  const [row] = await db`select status, low_first_message_at, high_first_message_at, chat_opened_at
                           from public.matches where id = ${id}`;
  return row!;
};

describe('the match window under concurrency', () => {
  before(async () => {
    await db`select 1`;
  });

  after(async () => {
    try {
      // Matches and messages go with the members.
      if (members.length) {
        await db`delete from public.members where id in ${db(members)}`;
        await db`delete from auth.users where id in ${db(members)}`;
      }
    } finally {
      await db.end();
    }
  });

  it('two first messages at the same moment open the chat exactly once', async () => {
    // Twenty matches, so a race that only loses sometimes still shows.
    for (let round = 0; round < 20; round++) {
      const match = await addMatch(60_000);
      const sent = await Promise.all([say(match.id, match.low), say(match.id, match.high)]);
      assert.deepEqual(sent, ['sent', 'sent']);
      const row = await matchRow(match.id);
      assert.equal(row.status, 'chat_open');
      assert.ok(row.low_first_message_at && row.high_first_message_at && row.chat_opened_at);
    }
  });

  it('a reply racing the deadline either opens the chat or is refused, never both', async () => {
    // One person wrote already; the other replies as the deadline passes and the job runs.
    for (let round = 0; round < 20; round++) {
      const match = await addMatch(200);
      assert.equal(await say(match.id, match.low), 'sent');
      await new Promise((resolve) => setTimeout(resolve, 150 + (round % 5) * 25));
      const [reply] = await Promise.all([
        say(match.id, match.high),
        db`select private.expire_matches()`,
      ]);
      // The job may not have reached this match yet; once it has, the answer must hold.
      await db`select private.expire_matches()`;
      const row = await matchRow(match.id);
      if (reply === 'sent') {
        assert.equal(row.status, 'chat_open', 'a reply that was taken opened the chat');
      } else {
        assert.equal(reply, 'MATCH_EXPIRED');
        assert.equal(row.status, 'expired', 'a refused reply leaves the match to expire');
        assert.equal(row.high_first_message_at, null);
      }
    }
  });
});
