-- Usage limits and quotas (FT-055 acceptance criteria; PRD F4, C2; Security & Access N01, N04,
-- N08, N16). Concurrency across connections is in supabase/tests/api/usage-limits.test.ts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(37);

-- Members d1 (Free), d2 (Spark), d3 (Elite), d4 (Elite in grace), d5 (Spark that has ended),
-- d6 (Free, used for the reset and the member's view).
insert into auth.users (id, aud, role, phone, phone_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000010' || x)::uuid, 'authenticated', 'authenticated',
       '141655590' || x, now(), now(), now()
from unnest(array['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) x;
insert into public.entitlements (member_id, tier, status, valid_until) values
  ('00000000-0000-0000-0000-0000000010d2', 'spark', 'active', now() + interval '30 days'),
  ('00000000-0000-0000-0000-0000000010d3', 'elite', 'active', null),
  ('00000000-0000-0000-0000-0000000010d4', 'elite', 'grace', now() + interval '3 days'),
  ('00000000-0000-0000-0000-0000000010d5', 'spark', 'active', now() - interval '1 minute');

create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000010' || p)::uuid;
$$;
-- Charges n requests of one kind, each with its own ID; returns how many went through.
create function pg_temp.charge(p text, p_kind public.usage_kind, n integer) returns integer
language plpgsql as $$
declare
  v_ok integer := 0;
begin
  for i in 1..n loop
    begin
      perform private.charge_usage(pg_temp.id(p), p_kind, gen_random_uuid());
      v_ok := v_ok + 1;
    exception when sqlstate 'PT429' then
      null;
    end;
  end loop;
  return v_ok;
end;
$$;
create function pg_temp.used(p text, p_kind public.usage_kind) returns integer language sql as $$
  select coalesce(sum(used), 0)::int from public.usage_counters
   where member_id = pg_temp.id(p) and kind = p_kind;
$$;

-- Who can call what ---------------------------------------------------------------------------------
select ok(not has_function_privilege('authenticated', 'private.charge_usage(uuid,public.usage_kind,uuid)', 'EXECUTE'),
  'members cannot charge or skip a charge themselves');
select ok(not has_function_privilege('authenticated', 'private.member_tier(uuid)', 'EXECUTE'),
  'members cannot call the plan lookup');
select ok(not has_function_privilege('anon', 'public.my_usage()', 'EXECUTE'),
  'a signed-out request cannot read usage');
select ok(not has_table_privilege('authenticated', 'private.usage_charges', 'SELECT')
    and not has_table_privilege('authenticated', 'public.usage_counters', 'SELECT'),
  'members cannot read the counters or the charges');

-- The plan the server has confirmed ---------------------------------------------------------------
select is(private.member_tier(pg_temp.id('d1')), 'free', 'no entitlement is Free');
select is(private.member_tier(pg_temp.id('d2')), 'spark', 'an active Spark entitlement is Spark');
select is(private.member_tier(pg_temp.id('d3')), 'elite', 'an active Elite entitlement with no end is Elite');
select is(private.member_tier(pg_temp.id('d4')), 'elite', 'the store grace period keeps the paid plan');
select is(private.member_tier(pg_temp.id('d5')), 'free', 'a paid plan that has ended is Free');
update public.entitlements set status = 'inactive' where member_id = pg_temp.id('d4');
select is(private.member_tier(pg_temp.id('d4')), 'free', 'an inactive entitlement is Free');
update public.entitlements set status = 'grace' where member_id = pg_temp.id('d4');

-- Free: 20 likes a day, 1 rewind a day, 1 SuperLike a week -------------------------------------------
select is(pg_temp.charge('d1', 'like', 20), 20, 'Free gets 20 likes a day');
select throws_ok($$ select private.charge_usage(pg_temp.id('d1'), 'like', gen_random_uuid()) $$,
  'PT429', 'LIKE_LIMIT', 'the 21st Free like is blocked');
select is(pg_temp.used('d1', 'like'), 20, 'a blocked like is not counted');
select is(pg_temp.charge('d1', 'superlike', 1), 1, 'a SuperLike still goes through once the likes are used up');
select throws_ok($$ select private.charge_usage(pg_temp.id('d1'), 'superlike', gen_random_uuid()) $$,
  'PT429', 'SUPERLIKE_LIMIT', 'the second weekly Free SuperLike is blocked');
select is(pg_temp.used('d1', 'like'), 20, 'a SuperLike does not use a daily like');
select is(pg_temp.charge('d1', 'rewind', 1), 1, 'Free gets one rewind a day');
select throws_ok($$ select private.charge_usage(pg_temp.id('d1'), 'rewind', gen_random_uuid()) $$,
  'PT429', 'REWIND_LIMIT', 'the second daily Free rewind is blocked');

-- Spark and Elite ------------------------------------------------------------------------------------
select is(pg_temp.charge('d2', 'like', 60), 60, 'Spark likes are unlimited');
select is(pg_temp.charge('d2', 'rewind', 10), 10, 'Spark rewinds are unlimited');
select is(pg_temp.charge('d2', 'superlike', 6), 5, 'Spark gets 5 SuperLikes a week');
select is(pg_temp.charge('d3', 'like', 60), 60, 'Elite likes are unlimited');
select is(pg_temp.charge('d3', 'superlike', 16), 15, 'Elite gets 15 SuperLikes a week');
select is(pg_temp.charge('d5', 'superlike', 2), 1, 'an ended Spark plan is held to the Free limit');

-- One request, one charge ---------------------------------------------------------------------------
select is(private.charge_usage(pg_temp.id('d6'), 'like', '11111111-1111-1111-1111-111111111111'),
  true, 'a new request is charged');
select is(private.charge_usage(pg_temp.id('d6'), 'like', '11111111-1111-1111-1111-111111111111'),
  false, 'the same request again is not charged again');
select is(pg_temp.used('d6', 'like'), 1, 'so a retry uses at most one allowance');
select throws_ok($$ select private.charge_usage(pg_temp.id('d6'), 'superlike', '11111111-1111-1111-1111-111111111111') $$,
  'PT409', 'REQUEST_ID_REUSED', 'a request ID cannot be reused for another kind');
select throws_ok($$ select private.charge_usage(pg_temp.id('d6'), 'like', null) $$,
  'PT422', 'REQUEST_ID_REQUIRED', 'every charge needs a request ID');

-- Resets at the period boundary --------------------------------------------------------------------
-- Yesterday's 20 Toronto likes don't count today.
insert into public.usage_counters (member_id, kind, period_start, used)
select pg_temp.id('d6'), 'like', q.period_start, 20
  from private.quota_period('like', now() - interval '1 day') q;
select is(pg_temp.charge('d6', 'like', 19), 19, 'the daily count starts again at Toronto midnight');
select is((select q.period_start from private.quota_period('like', now()) q),
  (date_trunc('day', now() at time zone 'America/Toronto')) at time zone 'America/Toronto',
  'the period starts at midnight Toronto time, whatever the phone says');

-- What the member sees -------------------------------------------------------------------------------
-- When today's likes reset, worked out before acting as the member (who can't call quota_period).
select set_config('test.likes_reset', (select q.period_end::text from private.quota_period('like', now()) q), true);
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('d1'), 'role', 'authenticated')::text, true);
set local role authenticated;
select is(public.my_usage() #> '{like,available}', 'false'::jsonb, 'a Free member learns their likes are used up');
select is(public.my_usage() #> '{like,left}', 'null'::jsonb, 'but never how many Free likes are left');
select ok(not exists (select 1 from jsonb_each(public.my_usage() -> 'like') e
                     where jsonb_typeof(e.value) = 'number'),
  'no number about Free likes is in the reply');
select is(public.my_usage() #>> '{superlike,left}', '0', 'SuperLikes left are shown');
select is((public.my_usage() #>> '{like,resets_at}')::timestamptz,
  current_setting('test.likes_reset')::timestamptz,
  'the reply says when likes reset, for the limit-reached screen');
reset role;
set local role postgres;
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('d2'), 'role', 'authenticated')::text, true);
set local role authenticated;
select is(public.my_usage() -> 'like', jsonb_build_object('available', true, 'unlimited', true, 'left', null,
  'resets_at', current_setting('test.likes_reset')::timestamptz),
  'a Spark member sees unlimited likes');

select * from finish();
rollback;
