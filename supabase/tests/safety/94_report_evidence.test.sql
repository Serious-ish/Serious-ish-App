-- Report evidence protection, retention and purge (FT-047 acceptance criteria; TRD-03;
-- Security & Access 5.3, 5.4, 8.1, P12, S09).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(40);

-- Fixtures -------------------------------------------------------------------------------------
-- a1 moderator, a2 admin; b1 reporter, b2 reported member; c1 to c9 cases.
insert into auth.users (id, aud, role, email, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000094' || x)::uuid, 'authenticated', 'authenticated',
       'evidence-' || x || '@example.test', now(), now()
from unnest(array['a1', 'a2', 'b1', 'b2']) x;
insert into public.staff (auth_user_id, role, active, mfa_enrolled_at) values
  ('00000000-0000-0000-0000-0000000094a1', 'moderator', true, now()),
  ('00000000-0000-0000-0000-0000000094a2', 'admin', true, now());
insert into public.members (id, status) values
  ('00000000-0000-0000-0000-0000000094b1', 'active'),
  ('00000000-0000-0000-0000-0000000094b2', 'active');
insert into public.reports (id, reporter_id, reported_member_id, reason, urgency, status, assigned_to, sla_due_at)
select ('00000000-0000-0000-0000-0000000094' || c)::uuid,
       '00000000-0000-0000-0000-0000000094b1', '00000000-0000-0000-0000-0000000094b2',
       'harassment', u, 'in_review', '00000000-0000-0000-0000-0000000094a1', now() + interval '20 hours'
from (values ('c1', 'normal'), ('c2', 'normal'), ('c3', 'normal'), ('c4', 'normal'), ('c5', 'urgent'),
             ('c6', 'normal'), ('c7', 'normal'), ('c8', 'normal'), ('c9', 'normal')) v(c, u);

create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000094' || p)::uuid;
$$;
create function pg_temp.as_user(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', pg_temp.id(p_id), 'role', 'authenticated', 'aal', 'aal2',
    'amr', json_build_array(
      json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 3600),
      json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60)))::text, true);
$$;
create function pg_temp.days_kept(p text) returns int language sql as $$
  select extract(day from max(e.expires_at) - now())::int
  from public.report_evidence e where e.report_id = pg_temp.id(p);
$$;
create function pg_temp.decide(p text, p_action public.moderation_action) returns void language sql as $$
  insert into public.moderator_actions (report_id, staff_id, action, reason_note)
  values (pg_temp.id(p), pg_temp.id('a1'), p_action, 'Test decision');
$$;

select private.capture_evidence(pg_temp.id(c), 'message_context',
  jsonb_build_object('case', c, 'messages', jsonb_build_array('the reported line: plain-marker-' || c)), 3)
from unnest(array['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9']) c;

-- Nobody reads it directly --------------------------------------------------------------------------
select ok(
  not has_table_privilege('authenticated', 'public.report_evidence', 'SELECT')
    and not has_table_privilege('anon', 'public.report_evidence', 'SELECT')
    and not has_table_privilege('authenticated', 'private.evidence_legal_holds', 'SELECT')
    and not has_table_privilege('authenticated', 'private.evidence_purge_runs', 'SELECT'),
  'members, staff and signed-out requests cannot read evidence, holds or purge runs directly'
);
select ok(
  not has_function_privilege('authenticated', 'private.capture_evidence(uuid, text, jsonb, int)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.capture_evidence(uuid, text, jsonb, int)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'private.open_evidence(bytea, text)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.open_evidence(bytea, text)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.evidence_key(text)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.rotate_evidence_key()', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.purge_expired_evidence()', 'EXECUTE'),
  'no API role can seal, open, fetch a key, rotate or purge'
);
select ok(
  has_function_privilege('authenticated', 'public.place_evidence_legal_hold(uuid, text, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.place_evidence_legal_hold(uuid, text, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.lift_evidence_legal_hold(uuid)', 'EXECUTE'),
  'legal holds run under the caller''s own session; signed-out callers cannot reach them'
);

-- Sealed at rest ------------------------------------------------------------------------------------
select is(
  (select count(*)::int from public.report_evidence e
    where e.report_id = pg_temp.id('c1')
      and position('plain-marker' in encode(e.payload, 'escape')) = 0
      and position('plain-marker' in encode(e.payload, 'hex')) = 0),
  1, 'the stored payload does not contain the snapshot text');
select is(
  (select e.key_version from public.report_evidence e where e.report_id = pg_temp.id('c1')),
  'v1', 'each row records the key version that sealed it');
select throws_ok(
  $$ select extensions.pgp_sym_decrypt(e.payload, 'not-the-key')
       from public.report_evidence e where e.report_id = pg_temp.id('c1') $$,
  '39000', null, 'the payload cannot be opened without the key');
select is(
  (select count(*)::int from vault.secrets s where s.name = 'evidence_key_v1'),
  1, 'the key lives in Vault, made by the migration');

-- Capturing checks its input ------------------------------------------------------------------------
select throws_ok($$ select private.capture_evidence(pg_temp.id('c1'), 'selfie', '{"a": 1}') $$,
  'PT422', 'INVALID_REQUEST', 'only the three evidence kinds are accepted');
select throws_ok($$ select private.capture_evidence(pg_temp.id('c1'), 'message_context', '{"a": 1}', 11) $$,
  'PT422', 'INVALID_REQUEST', 'at most ten surrounding messages');
select throws_ok($$ select private.capture_evidence(pg_temp.id('c1'), 'profile_snapshot', '{"a": 1}', 2) $$,
  'PT422', 'INVALID_REQUEST', 'only message context carries surrounding messages');
select throws_ok($$ select private.capture_evidence(pg_temp.id('c1'), 'profile_snapshot', '"text"') $$,
  'PT422', 'INVALID_REQUEST', 'a snapshot is a structured object');
select throws_ok($$ select private.capture_evidence(pg_temp.id('c1'), 'profile_snapshot',
                     jsonb_build_object('x', repeat('a', 70000))) $$,
  'PT422', 'INVALID_REQUEST', 'an oversize snapshot is refused (minimum evidence only)');
select throws_ok($$ select private.capture_evidence('00000000-0000-0000-0000-000000000000', 'profile_snapshot', '{"a": 1}') $$,
  'PT404', 'NOT_AVAILABLE', 'evidence needs an existing report');
select is(pg_temp.days_kept('c1'), 730, 'an open case''s evidence carries the longest expiry until it is decided');

-- Opened only inside the audited case view ----------------------------------------------------------
select pg_temp.as_user('a1');
create temp table opened as select public.case_for_review(pg_temp.id('c1')) as c;
select is(
  (select c #>> '{evidence,0,content,messages,0}' from opened),
  'the reported line: plain-marker-c1', 'the assigned moderator sees the opened snapshot');
select ok((select not (c #> '{evidence,0}' ? 'payload') and not (c #> '{evidence,0}' ? 'key_version') from opened),
  'the stored bytes and key version are not sent to the page');
select is(
  (select count(*)::int from public.audit_log where action = 'case.view' and subject_id = pg_temp.id('c1')),
  1, 'opening it was audited');

reset role;
set local role postgres;
-- A row sealed with a key that is gone, and one whose bytes were tampered with.
insert into public.report_evidence (report_id, evidence_kind, payload, key_version, expires_at) values
  (pg_temp.id('c2'), 'profile_snapshot', '\x0102', 'v9', now() + interval '1 day'),
  (pg_temp.id('c3'), 'profile_snapshot', '\xdeadbeef', 'v1', now() + interval '1 day');
select pg_temp.as_user('a1');
select throws_ok($$ select public.case_for_review(pg_temp.id('c2')) $$,
  'PT503', 'EVIDENCE_KEY_UNAVAILABLE', 'a missing key fails the whole view');
select throws_ok($$ select public.case_for_review(pg_temp.id('c3')) $$,
  'PT503', 'EVIDENCE_KEY_UNAVAILABLE', 'tampered bytes fail the whole view, with no error text passed on');
select is(
  (select count(*)::int from public.audit_log
    where action = 'case.view' and subject_id in (pg_temp.id('c2'), pg_temp.id('c3'))),
  0, 'a failed view leaves no entry claiming evidence was shown');
reset role;
set local role postgres;
delete from public.report_evidence where key_version = 'v9' or payload = '\xdeadbeef';

-- Retention follows the decision -----------------------------------------------------------------
select pg_temp.decide('c1', 'dismiss');
select is(pg_temp.days_kept('c1'), 90, 'dismissed: 90 days after the decision');
select pg_temp.decide('c2', 'warn');
select is(pg_temp.days_kept('c2'), 365, 'a warning: 12 months');
select pg_temp.decide('c3', 'suspend');
select is(pg_temp.days_kept('c3'), 730, 'a suspension: 24 months');
select pg_temp.decide('c5', 'dismiss');
select is(pg_temp.days_kept('c5'), 730, 'an urgent case: 24 months even when dismissed');
insert into public.member_holds (member_id, report_id, reason)
values (pg_temp.id('b2'), pg_temp.id('c6'), 'threat');
select pg_temp.decide('c6', 'dismiss');
select is(pg_temp.days_kept('c6'), 365, 'a case that placed a hold: at least 12 months');
select pg_temp.decide('c7', 'escalate');
select is(pg_temp.days_kept('c7'), 730, 'escalating is not a decision and changes nothing');
select pg_temp.decide('c4', 'suspend');
select pg_temp.decide('c4', 'reinstate');
select is(pg_temp.days_kept('c4'), 730, 'a later, milder decision never shortens the strictest tier');

-- Legal holds ---------------------------------------------------------------------------------------
select pg_temp.as_user('a1');
select throws_ok($$ select public.place_evidence_legal_hold(pg_temp.id('c8'), 'INC-42', 'Police request received in writing today') $$,
  'PT403', 'NOT_ALLOWED', 'a moderator cannot place a legal hold');
select pg_temp.as_user('a2');
select throws_ok($$ select public.place_evidence_legal_hold(pg_temp.id('c8'), 'INC-42', 'too short') $$,
  'PT422', 'INVALID_REQUEST', 'a legal hold needs a written reason');
create temp table held as
  select public.place_evidence_legal_hold(pg_temp.id('c8'), 'INC-42', 'Police request received in writing today') as id;
select is(public.place_evidence_legal_hold(pg_temp.id('c8'), 'INC-42', 'Police request received in writing today'),
  (select id from held), 'placing it twice keeps one hold');
select is(
  (select count(*)::int from public.audit_log
    where action = 'evidence.legal_hold_place' and subject_id = pg_temp.id('c8')),
  1, 'placing a hold is audited once');

-- The purge -----------------------------------------------------------------------------------------
reset role;
set local role postgres;
update public.reports set status = 'resolved', resolved_at = now()
where id in (pg_temp.id('c1'), pg_temp.id('c8'));
update public.report_evidence set expires_at = now() - interval '1 minute'
where report_id in (pg_temp.id('c1'), pg_temp.id('c8'), pg_temp.id('c9'));
select is(private.purge_expired_evidence(), 1, 'the purge deletes only what has run out on a closed case');
select is(
  (select array_agg(right(r::text, 2) order by r)
     from (select distinct report_id r from public.report_evidence
            where report_id in (pg_temp.id('c1'), pg_temp.id('c8'), pg_temp.id('c9'))) x),
  array['c8', 'c9'], 'an open case and a case under legal hold keep their evidence');
select is(
  (select purged || ':' || coalesce(error_code, 'ok') from private.evidence_purge_runs
    order by started_at desc, finished_at desc limit 1),
  '1:ok', 'each run is recorded with a count and no content');

select pg_temp.as_user('a2');
select lives_ok($$ select public.lift_evidence_legal_hold((select id from held)) $$, 'an admin lifts the hold');
reset role;
set local role postgres;
select is(private.purge_expired_evidence(), 1, 'once lifted, the held evidence is purged on the next run');

-- Rotating the key -----------------------------------------------------------------------------------
create temp table before_rotation as
  select e.id, private.open_evidence(e.payload, e.key_version) as content from public.report_evidence e;
select is(private.rotate_evidence_key(), 'v2', 'rotation makes the next key');
select is(
  (select array_agg(distinct key_version) from public.report_evidence), array['v2'],
  'every row is re-sealed with the new key');
select is(
  (select count(*)::int from public.report_evidence e join before_rotation b using (id)
    where private.open_evidence(e.payload, e.key_version) = b.content),
  (select count(*)::int from before_rotation), 'and still opens to the same snapshot');
select is(
  (select count(*)::int from vault.secrets s where s.name in ('evidence_key_v1', 'evidence_key_v2')),
  2, 'the old key stays until the backups that used it have rolled off');

select * from finish();
rollback;
