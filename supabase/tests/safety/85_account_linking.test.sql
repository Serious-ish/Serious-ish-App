-- Account linking, revoked sessions and sign-ups per network (FT-016 acceptance criteria;
-- Security & Access 2.3, 2.4; edge case A02). Two sign-ins at once, the same reply for a known and
-- an unknown number, and a revoked session through the real API are in
-- supabase/tests/api/phone-sign-in.test.ts.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(26);

-- Fixtures: c1 is a member (phone confirmed), c2 a brand-new social sign-up with no member yet,
-- c3 a staff account.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-0000000009c1', 'authenticated', 'authenticated', '14165550171', now(),
   'maya@example.test', now(), now()),
  ('00000000-0000-0000-0000-0000000009c2', 'authenticated', 'authenticated', null, null,
   'sam@example.test', now(), now()),
  ('00000000-0000-0000-0000-0000000009c3', 'authenticated', 'authenticated', null, null,
   'mod@example.test', now(), now());
insert into public.staff (auth_user_id, role, active, mfa_enrolled_at) values
  ('00000000-0000-0000-0000-0000000009c3', 'moderator', true, now());

-- Adds a sign-in method to an account, the way Supabase Auth does when it links one.
create function pg_temp.link(p_user text, p_provider text) returns void language sql as $$
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values (p_provider || '-' || p_user || '-' || gen_random_uuid(),
          ('00000000-0000-0000-0000-0000000009' || p_user)::uuid,
          jsonb_build_object('sub', p_provider || '-' || p_user), p_provider, now(), now());
$$;

-- Signs in as c1 in session p_session. p_code_minutes_ago: when a phone code was entered in it
-- (null: signed in some other way).
create function pg_temp.as_c1(p_session uuid, p_code_minutes_ago int default null)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object(
    'sub', '00000000-0000-0000-0000-0000000009c1', 'role', 'authenticated',
    'session_id', p_session,
    'amr', case when p_code_minutes_ago is null
                then json_build_array(json_build_object('method', 'oauth',
                       'timestamp', extract(epoch from now())::bigint))
                else json_build_array(json_build_object('method', 'otp',
                       'timestamp', extract(epoch from now() - make_interval(mins => p_code_minutes_ago))::bigint))
           end)::text, true);
  execute 'set local role authenticated';
end;
$$;

-- 1. Linking -----------------------------------------------------------------------------------
select ok(exists (select 1 from public.members where id = '00000000-0000-0000-0000-0000000009c1'),
  'c1 is a member');
select throws_ok($$ select pg_temp.link('c1', 'google') $$,
  'PT403', 'SIGN_IN_LINK_NOT_ALLOWED',
  'a Google sign-in with a member''s email is never linked on its own (A02)');
select throws_ok($$ select pg_temp.link('c1', 'apple') $$,
  'PT403', 'SIGN_IN_LINK_NOT_ALLOWED', 'nor an Apple one');
select is((select count(*)::int from auth.identities
            where user_id = '00000000-0000-0000-0000-0000000009c1' and provider in ('google', 'apple')),
  0, 'so no second way into the account exists');
select throws_ok($$ select pg_temp.link('c3', 'google') $$,
  'PT403', 'SIGN_IN_LINK_NOT_ALLOWED', 'nor to a staff account');
select lives_ok($$ select pg_temp.link('c1', 'email') $$,
  'confirming an email with its code (FT-014) adds a sign-in method as before');
select lives_ok($$ select pg_temp.link('c2', 'google') $$,
  'a first social sign-in for a new account goes through (it stays pending; DEC-01)');
select throws_ok(
  $$ update auth.identities set user_id = '00000000-0000-0000-0000-0000000009c1'
      where user_id = '00000000-0000-0000-0000-0000000009c2' and provider = 'google' $$,
  'PT403', 'SIGN_IN_LINK_NOT_ALLOWED', 'moving a sign-in onto a member''s account is refused too');

-- Asking for a link from a session that proved the phone.
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('00000000-0000-0000-0000-0000000009d1', '00000000-0000-0000-0000-0000000009c1', now(), now());
select pg_temp.as_c1('00000000-0000-0000-0000-0000000009d1');
select throws_ok($$ select public.allow_sign_in_link() $$,
  'PT403', 'PHONE_PROOF_REQUIRED', 'a session that signed in with Google cannot open a link');
set local role postgres;
select pg_temp.as_c1('00000000-0000-0000-0000-0000000009d1', 11);
select throws_ok($$ select public.allow_sign_in_link() $$,
  'PT403', 'PHONE_PROOF_REQUIRED', 'nor one whose phone code is older than 10 minutes (SEC-09)');
set local role postgres;
select pg_temp.as_c1('00000000-0000-0000-0000-0000000009d1', 2);
select ok(public.allow_sign_in_link() between now() + interval '299 seconds' and now() + interval '5 minutes',
  'a fresh phone code opens a 5-minute window');
set local role postgres;
select lives_ok($$ select pg_temp.link('c1', 'google') $$,
  'within it, the member can add Google');
select throws_ok($$ select pg_temp.link('c1', 'apple') $$,
  'PT403', 'SIGN_IN_LINK_NOT_ALLOWED', 'the window allows one link only');
update private.sign_in_link_allowances set expires_at = now() - interval '1 second';
insert into private.sign_in_link_allowances (user_id, expires_at)
values ('00000000-0000-0000-0000-0000000009c1', now() - interval '1 second')
on conflict (user_id) do update set expires_at = excluded.expires_at;
select throws_ok($$ select pg_temp.link('c1', 'apple') $$,
  'PT403', 'SIGN_IN_LINK_NOT_ALLOWED', 'and an expired window allows none');

select set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-0000-0000-0000000009c2', 'role', 'authenticated',
  'session_id', gen_random_uuid())::text, true);
set local role authenticated;
select throws_ok($$ select public.allow_sign_in_link() $$,
  'PT403', 'NOT_ALLOWED', 'only a member can open a link');
set local role postgres;

-- 2. Revoked sessions --------------------------------------------------------------------------
select pg_temp.as_c1('00000000-0000-0000-0000-0000000009d1');
select lives_ok($$ select request_guard.check_request() $$, 'a live session passes the request check');
set local role postgres;
delete from auth.sessions where id = '00000000-0000-0000-0000-0000000009d1';
select pg_temp.as_c1('00000000-0000-0000-0000-0000000009d1');
select throws_ok($$ select request_guard.check_request() $$,
  'PT401', 'SESSION_REVOKED', 'a signed-out session is refused on its next request');
set local role postgres;
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
set local role anon;
select lives_ok($$ select request_guard.check_request() $$, 'signed-out requests are not affected');
set local role postgres;
select ok(
  (select 'pgrst.db_pre_request=request_guard.check_request' = any(rolconfig)
     from pg_roles where rolname = 'authenticator'),
  'the check runs before every Data API request');

-- 3. New accounts per network --------------------------------------------------------------------
update public.app_config set value_json = '3' where key = 'sign_ups_per_network_per_hour';
create function pg_temp.sign_up(p_ip text) returns jsonb language sql as $$
  select private.hook_before_user_created(jsonb_build_object(
    'metadata', jsonb_build_object('ip_address', p_ip),
    'user', jsonb_build_object('phone', '14165550123')));
$$;
select is(
  (select array_agg(pg_temp.sign_up('203.0.113.7')) from generate_series(1, 3)),
  array['{}', '{}', '{}']::jsonb[], 'new accounts from one network are allowed up to the limit');
select is(pg_temp.sign_up('203.0.113.7'),
  '{"error": {"message": "TOO_MANY_SIGN_UPS", "http_code": 429}}'::jsonb,
  'then refused for the rest of the hour (A06)');
select is(pg_temp.sign_up('198.51.100.9'), '{}'::jsonb, 'another network is not affected');
select is(
  (select array_agg(pg_temp.sign_up('172.18.0.1')) from generate_series(1, 5)),
  array['{}', '{}', '{}', '{}', '{}']::jsonb[],
  'private addresses (local development) are never counted');
update private.sign_up_networks set created_at = now() - interval '61 minutes';
select is(pg_temp.sign_up('203.0.113.7'), '{}'::jsonb, 'an hour later the network can sign up again');
select is(
  (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
    where table_schema = 'private' and table_name = 'sign_up_networks'),
  array['id', 'network_hash', 'created_at'],
  'only a hash of the address is kept, never the address');
select ok(
  not has_function_privilege('authenticated', 'private.guard_sign_in_link()', 'EXECUTE')
    and not has_table_privilege('authenticated', 'private.sign_in_link_allowances', 'SELECT,INSERT')
    and not has_table_privilege('authenticated', 'private.sign_up_networks', 'SELECT'),
  'members cannot reach the link allowances or the network log');

select * from finish();
rollback;
