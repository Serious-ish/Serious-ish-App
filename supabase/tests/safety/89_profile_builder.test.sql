-- The profile builder (FT-022 acceptance criteria; PRD P01 to P11; Frontend Specification 10.2b).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(38);

-- Pending members c1 and c2 (adults, named), c3 has paused, c4 has a date of birth and no profile.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000007' || x)::uuid, 'authenticated', 'authenticated',
       '141655577' || x, now(), now(), now()
from unnest(array['c1', 'c2', 'c3', 'c4']) x;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select ('00000000-0000-0000-0000-0000000007' || x)::uuid, 'Sam', 'Lee', '1994-06-01'
from unnest(array['c1', 'c2', 'c3', 'c4']) x;
update public.members set status = 'paused' where id = '00000000-0000-0000-0000-0000000007c3';

create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000007' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;

select ok(not has_function_privilege('anon', 'public.save_my_profile_step(integer, jsonb)', 'EXECUTE'),
  'a signed-out request cannot save a profile step');

-- Order and who can save -----------------------------------------------------------------------
select pg_temp.as_member('c1');
set local role authenticated;
select throws_ok($$ select public.save_my_profile_step(2, '{"gender": "woman"}') $$,
  'PT403', 'NOT_ALLOWED', 'a step cannot be saved before the one in front of it');

-- P01 The basics: the point is rounded and named; the reading is not kept ----------------------------
select lives_ok($$ select public.save_my_profile_step(1,
  '{"location": {"lat": 43.66317, "lng": -79.33368}, "hometown": " Hamilton,  ON ", "height_cm": 168}') $$,
  'The basics saves with a location');
reset role;
set local role postgres;
select is((select row(display_name, area_label, hometown, height_cm, onboarding_step, gender)::text
             from public.profiles where member_id = '00000000-0000-0000-0000-0000000007c1'),
  row('Sam', 'Leslieville', 'Hamilton, ON', 168::smallint, 1::smallint, null::text)::text,
  'the profile starts with the first name, the nearest neighbourhood and no gender yet');
select is((select array[extensions.st_y(approx_point::extensions.geometry),
                        extensions.st_x(approx_point::extensions.geometry)]
             from public.member_locations where member_id = '00000000-0000-0000-0000-0000000007c1'),
  array[43.66, -79.33]::float8[], 'only a point rounded to about 1 km is stored');
select is((select source::text from public.member_locations
            where member_id = '00000000-0000-0000-0000-0000000007c1'),
  'device', 'the point is marked as from the phone');

select pg_temp.as_member('c1');
set local role authenticated;
select throws_ok($$ select public.save_my_profile_step(1, '{"location": {"lat": 49.28, "lng": -123.12}}') $$,
  'PT422', 'LOCATION_OUTSIDE_AREA', 'a point outside the Toronto area is refused');
select throws_ok($$ select public.save_my_profile_step(1, '{"height_cm": 300}') $$,
  'PT422', 'PROFILE_INVALID', 'an impossible height is refused');
select lives_ok($$ select public.save_my_profile_step(1, '{"height_cm": 170}') $$,
  'saving again without the map keeps the location');
reset role;
set local role postgres;
select is((select area_label from public.profiles where member_id = '00000000-0000-0000-0000-0000000007c1'),
  'Leslieville', 'the neighbourhood is unchanged');
select pg_temp.as_member('c1');
set local role authenticated;
select lives_ok($$ select public.save_my_profile_step(1, '{"location": null, "height_cm": 168}') $$,
  'without location access The basics still saves');
reset role;
set local role postgres;
select is((select area_label from public.profiles where member_id = '00000000-0000-0000-0000-0000000007c1'),
  'Toronto', 'without location the member is in the wider Toronto area');
select is((select source::text from public.member_locations
            where member_id = '00000000-0000-0000-0000-0000000007c1'),
  'selected_area', 'and no phone reading is stored');

-- P02 How you identify -------------------------------------------------------------------------------
select pg_temp.as_member('c1');
set local role authenticated;
select throws_ok($$ select public.save_my_profile_step(2, '{"pronouns": "she/her"}') $$,
  'PT422', 'PROFILE_REQUIRED', 'gender is required');
select throws_ok($$ select public.save_my_profile_step(2, '{"gender": "robot"}') $$,
  'PT422', 'PROFILE_INVALID', 'only a listed gender is accepted');
select throws_ok($$ select public.save_my_profile_step(2, '{"gender": "woman", "pronouns": "she/her!!"}') $$,
  'PT422', 'PROFILE_INVALID', 'pronouns are letters split by slashes');
select lives_ok($$ select public.save_my_profile_step(2,
  '{"gender": "non_binary", "pronouns": "xe/xem", "ethnicity": "south_asian", "hidden": ["pronouns"]}') $$,
  'gender with the member''s own pronouns, hidden');

-- P03 What you're looking for ------------------------------------------------------------------------
select throws_ok($$ select public.save_my_profile_step(3, '{"seeking": []}') $$,
  'PT422', 'PROFILE_REQUIRED', 'who to date is required');
select throws_ok($$ select public.save_my_profile_step(3, '{"seeking": ["everyone", "men"]}') $$,
  'PT422', 'PROFILE_INVALID', 'everyone is not combined with a specific group');
select lives_ok($$ select public.save_my_profile_step(3, '{"seeking": ["women", "non_binary_people"]}') $$,
  'who to date saves with the intent skipped');
select is(public.profiles.relationship_intent, 'Still figuring out',
  'a skipped intent is saved as Still figuring out')
  from public.profiles where member_id = '00000000-0000-0000-0000-0000000007c1';

-- P04 to P08, and hide choices that belong to each step ----------------------------------------------
select lives_ok($$ select public.save_my_profile_step(4, '{}') $$, 'education and work can be skipped');
select lives_ok($$ select public.save_my_profile_step(5,
  '{"has_children": "no", "wants_children": "open", "hidden": ["wants_children"]}') $$, 'children saves');
select lives_ok($$ select public.save_my_profile_step(6, '{"religion": "buddhist", "hidden": ["religion"]}') $$,
  'religion saves hidden');
select lives_ok($$ select public.save_my_profile_step(2, '{"gender": "non_binary", "pronouns": "xe/xem"}') $$,
  'step 2 can be saved again');
select is(public.profiles.hidden_fields, '{religion,wants_children}'::text[],
  'saving a step changes only that step''s hide choices')
  from public.profiles where member_id = '00000000-0000-0000-0000-0000000007c1';
select throws_ok($$ select public.save_my_profile_step(7, '{"politics": "anarchist"}') $$,
  'PT422', 'PROFILE_INVALID', 'only a listed politics answer is accepted');
select lives_ok($$ select public.save_my_profile_step(7, '{}') $$, 'politics can be skipped');
select lives_ok($$ select public.save_my_profile_step(8, '{"drinking": "rarely", "cannabis": "never"}') $$,
  'lifestyle saves');

-- P09 Interests: up to five ----------------------------------------------------------------------------
select throws_ok(format('select public.save_my_profile_step(9, %L)', jsonb_build_object('interests',
         (select jsonb_agg(id) from (select id from public.interests order by name limit 6) i))),
  'PT422', 'PROFILE_INVALID', 'six interests are refused');
select lives_ok(format('select public.save_my_profile_step(9, %L)', jsonb_build_object('interests',
         (select jsonb_agg(id) from (select id from public.interests order by name limit 5) i))),
  'five interests save');
select is((select count(*)::integer from public.member_interests), 5, 'the five are kept');

-- P10 and P11, then going live ---------------------------------------------------------------------
-- The photo rules themselves are in storage/46_photo_order.
reset role;
set local role postgres;
insert into public.photos (member_id, storage_path, position, moderation_status)
values ('00000000-0000-0000-0000-0000000007c1', '00000000-0000-0000-0000-0000000007c1/1.jpg', 1, 'approved'), ('00000000-0000-0000-0000-0000000007c1', '00000000-0000-0000-0000-0000000007c1/2.jpg', 2, 'approved');
select pg_temp.as_member('c1');
set local role authenticated;
select lives_ok($$ select public.save_my_profile_step(10, '{}') $$,
  'two approved photos finish the photos step');
select lives_ok($$ select public.save_my_profile_step(11, '{}') $$,
  'the prompts step can be skipped (saving them is in 93_prompts_bio)');

reset role;
set local role postgres;
select is((select onboarding_step from public.profiles where member_id = '00000000-0000-0000-0000-0000000007c1'),
  11::smallint, 'all 11 steps are finished');
select throws_ok($$ update public.members set status = 'active'
                     where id = '00000000-0000-0000-0000-0000000007c4' $$,
  'PT409', 'PROFILE_INCOMPLETE', 'a member with no profile cannot go live');
update auth.users set email = 'sam@example.test', email_confirmed_at = now()
 where id = '00000000-0000-0000-0000-0000000007c1';
select lives_ok($$ update public.members set status = 'active'
                    where id = '00000000-0000-0000-0000-0000000007c1' $$,
  'a finished profile with a gender and someone to date can go live');

select pg_temp.as_member('c3');
set local role authenticated;
select throws_ok($$ select public.save_my_profile_step(1, '{}') $$, 'PT403', 'NOT_ALLOWED',
  'outside sign-up the profile is edited elsewhere');

select * from finish();
rollback;
