-- Prompts and bio (FT-025 acceptance criteria; PRD B3; Security & Access: capped, screened save).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(32);

-- d1 has finished the photos step; d2 is still on step 9; d3 has paused.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000008' || x)::uuid, 'authenticated', 'authenticated',
       '141655588' || x, now(), x || '@example.test', now(), now(), now()
from unnest(array['d1', 'd2', 'd3']) x;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select ('00000000-0000-0000-0000-0000000008' || x)::uuid, 'Sam', 'Lee', '1994-06-01'
from unnest(array['d1', 'd2', 'd3']) x;
insert into public.profiles (member_id, display_name, area_label, gender, onboarding_step)
select ('00000000-0000-0000-0000-0000000008' || x)::uuid, 'Sam', 'Toronto', 'woman', 9
from unnest(array['d1', 'd2', 'd3']) x;
insert into public.discovery_preferences (member_id, seeking_genders, age_max)
values ('00000000-0000-0000-0000-0000000008d1', '{everyone}', 99);
insert into public.photos (member_id, storage_path, position, moderation_status)
select ('00000000-0000-0000-0000-0000000008' || x)::uuid,
       '00000000-0000-0000-0000-0000000008' || x || '/' || n || '.jpg', n, 'approved'
from unnest(array['d1', 'd3']) x, generate_series(1, 2) n;
update public.profiles set onboarding_step = 10
 where member_id in ('00000000-0000-0000-0000-0000000008d1', '00000000-0000-0000-0000-0000000008d3');
update public.members set status = 'paused' where id = '00000000-0000-0000-0000-0000000008d3';
insert into public.prompts (id, question)
select ('00000000-0000-0000-0000-00000000a00' || n)::uuid, 'Test question ' || n from generate_series(1, 4) n;

create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000008' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;
-- Answers to the test questions: pg_temp.answers('1=One', '2=Two').
create function pg_temp.answers(variadic p text[]) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'prompt_id', '00000000-0000-0000-0000-00000000a00' || split_part(x, '=', 1),
    'answer', split_part(x, '=', 2)) order by n), '[]'::jsonb)
  from unnest(p) with ordinality u(x, n);
$$;
create function pg_temp.saved() returns text language sql as $$
  select string_agg(position || ':' || right(prompt_id::text, 1) || '=' || answer || ' ' || moderation_status,
                    ', ' order by position)
  from public.prompt_answers where member_id = '00000000-0000-0000-0000-0000000008d1';
$$;

grant execute on function pg_temp.as_member(text), pg_temp.answers(text[]), pg_temp.saved() to authenticated;

-- Who can save ---------------------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.save_my_prompts(jsonb, text)', 'EXECUTE'),
  'a signed-out request cannot save prompts');
select ok(not has_table_privilege('authenticated', 'private.blocked_terms', 'SELECT'),
  'members cannot read the blocked terms');
select pg_temp.as_member('d2');
set local role authenticated;
select throws_ok($$ select public.save_my_prompts('[]', null) $$, 'PT403', 'NOT_ALLOWED',
  'prompts come after the photos step');
select pg_temp.as_member('d3');
select throws_ok($$ select public.save_my_prompts('[]', null) $$, 'PT403', 'NOT_ALLOWED',
  'outside sign-up the profile is edited elsewhere');

-- Up to three ----------------------------------------------------------------------------------------
select pg_temp.as_member('d1');
select ok((select count(*) from public.prompts where question not like 'Test%') >= 10, 'the library has questions');
select lives_ok($$ select public.save_my_prompts(pg_temp.answers('1= One  two ', '2=Two', '3=Three'), ' Hello   there ') $$,
  'three answers and a bio save');
select is(pg_temp.saved(), '1:1=One two approved, 2:2=Two approved, 3:3=Three approved',
  'in the order given, tidied, and approved once screened');
select is((select bio from public.profiles where member_id = '00000000-0000-0000-0000-0000000008d1'),
  'Hello there', 'the bio is saved');
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('1=One', '2=Two', '3=Three', '4=Four'), null) $$,
  'PT422', 'PROFILE_INVALID', 'a fourth is refused');
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('1=One', '1=Again'), null) $$,
  'PT422', 'PROFILE_INVALID', 'a question is answered once');
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('9=Nine'), null) $$,
  'PT422', 'PROFILE_INVALID', 'only questions from the library');
select throws_ok($$ select public.save_my_prompts('[{"prompt_id": "x", "answer": "y"}]', null) $$,
  'PT422', 'PROFILE_INVALID', 'a malformed question ID is refused');
select throws_ok($$ select public.save_my_prompts('{}', null) $$,
  'PT422', 'PROFILE_INVALID', 'anything but a list is refused');
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('1=   '), null) $$,
  'PT422', 'PROFILE_INVALID', 'an empty answer is refused');

-- Limits ---------------------------------------------------------------------------------------------
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('1=' || repeat('a', 151)), null) $$,
  'PT422', 'PROFILE_INVALID', 'an answer over 150 characters is refused');
select throws_ok($$ select public.save_my_prompts('[]', repeat('a', 301)) $$,
  'PT422', 'PROFILE_INVALID', 'a bio over 300 characters is refused');
select is(pg_temp.saved(), '1:1=One two approved, 2:2=Two approved, 3:3=Three approved',
  'a refused save changes nothing');

-- Screening ------------------------------------------------------------------------------------------
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('1=Write to sam@example.test'), null) $$,
  'PT422', 'PROFILE_INVALID', 'an email address is refused');
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('1=Call (416) 555-0123'), null) $$,
  'PT422', 'PROFILE_INVALID', 'a phone number is refused');
select throws_ok($$ select public.save_my_prompts('[]', 'See Example.com/sam') $$,
  'PT422', 'PROFILE_INVALID', 'a link is refused in the bio');
select throws_ok($$ select public.save_my_prompts('[]', 'Go KILL  yourself') $$,
  'PT422', 'PROFILE_INVALID', 'a blocked term is refused in any case and spacing');
select lives_ok($$ select public.save_my_prompts(pg_temp.answers('1=Pakistani food, 5.5 km runs and the summer of 2019...then 2020'), null) $$,
  'ordinary words, numbers and dots are fine');

-- Reordering, removing and staff decisions -------------------------------------------------------------
select lives_ok($$ select public.save_my_prompts(pg_temp.answers('1=One', '2=Two'), 'Bio') $$, 'two answers save');
reset role;
set local role postgres;
update public.prompt_answers set moderation_status = 'rejected'
 where prompt_id = '00000000-0000-0000-0000-00000000a001';
update public.prompts set is_active = false where id = '00000000-0000-0000-0000-00000000a002';
select pg_temp.as_member('d1');
set local role authenticated;
select is((select question from public.prompts where id = '00000000-0000-0000-0000-00000000a002'),
  'Test question 2', 'a retired question stays readable to a member who answered it');
select lives_ok($$ select public.save_my_prompts(pg_temp.answers('2=Two', '1=One'), 'Bio') $$,
  'answers can be reordered, a retired question included');
select is(pg_temp.saved(), '1:2=Two approved, 2:1=One rejected', 'a rejected answer stays rejected when saved unchanged');
select lives_ok($$ select public.save_my_prompts(pg_temp.answers('1=Better'), '') $$, 'leaving one out removes it');
select is(pg_temp.saved(), '1:1=Better approved', 'new words are screened afresh');
select throws_ok($$ select public.save_my_prompts(pg_temp.answers('2=Two'), null) $$,
  'PT422', 'PROFILE_INVALID', 'a retired question cannot be chosen anew');

-- Skipping -------------------------------------------------------------------------------------------
select lives_ok($$ select public.save_my_prompts('[]', null) $$, 'everything can be cleared');
select lives_ok($$ select public.save_my_profile_step(11, '{}') $$, 'the step can be skipped');
reset role;
set local role postgres;
select lives_ok($$ update public.members set status = 'active' where id = '00000000-0000-0000-0000-0000000008d1' $$,
  'a member with no prompts and no bio can go live');

select * from finish();
rollback;
