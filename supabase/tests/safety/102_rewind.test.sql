-- Rewind (FT-033 acceptance criteria; PRD C3, F4; Security & Access 5.1, D04). Two taps at the same
-- moment are tested with two connections in supabase/tests/api/record-swipe.test.ts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(29);

-- a1 is Free and a2 is Spark. They swipe on b1 to b5. a3 is on hold.
create function pg_temp.id(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0000-0000000033' || p)::uuid;
$$;
create function pg_temp.req(n int) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0033-' || lpad(n::text, 12, '0'))::uuid;
$$;
create temp table people (id text) on commit drop;
insert into people values ('a1'), ('a2'), ('a3'), ('b1'), ('b2'), ('b3'), ('b4'), ('b5');
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at)
select pg_temp.id(id), 'authenticated', 'authenticated', '1416555' || (7600 + row_number() over ()),
       now(), id || '@rewind.example.test', now(), now(), now() from people;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select pg_temp.id(id), id, 'Zurname', current_date - interval '30 years 40 days' from people;
insert into public.profiles (member_id, display_name, area_label, gender, relationship_intent, onboarding_step)
select pg_temp.id(id), id, 'Leslieville', 'woman', 'Serious-ish', 11 from people;
insert into public.member_locations (member_id, approx_point, source)
select pg_temp.id(id), extensions.st_geogfromtext('POINT(-79.38 43.65)'), 'device' from people;
insert into public.discovery_preferences (member_id, seeking_genders, age_min, age_max, max_distance_km)
select pg_temp.id(id), '{everyone}', 18, 99, 25 from people;
insert into public.photos (member_id, storage_path, position, moderation_status)
select pg_temp.id(id), id || '/1.jpg', 1, 'approved' from people;
-- Live (the go-live rules have their own tests).
alter table public.members disable trigger user;
update public.members m set status = 'active', went_live_at = now() - interval '30 days'
  from people p where m.id = pg_temp.id(p.id);
alter table public.members enable trigger user;
insert into public.entitlements (member_id, tier, status) values (pg_temp.id('a2'), 'spark', 'active');
insert into public.reports (id, reporter_id, reported_member_id, reason, sla_due_at)
values (pg_temp.id('ff'), pg_temp.id('b1'), pg_temp.id('a3'), 'harassment', now() + interval '1 day');
insert into public.member_holds (member_id, report_id, reason)
values (pg_temp.id('a3'), pg_temp.id('ff'), 'threat');

create function pg_temp.as_member(p text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(p), 'role', 'authenticated')::text, true);
$$;
-- Swipes in one transaction share its time, so each is moved a minute after the one before.
create temp sequence tick;
create function pg_temp.swipe(p_target text, p_action text) returns void language plpgsql as $$
declare
  v_id uuid := (public.record_swipe(pg_temp.id(p_target), p_action, gen_random_uuid()) ->> 'swipe_id')::uuid;
begin
  update public.swipes set created_at = now() - interval '1 hour' + nextval('tick') * interval '1 minute'
   where id = v_id;
end;
$$;
create function pg_temp.rewind(p_req int) returns text language sql as $$
  select public.rewind_last_pass(pg_temp.req(p_req)) #>> '{card,display_name}';
$$;
create function pg_temp.used(p text, k public.usage_kind) returns int language sql as $$
  select coalesce(sum(used), 0)::int from public.usage_counters where member_id = pg_temp.id(p) and kind = k;
$$;
create function pg_temp.names() returns text language sql as $$
  select coalesce(string_agg(c ->> 'display_name', ',' order by c ->> 'display_name'), '')
    from jsonb_array_elements(public.get_discovery_feed() -> 'cards') c where c ->> 'display_name' like 'b%';
$$;

-- Who can call it ------------------------------------------------------------------------------
select ok(
  has_function_privilege('authenticated', 'public.rewind_last_pass(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.rewind_last_pass(uuid)', 'EXECUTE'),
  'members call it; signed-out requests cannot');
select ok(not has_table_privilege('authenticated', 'public.swipes', 'UPDATE'),
  'a pass is undone only through the function');
select set_config('request.jwt.claims', '', true);
select throws_ok($$ select pg_temp.rewind(1) $$, 'PT401', 'NOT_ALLOWED', 'a signed-out request is refused');
select pg_temp.as_member('a3');
select throws_ok($$ select pg_temp.rewind(1) $$, 'PT403', 'NOT_ALLOWED', 'so is a member on hold');

-- Free: one a day --------------------------------------------------------------------------------
select pg_temp.as_member('a1');
select throws_ok($$ select public.rewind_last_pass(null) $$, 'PT422', 'REQUEST_ID_REQUIRED',
  'every rewind carries a request ID');
select throws_ok($$ select pg_temp.rewind(1) $$, 'PT409', 'NOTHING_TO_REWIND', 'with no pass there is nothing to undo');
select is(pg_temp.used('a1', 'rewind'), 0, 'and nothing is charged');

select pg_temp.swipe('b5', 'like');
select throws_ok($$ select pg_temp.rewind(1) $$, 'PT409', 'NOTHING_TO_REWIND', 'a like cannot be rewound');

select pg_temp.swipe('b1', 'pass'), pg_temp.swipe('b2', 'pass'), pg_temp.swipe('b3', 'superlike');
select is(pg_temp.names(), 'b4', 'everyone decided on has left the feed');
select is(
  public.rewind_last_pass(pg_temp.req(1)) - 'allowance' #- '{card,photos}' #- '{card,answers}',
  jsonb_build_object('card', public.member_card(pg_temp.id('b2')) - 'photos' - 'answers' || '{"new_here": false}'),
  'the last pass comes back, as the safe card the feed sends');
select is(pg_temp.names(), 'b2,b4', 'and is in the feed again; the likes are not');
select is(
  (select string_agg(action::text, ',' order by created_at) from public.swipes
    where swiper_id = pg_temp.id('a1') and rewound_at is null),
  'like,pass,superlike', 'the likes stand, and so does the earlier pass');
select is((select count(*)::int from public.swipes
            where swiper_id = pg_temp.id('a1') and target_id = pg_temp.id('b2') and rewound_at is not null),
  1, 'the undone pass is kept');

select is(pg_temp.rewind(1), 'b2', 'the same request again gives the same card');
select is(pg_temp.used('a1', 'rewind'), 1, 'and uses one rewind');
select is(public.my_usage() #>> '{rewind,left}', '0', 'none is left today');

select throws_ok($$ select pg_temp.rewind(2) $$, 'PT429', 'REWIND_LIMIT', 'the second Free rewind of the day is refused');
select is(
  (select count(*)::int from public.swipes
    where swiper_id = pg_temp.id('a1') and action = 'pass' and rewound_at is null),
  1, 'and the pass stays');

-- Only the server's day counts: yesterday's rewind (Toronto time) leaves today's.
update public.usage_counters set period_start = period_start - interval '1 day'
 where member_id = pg_temp.id('a1') and kind = 'rewind';
select is(pg_temp.rewind(2), 'b1', 'after midnight in Toronto there is one again');

select pg_temp.swipe('b2', 'like');
select is(
  (select action::text from public.swipes
    where swiper_id = pg_temp.id('a1') and target_id = pg_temp.id('b2') and rewound_at is null),
  'like', 'someone brought back can be liked');

-- Spark: unlimited, back one pass at a time ----------------------------------------------------------
select pg_temp.as_member('a2');
select pg_temp.swipe('b1', 'pass'), pg_temp.swipe('b2', 'pass'), pg_temp.swipe('b3', 'pass'), pg_temp.swipe('b4', 'pass');
select is(pg_temp.rewind(11) || ' ' || pg_temp.rewind(12), 'b4 b3', 'each rewind goes back one more pass');
select is(public.my_usage() -> 'rewind' -> 'unlimited', 'true', 'as often as they like');
select is(pg_temp.rewind(11), 'b4', 'an earlier request still gives its own card');

-- The latest pass or none: an earlier one is never undone in its place.
insert into public.blocks (blocker_id, blocked_id) values (pg_temp.id('b2'), pg_temp.id('a2'));
select throws_ok($$ select pg_temp.rewind(13) $$, 'PT409', 'NOTHING_TO_REWIND',
  'a person who has blocked them does not come back, nor does the one before');
select is(pg_temp.used('a2', 'rewind'), 2, 'and nothing is charged');
delete from public.blocks where blocker_id = pg_temp.id('b2');
select is(pg_temp.rewind(13) || ' ' || pg_temp.rewind(14), 'b2 b1', 'once they can be seen again, it goes on');
select throws_ok($$ select pg_temp.rewind(15) $$, 'PT409', 'NOTHING_TO_REWIND', 'then there is nothing left to undo');
insert into public.blocks (blocker_id, blocked_id) values (pg_temp.id('b1'), pg_temp.id('a2'));
select is(public.rewind_last_pass(pg_temp.req(14)) -> 'card', 'null'::jsonb,
  'and a repeat does not show someone who has blocked them since');

select is((select count(*)::int from public.swipes where swiper_id = pg_temp.id('a1') and rewound_at is not null),
  2, 'nobody else''s passes were touched');

select * from finish();
rollback;
