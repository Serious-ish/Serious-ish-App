-- Changing the phone or email on an account (FT-066; PRD H2; Security & Access 2.4 and 2.5): proof
-- first, a code to the new one, nothing changed by a wrong, used or late code, no number or email
-- that is in use, and no way around it. The Edge Function's side (sending, the notice, replies) is in
-- supabase/tests/api/change-contact.test.ts.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(54);

-- c1 changes things; c2 is another member; c3 asked for a sign-up code and never entered it; c4 is
-- held; c5 joined with Google, so its email has no sign-in method of its own.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, email, email_confirmed_at, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000bc1', 'authenticated', 'authenticated', '14165550181', now(), 'c1@example.test', now(), now(), now()),
  ('00000000-0000-0000-0000-000000000bc2', 'authenticated', 'authenticated', '14165550182', now(), 'c2@example.test', now(), now(), now()),
  ('00000000-0000-0000-0000-000000000bc3', 'authenticated', 'authenticated', '14165550183', null, null, null, now(), now()),
  ('00000000-0000-0000-0000-000000000bc4', 'authenticated', 'authenticated', '14165550184', now(), 'c4@example.test', now(), now(), now()),
  ('00000000-0000-0000-0000-000000000bc5', 'authenticated', 'authenticated', '14165550185', now(), 'c5@example.test', now(), now(), now());
insert into auth.identities (user_id, provider, provider_id, identity_data, last_sign_in_at, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000bc1', 'phone', '00000000-0000-0000-0000-000000000bc1',
   '{"sub": "00000000-0000-0000-0000-000000000bc1", "phone": "14165550181"}', now(), now(), now()),
  ('00000000-0000-0000-0000-000000000bc1', 'email', '00000000-0000-0000-0000-000000000bc1',
   '{"sub": "00000000-0000-0000-0000-000000000bc1", "email": "c1@example.test"}', now(), now(), now());
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('00000000-0000-0000-0000-0000000005e1', '00000000-0000-0000-0000-000000000bc1', now(), now()),
  ('00000000-0000-0000-0000-0000000005e2', '00000000-0000-0000-0000-000000000bc1', now(), now());
insert into public.members (id) select id from auth.users where id::text like '%0bc_' and phone_confirmed_at is not null
  on conflict (id) do nothing;
-- Setting the status directly: going live has its own rules and tests.
set local session_replication_role = replica;
update public.members set status = 'active' where id::text like '%0bc_';
update public.members set status = 'held' where id = '00000000-0000-0000-0000-000000000bc4';
set local session_replication_role = origin;

-- One hex digit repeated stands in for the function's keyed hash of a code.
create function pg_temp.ask(p_step text, p_channel text, p_value text, p_hash text,
  p_user text default 'bc1', p_session text default '5e1')
returns text language sql as $$
  select c.outcome || coalesce('>' || c.destination, '')
    from public.claim_contact_code(('00000000-0000-0000-0000-000000000' || p_user)::uuid,
      ('00000000-0000-0000-0000-000000000' || p_session)::uuid, p_step, p_channel, p_value, repeat(p_hash, 64)) c;
$$;
create function pg_temp.enter(p_step text, p_channel text, p_value text, p_hash text,
  p_user text default 'bc1', p_session text default '5e1', p_device text default null)
returns text language sql as $$
  select c.outcome || coalesce('<' || c.old_contact, '')
    from public.check_contact_code(('00000000-0000-0000-0000-000000000' || p_user)::uuid,
      ('00000000-0000-0000-0000-000000000' || p_session)::uuid, p_step, p_channel, p_value, repeat(p_hash, 64),
      null, p_device) c;
$$;
-- Lets time pass for the codes.
create function pg_temp.wait(p_for interval) returns void language sql as $$
  update private.contact_codes set sent_at = sent_at - p_for, expires_at = expires_at - p_for, used_at = used_at - p_for;
$$;
create function pg_temp.contact(p_user text default 'bc1') returns text language sql as $$
  select phone || ' ' || email from auth.users where id = ('00000000-0000-0000-0000-000000000' || p_user)::uuid;
$$;

-- 1. Who can reach it ------------------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'public.claim_contact_code(uuid,uuid,text,text,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.claim_contact_code(uuid,uuid,text,text,text,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.check_contact_code(uuid,uuid,text,text,text,text,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.check_contact_code(uuid,uuid,text,text,text,text,text,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.drop_contact_code(uuid)', 'EXECUTE'),
  'only the server key can ask for or check a code');
select ok(
  has_function_privilege('service_role', 'public.claim_contact_code(uuid,uuid,text,text,text,text)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.check_contact_code(uuid,uuid,text,text,text,text,text,text)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.drop_contact_code(uuid)', 'EXECUTE'),
  'the Edge Function can');
select ok(
  not has_table_privilege('service_role', 'private.contact_codes', 'SELECT')
    and not has_table_privilege('authenticated', 'private.contact_codes', 'SELECT'),
  'nobody reads the waiting codes directly');

-- 2. Proof first --------------------------------------------------------------------------------------
select is(pg_temp.ask('new', 'phone', '14165550191', 'a'), 'proof_required', 'no new number without proof (A17)');
select is(pg_temp.ask('current', 'phone', '14165550191', 'a'), 'ok>14165550181',
  'the proof code goes to the number on the account, whatever was asked');
select is(pg_temp.ask('current', 'phone', null, 'b'), 'too_soon', '60 seconds between codes (A05)');
select is(pg_temp.enter('current', 'phone', null, 'b'), 'wrong', 'a wrong code proves nothing');
select is(pg_temp.ask('new', 'phone', '14165550191', 'a'), 'proof_required', 'so there is still no proof');
select is(pg_temp.enter('current', 'phone', null, 'a', 'bc1', '5e2'), 'wrong', 'the code belongs to the session that asked');
select is(pg_temp.enter('current', 'phone', null, 'a'), 'ok', 'the right code is the proof');
select is(pg_temp.enter('current', 'phone', null, 'a'), 'wrong', 'a code works once');
select is(pg_temp.ask('new', 'phone', '14165550191', 'c', 'bc1', '5e2'), 'proof_required', 'the proof is for one session only');
select is(pg_temp.contact(), '14165550181 c1@example.test', 'proof alone changes nothing');

-- 3. A new number --------------------------------------------------------------------------------------
select is(pg_temp.ask('new', 'phone', '14165550182', 'c'), 'taken', 'a number in use is refused');
select is(pg_temp.enter('new', 'phone', '14165550182', 'c'), 'wrong', 'and has no code to enter');
select is(pg_temp.ask('new', 'phone', '14165550181', 'c'), 'invalid', 'the number already on the account is not a change');
select is(pg_temp.ask('new', 'phone', '442071234567', 'c'), 'unsupported_country', 'only Canada and the US (A02)');
select is(pg_temp.ask('new', 'phone', '14165550191', 'c'), 'ok>14165550191', 'a free number gets a code');
select is(pg_temp.ask('new', 'phone', '14165550183', 'd'), 'ok>14165550183',
  'a corrected number needs no wait, and an unfinished sign-up does not hold it');
select is(pg_temp.enter('new', 'phone', '14165550183', 'c'), 'wrong', 'a code for one number is no use for another');
select is(pg_temp.contact(), '14165550181 c1@example.test', 'a wrong code changes nothing');
select is(pg_temp.enter('new', 'phone', '14165550183', 'd'), 'ok<14165550181', 'the right code changes it and gives back the old one');
select is(pg_temp.contact(), '14165550183 c1@example.test', 'the number is changed, the email is not');
select ok((select phone_confirmed_at is not null from auth.users where id = '00000000-0000-0000-0000-000000000bc1'), 'and confirmed');
select is((select identity_data ->> 'phone' from auth.identities
            where user_id = '00000000-0000-0000-0000-000000000bc1' and provider = 'phone'),
  '14165550183', 'the sign-in method has it too');
select ok(not exists (select 1 from auth.users where id = '00000000-0000-0000-0000-000000000bc3'),
  'the unfinished sign-up that held the number is gone');
select is(
  (select array_agg(id::text) from auth.sessions where user_id = '00000000-0000-0000-0000-000000000bc1'),
  array['00000000-0000-0000-0000-0000000005e1'], 'other phones are signed out, this one is not');
select is(pg_temp.enter('new', 'phone', '14165550183', 'd'), 'wrong', 'the used code changes nothing again');

-- 4. A new email ---------------------------------------------------------------------------------------
select is(pg_temp.ask('new', 'email', 'not an email', 'a'), 'invalid', 'it has to be an email');
select is(pg_temp.ask('new', 'email', ' C2@Example.test ', 'a'), 'taken', 'an email in use is refused, however it is typed');
select is(pg_temp.ask('new', 'email', 'New@Example.test', 'a'), 'ok>new@example.test', 'the same proof covers the email');
select is(pg_temp.enter('new', 'email', 'new@example.test', 'b'), 'wrong', 'first wrong try');
select is(pg_temp.enter('new', 'email', 'new@example.test', 'b'), 'wrong', 'second');
select is(pg_temp.enter('new', 'email', 'new@example.test', 'b'), 'wrong', 'third');
select is(pg_temp.enter('new', 'email', 'new@example.test', 'b'), 'wrong', 'fourth');
select is(pg_temp.enter('new', 'email', 'new@example.test', 'b'), 'locked', 'the fifth ends the code (A06)');
select is(pg_temp.enter('new', 'email', 'new@example.test', 'a'), 'locked', 'even the right one is refused then');
select pg_temp.wait('61 seconds');
select is(pg_temp.ask('new', 'email', 'new@example.test', 'c'), 'ok>new@example.test', 'a new code after a minute');
select pg_temp.wait('5 minutes');
select is(pg_temp.enter('new', 'email', 'new@example.test', 'c'), 'expired', 'codes last 5 minutes (A04)');
select is(pg_temp.contact(), '14165550183 c1@example.test', 'still the old email');
select is(pg_temp.ask('new', 'email', 'new@example.test', 'd'), 'ok>new@example.test', 'another');
-- Someone else confirms it in between.
update auth.users set email = null, email_confirmed_at = null where id = '00000000-0000-0000-0000-000000000bc3';
insert into auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000bc6', 'authenticated', 'authenticated', 'new@example.test', now(), now(), now());
select is(pg_temp.enter('new', 'email', 'new@example.test', 'd'), 'taken', 'an email taken meanwhile is refused at the end');
select is(pg_temp.contact(), '14165550183 c1@example.test', 'and nothing has changed');
select pg_temp.wait('5 minutes');
select is(pg_temp.ask('new', 'email', 'other@example.test', 'e'), 'proof_required', 'the proof runs out after 10 minutes');

-- 5. Limits ------------------------------------------------------------------------------------------------
select is(pg_temp.ask('current', 'email', null, 'a', 'bc4'), 'not_allowed', 'a held member cannot');
select is(
  (select string_agg(pg_temp.ask('current', 'phone', null, 'a', 'bc2') || coalesce(pg_temp.wait('61 seconds')::text, ''), ' ')
     from generate_series(1, 6)),
  'ok>14165550182 ok>14165550182 ok>14165550182 ok>14165550182 ok>14165550182 hourly_limit',
  'five codes an hour');
select public.drop_contact_code(id) from private.contact_codes
  where member_id = '00000000-0000-0000-0000-000000000bc2' order by sent_at desc limit 1;
select is(pg_temp.ask('current', 'phone', null, 'a', 'bc2'), 'ok>14165550182', 'a code that was never sent does not count');

-- 6. An account that joined with Google ----------------------------------------------------------------------
-- In a do block, because a printed "ok..." would be read as a test result.
do $$ begin
  perform pg_temp.ask('current', 'email', null, 'a', 'bc5');
  perform pg_temp.enter('current', 'email', null, 'a', 'bc5');
  perform pg_temp.ask('new', 'email', 'c5new@example.test', 'b', 'bc5');
end $$;
select is(pg_temp.enter('new', 'email', 'c5new@example.test', 'b', 'bc5'), 'ok<c5@example.test', 'it can change its email too');
select is((select identity_data ->> 'email' from auth.identities
            where user_id = '00000000-0000-0000-0000-000000000bc5' and provider = 'email'),
  'c5new@example.test', 'and gets a sign-in method for it');

select is(
  (select array_agg(right(subject_id::text, 3) || ' ' || metadata::text order by metadata ->> 'channel')
     from public.audit_log
    where actor_service = 'edge:change_contact' and action = 'member.contact_changed' and subject_type = 'member'),
  array['bc5 {"channel": "email", "session_id": "00000000-0000-0000-0000-0000000005e1"}',
        'bc1 {"channel": "phone", "session_id": "00000000-0000-0000-0000-0000000005e1"}'],
  'the two changes made are on the audit log, without the old or new values');

-- 7. No way around it -----------------------------------------------------------------------------------------
select throws_ok(
  $$update auth.users set phone = '14165550199' where id = '00000000-0000-0000-0000-000000000bc1'$$,
  'PT403', 'CONTACT_CHANGE_NOT_ALLOWED', 'Supabase Auth cannot swap a member''s number');
select throws_ok(
  $$update auth.users set email = null, email_confirmed_at = null where id = '00000000-0000-0000-0000-000000000bc1'$$,
  'PT403', 'CONTACT_CHANGE_NOT_ALLOWED', 'or clear the email so another can be added');
select lives_ok(
  $$update auth.users set phone = phone, email = email, last_sign_in_at = now()
     where id = '00000000-0000-0000-0000-000000000bc1'$$,
  'signing in is not a change');

-- 8. Clean-up --------------------------------------------------------------------------------------------------
select pg_temp.wait('25 hours');
select private.prune_contact_codes();
select is((select count(*)::int from private.contact_codes), 0, 'numbers and emails are kept for a day at most');

select * from finish();
rollback;
