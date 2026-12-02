-- Phone sign-up and sign-in (FT-013 acceptance criteria; Security & Access 2.3, 2.4, A01 to A06).
-- The end-to-end path through Supabase Auth and the send-sms function is in
-- supabase/tests/api/phone-sign-in.test.ts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(34);

-- +1 only (SEC-03) -----------------------------------------------------------------------------
select ok(private.is_supported_phone('14165550123'), 'a Toronto number is supported');
select ok(private.is_supported_phone('12125550123'), 'a US number is supported');
select ok(not private.is_supported_phone('447700900123'), 'a UK number is not');
select ok(not private.is_supported_phone('4165550123'), 'a number without the 1 is not');
select ok(not private.is_supported_phone('10165550123'), 'an area code starting with 0 is not');
select ok(not private.is_supported_phone('141655501234'), 'a number with an extra digit is not');
select ok(not private.is_supported_phone(null), 'no number is not');

select is(private.hook_before_user_created('{"user": {"phone": "447700900123"}}'),
  '{"error": {"message": "UNSUPPORTED_COUNTRY", "http_code": 422}}'::jsonb,
  'a new account for a number outside +1 is refused (A02)');
select is(private.hook_before_user_created('{"user": {"phone": "14165550123"}}'), '{}'::jsonb,
  'a new account for a +1 number is allowed');
select is(private.hook_before_user_created('{"user": {"email": "maya@example.test", "phone": ""}}'),
  '{}'::jsonb, 'a social sign-in without a phone is allowed (the phone step follows)');

-- Per-phone limits (Security & Access 2.4) -----------------------------------------------------
insert into auth.users (id, aud, role, phone, created_at, updated_at)
select ('00000000-0000-0000-0000-0000000008' || x)::uuid, 'authenticated', 'authenticated',
       '1416555' || lpad(x, 4, '0'), now(), now()
from unnest(array['a1', 'a2', 'a3']) x;

select is(public.claim_phone_code_send('00000000-0000-0000-0000-0000000008a1', '14165550123'),
  'ok', 'the first code is sent');
select is(public.claim_phone_code_send('00000000-0000-0000-0000-0000000008a1', '14165550123'),
  'too_soon', 'a second code within 60 seconds is refused (A05)');
select is(public.claim_phone_code_send('00000000-0000-0000-0000-0000000008a1', '447700900123'),
  'unsupported_country', 'a number outside +1 never gets a code (A02)');

-- Five codes in the last hour, each more than a minute apart.
insert into private.phone_code_sends (user_id, requested_at, outcome)
select '00000000-0000-0000-0000-0000000008a2', now() - make_interval(mins => 5 + i * 10), 'sent'
from generate_series(0, 4) i;
select is(public.claim_phone_code_send('00000000-0000-0000-0000-0000000008a2', '14165550124'),
  'hourly_limit', 'a sixth code within an hour is refused (A06)');

-- Sends older than an hour, failed sends and refusals do not count.
insert into private.phone_code_sends (user_id, requested_at, outcome)
select '00000000-0000-0000-0000-0000000008a3'::uuid, now() - interval '61 minutes', 'sent'
from generate_series(1, 5)
union all
select '00000000-0000-0000-0000-0000000008a3', now() - interval '10 minutes', 'send_failed'
union all
select '00000000-0000-0000-0000-0000000008a3', now() - interval '9 minutes', 'hourly_limit';
select is(public.claim_phone_code_send('00000000-0000-0000-0000-0000000008a3', '14165550125'),
  'ok', 'old sends, failed sends and refusals do not count toward the limits');

select public.mark_phone_code_failed('00000000-0000-0000-0000-0000000008a3');
select is(public.claim_phone_code_send('00000000-0000-0000-0000-0000000008a3', '14165550125'),
  'ok', 'a send Twilio did not take can be tried again straight away (A08)');

-- "Repeated sends ... hit a rate limit that is logged."
select is(
  (select array_agg(outcome order by requested_at, id) from private.phone_code_sends
    where user_id = '00000000-0000-0000-0000-0000000008a1'),
  array['sent', 'too_soon', 'unsupported_country'],
  'every request is logged with its outcome, refusals included');
select is(
  (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
    where table_schema = 'private' and table_name = 'phone_code_sends'),
  array['id', 'user_id', 'requested_at', 'outcome'],
  'the log holds an account ID and outcome only: no phone number and no code');

update public.app_config set value_json = '3' where key = 'phone_codes_per_hour';
select is(public.claim_phone_code_send('00000000-0000-0000-0000-0000000008a2', '14165550124'),
  'hourly_limit', 'the hourly cap is read from app_config');

-- One account per confirmed phone (PRD A1) -----------------------------------------------------
select ok(not exists (select 1 from public.members where id = '00000000-0000-0000-0000-0000000008a1'),
  'asking for a code creates no member');
update auth.users set phone_confirmed_at = now() where id = '00000000-0000-0000-0000-0000000008a1';
select is((select status::text from public.members where id = '00000000-0000-0000-0000-0000000008a1'),
  'pending', 'the right code creates the member, pending its next step');
update auth.users set phone_confirmed_at = now(), last_sign_in_at = now()
 where id = '00000000-0000-0000-0000-0000000008a1';
update auth.users set last_sign_in_at = now() where id = '00000000-0000-0000-0000-0000000008a1';
select is((select count(*)::int from public.members where id = '00000000-0000-0000-0000-0000000008a1'),
  1, 'signing in again keeps exactly one member');

insert into auth.users (id, aud, role, phone, phone_confirmed_at, created_at, updated_at)
values ('00000000-0000-0000-0000-0000000008a4', 'authenticated', 'authenticated',
        '14165550199', now(), now(), now());
select ok(exists (select 1 from public.members where id = '00000000-0000-0000-0000-0000000008a4'),
  'an account created already confirmed gets its member too');

-- Unconfirmed sign-ups go after 7 days (founder decision, 1 December 2026) ----------------------
-- b1: code never entered, 8 days old: deleted. b2: the same, 6 days old: kept.
-- b3: 8 days old but confirmed, with a member: kept. b4: 8 days old, email confirmed: kept.
-- b5: 8 days old, signed up with Google (FT-015), phone not yet confirmed: kept.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at,
                        created_at, updated_at)
values
  ('00000000-0000-0000-0000-0000000008b1', 'authenticated', 'authenticated', '14165550161', null,
   null, null, now() - interval '8 days', now()),
  ('00000000-0000-0000-0000-0000000008b2', 'authenticated', 'authenticated', '14165550162', null,
   null, null, now() - interval '6 days', now()),
  ('00000000-0000-0000-0000-0000000008b3', 'authenticated', 'authenticated', '14165550163', now(),
   null, null, now() - interval '8 days', now()),
  ('00000000-0000-0000-0000-0000000008b4', 'authenticated', 'authenticated', '14165550164', null,
   'b4@example.test', now(), now() - interval '8 days', now()),
  ('00000000-0000-0000-0000-0000000008b5', 'authenticated', 'authenticated', '14165550165', null,
   'b5@example.test', null, now() - interval '8 days', now());
insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
values
  ('00000000-0000-0000-0000-0000000008b1', '00000000-0000-0000-0000-0000000008b1',
   '{"sub": "00000000-0000-0000-0000-0000000008b1"}', 'phone', now(), now()),
  ('google-b5', '00000000-0000-0000-0000-0000000008b5', '{"sub": "google-b5"}', 'google',
   now(), now());

select is(private.prune_unconfirmed_sign_ups(), 1, 'one unconfirmed sign-up is old enough to go');
select ok(not exists (select 1 from auth.users where id = '00000000-0000-0000-0000-0000000008b1'),
  'a phone sign-up whose code was never entered is deleted after 7 days');
select ok(not exists (select 1 from auth.identities where user_id = '00000000-0000-0000-0000-0000000008b1'),
  'with its sign-in identity');
select ok(exists (select 1 from auth.users where id = '00000000-0000-0000-0000-0000000008b2'),
  'one under 7 days old is kept');
select is((select count(*)::int from auth.users where id in (
    '00000000-0000-0000-0000-0000000008b3', '00000000-0000-0000-0000-0000000008b4',
    '00000000-0000-0000-0000-0000000008b5')), 3,
  'a confirmed member, a confirmed email and a Google account are never touched');
select ok(exists (select 1 from cron.job where jobname = 'prune-unconfirmed-sign-ups'
                    and schedule = '41 3 * * *'),
  'the cleanup runs daily');
select ok(
  not has_function_privilege('authenticated', 'private.prune_unconfirmed_sign_ups()', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.prune_unconfirmed_sign_ups()', 'EXECUTE'),
  'only the scheduled job runs the cleanup');

-- Who can call what -----------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'public.claim_phone_code_send(uuid, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.claim_phone_code_send(uuid, text)', 'EXECUTE'),
  'members cannot claim sends or reset the limits');
select ok(
  not has_function_privilege('authenticated', 'public.mark_phone_code_failed(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.mark_phone_code_failed(uuid)', 'EXECUTE'),
  'members cannot mark sends failed');
select ok(
  has_function_privilege('supabase_auth_admin', 'private.hook_before_user_created(jsonb)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'private.hook_before_user_created(jsonb)', 'EXECUTE'),
  'only Supabase Auth runs the sign-up check');
select ok(
  not has_table_privilege('service_role', 'private.phone_code_sends', 'SELECT,INSERT,UPDATE,DELETE')
    and not has_table_privilege('authenticated', 'private.phone_code_sends', 'SELECT'),
  'the send log is reached only through the two functions');

select * from finish();
rollback;
