-- Finishing a staff member's two-step sign-in (FT-048; Security & Access 2.6, P05).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(10);

-- a1 a new moderator, a2 one who left, a3 one whose app is not confirmed yet, b1 a member.
create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000105' || p)::uuid;
$$;
insert into auth.users (id, aud, role, email, created_at, updated_at)
select pg_temp.id(x), 'authenticated', 'authenticated', 'enrol-' || x || '@example.test', now(), now()
from unnest(array['a1', 'a2', 'a3', 'b1']) x;
insert into public.staff (auth_user_id, role, active) values
  (pg_temp.id('a1'), 'moderator', true),
  (pg_temp.id('a2'), 'moderator', false),
  (pg_temp.id('a3'), 'moderator', true);
insert into public.members (id, status) values (pg_temp.id('b1'), 'active');
insert into auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at)
select gen_random_uuid(), pg_temp.id(x), 'totp',
       case when x = 'a3' then 'unverified' else 'verified' end::auth.factor_status, now(), now()
from unnest(array['a1', 'a2', 'a3', 'b1']) x;

create function pg_temp.as_user(p_id text, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', pg_temp.id(p_id), 'role', 'authenticated', 'aal', p_aal,
    'amr', json_build_array(json_build_object(
      'method', 'totp', 'timestamp', extract(epoch from now())::bigint - 5)))::text, true);
$$;
create function pg_temp.enrolled(p_id text) returns boolean language sql as $$
  select mfa_enrolled_at is not null from public.staff where auth_user_id = pg_temp.id(p_id);
$$;

select ok(
  has_function_privilege('authenticated', 'public.finish_staff_enrolment()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.finish_staff_enrolment()', 'EXECUTE'),
  'signed-out callers cannot reach it'
);

select pg_temp.as_user('a1', 'aal2');
select throws_ok('select * from public.case_queue()', 'PT401', 'STAFF_MFA_REQUIRED',
  'a new staff member cannot open the queue before finishing');

select pg_temp.as_user('a1', 'aal1');
select throws_ok('select public.finish_staff_enrolment()', 'PT401', 'STAFF_MFA_REQUIRED',
  'a passphrase alone does not finish it');
select ok(not pg_temp.enrolled('a1'), 'and nothing changed');

select pg_temp.as_user('a3', 'aal2');
select throws_ok('select public.finish_staff_enrolment()', 'PT401', 'STAFF_MFA_REQUIRED',
  'an authenticator app that was never confirmed does not count');

select pg_temp.as_user('a2', 'aal2');
select throws_ok('select public.finish_staff_enrolment()', 'PT403', 'NOT_ALLOWED',
  'someone who left cannot finish it');
select pg_temp.as_user('b1', 'aal2');
select throws_ok('select public.finish_staff_enrolment()', 'PT403', 'NOT_ALLOWED',
  'a member cannot finish it');

select pg_temp.as_user('a1', 'aal2');
select public.finish_staff_enrolment();
select public.finish_staff_enrolment();
select ok(pg_temp.enrolled('a1'), 'the second step finishes it');
select is(
  (select count(*)::int from public.audit_log
    where action = 'staff.mfa_enrolled' and actor_staff_id = pg_temp.id('a1')),
  1, 'it is audited once, however often it is called');
select lives_ok('select * from public.case_queue()', 'and the queue opens');

select * from finish();
rollback;
