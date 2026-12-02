-- Photo screening (FT-023 acceptance criteria; PRD B7). The rules, the queue, the decisions and
-- review by a person. The screen-photo function itself (download, metadata removal, Rekognition,
-- the cleaned copy) is tested in supabase/tests/api/screen-photo.test.ts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(52);

-- Fixtures: members m1 and m2, moderator s1. m1's photos p1 to p6 (positions 1 to 6).
insert into auth.users (id, aud, role, email, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000045' || x)::uuid, 'authenticated', 'authenticated',
       x || '@example.test', now(), now()
from unnest(array['a1', 'a2', 'f1']) x;
insert into public.members (id, status) values
  ('00000000-0000-0000-0000-0000000045a1', 'active'),
  ('00000000-0000-0000-0000-0000000045a2', 'active');
insert into public.staff (auth_user_id, role, active, mfa_enrolled_at) values
  ('00000000-0000-0000-0000-0000000045f1', 'moderator', true, now());
insert into public.photos (id, member_id, storage_path, position)
select ('00000000-0000-0000-0000-00000000450' || n)::uuid, '00000000-0000-0000-0000-0000000045a1',
       '00000000-0000-0000-0000-0000000045a1/p' || n || '.jpg', n
from generate_series(1, 6) n;
-- p2 has not been uploaded yet; the others have.
insert into storage.objects (bucket_id, name)
select 'photos-intake', '00000000-0000-0000-0000-0000000045a1/p' || n || '.jpg'
from unnest(array[1, 3, 4, 5, 6]) n;

create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000045' || p)::uuid;
$$;
create function pg_temp.status(p text) returns text language sql as $$
  select moderation_status::text || coalesce(':' || rejection_reason, '')
  from public.photos where id = pg_temp.id(p);
$$;
create function pg_temp.problem(p_position int, p_labels text, p_faces text) returns text
language sql as $$
  select private.photo_screening_problem(p_position::smallint, p_labels::jsonb, p_faces::jsonb,
                                         private.photo_screening_settings());
$$;
-- Signs in as p (a member, or staff with a fresh second factor).
create function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object(
    'sub', pg_temp.id(p), 'role', 'authenticated', 'aal', 'aal2',
    'amr', json_build_array(json_build_object('method', 'totp',
                                              'timestamp', extract(epoch from now())::bigint - 60))
  )::text, true);
  execute 'set local role authenticated';
end;
$$;
grant execute on function pg_temp.id(text), pg_temp.as_user(text) to authenticated;

-- 1. The rules -------------------------------------------------------------------------------------
\set face '{"confidence": 99.5, "width": 0.4, "sharpness": 80, "brightness": 70}'
select is(pg_temp.problem(1, '[]', '[' || :'face' || ']'), null,
  'a card photo with one clear face and nothing explicit passes');
select is(pg_temp.problem(2, '[{"name": "Explicit", "parent": "", "confidence": 88}]', '[]'),
  'explicit_content', 'explicit content is rejected in any position');
select is(pg_temp.problem(2,
  '[{"name": "Exposed Detail", "parent": "Explicit Nudity", "confidence": 91},
    {"name": "Explicit Nudity", "parent": "Explicit", "confidence": 12}]', '[]'),
  'explicit_content', 'a detailed label counts when any of its parents is blocked');
select is(pg_temp.problem(2, '[{"name": "Violence", "parent": "", "confidence": 49.9}]', '[]'),
  null, 'labels below the confidence setting are ignored');
select is(pg_temp.problem(2, '[{"name": "Swimwear or Underwear", "parent": "", "confidence": 99}]', '[]'),
  null, 'a category that is not blocked passes');
select is(pg_temp.problem(2, '[{"name": "HATE SYMBOLS", "parent": "", "confidence": 70}]', '[]'),
  'explicit_content', 'label names match whatever their case');
select is(pg_temp.problem(2, '[]', '[]'), null, 'only the card photo needs a face');
select is(pg_temp.problem(1, '[]', '[]'), 'no_clear_face', 'a card photo with no face is rejected');
select is(pg_temp.problem(1, '[]',
  '[{"confidence": 99, "width": 0.4, "sharpness": 5, "brightness": 70}]'),
  'no_clear_face', 'so is a blurry face');
select is(pg_temp.problem(1, '[]',
  '[{"confidence": 99, "width": 0.4, "sharpness": 80, "brightness": 5}]'),
  'no_clear_face', 'or a face in the dark');
select is(pg_temp.problem(1, '[]',
  '[{"confidence": 99, "width": 0.07, "sharpness": 80, "brightness": 70}]'),
  'no_clear_face', 'or a face too small to see');
select is(pg_temp.problem(1, '[]', '[' || :'face' || ',' || :'face' || ']'),
  'more_than_one_face', 'a card photo with two people is rejected');
select is(pg_temp.problem(1, '[]', '[' || :'face' ||
  ', {"confidence": 99, "width": 0.03, "sharpness": 40, "brightness": 50}'
  ', {"confidence": 70, "width": 0.3, "sharpness": 40, "brightness": 50}]'),
  null, 'faces far in the background or unsure detections do not count');
select is(pg_temp.problem(1, '[{"name": "Explicit", "parent": "", "confidence": 88}]', '[]'),
  'explicit_content', 'explicit content is the reason given before the face');

-- 2. Who can call what ----------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'public.claim_photos_for_screening(int)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.record_photo_screening(uuid, jsonb, jsonb, boolean)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.fail_photo_screening(uuid, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.claim_photos_for_screening(int)', 'EXECUTE'),
  'members cannot claim, decide or fail a screening');
select ok(
  has_function_privilege('service_role', 'public.claim_photos_for_screening(int)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.record_photo_screening(uuid, jsonb, jsonb, boolean)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.fail_photo_screening(uuid, text)', 'EXECUTE'),
  'the screening function can, with the server key');
select ok(
  not has_table_privilege('authenticated', 'private.photo_screening_decisions', 'SELECT')
    and not has_table_privilege('service_role', 'private.photo_reviews', 'SELECT,INSERT,UPDATE')
    and not has_column_privilege('authenticated', 'public.photos', 'screening_labels', 'SELECT'),
  'nobody reads the decisions, the review queue or the screening scores directly');

-- 3. The queue ---------------------------------------------------------------------------------------
create temp table claimed as select * from public.claim_photos_for_screening(10);
select is((select array_agg("position" order by "position") from claimed), array[1, 3, 4, 5, 6]::smallint[],
  'uploaded photos are handed out once their file has landed');
select is(pg_temp.status('01'), 'scanning', 'a photo being screened is marked scanning');
select is(pg_temp.status('02'), 'uploaded', 'a photo whose file has not landed waits');
select is((select min_label_confidence from claimed limit 1), 50::numeric,
  'the confidence setting is handed to the function');
select is((select count(*)::int from public.claim_photos_for_screening(10)), 0,
  'a claimed photo is not handed out again until its gap has passed');
select ok(not private.photo_visible_to(pg_temp.id('01'), pg_temp.id('a1')),
  'a photo being screened is hidden, even from its owner');

select is(
  (select decision::text from public.record_photo_screening(pg_temp.id('01'), '[]', ('[' || :'face' || ']')::jsonb)),
  'approved', 'a clean card photo is approved');
select ok(private.photo_visible_to(pg_temp.id('01'), pg_temp.id('a1')), 'and becomes visible');
select is(
  (select row(screening_provider, screening_labels -> 'faces' -> 0 ->> 'width')::text
     from public.photos where id = pg_temp.id('01')),
  '(aws_rekognition,0.4)', 'what Rekognition found is kept with the photo');
select is(
  (select count(*)::int from private.photo_screening_decisions
    where photo_id = pg_temp.id('01') and decided_by is null and decision = 'approved'
      and settings ->> 'min_face_confidence' = '95'),
  1, 'the decision is recorded with the settings it used');
select is((select count(*)::int from private.photo_screening_jobs where photo_id = pg_temp.id('01')), 0,
  'and the photo leaves the queue');

select is(
  (select reason from public.record_photo_screening(pg_temp.id('03'),
     '[{"name": "Explicit", "parent": "", "confidence": 97}]', '[]')),
  'explicit_content', 'an explicit photo is rejected');
select ok(not private.photo_visible_to(pg_temp.id('03'), pg_temp.id('a1')), 'and stays hidden');
select is((select reason from public.record_photo_screening(pg_temp.id('04'), '[]', '[]', true)),
  'unreadable', 'a file that is not a usable photo is rejected');

update public.photos set moderation_status = 'removed' where id = pg_temp.id('05');
select is((select count(*)::int from public.record_photo_screening(pg_temp.id('05'), '[]', '[]')), 0,
  'a photo removed while it was screened is left removed');
select is(pg_temp.status('05'), 'removed', 'as removed');

select throws_ok($$ select public.fail_photo_screening(pg_temp.id('06'), 'AWS said: Boom!') $$,
  'PT422', 'INVALID_REQUEST', 'a failure is a short code, never the provider''s text');
select public.fail_photo_screening(pg_temp.id('06'), 'rekognition_unavailable');
select is(
  (select row(attempts, last_error)::text from private.photo_screening_jobs where photo_id = pg_temp.id('06')),
  '(1,rekognition_unavailable)', 'a failed try is noted, and the photo stays queued');
select is(pg_temp.status('06'), 'scanning', 'and hidden');

update private.photo_screening_jobs set attempts = 8, next_attempt_at = now() - interval '1 second'
 where photo_id = pg_temp.id('06');
select is((select count(*)::int from public.claim_photos_for_screening(10)), 0,
  'after the last try the photo is not handed out again');
select is((select reason from private.photo_reviews where photo_id = pg_temp.id('06')),
  'screening_unavailable', 'it waits for a person instead');
select is((select next_attempt_at from private.photo_screening_jobs where photo_id = pg_temp.id('06')),
  'infinity'::timestamptz, 'and is parked until they decide');
select lives_ok($$ select private.dispatch_photo_screening() $$,
  'without its Vault settings the job calls nothing and fails nothing');
select is((select schedule from cron.job where jobname = 'dispatch-photo-screening'), '10 seconds',
  'the job checks for waiting photos every 10 seconds');

-- 4. Review by a person -------------------------------------------------------------------------------
select pg_temp.as_user('a2');
select throws_ok($$ select public.request_photo_review(pg_temp.id('03')) $$,
  'PT404', 'NOT_AVAILABLE', 'a member cannot ask about someone else''s photo');
set local role postgres;
select pg_temp.as_user('a1');
select throws_ok($$ select public.request_photo_review(pg_temp.id('01')) $$,
  'PT404', 'NOT_AVAILABLE', 'nor about a photo that was approved');
select lives_ok($$ select public.request_photo_review(pg_temp.id('03')); select public.request_photo_review(pg_temp.id('03')) $$,
  'a member can ask for their rejected photo to be looked at again; asking twice is harmless');
select throws_ok($$ select public.decide_photo_review(pg_temp.id('03'), 'approve') $$,
  'PT403', 'NOT_ALLOWED', 'a member cannot decide a review');
set local role postgres;

select pg_temp.as_user('f1');
select lives_ok($$ select public.decide_photo_review(pg_temp.id('03'), 'approve') $$,
  'a moderator can approve a rejected photo');
set local role postgres;
select is(pg_temp.status('03'), 'approved', 'which then becomes visible');
select is(
  (select count(*)::int from public.audit_log
    where action = 'photo.review' and subject_id = pg_temp.id('03')
      and actor_staff_id = pg_temp.id('f1') and metadata ->> 'decision' = 'approve'),
  1, 'the review is in the audit log');
select is(
  (select count(*)::int from private.photo_screening_decisions
    where photo_id = pg_temp.id('03') and decided_by = pg_temp.id('f1') and decision = 'approved'),
  1, 'and in the photo''s decisions');

select pg_temp.as_user('f1');
select lives_ok($$ select public.decide_photo_review(pg_temp.id('06'), 'retry') $$,
  'a moderator can send a photo screening gave up on back for screening');
set local role postgres;
select is(
  (select row(attempts, next_attempt_at <= now())::text from private.photo_screening_jobs
    where photo_id = pg_temp.id('06')),
  '(0,t)', 'it is screened again from the start');

select throws_ok(
  $$ update private.photo_screening_decisions set decision = 'approved' where photo_id = pg_temp.id('04') $$,
  '42501', null, 'a recorded decision can never be changed');

select * from finish();
rollback;
