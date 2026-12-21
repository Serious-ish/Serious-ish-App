// Usage limits under real concurrency (FT-055; Security & Access N01, N02, N04). Taps that reach
// the database at the same moment need separate connections, so they are tested here
// (supabase/tests/safety/92_usage_limits.test.sql covers the single-connection cases).
//
// The stand-in action charges one allowance the way record_swipe (FT-030) and rewind (FT-033) will,
// then holds its transaction open for a moment so the other copies arrive while it is running.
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

const SCHEMA = `usage_test_${randomUUID().replaceAll('-', '')}`;
const db = postgres(local.DB_URL!, { max: 12, onnotice: () => {} });
const member = randomUUID();

type Outcome = 'charged' | 'repeat' | 'limit';

async function act(kind: 'like' | 'superlike', requestId: string): Promise<Outcome> {
  try {
    const [row] = await db`select ${db(SCHEMA)}.act(${member}, ${kind}, ${requestId}) as charged`;
    return row!.charged ? 'charged' : 'repeat';
  } catch (error) {
    if (/^(LIKE|SUPERLIKE)_LIMIT$/.test((error as { message?: string }).message ?? ''))
      return 'limit';
    throw error;
  }
}

async function used(kind: 'like' | 'superlike') {
  const [row] = await db`
    select coalesce(sum(used), 0)::int as used from public.usage_counters
     where member_id = ${member} and kind = ${kind}`;
  return row!.used as number;
}

const count = (outcomes: Outcome[], outcome: Outcome) =>
  outcomes.filter((o) => o === outcome).length;

describe('usage limits under concurrency', () => {
  before(async () => {
    await db`insert into auth.users (id, aud, role, email, created_at, updated_at)
             values (${member}, 'authenticated', 'authenticated', ${`usage-test-${member}@example.test`}, now(), now())`;
    await db`insert into public.members (id, status) values (${member}, 'active') on conflict (id) do nothing`;
    await db.unsafe(`
      create schema ${SCHEMA};
      create function ${SCHEMA}.act(p_member uuid, p_kind public.usage_kind, p_request uuid)
      returns boolean language plpgsql as $$
      declare
        v_charged boolean;
      begin
        v_charged := private.charge_usage(p_member, p_kind, p_request);
        perform pg_sleep(0.2);
        return v_charged;
      end;
      $$;`);
  });

  after(async () => {
    try {
      await db.unsafe(`drop schema if exists ${SCHEMA} cascade`);
      // Counters and charges go with the member.
      await db`delete from public.members where id = ${member}`;
      await db`delete from auth.users where id = ${member}`;
    } finally {
      await db.end();
    }
  });

  it('ten copies of one tap at the same moment use one like', async () => {
    const requestId = randomUUID();
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => act('like', requestId)));
    assert.equal(count(outcomes, 'charged'), 1);
    assert.equal(count(outcomes, 'repeat'), 9);
    assert.equal(await used('like'), 1);
  });

  it('ten different likes at once with 3 of 20 left: exactly 3 go through', async () => {
    // 17 used so far today (1 from the test above).
    for (let i = 0; i < 16; i++) assert.equal(await act('like', randomUUID()), 'charged');
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => act('like', randomUUID())));
    assert.equal(count(outcomes, 'charged'), 3);
    assert.equal(count(outcomes, 'limit'), 7);
    assert.equal(await used('like'), 20);
  });

  it('two SuperLikes at once on Free: one goes through, the other is refused', async () => {
    const outcomes = await Promise.all([
      act('superlike', randomUUID()),
      act('superlike', randomUUID()),
    ]);
    assert.deepEqual(outcomes.toSorted(), ['charged', 'limit']);
    assert.equal(await used('superlike'), 1);
  });
});
