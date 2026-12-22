-- Edit profile (FT-028 acceptance criteria; PRD B5): a live member's answers, and replacing a photo.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(47);

-- d1 is live, d2 is signing up.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000009' || x)::uuid, 'authenticated', 'authenticated',
       '141655579' || x, now(), x || '@edit.example.test', now(), now(), now()
from unnest(array['d1', 'd2']) x;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select ('00000000-0000-0000-0000-0000000009' || x)::uuid, 'Sam', 'Lee', '1994-06-01'
from unnest(array['d1', 'd2']) x;
insert into public.profiles (member_id, display_name, gender, area_label, hometown, height_cm, religion,
  drinking, bio, hidden_fields, onboarding_step)
select ('00000000-0000-0000-0000-0000000009' || x)::uuid, 'Sam', 'woman', 'Leslieville', 'Hamilton', 168,
       'buddhist', 'often', 'Runs on coffee.', '{drinking,religion}', 11
from unnest(array['d1', 'd2']) x;
insert into public.discovery_preferences (member_id, seeking_genders, age_max)
select ('00000000-0000-0000-0000-0000000009' || x)::uuid, '{everyone}', 99
from unnest(array['d1', 'd2']) x;
insert into public.prompts (id, question) values
  ('00000000-0000-0000-0000-00000000e001', 'Edit test one'),
  ('00000000-0000-0000-0000-00000000e002', 'Edit test two');

create function pg_temp.photo(p_owner text, p_n int, p_position int, p_status public.photo_status)
returns void language sql as $$
  insert into public.photos (id, member_id, storage_path, position, moderation_status, screening_labels)
  select ('00000000-0000-0000-0000-000009' || p_owner || '000' || p_n)::uuid,
         ('00000000-0000-0000-0000-0000000009' || p_owner)::uuid, p_owner || p_n, p_position, p_status,
         '{"labels": [], "faces": [{"confidence": 99, "width": 0.4, "sharpness": 90, "brightness": 80}]}';
$$;
create function pg_temp.id(p_owner text, p_n int) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-000009' || p_owner || '000' || p_n)::uuid;
$$;
create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000009' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.me() returns public.profiles language sql as $$
  select * from public.profiles where member_id = (select auth.uid());
$$;
-- The current replacement for a photo, and what the screening function would record for it.
create function pg_temp.replacement(p_old uuid) returns uuid language sql security definer as $$
  select id from public.photos where replaces = p_old and moderation_status <> 'removed';
$$;
create function pg_temp.status_of(p_photo uuid) returns text language sql security definer as $$
  select position || ' ' || moderation_status from public.photos where id = p_photo;
$$;
create function pg_temp.screen(p_photo uuid, p_faces int) returns void language sql security definer as $$
  update public.photos set moderation_status = 'scanning' where id = p_photo;
  select public.record_photo_screening(p_photo, '[]', (select coalesce(jsonb_agg(
    '{"confidence": 99, "width": 0.4, "sharpness": 90, "brightness": 80}'::jsonb), '[]') from generate_series(1, p_faces)));
$$;
grant execute on all functions in schema pg_temp to authenticated;

select pg_temp.photo('d1', 1, 1, 'approved');
select pg_temp.photo('d1', 2, 2, 'approved');
select pg_temp.photo('d2', 1, 1, 'approved');
alter table public.members disable trigger user;
update public.members set status = 'active' where id = '00000000-0000-0000-0000-0000000009d1';
alter table public.members enable trigger user;

select ok(not has_function_privilege('anon', 'public.save_my_profile(jsonb)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.replace_photo(uuid)', 'EXECUTE'),
  'a signed-out request can use neither function');
select ok(not has_function_privilege('authenticated', 'private.apply_profile_step(integer, jsonb)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'private.apply_prompts(jsonb, text)', 'EXECUTE'),
  'members cannot reach the shared parts directly');

-- Saving -------------------------------------------------------------------------------------------
select pg_temp.as_member('d2');
set local role authenticated;
select throws_ok($$ select public.save_my_profile('{"bio": "Hi"}') $$, 'PT403', 'NOT_ALLOWED',
  'someone still signing up uses the steps');
select pg_temp.as_member('d1');
select throws_ok($$ select public.save_my_profile_step(8, '{}') $$, 'PT403', 'NOT_ALLOWED',
  'a live member cannot use a sign-up step');
select throws_ok($$ select public.save_my_prompts('[]', null) $$, 'PT403', 'NOT_ALLOWED',
  'nor the sign-up prompts');

select lives_ok($$ select public.save_my_profile('{
  "display_name": " Sammy ",
  "steps": {"1": {"hometown": "Ottawa", "height_cm": 170},
            "2": {"gender": "woman", "pronouns": "she/they", "sexuality": "queer", "ethnicity": "mixed"},
            "3": {"seeking": ["women", "men"], "intent": "Serious"},
            "4": {"education": "doctorate", "school": "York University", "studying": true, "employer": "Lab", "job_title": "Chemist"},
            "5": {"has_children": "no", "wants_children": "open"},
            "6": {"religion": "spiritual"},
            "7": {"politics": "moderate"},
            "8": {"drinking": "rarely", "smoking": "never", "cannabis": "never"},
            "9": {"interests": []}},
  "prompts": [{"prompt_id": "00000000-0000-0000-0000-00000000e001", "answer": "First"}],
  "bio": "New bio."}') $$, 'a live member changes every field at once');
select is((pg_temp.me()).display_name, 'Sammy', 'the name is saved, tidied');
select is((pg_temp.me()).hometown || (pg_temp.me()).height_cm || (pg_temp.me()).area_label, 'Ottawa170Leslieville',
  'the basics are saved, and the area is kept when the map was not touched');
select is((pg_temp.me()).pronouns || (pg_temp.me()).sexual_orientation || (pg_temp.me()).ethnicity, 'she/theyqueermixed',
  'identity is saved');
select is((select seeking_genders from public.discovery_preferences), '{men,women}'::text[], 'who to date is saved');
select is((pg_temp.me()).job_title || (pg_temp.me()).religion || (pg_temp.me()).politics || (pg_temp.me()).drinking,
  'Chemistspiritualmoderaterarely', 'work, beliefs and lifestyle are saved');
select is((pg_temp.me()).bio, 'New bio.', 'the bio is saved');
select is((select string_agg(answer, ',') from public.prompt_answers), 'First', 'the prompt is saved');
select is((pg_temp.me()).hidden_fields, '{drinking,religion}'::text[], 'what was hidden stays hidden');

select lives_ok($$ select public.save_my_profile('{"bio": null}') $$, 'one change on its own');
select is((pg_temp.me()).bio, null, 'the bio is cleared');
select is((select count(*)::int from public.prompt_answers), 1, 'and the prompts are untouched');
select lives_ok($$ select public.save_my_profile('{"prompts": []}') $$, 'prompts on their own');
select is((select count(*)::int from public.prompt_answers), 0, 'they are removed');

-- All or nothing, and the same checks as in sign-up
select throws_ok($$ select public.save_my_profile('{"steps": {"1": {"hometown": "Guelph", "height_cm": 170}},
  "bio": "Call 416 555 0123 now"}') $$, 'PT422', 'BIO_INVALID', 'a phone number in the bio is refused by name');
select is((pg_temp.me()).hometown, 'Ottawa', 'and nothing sent with it is saved');
select throws_ok($$ select public.save_my_profile('{"prompts": [{"prompt_id": "00000000-0000-0000-0000-00000000e001",
  "answer": "me@example.com"}]}') $$, 'PT422', 'PROMPT_INVALID', 'so is an email address in a prompt');
select throws_ok($$ select public.save_my_profile('{"steps": {"6": {"religion": "jedi"}}}') $$, 'PT422', 'PROFILE_INVALID',
  'an answer that is not on the list is refused');
select throws_ok($$ select public.save_my_profile('{"steps": {"10": {}}}') $$, 'PT422', 'PROFILE_INVALID',
  'only steps 1 to 9 are answers');
select throws_ok($$ select public.save_my_profile('{"steps": {"2": {"gender": null}}}') $$, 'PT422', 'PROFILE_REQUIRED',
  'a required answer cannot be emptied');
select throws_ok($$ select public.save_my_profile('{"display_name": "  "}') $$, 'PT422', 'NAME_INVALID', 'nor the name');
select throws_ok($$ select public.save_my_profile('{"display_name": "Sam LEE"}') $$, 'PT422', 'NAME_INVALID',
  'the name shown cannot hold the surname');
select throws_ok($$ select public.save_my_profile(null) $$, 'PT422', 'PROFILE_INVALID', 'an empty request is refused');
select lives_ok($$ select public.save_my_profile('{"date_of_birth": "1990-01-01"}') $$, 'a date of birth is not read');
select is((public.my_sign_up_details() ->> 'age')::int,
  extract(year from age((now() at time zone 'America/Toronto')::date, date '1994-06-01'))::int, 'and does not change');

-- Replacing a photo -----------------------------------------------------------------------------------
select throws_ok(format('select public.replace_photo(%L)', pg_temp.id('d2', 1)), 'PT404', 'NOT_AVAILABLE',
  'another member''s photo cannot be replaced');
select lives_ok(format('select public.replace_photo(%L)', pg_temp.id('d1', 1)), 'the card photo is replaced');
select is(pg_temp.status_of(pg_temp.id('d1', 1)), '1 approved', 'the old one is still live');
select is(pg_temp.status_of(pg_temp.replacement(pg_temp.id('d1', 1))), '1 uploaded', 'the new one waits in its place');
select throws_ok(format('select public.remove_photo(%L)', pg_temp.id('d1', 2)), 'PT409', 'MIN_PHOTOS',
  'a waiting photo does not count towards the two');

select pg_temp.screen(pg_temp.replacement(pg_temp.id('d1', 1)), 2);
select is(pg_temp.status_of(pg_temp.id('d1', 1)) || ', ' || pg_temp.status_of(pg_temp.replacement(pg_temp.id('d1', 1))),
  '1 approved, 1 rejected', 'a new card photo with two faces is refused, and the old one stays');

select lives_ok(format('select public.reorder_photos(array[%L, %L]::uuid[])', pg_temp.id('d1', 2), pg_temp.id('d1', 1)),
  'photos can be reordered around a replacement');
select is(pg_temp.status_of(pg_temp.replacement(pg_temp.id('d1', 1))), '2 rejected', 'which goes with its photo');

create temp table first_try as select pg_temp.replacement(pg_temp.id('d1', 1)) as id;
select lives_ok(format('select public.replace_photo(%L)', pg_temp.id('d1', 1)), 'another one is chosen');
select is(pg_temp.status_of((select id from first_try)), '2 removed', 'only the newest one counts');
create temp table second_try as select pg_temp.replacement(pg_temp.id('d1', 1)) as id;
select pg_temp.screen((select id from second_try), 1);
select is(pg_temp.status_of((select id from second_try)) || ', ' || pg_temp.status_of(pg_temp.id('d1', 1)),
  '2 approved, 2 removed', 'once approved it takes the old one''s place');

select public.replace_photo(pg_temp.id('d1', 2));
select lives_ok(format('select public.remove_photo(%L)', pg_temp.replacement(pg_temp.id('d1', 2))),
  'a replacement can be given up');
select is(pg_temp.status_of(pg_temp.id('d1', 2)) || ', ' || pg_temp.status_of((select id from second_try)),
  '1 approved, 2 approved', 'and the photos stay as they were');

-- With a third photo, the card can go; its replacement goes too, and the others move up.
reset role;
set local role postgres;
select pg_temp.photo('d1', 3, 3, 'approved');
select pg_temp.as_member('d1');
set local role authenticated;
select public.replace_photo((select id from second_try));
select public.replace_photo(pg_temp.id('d1', 2));
select lives_ok(format('select public.remove_photo(%L)', pg_temp.id('d1', 2)), 'a photo is removed while its replacement waits');
select is(pg_temp.replacement(pg_temp.id('d1', 2)), null, 'the replacement goes with it');
select is(pg_temp.status_of((select id from second_try)) || ', '
          || pg_temp.status_of(pg_temp.replacement((select id from second_try))) || ', ' || pg_temp.status_of(pg_temp.id('d1', 3)),
  '1 approved, 1 uploaded, 2 approved', 'and the rest move up, each with its own');

-- One nobody else sees is replaced at once.
reset role;
set local role postgres;
select pg_temp.photo('d2', 2, 2, 'rejected');
select pg_temp.as_member('d2');
set local role authenticated;
select public.replace_photo(pg_temp.id('d2', 2));
select is((select string_agg(position || ' ' || moderation_status || ' ' || (replaces is null), ', ' order by position)
             from public.photos where moderation_status <> 'removed'),
  '1 approved true, 2 uploaded true', 'a refused photo goes, and the new one has its position');

select * from finish();
rollback;
