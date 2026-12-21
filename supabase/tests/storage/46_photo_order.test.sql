-- Reordering, removing and the two-photo minimum (FT-024 acceptance criteria; PRD B2).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(28);

-- d1 is signing up, d2 is another member, d3 is live.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000004' || x)::uuid, 'authenticated', 'authenticated',
       '141655546' || x, now(), x || '@example.test', now(), now(), now()
from unnest(array['d1', 'd2', 'd3']) x;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select ('00000000-0000-0000-0000-0000000004' || x)::uuid, 'Sam', 'Lee', '1994-06-01'
from unnest(array['d1', 'd2', 'd3']) x;
insert into public.profiles (member_id, display_name, gender, area_label, onboarding_step)
select ('00000000-0000-0000-0000-0000000004' || x)::uuid, 'Sam', 'woman', 'Leslieville', s
from (values ('d1', 9), ('d3', 11)) v(x, s);
insert into public.discovery_preferences (member_id, seeking_genders, age_max)
select ('00000000-0000-0000-0000-0000000004' || x)::uuid, '{everyone}', 99
from unnest(array['d1', 'd3']) x;

create function pg_temp.photo(p_owner text, p_n int, p_position int, p_status public.photo_status, p_faces int)
returns void language sql as $$
  insert into public.photos (id, member_id, storage_path, position, moderation_status, screening_labels)
  select ('00000000-0000-0000-0000-000000' || p_owner || '000' || p_n)::uuid,
         ('00000000-0000-0000-0000-0000000004' || p_owner)::uuid, p_owner || p_n, p_position, p_status,
         jsonb_build_object('labels', '[]'::jsonb, 'faces',
           (select coalesce(jsonb_agg('{"confidence": 99, "width": 0.4, "sharpness": 90, "brightness": 80}'::jsonb), '[]')
              from generate_series(1, p_faces)));
$$;
create function pg_temp.id(p_owner text, p_n int) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-000000' || p_owner || '000' || p_n)::uuid;
$$;
-- '1:3 2:1': position, then the photo's number.
create function pg_temp.order_of(p_owner text) returns text language sql security definer as $$
  select string_agg(position || ':' || right(id::text, 1), ' ' order by position) from public.photos
   where member_id = ('00000000-0000-0000-0000-0000000004' || p_owner)::uuid and moderation_status <> 'removed';
$$;
create function pg_temp.as_member(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000004' || p_id)::uuid, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.id(text, int), pg_temp.order_of(text) to authenticated;

select ok(not has_function_privilege('anon', 'public.reorder_photos(uuid[])', 'EXECUTE'),
  'a signed-out request cannot reorder photos');

-- Photos 1 and 3 show one face, 2 shows none, 4 is still being screened, 5 was rejected.
select pg_temp.photo('d1', 1, 1, 'approved', 1);
select pg_temp.photo('d2', 1, 1, 'approved', 1);

-- The minimum at step 10 --------------------------------------------------------------------------------
select pg_temp.as_member('d1');
set local role authenticated;
select throws_ok($$ select public.save_my_profile_step(10, '{}') $$, 'PT409', 'MIN_PHOTOS',
  'one approved photo is not enough to pass the photos step');
reset role;
set local role postgres;
select pg_temp.photo('d1', 4, 2, 'scanning', 0);
select pg_temp.photo('d1', 5, 3, 'rejected', 1);
select pg_temp.as_member('d1');
set local role authenticated;
select throws_ok($$ select public.save_my_profile_step(10, '{}') $$, 'PT409', 'MIN_PHOTOS',
  'photos in review or rejected do not count');
reset role;
set local role postgres;
select pg_temp.photo('d1', 2, 4, 'approved', 0);
select pg_temp.as_member('d1');
set local role authenticated;
select lives_ok($$ select public.save_my_profile_step(10, '{}') $$,
  'exactly two approved photos are enough, whatever else is waiting');

-- Reordering --------------------------------------------------------------------------------------------
reset role;
set local role postgres;
select pg_temp.photo('d1', 3, 5, 'approved', 1);
select pg_temp.as_member('d1');
set local role authenticated;
select lives_ok($$ select public.reorder_photos(array[pg_temp.id('d1', 3), pg_temp.id('d1', 1),
    pg_temp.id('d1', 4), pg_temp.id('d1', 5), pg_temp.id('d1', 2)]) $$,
  'all photos can change places in one go');
select is(pg_temp.order_of('d1'), '1:3 2:1 3:4 4:5 5:2', 'the new order is kept, first photo first');
select throws_ok($$ select public.reorder_photos(array[pg_temp.id('d1', 2), pg_temp.id('d1', 3),
    pg_temp.id('d1', 1), pg_temp.id('d1', 4), pg_temp.id('d1', 5)]) $$,
  'PT422', 'CARD_PHOTO_FACE', 'a photo without a clear face cannot become the card photo');
select throws_ok($$ select public.reorder_photos(array[pg_temp.id('d1', 5), pg_temp.id('d1', 3),
    pg_temp.id('d1', 1), pg_temp.id('d1', 4), pg_temp.id('d1', 2)]) $$,
  'PT422', 'CARD_PHOTO_FACE', 'nor can a rejected photo');
select throws_ok($$ select public.reorder_photos(array[pg_temp.id('d1', 3), pg_temp.id('d1', 1)]) $$,
  'PT409', 'POSITION_TAKEN', 'a list that misses photos is refused');
select throws_ok($$ select public.reorder_photos(array[pg_temp.id('d1', 3), pg_temp.id('d1', 1),
    pg_temp.id('d1', 4), pg_temp.id('d1', 5), pg_temp.id('d1', 5)]) $$,
  'PT409', 'POSITION_TAKEN', 'so is a photo listed twice');
select throws_ok($$ select public.reorder_photos(array[pg_temp.id('d2', 1)]) $$,
  'PT409', 'POSITION_TAKEN', 'another member''s photo cannot be moved');
select throws_ok($$ select public.reorder_photos(null) $$,
  'PT409', 'POSITION_TAKEN', 'no list at all is refused');
select is(pg_temp.order_of('d1'), '1:3 2:1 3:4 4:5 5:2', 'a refused order changes nothing');
select is(pg_temp.order_of('d2'), '1:1', 'and nobody else''s photos move');

-- Removing ----------------------------------------------------------------------------------------------
select lives_ok($$ select public.remove_photo(pg_temp.id('d1', 5)) $$, 'a rejected photo can be removed');
select is(pg_temp.order_of('d1'), '1:3 2:1 3:4 4:2', 'the photos after it move up');
select lives_ok($$ select public.remove_photo(pg_temp.id('d1', 3)) $$, 'the card photo can be removed');
select is(pg_temp.order_of('d1'), '1:1 2:4 3:2', 'the next photo with a clear face becomes the card');
select lives_ok($$ select public.remove_photo(pg_temp.id('d1', 1)) $$, 'and that one can go too');
select is(pg_temp.order_of('d1'), '2:4 3:2',
  'with no clear face left the card place stays empty for a new photo');

-- A photo can still be added there, and position by position up to six.
select lives_ok($$ select * from public.create_photo_slot(1::smallint) $$, 'the empty card place can be filled');
select throws_ok($$ select * from public.create_photo_slot(3::smallint) $$, 'PT409', 'POSITION_TAKEN',
  'one photo per position still holds');

-- Going live and staying live -----------------------------------------------------------------------------
reset role;
set local role postgres;
select throws_ok($$ update public.members set status = 'active' where id = '00000000-0000-0000-0000-0000000004d3' $$,
  'PT409', 'MIN_PHOTOS', 'a member without photos cannot go live');
select pg_temp.photo('d3', 2, 2, 'approved', 0);
select pg_temp.photo('d3', 3, 3, 'approved', 0);
select throws_ok($$ update public.members set status = 'active' where id = '00000000-0000-0000-0000-0000000004d3' $$,
  'PT422', 'CARD_PHOTO_FACE', 'nor without a card photo');
select pg_temp.photo('d3', 1, 1, 'approved', 1);
update public.photos set moderation_status = 'removed' where id = pg_temp.id('d3', 3);
select lives_ok($$ update public.members set status = 'active' where id = '00000000-0000-0000-0000-0000000004d3' $$,
  'exactly two approved photos are enough to go live');
update public.photos set moderation_status = 'approved' where id = pg_temp.id('d3', 3);
select pg_temp.as_member('d3');
set local role authenticated;
select throws_ok($$ select public.remove_photo(pg_temp.id('d3', 1)) $$, 'PT422', 'CARD_PHOTO_FACE',
  'a live member cannot be left without a card photo');
select is(pg_temp.order_of('d3'), '1:1 2:2 3:3', 'the refused removal changed nothing');
select lives_ok($$ select public.remove_photo(pg_temp.id('d3', 2)) $$, 'any other photo above two can go');

select * from finish();
rollback;
