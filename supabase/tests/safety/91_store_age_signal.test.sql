-- The app-store age signal (FT-018 acceptance criteria; PRD A6, A09; TRD-08).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(24);

-- Pending members c1 to c5 (phone confirmed); c5 has gone live.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000009' || x)::uuid, 'authenticated', 'authenticated',
       '141655589' || x, now(), now(), now()
from unnest(array['c1', 'c2', 'c3', 'c4', 'c5']) x;
update public.members set status = 'paused' where id = '00000000-0000-0000-0000-0000000009c5';

create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000009' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.age_check(p_id text) returns text language sql as $$
  select age_check_status::text from public.members
   where id = ('00000000-0000-0000-0000-0000000009' || p_id)::uuid;
$$;
create function pg_temp.signal(p_id text) returns text language sql as $$
  select concat_ws(' ', v.vendor, v.status::text, v.age_lower_bound, v.age_upper_bound,
                   v.age_signal_source)
    from public.verifications v
   where v.member_id = ('00000000-0000-0000-0000-0000000009' || p_id)::uuid
     and v.kind = 'store_age_signal';
$$;

-- Who can report ------------------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.report_store_age_signal(text,integer,integer,text)', 'EXECUTE'),
  'a signed-out request cannot report a signal');
select ok(has_function_privilege('authenticated', 'public.report_store_age_signal(text,integer,integer,text)', 'EXECUTE'),
  'a signed-in member can');
select pg_temp.as_member('c5');
set local role authenticated;
select throws_ok($$ select public.report_store_age_signal('ios', 13, 17, 'confirmed') $$,
  'PT403', 'NOT_ALLOWED', 'outside sign-up a signal changes nothing');

-- Malformed reports ----------------------------------------------------------------------------------
reset role;
set local role postgres;
select pg_temp.as_member('c1');
set local role authenticated;
select throws_ok($$ select public.report_store_age_signal('web', 18, null, null) $$,
  'PT422', 'INVALID_REQUEST', 'only iPhone and Android report a signal');
select throws_ok($$ select public.report_store_age_signal('ios', 18, 16, null) $$,
  'PT422', 'INVALID_REQUEST', 'a range whose lower bound is above its upper bound is refused');
select throws_ok($$ select public.report_store_age_signal('android', 200, null, 'tier_a') $$,
  'PT422', 'INVALID_REQUEST', 'an impossible age is refused');
select throws_ok($$ select public.report_store_age_signal('android', 18, null, 'TIER_A') $$,
  'PT422', 'INVALID_REQUEST', 'an unknown source is refused');

-- Missing, withheld or unclear: nothing changes -------------------------------------------------------
select is(public.report_store_age_signal('android', null, null, null), 'none',
  'a withheld signal neither passes nor blocks');
select is(public.report_store_age_signal('ios', 13, null, 'self_declared'), 'none',
  'a range that spans 18 says nothing');
reset role;
set local role postgres;
select is(pg_temp.signal('c1'), null, 'and nothing is recorded');
select is(pg_temp.age_check('c1'), 'not_started', 'and the age check is unchanged');

-- 18 or over: recorded, passes nothing -----------------------------------------------------------------
select pg_temp.as_member('c1');
set local role authenticated;
select is(public.report_store_age_signal('ios', 18, null, 'confirmed'), 'adult', '18 or over is adult');
reset role;
set local role postgres;
select is(pg_temp.signal('c1'), 'apple passed 18 confirmed', 'it is kept with its range and source');
select is(pg_temp.age_check('c1'), 'not_started',
  'an adult signal passes nothing: the selfie check still decides');

-- Under 18, from any source: blocked (A09) ------------------------------------------------------------
select pg_temp.as_member('c2');
set local role authenticated;
select is(public.report_store_age_signal('android', 16, 17, 'tier_a'), 'under_18',
  'a self-declared 16 to 17 is under 18');
reset role;
set local role postgres;
select is(pg_temp.age_check('c2'), 'blocked', 'it blocks the member, as an under-18 date of birth does');
select is(pg_temp.signal('c2'), 'google failed 16 17 tier_a', 'and is kept with its range and source');
select throws_ok($$ update public.members set status = 'active'
                     where id = '00000000-0000-0000-0000-0000000009c2' $$,
  'PT403', 'UNDER_18', 'a blocked member cannot go live');

select pg_temp.as_member('c2');
set local role authenticated;
select is(public.report_store_age_signal('android', 18, null, 'tier_d'), 'adult',
  'a later adult signal is still read');
reset role;
set local role postgres;
select is(pg_temp.age_check('c2'), 'blocked', 'but never lifts the block');
select is(pg_temp.signal('c2'), 'google failed 16 17 tier_a', 'nor replaces the under-18 record');

-- One row per member ----------------------------------------------------------------------------------
select pg_temp.as_member('c3');
set local role authenticated;
select from public.report_store_age_signal('ios', 18, null, 'self_declared');
select from public.report_store_age_signal('ios', 18, null, 'guardian_declared');
reset role;
set local role postgres;
select is((select count(*)::int from public.verifications
            where member_id = '00000000-0000-0000-0000-0000000009c3' and kind = 'store_age_signal'),
  1, 'reporting again updates the one row');

-- What the member sees ----------------------------------------------------------------------------------
select ok(not has_column_privilege('authenticated', 'public.verifications', 'age_lower_bound', 'SELECT')
    and not has_column_privilege('authenticated', 'public.verifications', 'age_upper_bound', 'SELECT')
    and not has_column_privilege('authenticated', 'public.verifications', 'age_signal_source', 'SELECT'),
  'members never read the reported range or its source');
select throws_ok($$ insert into public.verifications (member_id, kind, age_lower_bound)
                    values ('00000000-0000-0000-0000-0000000009c4', 'selfie_age', 30) $$,
  '23514', null, 'the range belongs to store signals only');

select * from finish();
rollback;
