-- Privacy controls (FT-026 acceptance criteria; PRD B6; Security & Access 3.5, 4.10), with two accounts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(26);

-- Two finished profiles, still signing up: d1 (Sam) and d2 (Kai).
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000007' || x)::uuid, 'authenticated', 'authenticated',
       '141655578' || x, now(), x || '@privacy.example.test', now(), now(), now()
from unnest(array['d1', 'd2']) x;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth) values
  ('00000000-0000-0000-0000-0000000007d1', 'Sam', 'Zurname', '1994-06-01'),
  ('00000000-0000-0000-0000-0000000007d2', 'Kai', 'Private', '1991-02-03');
insert into public.profiles (member_id, display_name, area_label, gender, hometown, height_cm, pronouns,
  sexual_orientation, ethnicity, school, currently_studying, job_title, has_children, wants_children,
  religion, politics, drinking, smoking, other_habits, bio, onboarding_step)
values
  ('00000000-0000-0000-0000-0000000007d1', 'Sam', 'Leslieville', 'woman', 'Hamilton', 168, 'she/her',
   'queer', 'prefer_not_to_say', 'York University', true, 'Analyst', 'no', 'open', 'buddhist', 'liberal',
   'socially', 'never', '{"cannabis": "never"}', 'Runs on coffee.', 11),
  ('00000000-0000-0000-0000-0000000007d2', 'Kai', 'Downtown Toronto', 'man', null, null, null,
   null, null, null, null, null, null, null, null, null, null, null, null, null, 11);
insert into public.member_locations (member_id, approx_point, source) values
  ('00000000-0000-0000-0000-0000000007d1', extensions.st_geogfromtext('POINT(-79.33 43.66)'), 'device'),
  ('00000000-0000-0000-0000-0000000007d2', extensions.st_geogfromtext('POINT(-79.34 43.65)'), 'device');
insert into public.photos (member_id, storage_path, position, moderation_status)
values ('00000000-0000-0000-0000-0000000007d1', 'd1/a.jpg', 1, 'approved'),
       ('00000000-0000-0000-0000-0000000007d1', 'd1/b.jpg', 2, 'rejected');

create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000007' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;
-- d1's card: as d1 sees it (the preview) and as d2 does (Discover).
create function pg_temp.card() returns jsonb language sql as $$
  select public.member_card('00000000-0000-0000-0000-0000000007d1');
$$;
grant execute on all functions in schema pg_temp to authenticated;

select ok(not has_function_privilege('anon', 'public.member_card(uuid)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.set_my_field_hidden(text, boolean)', 'EXECUTE'),
  'a signed-out request can use neither function');
select ok(not has_function_privilege('authenticated', 'private.safe_card(uuid, uuid)', 'EXECUTE'),
  'a member cannot ask for a card as someone else');

-- Before going live: only the member sees it -------------------------------------------------------
select pg_temp.as_member('d1');
set local role authenticated;
select is(pg_temp.card() ->> 'display_name', 'Sam', 'a member signing up can preview their own card');
select is(pg_temp.card() ->> 'distance_band', null, 'their own card has no distance');
select pg_temp.as_member('d2');
select is(pg_temp.card(), null, 'nobody else sees a member who is not live');

-- Live (the go-live rules have their own tests) ----------------------------------------------------
reset role;
set local role postgres;
alter table public.members disable trigger user;
update public.members set status = 'active'
 where id in ('00000000-0000-0000-0000-0000000007d1', '00000000-0000-0000-0000-0000000007d2');
alter table public.members enable trigger user;
select pg_temp.as_member('d2');
set local role authenticated;

select is(array(select jsonb_object_keys(pg_temp.card()) order by 1),
  array['age', 'answers', 'area_label', 'bio', 'display_name', 'distance_band', 'interests', 'member_id',
        'photos', 'prompts', 'relationship_intent'],
  'another member gets exactly the safe card');
select is(array(select jsonb_object_keys(pg_temp.card() -> 'answers') order by 1),
  array['cannabis', 'currently_studying', 'drinking', 'has_children', 'height_cm', 'hometown', 'job_title',
        'politics', 'pronouns', 'religion', 'school', 'sexual_orientation', 'smoking', 'wants_children'],
  'the answers are those given: not gender, nor an empty one, nor "Prefer not to say"');
select ok(pg_temp.card()::text !~* 'zurname|privacy\.example|14165557|1994|06-01|43\.6|79\.3',
  'no last name, phone, email, birth date or coordinates anywhere in it');
select is(pg_temp.card() ->> 'distance_band', 'under_5_km', 'distance is a band');
select is(jsonb_array_length(pg_temp.card() -> 'photos'), 1, 'only the approved photo is there');

-- Hiding and showing -------------------------------------------------------------------------------
select pg_temp.as_member('d1');
select lives_ok($$ select public.set_my_field_hidden('religion', true) $$, 'a live member hides religion');
select lives_ok($$ select public.set_my_field_hidden('religion', true) $$, 'hiding it twice is fine');
select lives_ok($$ select public.set_my_field_hidden('school', true) $$, 'and their school');
select ok(not (pg_temp.card() -> 'answers' ?| array['religion', 'school', 'currently_studying']),
  'both are gone from the preview');
select pg_temp.as_member('d2');
select ok(not (pg_temp.card() -> 'answers' ?| array['religion', 'school', 'currently_studying'])
          and pg_temp.card()::text !~* 'buddhist|york|hidden',
  'and from what the other member gets, without a sign that anything is hidden');
select pg_temp.as_member('d1');
select lives_ok($$ select public.set_my_field_hidden('religion', false) $$, 'they show religion again');
select pg_temp.as_member('d2');
select is(pg_temp.card() #>> '{answers,religion}', 'buddhist', 'and it is back for the other member');
select is((select count(*)::int from public.profiles where member_id = '00000000-0000-0000-0000-0000000007d1'),
  0, 'the raw profile, hide choices included, stays out of reach');

select throws_ok($$ select public.set_my_field_hidden('gender', true) $$, 'PT422', 'PROFILE_INVALID',
  'only a known field can be hidden');
select throws_ok($$ select public.set_my_field_hidden(null, true) $$, 'PT422', 'PROFILE_INVALID',
  'and it has to be named');

-- Who may see the card -----------------------------------------------------------------------------
reset role;
set local role postgres;
update public.member_locations set source = 'selected_area'
 where member_id = '00000000-0000-0000-0000-0000000007d1';
select pg_temp.as_member('d2');
set local role authenticated;
select is(pg_temp.card() ->> 'distance_band', null, 'no distance when a member gave no location');
reset role;
set local role postgres;
insert into public.blocks (blocker_id, blocked_id)
values ('00000000-0000-0000-0000-0000000007d1', '00000000-0000-0000-0000-0000000007d2');
select pg_temp.as_member('d2');
set local role authenticated;
select is(pg_temp.card(), null, 'a blocked member gets nothing');
select is(public.member_card(gen_random_uuid()), null, 'the same as for a member who does not exist');

-- The sign-up steps --------------------------------------------------------------------------------
reset role;
set local role postgres;
alter table public.members disable trigger user;
update public.members set status = 'pending' where id = '00000000-0000-0000-0000-0000000007d1';
alter table public.members enable trigger user;
select pg_temp.as_member('d1');
set local role authenticated;
select public.save_my_profile_step(2, '{"gender": "woman", "sexuality": "queer", "hidden": ["sexual_orientation"]}');
select public.save_my_profile_step(8,
  '{"drinking": "often", "smoking": "never", "cannabis": "never", "hidden": ["drinking", "smoking", "cannabis"]}');
select is((select hidden_fields from public.profiles where member_id = '00000000-0000-0000-0000-0000000007d1'),
  array['cannabis', 'drinking', 'school', 'sexual_orientation', 'smoking'],
  'sexuality and lifestyle can be hidden while signing up, and other choices are kept');

-- Never read for ranking or filtering ------------------------------------------------------------
-- A function that reads one of these columns itself, rather than private.shown_answers, fails here.
-- In quotes ('religion') it is a key of those shown answers, which is fine.
reset role;
set local role postgres;
select is(
  (select coalesce(array_agg(n.nspname || '.' || p.proname order by p.proname), '{}')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.prosrc ~ '(^|[^''a-z_])(height_cm|sexual_orientation|ethnicity|education_level|has_children|wants_children|religion|politics|drinking|smoking|other_habits)\M'),
  array['public.save_my_profile_step', 'private.shown_answers'],
  'only saving and private.shown_answers read the hideable answers');
select ok((select prosrc ~ 'p\.hidden_fields' from pg_proc where oid = 'private.shown_answers(public.profiles)'::regprocedure),
  'and shown_answers takes the hidden ones out');

select * from finish();
rollback;
