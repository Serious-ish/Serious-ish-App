-- Five tries per phone code, per-network and per-device limits on wrong codes, the alert when
-- texts spike, and taking back a test number's miss (FT-016 part two; Security & Access 2.4; edge
-- cases A03, A04, A06). The Edge
-- Functions' side (the second code, sealing Supabase's, and signing in) is in
-- supabase/tests/api/phone-code-tries.test.ts.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(35);

-- p1 signs in with a phone; p2 is a Google account adding a phone; p3 and p4 for the limits.
insert into auth.users (id, aud, role, phone, phone_change, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000ad1', 'authenticated', 'authenticated', '14165550181', '', now(), now()),
  ('00000000-0000-0000-0000-000000000ad2', 'authenticated', 'authenticated', null, '14165550182', now(), now()),
  ('00000000-0000-0000-0000-000000000ad3', 'authenticated', 'authenticated', '14165550183', '', now(), now()),
  ('00000000-0000-0000-0000-000000000ad4', 'authenticated', 'authenticated', '14165550184', '', now(), now());

create function pg_temp.store(p_user text, p_hash text, p_purpose text default 'sms') returns void
language sql as $$
  select public.store_phone_code(('00000000-0000-0000-0000-000000000' || p_user)::uuid, p_purpose,
    repeat(p_hash, 64), 'sealed-supabase-code-' || p_user);
$$;
-- Checks a code for a number; p_hash is one hex digit repeated, standing in for the keyed hash.
create function pg_temp.check(p_phone text, p_hash text, p_user uuid default null,
  p_network text default '198.51.100.20', p_device text default null)
returns text language sql as $$
  select c.outcome || coalesce(':' || c.tries_left, '')
    from public.check_phone_code(p_phone, p_user, repeat(p_hash, 64), p_network, p_device) c;
$$;

-- 1. Who can reach it ------------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'public.store_phone_code(uuid,text,text,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.check_phone_code(text,uuid,text,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.check_phone_code(text,uuid,text,text,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.drop_phone_code(uuid,text)', 'EXECUTE'),
  'only the server key can store or check a code');
select ok(
  not has_table_privilege('service_role', 'private.phone_codes', 'SELECT')
    and not has_table_privilege('authenticated', 'private.phone_codes', 'SELECT')
    and not has_table_privilege('service_role', 'private.phone_code_misses', 'SELECT'),
  'nobody reads the waiting codes or the miss log directly');
select is(
  (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
    where table_schema = 'private' and table_name = 'phone_code_misses'),
  array['id', 'network_hash', 'device_hash', 'created_at'],
  'the miss log keeps hashes and times, never an address, number or code');

-- 2. Five tries per code ----------------------------------------------------------------------------
select pg_temp.store('ad1', 'a');
select is(pg_temp.check('14165550181', 'b'), 'wrong:4', 'a wrong code is refused, 4 tries left (A03)');
select is(pg_temp.check('14165550181', 'b'), 'wrong:3', 'and counted');
select is(pg_temp.check('14165550181', 'b'), 'wrong:2', 'third');
select is(pg_temp.check('14165550181', 'b'), 'wrong:1', 'fourth');
select is(pg_temp.check('14165550181', 'b'), 'locked:0', 'the fifth wrong try ends the code');
select is(pg_temp.check('14165550181', 'a'), 'locked:0', 'after that, even the right code is refused');
select pg_temp.store('ad1', 'c');
select is(pg_temp.check('14165550181', 'c'), 'ok', 'a new code starts again with five tries');
select is(
  (select sealed_code from public.check_phone_code('14165550181', null, repeat('c', 64), null, null)),
  null, 'a code works once');
select pg_temp.store('ad1', 'd');
select is(
  (select row(c.outcome, c.user_id, c.sealed_code)::text
     from public.check_phone_code('14165550181', null, repeat('d', 64), null, null) c),
  row('ok', '00000000-0000-0000-0000-000000000ad1'::uuid, 'sealed-supabase-code-ad1')::text,
  'the right code returns the account and Supabase''s sealed code');

-- 3. Lifetime and unknown numbers ----------------------------------------------------------------------
select pg_temp.store('ad1', 'e');
update private.phone_codes set expires_at = now() - interval '1 second';
select is(pg_temp.check('14165550181', 'e'), 'expired', 'after 5 minutes the code has expired (A04)');
select is(pg_temp.check('14165550181', 'e'), 'no_code', 'and is gone');
select is(pg_temp.check('14165550189', 'e'), 'no_code',
  'a number with no account answers like a used code: nothing says whether an account exists');
select pg_temp.store('ad1', 'f');
select ok(
  (select expires_at between now() + interval '299 seconds' and now() + interval '300 seconds'
     from private.phone_codes where user_id = '00000000-0000-0000-0000-000000000ad1'),
  'a new code lasts 5 minutes');

-- 4. Adding a phone to a Google or Apple account --------------------------------------------------------
select pg_temp.store('ad2', 'a', 'phone_change');
select is(pg_temp.check('14165550182', 'a'), 'no_code',
  'a code sent to add a phone does not sign anyone in to that number');
select is(pg_temp.check('14165550182', 'a', '00000000-0000-0000-0000-000000000ad1'), 'no_code',
  'nor works for another account');
select is(pg_temp.check('14165550182', 'a', '00000000-0000-0000-0000-000000000ad2'), 'ok',
  'only for the account adding that number');

-- 5. Per network and per app install (A06) --------------------------------------------------------------
delete from private.phone_code_misses;
update public.app_config set value_json = value_json || '{"wrong_per_network_per_hour": 3}'
 where key = 'phone_code_checks';
select pg_temp.store('ad3', 'a');
select pg_temp.store('ad4', 'a');
select from pg_temp.check('14165550183', 'b', p_network => '203.0.113.50');
select from pg_temp.check('14165550184', 'b', p_network => '203.0.113.50');
select from pg_temp.check('14165550189', 'b', p_network => '203.0.113.50');
select is(pg_temp.check('14165550184', 'a', p_network => '203.0.113.50'), 'too_many',
  'wrong codes across numbers from one network stop that network for the hour');
select is(pg_temp.check('14165550184', 'a', p_network => '203.0.113.51'), 'ok',
  'another network is not affected');
select is(
  (select array_agg(pg_temp.check('14165550189', 'b', p_network => '172.18.0.1')) from generate_series(1, 4)),
  array['no_code', 'no_code', 'no_code', 'no_code'],
  'private addresses (local development) are never counted');
update public.app_config set value_json = value_json || '{"wrong_per_device_per_hour": 2}'
 where key = 'phone_code_checks';
select from pg_temp.check('14165550189', 'b', p_network => null, p_device => 'AAAAAAAA-0000-4000-8000-000000000001');
select from pg_temp.check('14165550189', 'b', p_network => null, p_device => 'aaaaaaaa-0000-4000-8000-000000000001');
select is(pg_temp.check('14165550183', 'a', p_network => null, p_device => 'aaaaaaaa-0000-4000-8000-000000000001'),
  'too_many', 'and so do wrong codes from one app install');
update private.phone_code_misses set created_at = now() - interval '61 minutes';
select pg_temp.store('ad3', 'a');
select is(pg_temp.check('14165550183', 'a', p_network => '203.0.113.50'), 'ok',
  'an hour later the network and install can try again');

select throws_ok($$ select pg_temp.check('4165550181', 'a') $$, 'PT422', 'INVALID_REQUEST',
  'a malformed number is refused');

-- 6. Texting failed ------------------------------------------------------------------------------------
select pg_temp.store('ad1', 'a');
select public.drop_phone_code('00000000-0000-0000-0000-000000000ad1', 'sms');
select is(pg_temp.check('14165550181', 'a'), 'no_code', 'a code that was never texted cannot be used');

-- 7. Alert when texts spike -------------------------------------------------------------------------------
delete from private.phone_code_sends;
update public.app_config set value_json = value_json || '{"sends_alert_per_hour": 3}'
 where key = 'phone_code_checks';
select from public.claim_phone_code_send('00000000-0000-0000-0000-000000000ad1', '14165550181');
select from public.claim_phone_code_send('00000000-0000-0000-0000-000000000ad3', '14165550183');
select is((select count(*)::int from private.ops_alerts where kind = 'sms_spike'), 0,
  'no alert below the threshold');
select from public.claim_phone_code_send('00000000-0000-0000-0000-000000000ad4', '14165550184');
select is(
  (select payload - 'at' from private.ops_alerts where kind = 'sms_spike'),
  '{"sent_last_hour": 3, "threshold": 3}'::jsonb,
  'reaching it queues one alert for operations, with counts only');
select from public.claim_phone_code_send('00000000-0000-0000-0000-000000000ad2', '14165550182');
select is((select count(*)::int from private.ops_alerts where kind = 'sms_spike'), 1,
  'at most one an hour');
select is(public.claim_phone_code_send('00000000-0000-0000-0000-000000000ad1', '14165550181'),
  'too_soon', 'the per-phone limits are unchanged');

-- 8. A test number's right code is taken back (20261221000100) ----------------------------------------
select ok(
  not has_function_privilege('authenticated', 'public.forgive_phone_code_miss(text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.forgive_phone_code_miss(text,text)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.forgive_phone_code_miss(text,text)', 'EXECUTE'),
  'only the server key can take back a miss');
delete from private.phone_code_misses;
select from pg_temp.check('14165550189', 'b', p_network => '203.0.113.60', p_device => 'bbbbbbbb-0000-4000-8000-000000000002');
select from pg_temp.check('14165550189', 'b', p_network => '203.0.113.60', p_device => 'bbbbbbbb-0000-4000-8000-000000000002');
select from pg_temp.check('14165550189', 'b', p_network => '203.0.113.61', p_device => null);
select public.forgive_phone_code_miss('203.0.113.60', 'BBBBBBBB-0000-4000-8000-000000000002');
select is((select count(*)::int from private.phone_code_misses), 2,
  'it takes back exactly one miss, hashed the same way (the install ID in any case)');
select public.forgive_phone_code_miss('203.0.113.62', null);
select is((select count(*)::int from private.phone_code_misses), 2,
  'a network and install with no recent miss take nothing back');
update private.phone_code_misses set created_at = now() - interval '6 minutes';
select public.forgive_phone_code_miss('203.0.113.61', null);
select is((select count(*)::int from private.phone_code_misses), 2,
  'nor does a miss older than 5 minutes');

-- 9. Clean-up ---------------------------------------------------------------------------------------------
select pg_temp.store('ad3', 'a');
update private.phone_codes set expires_at = now() - interval '2 hours';
update private.phone_code_misses set created_at = now() - interval '25 hours';
select private.prune_phone_codes();
select is((select count(*)::int from private.phone_codes) + (select count(*)::int from private.phone_code_misses),
  0, 'old codes go within the hour and the miss log after a day');

select * from finish();
rollback;
