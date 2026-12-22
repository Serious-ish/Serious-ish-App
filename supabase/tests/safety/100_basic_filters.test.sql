-- The six basic filters (FT-032 acceptance criteria; PRD C5). What FT-029 already applied to both
-- people is in 98_discovery_feed.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(34);

-- a1 looks for men within 25 km; the others look for women. One degree of latitude is 111 km.
create temp table people (id text primary key, name text, lat numeric, km integer, further boolean,
  active interval, bio text, photos integer) on commit drop;
insert into people values
  ('a1', 'Ana', 43.65, 25,  false, '1 hour',  'Hello', 3),
  ('b1', 'Ben', 43.66, 25,  false, '6 days',  'Hello', 3), -- near and complete
  ('b2', 'Cal', 43.66, 25,  false, '8 days',  'Hello', 3), -- not active this week
  ('b3', 'Dee', 43.66, 25,  false, '2 days',  null,    3), -- no bio
  ('b4', 'Eli', 43.66, 25,  false, '3 days',  'Hello', 2), -- two approved photos, and a refused one
  ('c1', 'Fay', 44.01, 100, false, '1 hour',  'Hello', 3), -- 40 km away, and goes that far
  ('c2', 'Gus', 44.01, 25,  true,  '2 hours', 'Hello', 3), -- 40 km away, goes further too
  ('c3', 'Hal', 44.01, 25,  false, '1 hour',  'Hello', 3), -- 40 km away, but only wants 25
  ('c4', 'Ian', 44.20, 150, true,  '1 hour',  'Hello', 3), -- 61 km away: more than twice a1's 25
  ('d1', 'Jay', 44.01, 100, true,  '1 hour',  'Hello', 3), -- 40 km away, blocked by a1
  ('d2', 'Kim', 44.01, 100, true,  '1 hour',  'Hello', 3); -- 40 km away, dates men
create function pg_temp.id(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0000-0000000032' || p)::uuid;
$$;
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at)
select pg_temp.id(id), 'authenticated', 'authenticated', '1416555' || (7600 + row_number() over ()),
       now(), id || '@filters.example.test', now(), now(), now() from people;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select pg_temp.id(id), name, 'Zurname', (current_date - interval '33 years 40 days')::date from people;
insert into public.profiles (member_id, display_name, area_label, gender, religion, bio, hidden_fields, onboarding_step)
select pg_temp.id(id), name, 'Leslieville', case id when 'a1' then 'woman' else 'man' end, 'buddhist', bio,
       '{religion}', 11 from people;
insert into public.member_locations (member_id, approx_point, source)
select pg_temp.id(id), extensions.st_geogfromtext('POINT(-79.38 ' || lat || ')'), 'device' from people;
insert into public.discovery_preferences (member_id, seeking_genders, age_max, max_distance_km, go_further)
select pg_temp.id(id), case when id in ('a1', 'd2') then '{men}' else '{women}' end::text[], 99, km, further
  from people;
insert into public.photos (member_id, storage_path, position, moderation_status)
select pg_temp.id(id), id || '/' || n || '.jpg', n,
       (case when n > photos then 'rejected' else 'approved' end)::public.photo_status
  from people, generate_series(1, 3) n;
-- Live (the go-live rules have their own tests).
alter table public.members disable trigger user;
update public.members m
   set status = 'active', went_live_at = now() - interval '30 days', last_active_at = now() - p.active
  from people p where m.id = pg_temp.id(p.id);
alter table public.members enable trigger user;
insert into public.blocks (blocker_id, blocked_id) values (pg_temp.id('a1'), pg_temp.id('d1'));

create function pg_temp.as_member(p text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(p), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.names(p_except uuid[] default '{}') returns text language sql as $$
  select coalesce(string_agg(c ->> 'display_name', ',' order by n), '')
    from jsonb_array_elements(public.get_discovery_feed(p_except) -> 'cards') with ordinality x (c, n);
$$;
create function pg_temp.save(p_seeking text[] default '{men}', p_min integer default 18, p_max integer default 99,
  p_km integer default 25, p_further boolean default false, p_active boolean default false,
  p_complete boolean default false) returns void language sql as $$
  select public.save_my_filters(p_seeking, p_min, p_max, p_km, p_further, p_active, p_complete);
$$;
grant execute on all functions in schema pg_temp to authenticated;

select ok(not has_function_privilege('anon',
  'public.save_my_filters(text[],integer,integer,integer,boolean,boolean,boolean)', 'EXECUTE'),
  'a signed-out request cannot save filters');

-- Saved and read back --------------------------------------------------------------------------------
select pg_temp.as_member('a1');
set local role authenticated;
select lives_ok($$ select public.save_my_filters('{women,men,men}', 27, 38, 40, true, true, true) $$,
  'a member on the free plan saves all six');
select is((select to_jsonb(d) - 'member_id' - 'created_at' - 'updated_at' - 'advanced_filters'
             from public.discovery_preferences d),
  '{"seeking_genders": ["men", "women"], "age_min": 27, "age_max": 38, "max_distance_km": 40,
    "go_further": true, "active_this_week": true, "complete_profiles_only": true}'::jsonb,
  'and reads back their own, and only theirs');

-- Nothing else is accepted.
select throws_ok($$ select pg_temp.save('{}') $$, 'PT422', 'INVALID_REQUEST', 'nobody to date');
select throws_ok($$ select pg_temp.save(null) $$, 'PT422', 'INVALID_REQUEST', 'who to date is required');
select throws_ok($$ select pg_temp.save('{robots}') $$, 'PT422', 'INVALID_REQUEST', 'a group there is not');
select throws_ok($$ select pg_temp.save(array[null]) $$, 'PT422', 'INVALID_REQUEST', 'an empty group');
select throws_ok($$ select pg_temp.save('{everyone,men}') $$, 'PT422', 'INVALID_REQUEST', 'everyone and a group');
select throws_ok($$ select pg_temp.save(p_min => 17) $$, 'PT422', 'INVALID_REQUEST', 'under 18');
select throws_ok($$ select pg_temp.save(p_min => 40, p_max => 39) $$, 'PT422', 'INVALID_REQUEST', 'oldest under youngest');
select throws_ok($$ select pg_temp.save(p_max => 100) $$, 'PT422', 'INVALID_REQUEST', 'over 99');
select throws_ok($$ select pg_temp.save(p_max => null) $$, 'PT422', 'INVALID_REQUEST', 'no oldest age');
select throws_ok($$ select pg_temp.save(p_km => 0) $$, 'PT422', 'INVALID_REQUEST', 'no distance');
select throws_ok($$ select pg_temp.save(p_km => 151) $$, 'PT422', 'INVALID_REQUEST', 'too far');
select throws_ok($$ select pg_temp.save(p_further => null) $$, 'PT422', 'INVALID_REQUEST', 'a switch that is neither');
select is((select age_min::int from public.discovery_preferences), 27, 'a refused save changes nothing');

-- Each filter ---------------------------------------------------------------------------------------
select pg_temp.save();
select is(pg_temp.names(), 'Dee,Eli,Ben,Cal', 'with all three off, everyone near');
select pg_temp.save(p_active => true);
select is(pg_temp.names(), 'Dee,Eli,Ben', 'active this week');
select pg_temp.save(p_complete => true);
select is(pg_temp.names(), 'Ben,Cal', 'a bio and three approved photos');
select pg_temp.save(p_active => true, p_complete => true);
select is(pg_temp.names(), 'Ben', 'both');
select pg_temp.save(p_min => 34);
select is(pg_temp.names(), '', 'the saved ages apply');
select pg_temp.save('{women}');
select is(pg_temp.names(), '', 'and who to date');
select pg_temp.save(p_km => 100);
select is(pg_temp.names(), 'Fay,Ian,Dee,Eli,Ben,Cal', 'and the distance, within what the other wants');

-- Go further ----------------------------------------------------------------------------------------
select pg_temp.save(p_further => true);
select is(pg_temp.names(), 'Dee,Eli,Ben,Cal,Fay,Gus',
  'those just outside come after everyone near, though they were active later');
select is(pg_temp.names(array[pg_temp.id('b1'), pg_temp.id('b2'), pg_temp.id('b3')]), 'Eli,Fay,Gus',
  'and still after the last one near');
select is(pg_temp.names(array[pg_temp.id('b1'), pg_temp.id('b2'), pg_temp.id('b3'), pg_temp.id('b4'),
  pg_temp.id('c1'), pg_temp.id('c2')]), '', 'when they run out too, nobody is made up');
select pg_temp.save(p_further => true, p_complete => true, p_active => true);
select is(pg_temp.names(), 'Ben,Fay,Gus', 'the other filters apply to them as well');
select pg_temp.save(p_further => true, p_min => 34);
select is(pg_temp.names(), '', 'and so do the ages');
select ok(public.get_discovery_feed()::text !~* 'buddhist|religion|further|active',
  'a card says nothing of a hidden answer or of anyone''s filters');

-- Both sides: Gus sees Ana only while she goes further as well.
select pg_temp.save(p_further => true);
select pg_temp.as_member('c2');
select is(pg_temp.names(), 'Ana', 'two who both go further see each other');
select pg_temp.as_member('a1');
select pg_temp.save();
select pg_temp.as_member('c2');
select is(pg_temp.names(), '', 'but one alone does not stretch the other''s limit');

-- Who may save ---------------------------------------------------------------------------------------
reset role;
set local role postgres;
alter table public.members disable trigger user;
update public.members set status = 'paused' where id = pg_temp.id('b1');
update public.members set status = 'suspended' where id = pg_temp.id('b2');
alter table public.members enable trigger user;
set local role authenticated;
select pg_temp.as_member('b1');
select lives_ok($$ select pg_temp.save('{women}') $$, 'a paused member can');
select pg_temp.as_member('b2');
select throws_ok($$ select pg_temp.save('{women}') $$, 'PT403', 'NOT_ALLOWED', 'a suspended one cannot');
select set_config('request.jwt.claims', '{"role": "authenticated"}', true);
select throws_ok($$ select pg_temp.save() $$, 'PT403', 'NOT_ALLOWED', 'nor a request without a member');

select * from finish();
rollback;
