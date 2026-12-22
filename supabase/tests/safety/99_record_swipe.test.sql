-- Pass, Like and SuperLike (FT-030 acceptance criteria; PRD C2, C8, C9, F4; Security & Access
-- edge cases N01 to N04). Two likes arriving at the same moment are tested with two connections in
-- supabase/tests/api/record-swipe.test.ts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(30);

-- Fixtures -------------------------------------------------------------------------------------
-- m1 swipes; m2 to m4 are people m1 sees; m5 is Elite; m6 is blocked by m1; m7 is on hold;
-- p1 is pending (not live yet). r1 to r30 are request IDs.
create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000098' || translate(p, 'mp', 'ab'))::uuid;
$$;
create function pg_temp.req(n int) returns uuid language sql as $$
  select ('00000000-0000-0000-0098-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.as_member(p text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(p), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.swipe(p_target text, p_action text, p_req int) returns jsonb language sql as $$
  select public.record_swipe(pg_temp.id(p_target), p_action, pg_temp.req(p_req));
$$;
create function pg_temp.used(p text, k public.usage_kind) returns int language sql as $$
  select coalesce(sum(used), 0)::int from public.usage_counters where member_id = pg_temp.id(p) and kind = k;
$$;

insert into auth.users (id, aud, role, email, created_at, updated_at)
select pg_temp.id(x), 'authenticated', 'authenticated', 'swipe-' || x || '@example.test', now(), now()
from unnest(array['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'p1']) x;
-- Live members straight in, without the going-live checks (tested in their own files).
set local session_replication_role = replica;
insert into public.members (id, status)
select pg_temp.id(x), case when x = 'p1' then 'pending' else 'active' end::public.member_status
from unnest(array['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'p1']) x;
set local session_replication_role = origin;
insert into public.entitlements (member_id, tier, status) values (pg_temp.id('m5'), 'elite', 'active');
insert into public.blocks (blocker_id, blocked_id) values (pg_temp.id('m1'), pg_temp.id('m6'));
insert into public.reports (id, reporter_id, reported_member_id, reason, sla_due_at)
values (pg_temp.id('c1'), pg_temp.id('m2'), pg_temp.id('m7'), 'harassment', now() + interval '1 day');
insert into public.member_holds (member_id, report_id, reason)
values (pg_temp.id('m7'), pg_temp.id('c1'), 'threat');

-- Who can call it ------------------------------------------------------------------------------
select ok(
  has_function_privilege('authenticated', 'public.record_swipe(uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.record_swipe(uuid, text, uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'private.swipe_result(public.swipes)', 'EXECUTE'),
  'members call record_swipe; signed-out requests cannot; the reply helper is private');
select ok(
  not has_table_privilege('authenticated', 'public.swipes', 'INSERT')
    and not has_table_privilege('authenticated', 'public.matches', 'INSERT'),
  'swipes and matches are written only through the function');

select set_config('request.jwt.claims', '', true);
select throws_ok($$ select pg_temp.swipe('m2', 'like', 1) $$, 'PT401', 'NOT_ALLOWED',
  'a signed-out request is refused');

select pg_temp.as_member('m1');
select throws_ok($$ select pg_temp.swipe('m2', 'wink', 1) $$, 'PT422', 'INVALID_REQUEST',
  'only pass, like and superlike are actions');
select throws_ok($$ select pg_temp.swipe('m1', 'like', 1) $$, 'PT422', 'INVALID_REQUEST',
  'nobody swipes on themselves');
select throws_ok($$ select public.record_swipe(pg_temp.id('m2'), 'like', null) $$, 'PT422', 'REQUEST_ID_REQUIRED',
  'every swipe carries a request ID');
select throws_ok($$ select pg_temp.swipe('m6', 'like', 1) $$, 'PT404', 'NOT_AVAILABLE',
  'a blocked person looks missing');
select throws_ok($$ select pg_temp.swipe('m7', 'like', 1) $$, 'PT404', 'NOT_AVAILABLE',
  'a person on hold looks missing');
select throws_ok($$ select pg_temp.swipe('p1', 'like', 1) $$, 'PT404', 'NOT_AVAILABLE',
  'someone not live yet looks missing');
select throws_ok($$ select pg_temp.swipe('ff', 'like', 1) $$, 'PT404', 'NOT_AVAILABLE',
  'an unknown person looks missing');

-- Pass, Like, SuperLike ----------------------------------------------------------------------------
select is(
  (select pg_temp.swipe('m2', 'pass', 2) - 'swipe_id'),
  '{"action": "pass", "match_id": null, "allowance": null}'::jsonb,
  'a pass is stored and uses no allowance');
select is(pg_temp.used('m1', 'like'), 0, 'nothing was charged for the pass');

create temp table first_like as select pg_temp.swipe('m3', 'like', 3) as reply;
select is(
  (select reply ->> 'action' || ':' || coalesce(reply ->> 'match_id', 'none') from first_like),
  'like:none', 'a like is stored; no match until the other person likes back');
select is(pg_temp.used('m1', 'like'), 1, 'a like uses one daily like');
select ok(
  (select (reply -> 'allowance') ? 'available' from first_like),
  'the reply carries the allowance for the Discover buttons');

-- The same request again (N01, N04).
select is(
  pg_temp.swipe('m3', 'like', 3) -> 'swipe_id',
  (select reply -> 'swipe_id' from first_like),
  'repeating the request returns the same swipe');
select is(pg_temp.used('m1', 'like'), 1, 'and uses no more allowance');
select throws_ok($$ select pg_temp.swipe('m4', 'like', 3) $$, 'PT409', 'REQUEST_ID_REUSED',
  'a request ID cannot be reused for someone else');

-- A new request on someone already decided (N02).
select is(
  pg_temp.swipe('m3', 'superlike', 4) -> 'swipe_id',
  (select reply -> 'swipe_id' from first_like),
  'acting again on someone already decided returns the first decision');
select is(pg_temp.used('m1', 'superlike'), 0, 'and charges nothing');

select is(pg_temp.swipe('m4', 'superlike', 5) ->> 'action', 'superlike', 'a SuperLike is stored as its own action');
select is(
  array[pg_temp.used('m1', 'superlike'), pg_temp.used('m1', 'like')],
  array[1, 1], 'a SuperLike counts against its own weekly limit, not the daily likes');

-- Limits ----------------------------------------------------------------------------------------
-- Free: 1 SuperLike a week, 20 likes a day.
select pg_temp.as_member('m2');
select pg_temp.swipe('m4', 'superlike', 6);
select throws_ok($$ select pg_temp.swipe('m3', 'superlike', 7) $$, 'PT429', 'SUPERLIKE_LIMIT',
  'a second Free SuperLike in the week is refused');
select ok(
  not exists (select 1 from public.swipes where swiper_id = pg_temp.id('m2') and target_id = pg_temp.id('m3')),
  'and nothing is stored, so the card goes back in the stack');
update public.usage_counters set used = 20
 where member_id = pg_temp.id('m2') and kind = 'like';
insert into public.usage_counters (member_id, kind, period_start, used)
select pg_temp.id('m2'), 'like', q.period_start, 20 from private.quota_period('like', now()) q
on conflict (member_id, kind, period_start) do nothing;
select throws_ok($$ select pg_temp.swipe('m3', 'like', 8) $$, 'PT429', 'LIKE_LIMIT',
  'the 21st Free like of the day is refused');

-- Matches --------------------------------------------------------------------------------------
-- m4 likes m1 back: m1 SuperLiked m4 earlier, so this is mutual.
select pg_temp.as_member('m4');
create temp table back as select pg_temp.swipe('m1', 'like', 9) as reply;
select is(
  (select count(*)::int from public.matches
    where member_low_id = pg_temp.id('m1') and member_high_id = pg_temp.id('m4')),
  1, 'a mutual like creates one match');
select is(
  (select m.id from public.matches m where member_low_id = pg_temp.id('m1') and member_high_id = pg_temp.id('m4')),
  (select (reply ->> 'match_id')::uuid from back),
  'the like that made the match returns it');
select is(
  pg_temp.swipe('m1', 'like', 9) -> 'match_id',
  (select reply -> 'match_id' from back),
  'a repeat of that like returns the same match, and no second one is made');
select is(
  (select window_hours || ':' || (superlike_by = pg_temp.id('m1'))::text from public.matches
    where member_low_id = pg_temp.id('m1') and member_high_id = pg_temp.id('m4')),
  '24:true', 'two Free members get 24 hours; the match records who SuperLiked');

-- Elite m5 and Free m3 like each other: the longer window applies.
select pg_temp.as_member('m5');
select pg_temp.swipe('m3', 'like', 10);
select pg_temp.as_member('m3');
select pg_temp.swipe('m5', 'like', 11);
select is(
  (select window_hours::int || ':' || (extract(epoch from expires_at - created_at) / 3600)::int
     from public.matches where member_low_id = pg_temp.id('m3') and member_high_id = pg_temp.id('m5')),
  '168:168', 'the longer of the two plans sets the window, counted on the server');

select * from finish();
rollback;
