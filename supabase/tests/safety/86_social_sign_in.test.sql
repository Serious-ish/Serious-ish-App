-- Google and Apple sign-in (FT-015; Security & Access 2.3; edge case A02): an unfinished social
-- sign-up can drop itself, and nobody can remove a member's or staff phone or email sign-in.
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(12);

-- Fixtures: d1 is a member (phone and email confirmed, Google added), d2 a Google sign-up that
-- hasn't added a phone, d3 a staff account.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at,
                        created_at, updated_at) values
  ('00000000-0000-0000-0000-0000000010d1', 'authenticated', 'authenticated', '14165550181', now(),
   'ana@example.test', now(), now(), now()),
  ('00000000-0000-0000-0000-0000000010d2', 'authenticated', 'authenticated', null, null,
   'ben@example.test', now(), now(), now()),
  ('00000000-0000-0000-0000-0000000010d3', 'authenticated', 'authenticated', null, null,
   'mod2@example.test', now(), now(), now());
insert into public.staff (auth_user_id, role, active, mfa_enrolled_at) values
  ('00000000-0000-0000-0000-0000000010d3', 'moderator', true, now());

create function pg_temp.add(p_user text, p_provider text) returns void language sql as $$
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values (p_provider || '-' || p_user, ('00000000-0000-0000-0000-0000000010' || p_user)::uuid,
          jsonb_build_object('sub', p_provider || '-' || p_user), p_provider, now(), now());
$$;
create function pg_temp.remove(p_user text, p_provider text) returns void language sql as $$
  delete from auth.identities
   where user_id = ('00000000-0000-0000-0000-0000000010' || p_user)::uuid and provider = p_provider;
$$;
create function pg_temp.as_user(p_user text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object(
    'sub', '00000000-0000-0000-0000-0000000010' || p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

insert into private.sign_in_link_allowances (user_id, expires_at)
values ('00000000-0000-0000-0000-0000000010d1', now() + interval '5 minutes');
select pg_temp.add('d1', 'phone');
select pg_temp.add('d1', 'email');
select pg_temp.add('d1', 'google');
select pg_temp.add('d2', 'google');
select pg_temp.add('d3', 'email');

-- 1. Dropping an unfinished social sign-up -----------------------------------------------------
select pg_temp.as_user('d1');
select throws_ok($$ select public.discard_my_unfinished_sign_in() $$,
  'PT403', 'NOT_ALLOWED', 'a member cannot drop their account this way');
set local role postgres;
select pg_temp.as_user('d3');
select throws_ok($$ select public.discard_my_unfinished_sign_in() $$,
  'PT403', 'NOT_ALLOWED', 'nor can staff');
set local role postgres;
select is((select count(*)::int from auth.users
            where id in ('00000000-0000-0000-0000-0000000010d1', '00000000-0000-0000-0000-0000000010d3')),
  2, 'both accounts are still there');

set local role anon;
select throws_ok($$ select public.discard_my_unfinished_sign_in() $$,
  '42501', null, 'signed out, it cannot be called');
set local role postgres;

select pg_temp.as_user('d2');
select lives_ok($$ select public.discard_my_unfinished_sign_in() $$,
  'a Google sign-up with no member can drop itself (edge case A02)');
set local role postgres;
select is((select count(*)::int from auth.users where id = '00000000-0000-0000-0000-0000000010d2'),
  0, 'its account is gone');
select is((select count(*)::int from auth.identities
            where user_id = '00000000-0000-0000-0000-0000000010d2'),
  0, 'and its Google sign-in with it, so it can be added to the original account');

-- 2. Keeping the phone and email sign-in methods ------------------------------------------------
select throws_ok($$ select pg_temp.remove('d1', 'phone') $$,
  'PT409', 'SIGN_IN_METHOD_REQUIRED', 'a member''s phone sign-in cannot be removed');
select throws_ok($$ select pg_temp.remove('d1', 'email') $$,
  'PT409', 'SIGN_IN_METHOD_REQUIRED', 'nor their email one');
select throws_ok($$ select pg_temp.remove('d3', 'email') $$,
  'PT409', 'SIGN_IN_METHOD_REQUIRED', 'nor a staff account''s');
select lives_ok($$ select pg_temp.remove('d1', 'google') $$,
  'a member can still remove Google');

select ok(not has_function_privilege('authenticated', 'private.keep_contact_sign_in()', 'EXECUTE'),
  'members cannot run the guard themselves');

select * from finish();
rollback;
