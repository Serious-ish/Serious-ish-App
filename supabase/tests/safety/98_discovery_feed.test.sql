-- Discover's cards (FT-029 acceptance criteria; PRD C1; Security & Access 3.5, 5.1).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(33);

-- a1 is the member looking: a woman of 31 who dates men and women of 25 to 40, within 25 km.
create temp table people (id text primary key, name text, gender text, seeking text[], age integer,
  lat numeric, source public.location_source) on commit drop;
insert into people values
  ('a1', 'Ana',  'woman',      '{men,women}', 31, 43.65, 'device'),
  ('b1', 'Ben',  'man',        '{women}',     33, 43.66, 'device'),
  ('b2', 'Cal',  'trans_man',  '{everyone}',  30, 43.67, 'device'),
  ('b3', 'Dee',  'woman',      '{women}',     29, 43.68, 'selected_area'),
  ('c1', 'Eli',  'man',        '{men}',       33, 43.66, 'device'), -- does not date women
  ('c2', 'Fay',  'non_binary', '{everyone}',  33, 43.66, 'device'), -- not who a1 dates
  ('c3', 'Gus',  'man',        '{women}',     55, 43.66, 'device'), -- outside a1's ages
  ('c4', 'Hal',  'man',        '{women}',     33, 43.66, 'device'), -- dates up to 30
  ('c5', 'Ian',  'man',        '{women}',     33, 44.10, 'device'), -- 50 km away
  ('c6', 'Jay',  'man',        '{women}',     33, 43.75, 'device'), -- 11 km away, wants 5
  ('d1', 'Kim',  'man',        '{women}',     33, 43.66, 'device'), -- blocked by a1
  ('d2', 'Lee',  'man',        '{women}',     33, 43.66, 'device'), -- blocked a1
  ('d3', 'Max',  'man',        '{women}',     33, 43.66, 'device'), -- on hold
  ('d4', 'Ned',  'man',        '{women}',     33, 43.66, 'device'), -- paused
  ('d5', 'Oli',  'man',        '{women}',     33, 43.66, 'device'), -- a1 passed
  ('d6', 'Pat',  'man',        '{women}',     33, 43.66, 'device'), -- matched before
  ('d7', 'Quin', 'man',        '{women}',     33, 43.66, 'device'); -- no approved photo
create function pg_temp.id(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0000-0000000029' || p)::uuid;
$$;
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at)
select pg_temp.id(id), 'authenticated', 'authenticated', '1416555' || (7800 + row_number() over ()),
       now(), id || '@feed.example.test', now(), now(), now() from people;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select pg_temp.id(id), name, 'Zurname', (current_date - make_interval(years => age, days => 40))::date from people;
insert into public.profiles (member_id, display_name, area_label, gender, religion, job_title,
  relationship_intent, hidden_fields, onboarding_step)
select pg_temp.id(id), name, 'Leslieville', gender, 'buddhist', 'Analyst', 'Serious-ish', '{religion}', 11 from people;
insert into public.member_locations (member_id, approx_point, source)
select pg_temp.id(id), extensions.st_geogfromtext('POINT(-79.38 ' || lat || ')'), source from people;
insert into public.discovery_preferences (member_id, seeking_genders, age_min, age_max, max_distance_km)
select pg_temp.id(id), seeking, case id when 'a1' then 25 else 18 end,
       case id when 'a1' then 40 when 'c4' then 30 else 99 end, case id when 'c6' then 5 else 25 end from people;
insert into public.photos (member_id, storage_path, position, moderation_status)
select pg_temp.id(id), id || '/' || n || '.jpg', n,
       (case when id = 'd7' then 'scanning' when n = 3 then 'rejected' else 'approved' end)::public.photo_status
  from people, generate_series(1, 3) n;
-- Live (the go-live rules have their own tests).
alter table public.members disable trigger user;
update public.members m
   set status = (case p.id when 'd4' then 'paused' else 'active' end)::public.member_status,
       went_live_at = now() - (case p.id when 'b2' then interval '2 days' else interval '30 days' end),
       last_active_at = now() - (case p.id when 'b1' then interval '1 hour' when 'b2' then interval '2 days'
                                 else interval '9 days' end)
  from people p where m.id = pg_temp.id(p.id);
alter table public.members enable trigger user;
insert into public.blocks (blocker_id, blocked_id)
values (pg_temp.id('a1'), pg_temp.id('d1')), (pg_temp.id('d2'), pg_temp.id('a1'));
insert into public.reports (id, reporter_id, reported_member_id, reason, urgency, sla_due_at)
values (pg_temp.id('ff'), pg_temp.id('b1'), pg_temp.id('d3'), 'threat', 'urgent', now());
insert into public.member_holds (member_id, report_id, reason) values (pg_temp.id('d3'), pg_temp.id('ff'), 'threat');
insert into public.swipes (swiper_id, target_id, action, client_request_id)
values (pg_temp.id('a1'), pg_temp.id('d5'), 'pass', gen_random_uuid());
insert into public.matches (member_low_id, member_high_id, window_hours, expires_at, status)
values (pg_temp.id('a1'), pg_temp.id('d6'), 24, now() - interval '1 day', 'expired');

create function pg_temp.as_member(p text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(p), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.names(p_except uuid[] default '{}') returns text language sql as $$
  select coalesce(string_agg(c ->> 'display_name', ',' order by n), '')
    from jsonb_array_elements(public.get_discovery_feed(p_except) -> 'cards') with ordinality x (c, n);
$$;
-- The names a1 gets after one change, which is then undone.
create function pg_temp.names_if(p_change text) returns text language plpgsql as $$
begin
  execute p_change;
  raise exception using errcode = 'P0099', message = pg_temp.names();
exception when sqlstate 'P0099' then
  return sqlerrm;
end;
$$;
grant execute on all functions in schema pg_temp to authenticated;

select ok(not has_function_privilege('anon', 'public.get_discovery_feed(uuid[])', 'EXECUTE'),
  'a signed-out request cannot use the feed');
select ok(not has_function_privilege('authenticated', 'private.seeks(text[], text)', 'EXECUTE'),
  'a member cannot test who somebody looks for');

-- Only eligible cards -------------------------------------------------------------------------------
select pg_temp.as_member('a1');
set local role authenticated;
select is(pg_temp.names(), 'Ben,Cal,Dee', 'only the three who fit both ways, most recently active first');
select is(pg_temp.names(array[pg_temp.id('b1')]), 'Cal,Dee', 'a card the phone has is not sent again');
select is(pg_temp.names(null), 'Ben,Cal,Dee', 'no list is the same as an empty one');
select is(pg_temp.names(array[pg_temp.id('b1'), pg_temp.id('b2'), pg_temp.id('b3')]), '', 'an empty feed is a valid answer');
select throws_ok($$ select public.get_discovery_feed(array_fill(gen_random_uuid(), array[501])) $$,
  'PT422', 'INVALID_REQUEST', 'the list has a limit');

-- Each of the others is left out for one reason only: without it, their card is there.
reset role;
set local role postgres;
select is(pg_temp.names_if($$ update public.discovery_preferences set seeking_genders = '{women}' where member_id = pg_temp.id('c1') $$),
  'Ben,Cal,Dee,Eli', 'they do not date the member''s gender');
select is(pg_temp.names_if($$ update public.discovery_preferences set seeking_genders = '{everyone}' where member_id = pg_temp.id('a1') $$),
  'Ben,Cal,Dee,Fay', 'the member does not date theirs');
select is(pg_temp.names_if($$ update public.discovery_preferences set age_max = 60 where member_id = pg_temp.id('a1') $$),
  'Ben,Cal,Dee,Gus', 'outside the member''s ages');
select is(pg_temp.names_if($$ update public.discovery_preferences set age_max = 31 where member_id = pg_temp.id('c4') $$),
  'Ben,Cal,Dee,Hal', 'the member is outside theirs');
select is(pg_temp.names_if($$ update public.discovery_preferences set max_distance_km = 100 where member_id in (pg_temp.id('a1'), pg_temp.id('c5')) $$),
  'Ben,Cal,Dee,Ian', 'too far away');
select is(pg_temp.names_if($$ update public.discovery_preferences set max_distance_km = 100 where member_id = pg_temp.id('a1') $$),
  'Ben,Cal,Dee', 'and one of the two going further is not enough');
select is(pg_temp.names_if($$ update public.discovery_preferences set max_distance_km = 25 where member_id = pg_temp.id('c6') $$),
  'Ben,Cal,Dee,Jay', 'too far for them');
select is(pg_temp.names_if($$ delete from public.blocks where blocker_id = pg_temp.id('a1') $$),
  'Ben,Cal,Dee,Kim', 'the member blocked them');
select is(pg_temp.names_if($$ delete from public.blocks where blocked_id = pg_temp.id('a1') $$),
  'Ben,Cal,Dee,Lee', 'they blocked the member');
select is(pg_temp.names_if($$ delete from public.member_holds $$), 'Ben,Cal,Dee,Max', 'they are on hold');
select is(pg_temp.names_if($$ update public.swipes set rewound_at = now() $$),
  'Ben,Cal,Dee,Oli', 'the member passed: a rewound pass is back');
select is(pg_temp.names_if($$ delete from public.matches $$), 'Ben,Cal,Dee,Pat', 'they matched before');
select is(pg_temp.names_if($$ update public.photos set moderation_status = 'approved' where member_id = pg_temp.id('d7') $$),
  'Ben,Cal,Dee,Quin', 'none of their photos is approved');
select is(pg_temp.names_if($$ update public.profiles set gender = 'man' where member_id = pg_temp.id('a1') $$),
  'Cal,Eli', 'with another gender, the member fits others');

-- The safe view only ---------------------------------------------------------------------------------
set local role authenticated;
select is(array(select jsonb_object_keys(public.get_discovery_feed() #> '{cards,0}') order by 1),
  array['age', 'answers', 'area_label', 'display_name', 'distance_band', 'interests', 'member_id',
        'new_here', 'photos', 'prompts', 'relationship_intent'],
  'a card is the safe view and whether they are new here');
select ok(public.get_discovery_feed()::text !~* 'zurname|feed\.example|14165557|buddhist|religion|hidden|43\.6|79\.3',
  'no last name, contact detail, coordinates or hidden answer in any of them');
select is(public.get_discovery_feed() #> '{cards,0}',
  public.member_card(pg_temp.id('b1')) || '{"new_here": false}', 'the same card as the preview');
select is(public.get_discovery_feed() #>> '{cards,0,distance_band}', 'under_5_km', 'distance is a band');
select ok(not (public.get_discovery_feed() #> '{cards,2}' ? 'distance_band'),
  'and there is none for a member who gave no location');
select is(jsonb_array_length(public.get_discovery_feed() #> '{cards,0,photos}'), 2, 'only approved photos');
select is(public.get_discovery_feed() #>> '{cards,1,new_here}', 'true', 'new here for the first week');

-- Who may ask ----------------------------------------------------------------------------------------
reset role;
set local role postgres;
select ok((select last_active_at = now() from public.members where id = pg_temp.id('a1')),
  'opening Discover counts as being active');
select pg_temp.as_member('d4');
set local role authenticated;
select throws_ok($$ select public.get_discovery_feed() $$, 'PT403', 'NOT_ALLOWED', 'a paused member gets no feed');
select pg_temp.as_member('d3');
select throws_ok($$ select public.get_discovery_feed() $$, 'PT403', 'NOT_ALLOWED', 'nor does one on hold');
select set_config('request.jwt.claims', '{"role": "authenticated"}', true);
select throws_ok($$ select public.get_discovery_feed() $$, 'PT403', 'NOT_ALLOWED', 'nor a request without a member');

-- Genders the fixtures above do not have.
reset role;
set local role postgres;
select is(
  (select array_agg(g || ':' || s order by g, s)
     from unnest(array['trans_woman', 'two_spirit']) g,
          unnest(array['everyone', 'women', 'men', 'non_binary_people', 'trans_women', 'trans_men']) s
    where private.seeks(array[s], g)),
  array['trans_woman:everyone', 'trans_woman:trans_women', 'trans_woman:women',
        'two_spirit:everyone', 'two_spirit:non_binary_people'],
  'a trans woman is in Women and Trans women; every other gender is in one group');

select * from finish();
rollback;
