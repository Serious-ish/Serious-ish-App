// record_swipe under real concurrency (FT-030; Security & Access N01, N02, N03). Swipes that reach
// the database at the same moment need separate connections, so they are tested here
// (supabase/tests/safety/99_record_swipe.test.sql covers the single-connection cases).
//
// Each call runs the way the app's does: as the signed-in member, through public.record_swipe.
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

type Reply = { swipe_id: string; action: string; match_id: string | null };

async function addMember(): Promise<string> {
  const id = randomUUID();
  await db`insert into auth.users (id, aud, role, email, created_at, updated_at)
           values (${id}, 'authenticated', 'authenticated', ${`swipe-test-${id}@example.test`}, now(), now())`;
  await db`insert into public.members (id, status) values (${id}, 'active')
           on conflict (id) do update set status = 'active'`;
  members.push(id);
  return id;
}

const swipe = (member: string, target: string, action: string, requestId: string) =>
  db.begin(async (sql) => {
    const claims = JSON.stringify({ sub: member, role: 'authenticated' });
    await sql`select set_config('request.jwt.claims', ${claims}, true)`;
    await sql`set local role authenticated`;
    const [row] =
      await sql`select public.record_swipe(${target}, ${action}, ${requestId}) as reply`;
    return row!.reply as Reply;
  });

const matchesBetween = async (a: string, b: string) => {
  const [row] = await db`
    select count(*)::int as n from public.matches
     where member_low_id = least(${a}::uuid, ${b}::uuid)
       and member_high_id = greatest(${a}::uuid, ${b}::uuid)`;
  return row!.n as number;
};

describe('record_swipe under concurrency', () => {
  before(async () => {
    await db`select 1`;
  });

  after(async () => {
    try {
      // Swipes, matches, counters and charges go with the members.
      if (members.length) {
        await db`delete from public.members where id in ${db(members)}`;
        await db`delete from auth.users where id in ${db(members)}`;
      }
    } finally {
      await db.end();
    }
  });

  it('two people liking each other at the same moment make exactly one match', async () => {
    // Twenty pairs, so a race that only loses sometimes still shows.
    for (let round = 0; round < 20; round++) {
      const [a, b] = [await addMember(), await addMember()];
      const replies = await Promise.all([
        swipe(a, b, 'like', randomUUID()),
        swipe(b, a, round % 2 ? 'superlike' : 'like', randomUUID()),
      ]);
      assert.equal(await matchesBetween(a, b), 1, `round ${round}: one match`);
      // The like that arrived second made it and is told so; the first is not.
      assert.equal(replies.filter((r) => r.match_id).length, 1, `round ${round}: one reply has it`);
    }
  });

  it('ten copies of one tap at the same moment store one like and use one allowance', async () => {
    const [a, b] = [await addMember(), await addMember()];
    const requestId = randomUUID();
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => swipe(a, b, 'like', requestId)),
    );
    assert.equal(new Set(replies.map((r) => r.swipe_id)).size, 1);
    const [row] = await db`
      select (select count(*)::int from public.swipes where swiper_id = ${a}) as swipes,
             (select coalesce(sum(used), 0)::int from public.usage_counters
               where member_id = ${a} and kind = 'like') as used`;
    assert.deepEqual({ ...row }, { swipes: 1, used: 1 });
  });

  it('two phones acting on the same card at once keep one decision', async () => {
    const [a, b] = [await addMember(), await addMember()];
    const replies = await Promise.all([
      swipe(a, b, 'like', randomUUID()),
      swipe(a, b, 'pass', randomUUID()),
    ]);
    // Whichever arrived first stands, and both phones are told the same.
    assert.equal(replies[0]!.swipe_id, replies[1]!.swipe_id);
    const [row] = await db`
      select count(*)::int as n from public.swipes where swiper_id = ${a} and target_id = ${b}`;
    assert.equal(row!.n, 1);
  });
});
