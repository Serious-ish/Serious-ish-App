-- Retention and deletion worker (FT-067 acceptance criteria; TRD-07; Security & Access 8.1,
-- X03 to X05).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(53);

-- Fixtures -------------------------------------------------------------------------------------
-- a1 admin. b1 deletes their account; b2 is b1's match and stays; b3 deletes while reported in an
-- open case; b4 owns old photos and chats; b5 deletes but its purge is made to fail.
create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000095' || p)::uuid;
$$;
create function pg_temp.as_user(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', pg_temp.id(p_id), 'role', 'authenticated', 'aal', 'aal2',
    'amr', json_build_array(
      json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 3600),
      json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60)))::text, true);
$$;
-- Backdates a row without its updated_at trigger putting the time back.
create function pg_temp.backdate(p_sql text) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  execute p_sql;
  set local session_replication_role = origin;
end;
$$;

insert into auth.users (id, aud, role, email, phone, email_confirmed_at, phone_confirmed_at,
                        encrypted_password, raw_user_meta_data, created_at, updated_at)
select pg_temp.id(x), 'authenticated', 'authenticated', 'retention-' || x || '@example.test',
       case when x like 'b%' then '1999509' || translate(x, 'ab', '12') end, now(),
       case when x like 'b%' then now() end, 'not-a-real-hash', '{"full_name": "Sam Tester"}',
       now(), now()
from unnest(array['a1', 'b1', 'b2', 'b3', 'b4', 'b5']) x;
insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
values (gen_random_uuid(), pg_temp.id('b1'), pg_temp.id('b1')::text, 'email',
        jsonb_build_object('sub', pg_temp.id('b1'), 'email', 'retention-b1@example.test'), now(), now());
insert into auth.sessions (id, user_id, created_at, updated_at)
values (gen_random_uuid(), pg_temp.id('b1'), now(), now());
insert into public.staff (auth_user_id, role, active, mfa_enrolled_at)
values (pg_temp.id('a1'), 'admin', true, now());
-- Confirming a phone makes each member row (status 'pending' is enough here).
insert into public.members (id)
select pg_temp.id(x) from unnest(array['b1', 'b2', 'b3', 'b4', 'b5']) x
on conflict (id) do nothing;
insert into public.member_identity (member_id, first_name, last_name, date_of_birth)
select pg_temp.id(x), 'Sam', 'Tester', date '1995-05-05' from unnest(array['b1', 'b2', 'b3', 'b5']) x;
insert into public.profiles (member_id, display_name, area_label, gender, onboarding_step)
select pg_temp.id(x), 'Sam', 'Toronto', 'woman', 9 from unnest(array['b1', 'b2', 'b3', 'b5']) x;
insert into public.photos (member_id, storage_path, position, moderation_status)
values
  (pg_temp.id('b1'), pg_temp.id('b1') || '/one.jpg', 1, 'approved'),
  (pg_temp.id('b1'), pg_temp.id('b1') || '/two.jpg', 2, 'approved'),
  (pg_temp.id('b4'), pg_temp.id('b4') || '/old-rejected.jpg', 1, 'rejected'),
  (pg_temp.id('b4'), pg_temp.id('b4') || '/in-review.jpg', 2, 'rejected'),
  (pg_temp.id('b4'), pg_temp.id('b4') || '/new-rejected.jpg', 3, 'rejected');
insert into private.photo_reviews (photo_id, reason)
select p.id, 'member_request' from public.photos p where p.storage_path like '%/in-review.jpg';
insert into public.push_tokens (member_id, token, platform) values (pg_temp.id('b1'), 'token-b1', 'ios');
insert into public.matches (id, member_low_id, member_high_id, window_hours, expires_at, status)
values
  (pg_temp.id('d1'), pg_temp.id('b1'), pg_temp.id('b2'), 48, now() + interval '1 day', 'active'),
  (pg_temp.id('d2'), pg_temp.id('b2'), pg_temp.id('b4'), 48, now(), 'unmatched'),
  (pg_temp.id('d3'), pg_temp.id('b2'), pg_temp.id('b4'), 48, now(), 'unmatched'),
  (pg_temp.id('d4'), pg_temp.id('b2'), pg_temp.id('b4'), 48, now(), 'unmatched'),
  (pg_temp.id('d5'), pg_temp.id('b2'), pg_temp.id('b4'), 48, now(), 'unmatched'),
  (pg_temp.id('d6'), pg_temp.id('b2'), pg_temp.id('b3'), 48, now() + interval '1 day', 'active'),
  (pg_temp.id('d7'), pg_temp.id('b1'), pg_temp.id('b2'), 48, now(), 'unmatched');
-- Old chats in matches that have since ended: written straight in, since a message can no longer
-- be added to an ended match (FT-036).
set local session_replication_role = replica;
insert into public.messages (id, match_id, sender_id, body, client_request_id)
values
  (pg_temp.id('e1'), pg_temp.id('d1'), pg_temp.id('b1'), 'hello from b1', gen_random_uuid()),
  (pg_temp.id('e2'), pg_temp.id('d2'), pg_temp.id('b4'), 'old chat', gen_random_uuid()),
  (pg_temp.id('e3'), pg_temp.id('d3'), pg_temp.id('b4'), 'reported chat', gen_random_uuid()),
  (pg_temp.id('e4'), pg_temp.id('d4'), pg_temp.id('b4'), 'recent chat', gen_random_uuid()),
  (pg_temp.id('e5'), pg_temp.id('d5'), pg_temp.id('b4'), 'reported, case closed', gen_random_uuid()),
  (pg_temp.id('e6'), pg_temp.id('d5'), pg_temp.id('b2'), 'reply in that chat', gen_random_uuid()),
  (pg_temp.id('e8'), pg_temp.id('d6'), pg_temp.id('b3'), 'b3 reported line', gen_random_uuid()),
  (pg_temp.id('e9'), pg_temp.id('d7'), pg_temp.id('b2'), 'b1 reported this', gen_random_uuid());
set local session_replication_role = origin;
insert into public.reports (id, reporter_id, reported_member_id, reported_message_id, reason, status, sla_due_at)
values
  -- c1 names only b3's message; c3 is closed and names only a message; c5 is b1's open report.
  (pg_temp.id('c1'), pg_temp.id('b2'), null, pg_temp.id('e8'), 'harassment', 'in_review', now() + interval '1 day'),
  (pg_temp.id('c2'), pg_temp.id('b3'), pg_temp.id('b4'), pg_temp.id('e3'), 'harassment', 'new', now() + interval '1 day'),
  (pg_temp.id('c3'), pg_temp.id('b2'), null, pg_temp.id('e5'), 'spam', 'resolved', now() + interval '1 day'),
  (pg_temp.id('c5'), pg_temp.id('b1'), null, pg_temp.id('e9'), 'harassment', 'new', now() + interval '1 day');
insert into public.data_exports (id, member_id, status, storage_path, ready_at, expires_at)
values
  (pg_temp.id('f1'), pg_temp.id('b2'), 'ready', pg_temp.id('b2') || '/export.zip', now() - interval '8 days', now() - interval '1 hour'),
  (pg_temp.id('f2'), pg_temp.id('b4'), 'ready', pg_temp.id('b4') || '/export.zip', now(), now() + interval '7 days');

select pg_temp.backdate($$
  -- Rejected 31 days ago but moved yesterday: the move does not restart the 30 days.
  update public.photos set moderation_changed_at = now() - interval '31 days', updated_at = now() - interval '1 day'
   where storage_path like '%/old-rejected.jpg' or storage_path like '%/in-review.jpg';
  update public.photos set moderation_changed_at = now() - interval '10 days' where storage_path like '%/new-rejected.jpg';
  update public.matches set updated_at = now() - interval '31 days'
   where id in (pg_temp.id('d2'), pg_temp.id('d3'), pg_temp.id('d5'));
  update public.matches set updated_at = now() - interval '5 days' where id = pg_temp.id('d4');
$$);

-- Nobody reaches it directly ------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'private.begin_account_deletion(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.begin_account_deletion(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.purge_account(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.run_retention_purge()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'private.run_retention_purge()', 'EXECUTE'),
  'no API role can start a deletion, erase an account or run the purge');
select ok(
  has_function_privilege('service_role', 'public.claim_retention_files(int)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.complete_retention_file(uuid, text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.claim_retention_files(int)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.complete_retention_file(uuid, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.claim_retention_files(int)', 'EXECUTE'),
  'only the server key works the file queue');
select ok(
  has_function_privilege('authenticated', 'public.retry_retention_failure(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.retry_retention_failure(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.retention_failures()', 'EXECUTE'),
  'staff tasks run under the caller''s own session; signed-out callers cannot reach them');
select ok(
  not has_table_privilege('authenticated', 'private.retention_file_deletions', 'SELECT')
    and not has_table_privilege('service_role', 'private.retention_file_deletions', 'SELECT')
    and not has_table_privilege('authenticated', 'private.retention_failures', 'SELECT')
    and not has_table_privilege('authenticated', 'private.retention_purge_runs', 'SELECT'),
  'the queue, the staff tasks and the run records are not readable through the API');

-- The approved values -------------------------------------------------------------------------------
select is(
  (select value_json from public.app_config where key = 'retention_days'),
  '{"account_erase": 30, "rejected_photos": 30, "unmatched_chat": 30, "export_link": 7}'::jsonb,
  'the starting values from Security & Access 8.1 are recorded');
select is(
  (select array[private.retention_days('account_erase'), private.retention_days('rejected_photos'),
                private.retention_days('unmatched_chat'), private.retention_days('export_link')]),
  array[30, 30, 30, 7], 'each value is read back as approved');
select ok(
  exists (select 1 from storage.buckets b where b.id = 'data-exports' and not b.public),
  'export files have a private bucket');

-- Hidden at once -----------------------------------------------------------------------------------
select ok(private.begin_account_deletion(pg_temp.id('b1')) is not null, 'a deletion starts with a request');
select is(
  (select status::text from public.members where id = pg_temp.id('b1')),
  'deleted', 'the account is hidden at once');
select is(
  (select extract(day from purge_after - requested_at)::int from public.deletion_requests
    where member_id = pg_temp.id('b1')),
  30, 'it is due to be erased 30 days later');
select ok(
  not exists (select 1 from auth.sessions where user_id = pg_temp.id('b1'))
    and not exists (select 1 from public.push_tokens where member_id = pg_temp.id('b1')),
  'its sessions and push tokens are gone at once');
select is(
  (select status::text from public.matches where id = pg_temp.id('d1')),
  'unmatched', 'a live match ends at once');
select is(
  private.begin_account_deletion(pg_temp.id('b1')),
  (select id from public.deletion_requests where member_id = pg_temp.id('b1')),
  'asking twice returns the same request');
select is(
  private.purge_account((select id from public.deletion_requests where member_id = pg_temp.id('b1'))),
  'requested', 'nothing is erased before the request is due');
select ok(exists (select 1 from public.profiles where member_id = pg_temp.id('b1')),
  'the profile is still there while the request waits');
select throws_ok($$ select private.begin_account_deletion(pg_temp.id('ff')) $$,
  'PT404', 'NOT_AVAILABLE', 'an unknown account is refused');

-- Erased when due ----------------------------------------------------------------------------------
select private.begin_account_deletion(pg_temp.id(x)) from unnest(array['b3', 'b5']) x;
update public.deletion_requests set purge_after = now() + interval '3 days' where member_id = pg_temp.id('b1');
select is(
  private.purge_account((select id from public.deletion_requests where member_id = pg_temp.id('b1'))),
  'requested', 'three days before the deadline it is not started yet');
-- The purge starts two days early, so the account is erased within the 30 days.
update public.deletion_requests set purge_after = now() + interval '1 day'
 where member_id in (pg_temp.id('b1'), pg_temp.id('b3'));

create function pg_temp.fail_b5() returns trigger language plpgsql as $$
begin
  if old.member_id = pg_temp.id('b5') then
    raise exception 'test failure';
  end if;
  return old;
end;
$$;
create trigger fail_b5 before delete on public.profiles for each row execute function pg_temp.fail_b5();
update public.deletion_requests set purge_after = now() - interval '1 minute' where member_id = pg_temp.id('b5');

select ok((private.run_retention_purge() ->> 'accounts_erased')::int >= 1, 'the daily purge erases due accounts');

select ok(
  not exists (select 1 from public.profiles where member_id = pg_temp.id('b1'))
    and not exists (select 1 from public.member_identity where member_id = pg_temp.id('b1'))
    and not exists (select 1 from public.photos where member_id = pg_temp.id('b1')),
  'profile, identity and photo rows are erased');
select ok(
  not exists (select 1 from public.matches where id = pg_temp.id('d1'))
    and not exists (select 1 from public.messages where id = pg_temp.id('e1')),
  'its matches and messages are erased');
select ok(exists (select 1 from public.profiles where member_id = pg_temp.id('b2')),
  'the other member''s profile is untouched');
select ok(
  exists (select 1 from public.matches where id = pg_temp.id('d7'))
    and exists (select 1 from public.messages where id = pg_temp.id('e9') and body = 'b1 reported this'),
  'a chat the member reported in a still-open case is kept');
select ok(
  (select u.phone is null and u.email is null and u.encrypted_password is null
          and u.raw_user_meta_data = '{}'::jsonb and u.banned_until = 'infinity'
     from auth.users u where u.id = pg_temp.id('b1'))
    and not exists (select 1 from auth.identities where user_id = pg_temp.id('b1')),
  'the sign-in record keeps no phone, email, password, name or way in');
select is(
  (select status::text from public.members where id = pg_temp.id('b1')),
  'deleted', 'the bare account ID stays so case and billing records still join');
select is(
  (select count(*)::int from private.retention_file_deletions
    where deletion_request_id = (select id from public.deletion_requests where member_id = pg_temp.id('b1'))),
  4, 'both copies of each photo are queued for deletion');
select is(
  (select status || ':' || (purged_at is null)::text from public.deletion_requests where member_id = pg_temp.id('b1')),
  'purging:true', 'the request does not claim the account is erased while files remain');

-- An open case keeps the account until it is resolved -------------------------------------------------
select is(
  (select status || ':' || exception_reason from public.deletion_requests where member_id = pg_temp.id('b3')),
  'pending_hold:open_case', 'a member whose message is reported in an open case waits, with the reason recorded');
select ok(exists (select 1 from public.profiles where member_id = pg_temp.id('b3')),
  'nothing is erased while the case is open');
update public.reports set status = 'resolved', resolved_at = now() where id = pg_temp.id('c1');
select private.run_retention_purge();
select ok(
  not exists (select 1 from public.profiles where member_id = pg_temp.id('b3'))
    and (select status from public.deletion_requests where member_id = pg_temp.id('b3')) = 'completed',
  'once resolved it is erased on the next run (no files, so it completes)');
select is(
  (select body from public.messages where id = pg_temp.id('e8')),
  'Message erased', 'the reported message keeps its row for the report, with its text erased');

-- A failed purge becomes a staff task -----------------------------------------------------------------
select is(
  (select status from public.deletion_requests where member_id = pg_temp.id('b5')),
  'requested', 'a failed purge leaves the request as it was');
select ok(exists (select 1 from public.profiles where member_id = pg_temp.id('b5')),
  'and keeps nothing of a half-done erase');
select is(
  (select f.step || ':' || f.last_error || ':' || (f.attempts >= 1)::text from private.retention_failures f
    where f.subject_id = (select id from public.deletion_requests where member_id = pg_temp.id('b5'))
      and f.resolved_at is null),
  'account:sqlstate_p0001:true', 'it opens a retention failure with a short code');
select is(
  (select count(*)::int from private.ops_alerts a
    where a.kind = 'retention_failed'
      and a.payload ->> 'failure_id' = (select f.id::text from private.retention_failures f
                                        where f.subject_id = (select id from public.deletion_requests
                                                              where member_id = pg_temp.id('b5')))),
  1, 'the owner is emailed once, however many times it fails');
select is(
  (select array_agg(k order by k) from private.ops_alerts a, jsonb_object_keys(a.payload) k
    where a.kind = 'retention_failed'
      and a.payload ->> 'failure_id' = (select f.id::text from private.retention_failures f
                                        where f.subject_id = (select id from public.deletion_requests
                                                              where member_id = pg_temp.id('b5')))),
  array['at', 'code', 'failure_id', 'step'], 'the alert carries IDs and a code only');

select pg_temp.as_user('b2');
select throws_ok($$ select * from public.retention_failures() $$, 'PT403', 'NOT_ALLOWED',
  'a member cannot list retention failures');
select pg_temp.as_user('a1');
select ok(
  exists (select 1 from public.retention_failures() f
          where f.subject_id = (select id from public.deletion_requests where member_id = pg_temp.id('b5'))),
  'an admin sees the open task');
drop trigger fail_b5 on public.profiles;
select ok(
  public.retry_retention_failure((select f.id from private.retention_failures f
    where f.subject_id = (select id from public.deletion_requests where member_id = pg_temp.id('b5'))
      and f.resolved_at is null)),
  'after the cause is fixed, a retry erases it and resolves the task');
select ok(
  exists (select 1 from public.audit_log l where l.action = 'retention.retry' and l.actor_staff_id = pg_temp.id('a1')),
  'the retry is audited');
select set_config('request.jwt.claims', '', true);

-- The file queue -----------------------------------------------------------------------------------
set local role service_role;
create temp table claimed on commit drop as
  select * from public.claim_retention_files(200) c where c.path like '00000000-0000-0000-0000-0000000095%';
reset role;
select ok(
  (select count(*) from claimed) >= 4 and (select bool_and(attempts = 1) from claimed),
  'the function is handed the due files');
select ok(
  not exists (select 1 from public.claim_retention_files(200) c
               where c.path like '00000000-0000-0000-0000-0000000095b1%'),
  'a handed-out file is not handed out again straight away');

select public.complete_retention_file((select id from claimed where path like '%b1/one.jpg' and bucket = 'photos'), 'storage_500');
select public.complete_retention_file((select id from claimed where path like '%b1/two.jpg' and bucket = 'photos'), 'Storage said: no');
select is(
  (select f.attempts || ':' || f.last_error from private.retention_failures f
    where f.step = 'file' and f.subject_id is null and f.resolved_at is null),
  '2:invalid_code', 'failing files share one task; storage''s own text is never kept');
select is(
  (select count(*)::int from private.ops_alerts a
    where a.kind = 'retention_failed' and a.payload ->> 'step' = 'file'),
  1, 'an outage sends one email, not one per file');

select public.complete_retention_file(c.id) from claimed c where c.path like '00000000-0000-0000-0000-0000000095b1%';
select is(
  (select status || ':' || (purged_at is not null)::text from public.deletion_requests where member_id = pg_temp.id('b1')),
  'completed:true', 'the request completes only once its last file is gone');
select ok(
  not exists (select 1 from private.retention_failures f where f.step = 'file' and f.resolved_at is null),
  'the file task is resolved once no file is failing');

-- The daily sweeps ----------------------------------------------------------------------------------
select is(
  (select array_agg(split_part(storage_path, '/', 2) order by storage_path) from public.photos
    where member_id = pg_temp.id('b4')),
  array['in-review.jpg', 'new-rejected.jpg'],
  'a photo rejected 30 days ago goes; one under review or rejected recently stays');
select is(
  (select array_agg(id order by id) from public.messages where id in (pg_temp.id('e2'), pg_temp.id('e3'), pg_temp.id('e4'))),
  array[pg_temp.id('e3'), pg_temp.id('e4')],
  'a chat 30 days after an unmatch goes, unless an open case points at it; a recent one stays');
select is(
  (select array_agg(id || ':' || body order by id) from public.messages where id in (pg_temp.id('e5'), pg_temp.id('e6'))),
  array[pg_temp.id('e5') || ':Message erased'],
  'a message a closed report points at keeps its row with the text erased, and the sweep still runs');
select is(
  (select array_agg(id || ':' || status || ':' || (storage_path is null)::text order by id)
     from public.data_exports where id in (pg_temp.id('f1'), pg_temp.id('f2'))),
  array[pg_temp.id('f1') || ':expired:true', pg_temp.id('f2') || ':ready:false'],
  'an export link past its 7 days expires and its file is queued; a live one is untouched');
select ok(
  not exists (select 1 from private.retention_purge_runs r
               where r.started_at >= now() - interval '1 minute' and r.finished_at is null),
  'every run records when it finished, with counts only');

-- Files that stop moving ------------------------------------------------------------------------------
update private.retention_file_deletions set attempts = 8
 where path = pg_temp.id('b4') || '/old-rejected.jpg' and bucket = 'photos';
select private.run_retention_purge();
select is(
  (select f.last_error from private.retention_failures f
    where f.step = 'file' and f.subject_id is null and f.resolved_at is null),
  'files_gave_up', 'a file that used up its tries (a crashed or unset function) opens the file task');
select pg_temp.as_user('a1');
select ok(
  not public.retry_retention_failure((select f.id from private.retention_failures f
    where f.step = 'file' and f.resolved_at is null)),
  'retrying it puts the files back in the queue; the task stays open until they are gone');
select set_config('request.jwt.claims', '', true);
select is(
  (select attempts from private.retention_file_deletions
    where path = pg_temp.id('b4') || '/old-rejected.jpg' and bucket = 'photos'),
  0, 'the file is handed out again');

select * from finish();
rollback;
