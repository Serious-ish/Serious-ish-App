-- Name, email and email code (FT-014 acceptance criteria; PRD A05 to A08). The email code itself
-- runs through Supabase Auth: supabase/tests/api/name-email.test.ts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(19);

-- A pending member (phone confirmed, no email yet), a live member and a second pending member.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000009' || x)::uuid, 'authenticated', 'authenticated',
       '1416555' || lpad(x, 4, '0'), now(), now(), now()
from unnest(array['a1', 'a2', 'a3']) x;
update public.members set status = 'paused'
 where id = '00000000-0000-0000-0000-0000000009a2';

create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000009' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;

-- Saving the name ---------------------------------------------------------------------------------
select pg_temp.as_member('a1');
set local role authenticated;
select lives_ok($$ select public.save_my_name('  Maya   Rose ', 'Patel') $$, 'a pending member saves a name');
select is(public.my_sign_up_details(),
  '{"first_name": "Maya Rose", "last_name": "Patel", "has_date_of_birth": false, "age": null}'::jsonb,
  'the name comes back trimmed, spaces collapsed, with no date of birth yet');
select lives_ok($$ select public.save_my_name('Maya', 'Patel-Singh') $$, 'the name can be corrected before going live');
select is(public.my_sign_up_details() ->> 'last_name', 'Patel-Singh', 'the correction is kept');
select throws_ok($$ select public.save_my_name(' ', 'Patel') $$, 'PT422', 'NAME_INVALID',
  'only spaces is refused (edge case F02)');
select throws_ok($$ select public.save_my_name('Maya', '😀😀') $$, 'PT422', 'NAME_INVALID',
  'emoji is refused');
select throws_ok($$ select public.save_my_name(repeat('M', 51), 'Patel') $$, 'PT422', 'NAME_INVALID',
  'more than 50 characters is refused (edge case F03)');
select throws_ok($$ select public.save_my_name(E'Maya\u0007', 'Patel') $$, 'PT422', 'NAME_INVALID',
  'control characters are refused');

reset role;
set local role postgres;
select pg_temp.as_member('a2');
set local role authenticated;
select throws_ok($$ select public.save_my_name('Someone', 'Else') $$, 'PT403', 'NOT_ALLOWED',
  'a member who has gone live changes their name through support, not here');

reset role;
set local role postgres;
select pg_temp.as_member('a3');
set local role authenticated;
select is(public.my_sign_up_details(), null, 'another member never sees someone else''s name');
select throws_ok($$ select last_name from public.member_identity $$, '42501', null,
  'the last name is not readable directly');

-- Date of birth: empty until A08, then locked ---------------------------------------------------
reset role;
set local role postgres;
update public.member_identity set date_of_birth = '1996-04-12'
 where member_id = '00000000-0000-0000-0000-0000000009a1';
select ok((select dob_locked_at is not null from public.member_identity
            where member_id = '00000000-0000-0000-0000-0000000009a1'),
  'entering the date of birth locks it');
select throws_ok($$ update public.member_identity set date_of_birth = '1990-01-01'
                     where member_id = '00000000-0000-0000-0000-0000000009a1' $$,
  'PT409', 'DOB_LOCKED', 'a locked date of birth cannot change');
select lives_ok($$ update public.member_identity set last_name = 'Patel'
                    where member_id = '00000000-0000-0000-0000-0000000009a1' $$,
  'other fields still change');

-- No going live without a confirmed email --------------------------------------------------------
-- A finished profile, so only the email decides here (the profile check is in 89_profile_builder).
insert into public.profiles (member_id, display_name, gender, area_label, onboarding_step)
values ('00000000-0000-0000-0000-0000000009a1', 'Maya', 'woman', 'Leslieville', 11);
insert into public.discovery_preferences (member_id, seeking_genders, age_max)
values ('00000000-0000-0000-0000-0000000009a1', '{everyone}', 99);
insert into public.photos (member_id, storage_path, position, moderation_status)
values ('00000000-0000-0000-0000-0000000009a1', '00000000-0000-0000-0000-0000000009a1/1.jpg', 1, 'approved'), ('00000000-0000-0000-0000-0000000009a1', '00000000-0000-0000-0000-0000000009a1/2.jpg', 2, 'approved');
select throws_ok($$ update public.members set status = 'active'
                     where id = '00000000-0000-0000-0000-0000000009a1' $$,
  'PT409', 'EMAIL_NOT_VERIFIED', 'a member without an email cannot go live');
update auth.users set email = 'maya@example.test'
 where id = '00000000-0000-0000-0000-0000000009a1';
select throws_ok($$ update public.members set status = 'active'
                     where id = '00000000-0000-0000-0000-0000000009a1' $$,
  'PT409', 'EMAIL_NOT_VERIFIED', 'an email that is not confirmed is not enough');
update auth.users set email_confirmed_at = now()
 where id = '00000000-0000-0000-0000-0000000009a1';
select lives_ok($$ update public.members set status = 'active'
                    where id = '00000000-0000-0000-0000-0000000009a1' $$,
  'a confirmed phone and confirmed email allow going live');
update public.members set status = 'suspended' where id = '00000000-0000-0000-0000-0000000009a3';
select lives_ok($$ update public.members set status = 'active'
                    where id = '00000000-0000-0000-0000-0000000009a3' $$,
  'reinstating a suspended member is not going live and is not checked here');

select ok(
  not has_function_privilege('anon', 'public.save_my_name(text, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.my_sign_up_details()', 'EXECUTE'),
  'a signed-out request cannot save or read sign-up details');

select * from finish();
rollback;
