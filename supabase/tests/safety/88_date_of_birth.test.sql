-- Date of birth and the under-18 block (FT-017 acceptance criteria; PRD A08, A09; Security &
-- Access V01, V02, edge case F06).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(23);

-- Pending members b1 to b6 (phone confirmed). b3 has no name yet; b4 has paused.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000008' || x)::uuid, 'authenticated', 'authenticated',
       '141655588' || x, now(), now(), now()
from unnest(array['b1', 'b2', 'b3', 'b4', 'b5', 'b6']) x;
insert into public.member_identity (member_id, first_name, last_name)
select ('00000000-0000-0000-0000-0000000008' || x)::uuid, 'Sam', 'Lee'
from unnest(array['b1', 'b2', 'b4', 'b5', 'b6']) x;
update public.members set status = 'paused' where id = '00000000-0000-0000-0000-0000000008b4';

create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000008' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;

select ok(not has_function_privilege('anon', 'public.save_my_date_of_birth(text)', 'EXECUTE'),
  'a signed-out request cannot save a date of birth');
select ok(not has_function_privilege('authenticated', 'private.require_adult(uuid)', 'EXECUTE'),
  'members cannot call the age guard themselves');

-- Who can save ------------------------------------------------------------------------------------
select pg_temp.as_member('b3');
set local role authenticated;
select throws_ok($$ select public.save_my_date_of_birth('1995-04-01') $$, 'PT403', 'NOT_ALLOWED',
  'the name comes first');
reset role;
set local role postgres;
select pg_temp.as_member('b4');
set local role authenticated;
select throws_ok($$ select public.save_my_date_of_birth('1995-04-01') $$, 'PT403', 'NOT_ALLOWED',
  'outside sign-up the date changes only through support');

-- Impossible dates (V02, edge case F06) -------------------------------------------------------------
reset role;
set local role postgres;
select pg_temp.as_member('b1');
set local role authenticated;
select throws_ok($$ select public.save_my_date_of_birth('April 1st') $$, 'PT422', 'DOB_INVALID',
  'text that is not a date is refused');
select throws_ok($$ select public.save_my_date_of_birth('2001-02-31') $$, 'PT422', 'DOB_INVALID',
  '31 February is refused');
select throws_ok($$ select public.save_my_date_of_birth('2005-02-29') $$, 'PT422', 'DOB_INVALID',
  '29 February outside a leap year is refused');
select throws_ok(format('select public.save_my_date_of_birth(%L)',
                        ((now() at time zone 'America/Toronto')::date + 1)::text),
  'PT422', 'DOB_INVALID', 'a date in the future is refused');
select throws_ok($$ select public.save_my_date_of_birth('1900-01-01') $$, 'PT422', 'DOB_INVALID',
  'a date before 1900 is refused');

-- 18 or over (turning 18 today in Toronto) ----------------------------------------------------------
select is(public.save_my_date_of_birth(
            ((now() at time zone 'America/Toronto')::date - interval '18 years')::date::text),
  'adult', 'turning 18 today in Toronto is 18 or over');
select is(public.save_my_date_of_birth(
            ((now() at time zone 'America/Toronto')::date - interval '18 years')::date::text),
  'adult', 'sending the same date again gives the same answer');
select throws_ok($$ select public.save_my_date_of_birth('1990-01-01') $$, 'PT409', 'DOB_LOCKED',
  'a saved date cannot be changed in the app');
select is(public.my_sign_up_details() -> 'age', '18'::jsonb,
  'the member reads back only their age');
reset role;
set local role postgres;
select pg_temp.as_member('b6');
set local role authenticated;
select is(public.save_my_date_of_birth('2004-02-29'), 'adult', '29 February in a leap year is a date');

-- Under 18 (V01, A09): turning 18 tomorrow ----------------------------------------------------------
reset role;
set local role postgres;
select pg_temp.as_member('b2');
set local role authenticated;
select is(public.save_my_date_of_birth(
            (((now() at time zone 'America/Toronto')::date - interval '18 years')::date + 1)::text),
  'under_18', 'one day short of 18 is under 18');
select throws_ok($$ select public.save_my_date_of_birth('1990-01-01') $$, 'PT409', 'DOB_LOCKED',
  'under 18 cannot try another date');

reset role;
set local role postgres;
select is((select age_check_status::text from public.members where id = '00000000-0000-0000-0000-0000000008b2'),
  'blocked', 'under 18 blocks the member, so the block screen shows on every launch');
select is((select age_check_status::text from public.members where id = '00000000-0000-0000-0000-0000000008b1'),
  'not_started', '18 or over leaves the age check to the selfie step');

-- The server refuses a profile or going live under 18, whatever code tries ----------------------
select throws_ok($$ insert into public.profiles (member_id, display_name, gender, area_label)
                    values ('00000000-0000-0000-0000-0000000008b2', 'Sam', 'man', 'Leslieville') $$,
  'PT403', 'UNDER_18', 'no profile is created under 18');
select throws_ok($$ update public.members set status = 'active'
                     where id = '00000000-0000-0000-0000-0000000008b2' $$,
  'PT403', 'UNDER_18', 'a member under 18 cannot go live');
select throws_ok($$ insert into public.profiles (member_id, display_name, gender, area_label)
                    values ('00000000-0000-0000-0000-0000000008b5', 'Sam', 'man', 'Leslieville') $$,
  'PT409', 'DOB_REQUIRED', 'no profile before the date of birth');
select throws_ok($$ update public.members set status = 'active'
                     where id = '00000000-0000-0000-0000-0000000008b5' $$,
  'PT409', 'DOB_REQUIRED', 'no going live before the date of birth');
select lives_ok($$ insert into public.profiles (member_id, display_name, gender, area_label)
                   values ('00000000-0000-0000-0000-0000000008b1', 'Sam', 'man', 'Leslieville') $$,
  'a member who is 18 or over gets a profile');

select * from finish();
rollback;
