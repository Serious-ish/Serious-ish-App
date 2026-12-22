-- Staff sign-in security and audited case actions (FT-011 acceptance criteria; Security & Access
-- 3.4, 5.4, 5.5, R05 to R07, P05 to P16).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(60);

-- Fixtures -------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, email, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000007' || x)::uuid, 'authenticated', 'authenticated',
       'staff-' || x || '@example.test', now(), now()
from unnest(array['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'b1', 'b2']) x;
insert into public.staff (auth_user_id, role, active, mfa_enrolled_at) values
  ('00000000-0000-0000-0000-0000000007a1', 'moderator', true, now()),     -- moderator A
  ('00000000-0000-0000-0000-0000000007a2', 'moderator', true, now()),     -- moderator B
  ('00000000-0000-0000-0000-0000000007a3', 'admin', true, now()),
  ('00000000-0000-0000-0000-0000000007a4', 'age_reviewer', true, now()),
  ('00000000-0000-0000-0000-0000000007a5', 'moderator', false, now()),    -- left the team
  ('00000000-0000-0000-0000-0000000007a6', 'moderator', true, null),      -- no second factor
  ('00000000-0000-0000-0000-0000000007a7', 'moderator', true, now());     -- moderator C
insert into public.members (id, status) values
  ('00000000-0000-0000-0000-0000000007b1', 'active'),
  ('00000000-0000-0000-0000-0000000007b2', 'active');
insert into public.reports (id, reporter_id, reported_member_id, reason, urgency, status, assigned_to, sla_due_at) values
  ('00000000-0000-0000-0000-0000000007c1', '00000000-0000-0000-0000-0000000007b1',
   '00000000-0000-0000-0000-0000000007b2', 'harassment', 'normal', 'in_review',
   '00000000-0000-0000-0000-0000000007a1', now() + interval '20 hours'),
  ('00000000-0000-0000-0000-0000000007c2', '00000000-0000-0000-0000-0000000007b1',
   '00000000-0000-0000-0000-0000000007b2', 'threat', 'urgent', 'new', null, now() + interval '6 hours'),
  ('00000000-0000-0000-0000-0000000007c3', '00000000-0000-0000-0000-0000000007b1',
   '00000000-0000-0000-0000-0000000007b2', 'spam', 'normal', 'in_review',
   '00000000-0000-0000-0000-0000000007a2', now() + interval '10 hours'),
  ('00000000-0000-0000-0000-0000000007c4', '00000000-0000-0000-0000-0000000007b1',
   '00000000-0000-0000-0000-0000000007b2', 'fake', 'normal', 'in_review',
   '00000000-0000-0000-0000-0000000007a1', now() + interval '22 hours');
-- Sealed the way the reporting functions seal it (FT-047); one item per case has already expired.
select private.capture_evidence('00000000-0000-0000-0000-0000000007c1', 'profile_snapshot', '{"n": 1}');
select private.capture_evidence('00000000-0000-0000-0000-0000000007c1', 'message_context', '{"n": 2}', 1);
select private.capture_evidence('00000000-0000-0000-0000-0000000007c3', 'message_context', '{"n": 3}', 1);
select private.capture_evidence('00000000-0000-0000-0000-0000000007c3', 'profile_snapshot', '{"n": 4}');
update public.report_evidence set expires_at = now() - interval '1 day'
where (report_id = '00000000-0000-0000-0000-0000000007c1' and evidence_kind = 'message_context')
   or (report_id = '00000000-0000-0000-0000-0000000007c3' and evidence_kind = 'profile_snapshot');

-- Signs in as p_id. p_step_minutes_ago: when the authenticator step was passed (null: never).
create function pg_temp.as_user(p_id text, p_aal text default 'aal2', p_step_minutes_ago int default 1)
returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', ('00000000-0000-0000-0000-0000000007' || p_id)::uuid,
    'role', 'authenticated',
    'aal', p_aal,
    'amr', case when p_step_minutes_ago is null
                then json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 3600))
                else json_build_array(
                  json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 3600),
                  json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - p_step_minutes_ago * 60))
           end)::text, true);
$$;
create function pg_temp.views(p_report text) returns int language sql as $$
  select count(*)::int from public.audit_log
  where action = 'case.view' and subject_id = ('00000000-0000-0000-0000-0000000007' || p_report)::uuid;
$$;

-- Who can call what ------------------------------------------------------------------------------
select ok(
  has_function_privilege('authenticated', 'public.case_for_review(uuid)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.decide_case(uuid, public.moderation_action, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.case_for_review(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.start_break_glass(uuid, text, text, int)', 'EXECUTE'),
  'staff functions run under the caller''s own session; signed-out callers cannot reach them'
);
select ok(
  has_function_privilege('service_role', 'public.claim_ops_alerts(int)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.claim_ops_alerts(int)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.complete_ops_alert(uuid, text)', 'EXECUTE'),
  'only the server key can send alerts'
);
select ok(
  not has_table_privilege('authenticated', 'private.break_glass_grants', 'SELECT')
    and not has_table_privilege('authenticated', 'private.case_takeovers', 'SELECT')
    and not has_table_privilege('authenticated', 'private.ops_alerts', 'SELECT'),
  'grants, takeovers and alerts are not readable directly'
);

-- The right role and a fresh second step ----------------------------------------------------------
select pg_temp.as_user('b1');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT403', 'NOT_ALLOWED', 'a member cannot open a case');
select pg_temp.as_user('a4');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT403', 'NOT_ALLOWED', 'an age reviewer cannot open a report case');
select pg_temp.as_user('a5');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT403', 'NOT_ALLOWED', 'a moderator switched off is refused at once (P11)');
select pg_temp.as_user('a6');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT401', 'STAFF_MFA_REQUIRED', 'a moderator without a second factor is refused (P05)');
select pg_temp.as_user('a1', 'aal1', null);
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT401', 'STAFF_MFA_REQUIRED', 'a session that has not passed the second step is refused (R05)');
select pg_temp.as_user('a1', 'aal2', 20);
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT401', 'STAFF_STEP_UP_REQUIRED', 'a second step older than 15 minutes is refused (P06)');
select pg_temp.as_user('a1', 'aal2', null);
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT401', 'STAFF_STEP_UP_REQUIRED', 'only the authenticator app counts as the second step (SEC-01)');

select pg_temp.as_user('a1');
create temp table opened as select public.case_for_review('00000000-0000-0000-0000-0000000007c1') as c;
select is((select c ->> 'id' from opened), '00000000-0000-0000-0000-0000000007c1',
  'the assigned moderator with a fresh second step opens the case');
select ok((select not (c ? 'reporter_id') from opened), 'the reporter is never part of the case view');
select is((select jsonb_array_length(c -> 'evidence') from opened), 1, 'expired evidence is left out');
select is(
  (select actor_staff_id::text from public.audit_log
    where action = 'case.view' and subject_id = '00000000-0000-0000-0000-0000000007c1'),
  '00000000-0000-0000-0000-0000000007a1', 'opening a case is audited, with the moderator as the actor');
select is(pg_temp.views('c1'), 1, 'refused attempts leave no view entry');

-- Assignment (only this file's cases: a local stack may hold seeded staging cases too) -------------------------------------------------------------------------------------
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c3') $$,
  'PT403', 'CASE_ASSIGNED_ELSEWHERE', 'a case assigned to another reviewer is refused (R07)');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c2') $$,
  'PT403', 'CASE_ASSIGNED_ELSEWHERE', 'an unassigned case cannot be opened before it is claimed');
select is(
  (select array_agg(id::text order by id) from public.case_queue() where id::text like '00000000-0000-0000-0000-0000000007%'),
  array['00000000-0000-0000-0000-0000000007c1', '00000000-0000-0000-0000-0000000007c2',
        '00000000-0000-0000-0000-0000000007c4'],
  'the queue holds unassigned cases and the moderator''s own, not another reviewer''s'
);
select is((select id::text from public.case_queue() where id::text like '00000000-0000-0000-0000-0000000007%' limit 1),
  '00000000-0000-0000-0000-0000000007c2',
  'urgent cases come first');
select lives_ok($$ select public.claim_case('00000000-0000-0000-0000-0000000007c2') $$,
  'a moderator claims an unassigned case');
select pg_temp.as_user('a2');
select throws_ok($$ select public.claim_case('00000000-0000-0000-0000-0000000007c2') $$,
  'PT403', 'CASE_ASSIGNED_ELSEWHERE', 'a claimed case cannot be claimed by someone else');

-- Approved takeovers ------------------------------------------------------------------------------
select throws_ok($$ select public.request_case_takeover('00000000-0000-0000-0000-0000000007c1', 'short') $$,
  'PT422', 'INVALID_REQUEST', 'a takeover request needs a reason');
create temp table takeover as
  select public.request_case_takeover('00000000-0000-0000-0000-0000000007c1',
                                      'Moderator A is away until Monday') as id;
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT403', 'CASE_ASSIGNED_ELSEWHERE', 'asking for a takeover does not open the case');
select pg_temp.as_user('a1');
select throws_ok($$ select public.decide_case_takeover((select id from takeover), true) $$,
  'PT403', 'NOT_ALLOWED', 'a moderator cannot approve a takeover');
select pg_temp.as_user('a7');
create temp table other_takeover as
  select public.request_case_takeover('00000000-0000-0000-0000-0000000007c1',
                                      'Moderator C can cover this case today') as id;
select pg_temp.as_user('a3');
select is((select count(*)::int from public.list_case_takeovers()), 2, 'an admin sees both open requests');
select lives_ok($$ select public.decide_case_takeover((select id from takeover), true) $$,
  'an admin approves the takeover');
select is((select count(*)::int from public.list_case_takeovers()), 0,
  'approving one request closes the other open request for the same case');
select is(
  (select status || ':' || (decided_by = '00000000-0000-0000-0000-0000000007a3')::text
     from private.case_takeovers where id = (select id from other_takeover)),
  'rejected:true', 'the other request is closed by the admin who approved');
select throws_ok($$ select public.decide_case_takeover((select id from other_takeover), true) $$,
  'PT404', 'NOT_AVAILABLE', 'so it can no longer move the case away from the moderator who just got it');
select is(
  (select (metadata ->> 'other_requests_closed')::int from public.audit_log
    where action = 'case.takeover_approve' order by created_at desc limit 1),
  1, 'the approval''s audit entry says how many other requests it closed');
select pg_temp.as_user('a1');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'PT403', 'CASE_ASSIGNED_ELSEWHERE', 'after the takeover the previous moderator is refused');
select pg_temp.as_user('a2');
select lives_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c1') $$,
  'and the moderator who took it over can open it');

-- If the audit entry cannot be written, nothing is shown and nothing changes ----------------------
create function public.test_break_audit() returns trigger language plpgsql as $$
begin
  if current_setting('test.break_audit', true) = 'on' then
    raise exception 'audit storage unavailable';
  end if;
  return new;
end;
$$;
create trigger test_break_audit before insert on public.audit_log
  for each row execute function public.test_break_audit();
select set_config('test.break_audit', 'on', true);
select pg_temp.as_user('a1');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c4') $$,
  'PT503', 'AUDIT_UNAVAILABLE', 'a case does not open when its view cannot be audited (R06, P12)');
select throws_ok($$ select public.decide_case('00000000-0000-0000-0000-0000000007c4', 'warn', 'Second report of this') $$,
  'PT503', 'AUDIT_UNAVAILABLE', 'a decision is refused when it cannot be audited');
select is(
  (select r.status::text || ':' || (select count(*) from public.moderator_actions a where a.report_id = r.id)
     from public.reports r where r.id = '00000000-0000-0000-0000-0000000007c4'),
  'in_review:0', 'and nothing about the case changed'
);
select set_config('test.break_audit', 'off', true);

-- Decisions -------------------------------------------------------------------------------------
select throws_ok($$ select public.decide_case('00000000-0000-0000-0000-0000000007c4', 'ban', 'Repeated threats') $$,
  'PT403', 'SECOND_APPROVAL_REQUIRED', 'a permanent ban needs a second approver (SEC-07)');
select throws_ok($$ select public.decide_case('00000000-0000-0000-0000-0000000007c4', 'warn', ' ') $$,
  'PT422', 'INVALID_REQUEST', 'a decision needs a reason note');
select lives_ok($$ select public.decide_case('00000000-0000-0000-0000-0000000007c4', 'warn', 'Fake photos, first time') $$,
  'the assigned moderator records a decision');
select is(
  (select r.status::text || ':' || (select string_agg(a.action::text, ',') from public.moderator_actions a where a.report_id = r.id)
     || ':' || (select count(*) from public.audit_log l where l.action = 'case.decide' and l.subject_id = r.id)
     from public.reports r where r.id = '00000000-0000-0000-0000-0000000007c4'),
  'resolved:warn:1', 'the decision is recorded once, audited once and closes the case'
);
select throws_ok($$ select public.decide_case('00000000-0000-0000-0000-0000000007c4', 'dismiss', 'Changed my mind') $$,
  'PT409', 'CASE_CLOSED', 'a closed case cannot be decided again');
select throws_ok($$ select public.decide_case('00000000-0000-0000-0000-0000000007c3', 'warn', 'Not my case') $$,
  'PT403', 'CASE_ASSIGNED_ELSEWHERE', 'a moderator cannot decide another reviewer''s case');

-- Break-glass ----------------------------------------------------------------------------------
select throws_ok($$ select public.start_break_glass('00000000-0000-0000-0000-0000000007c3', 'INC-1', 'Restoring a broken case view') $$,
  'PT403', 'NOT_ALLOWED', 'only an admin can use break-glass');
select pg_temp.as_user('a3');
select throws_ok($$ select public.start_break_glass('00000000-0000-0000-0000-0000000007c3', '', 'Restoring a broken case view') $$,
  'PT422', 'INVALID_REQUEST', 'break-glass needs an incident ID (P16)');
select throws_ok($$ select public.start_break_glass('00000000-0000-0000-0000-0000000007c3', 'INC-1', 'quick look') $$,
  'PT422', 'INVALID_REQUEST', 'break-glass needs a written reason');
select throws_ok($$ select public.start_break_glass('00000000-0000-0000-0000-0000000007c3', 'INC-1', 'Restoring a broken case view', 120) $$,
  'PT422', 'INVALID_REQUEST', 'break-glass lasts an hour at most');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c3') $$,
  'PT403', 'NOT_ALLOWED', 'an admin cannot open a case without break-glass');
create temp table grant_made as
  select public.start_break_glass('00000000-0000-0000-0000-0000000007c3', 'INC-2026-11-26',
                                  'Moderator B cannot load this case; checking the data') as g;
select ok(
  (select (g ->> 'expires_at')::timestamptz between now() + interval '29 minutes' and now() + interval '30 minutes' from grant_made),
  'a grant lasts the minutes asked for, 30 by default'
);
select is(
  (select array_agg(k order by k) from private.ops_alerts a, jsonb_object_keys(a.payload) k
    where a.kind = 'break_glass'
      and a.payload ->> 'grant_id' = (select g ->> 'grant_id' from grant_made)),
  array['expires_at', 'grant_id', 'incident_id', 'report_id', 'staff_id'],
  'starting it queues an alert to the owner with IDs and times only, never the reason'
);
create temp table glass_view as select public.case_for_review('00000000-0000-0000-0000-0000000007c3') as c;
select is((select c ->> 'read_only' from glass_view), 'true',
  'during the grant the admin can read that one case');
select ok((select not (c ? 'evidence') from glass_view),
  'a break-glass read never includes the evidence itself (Security & Access 5.5)');
select is((select (c ->> 'evidence_count')::int from glass_view), 1,
  'it says how many live evidence items the case has');
select is((select jsonb_array_length(c -> 'evidence_expires_at') from glass_view), 1,
  'and when each of them expires');
select is(
  (select metadata ->> 'via' from public.audit_log
    where action = 'case.view' and subject_id = '00000000-0000-0000-0000-0000000007c3'),
  'break_glass', 'the view is audited as break-glass'
);
select throws_ok($$ select public.decide_case('00000000-0000-0000-0000-0000000007c3', 'warn', 'Admin decision') $$,
  'PT403', 'NOT_ALLOWED', 'break-glass never allows a decision');
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c4') $$,
  'PT403', 'NOT_ALLOWED', 'or another case');
update private.break_glass_grants
set started_at = now() - interval '2 hours', expires_at = now() - interval '90 minutes';
select throws_ok($$ select public.case_for_review('00000000-0000-0000-0000-0000000007c3') $$,
  'PT403', 'NOT_ALLOWED', 'once the grant has run out the case is closed to the admin');

-- Sending the alert -------------------------------------------------------------------------------
select is((select attempts from public.claim_ops_alerts()), 1, 'the sender takes a due alert');
select is((select count(*)::int from public.claim_ops_alerts()), 0, 'and it is not handed out again straight away');
select throws_ok(
  $$ select public.complete_ops_alert((select id from private.ops_alerts limit 1), 'Resend said: bad address') $$,
  'PT422', 'INVALID_REQUEST', 'a failure is recorded as a short code, never the provider''s text'
);
select public.complete_ops_alert((select id from private.ops_alerts limit 1));
select ok((select sent_at is not null from private.ops_alerts limit 1), 'a sent alert is marked sent');

select * from finish();
rollback;
