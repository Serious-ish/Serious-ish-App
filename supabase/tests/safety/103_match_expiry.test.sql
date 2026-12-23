-- Match window and expiry (FT-036 acceptance criteria; PRD C9, D1, D2; TRD test plan "Expiry":
-- 24, 48 and 168-hour cases, mixed-plan pairs, device clock tampering, a message exactly at the
-- deadline, both sides messaging).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(37);

-- Fixtures -------------------------------------------------------------------------------------
-- a1, a2, a5, a6, a7, a8 are Free; a3 is Spark; a4 is Elite. b1 to b8 are matches made directly,
-- each with its own deadline. Inside one transaction now() doesn't move, so it is an exact cutoff.
-- IDs sort as written, so in every pair the first-named person is the "low" one.
create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000360' || p)::uuid;
$$;
create function pg_temp.as_member(p text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', pg_temp.id(p), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.like(p_from text, p_to text, p_req int) returns void language plpgsql as $$
begin
  perform pg_temp.as_member(p_from);
  perform public.record_swipe(pg_temp.id(p_to), 'like',
    ('00000000-0000-0000-0360-' || lpad(p_req::text, 12, '0'))::uuid);
  perform set_config('request.jwt.claims', '', true);
end;
$$;
create function pg_temp.pair(a text, b text) returns public.matches language sql as $$
  select * from public.matches
   where member_low_id = least(pg_temp.id(a), pg_temp.id(b))
     and member_high_id = greatest(pg_temp.id(a), pg_temp.id(b))
   order by created_at desc limit 1;
$$;
create function pg_temp.k(p text) returns public.matches language sql as $$
  select * from public.matches where id = pg_temp.id(p);
$$;
create function pg_temp.say(p_match text, p_from text) returns void language plpgsql as $$
begin
  insert into public.messages (match_id, sender_id, body, client_request_id)
  values (pg_temp.id(p_match), pg_temp.id(p_from), 'hi', gen_random_uuid());
end;
$$;
create function pg_temp.make(p_match text, a text, b text, p_expires timestamptz,
  p_status public.match_status default 'active', p_low_first timestamptz default null,
  p_high_first timestamptz default null, p_opened timestamptz default null) returns void
language plpgsql as $$
begin
  insert into public.matches (id, member_low_id, member_high_id, window_hours, expires_at, status,
                              low_first_message_at, high_first_message_at, chat_opened_at, created_at)
  values (pg_temp.id(p_match), pg_temp.id(a), pg_temp.id(b), 24, p_expires, p_status,
          p_low_first, p_high_first, p_opened, p_expires - interval '24 hours');
end;
$$;

insert into auth.users (id, aud, role, email, created_at, updated_at)
select pg_temp.id(x), 'authenticated', 'authenticated', 'expiry-' || x || '@example.test', now(), now()
from unnest(array['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']) x;
-- Live members straight in, without the going-live checks (tested in their own files).
set local session_replication_role = replica;
insert into public.members (id, status)
select pg_temp.id(x), 'active' from unnest(array['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']) x;
set local session_replication_role = origin;
insert into public.entitlements (member_id, tier, status) values
  (pg_temp.id('a3'), 'spark', 'active'),
  (pg_temp.id('a4'), 'elite', 'active');

-- The window, from both plans (record_swipe) -----------------------------------------------------
do $$ begin
  perform pg_temp.like('a1', 'a2', 1);
  perform pg_temp.like('a2', 'a1', 2);
  perform pg_temp.like('a3', 'a5', 3);
  perform pg_temp.like('a5', 'a3', 4);
  perform pg_temp.like('a4', 'a3', 5);
  perform pg_temp.like('a3', 'a4', 6);
end $$;

select is((select window_hours::int || ':' || (extract(epoch from expires_at - created_at) / 3600)::int
             from pg_temp.pair('a1', 'a2')),
  '24:24', 'Free with Free gets 24 hours, counted from the server''s clock');
select is((select window_hours::int || ':' || (extract(epoch from expires_at - created_at) / 3600)::int
             from pg_temp.pair('a3', 'a5')),
  '48:48', 'Spark with Free gets 48 hours');
select is((select window_hours::int || ':' || (extract(epoch from expires_at - created_at) / 3600)::int
             from pg_temp.pair('a3', 'a4')),
  '168:168', 'any pair with Elite gets 7 days');

create temp table before_upgrade as select expires_at from pg_temp.pair('a1', 'a2');
insert into public.entitlements (member_id, tier, status) values (pg_temp.id('a2'), 'elite', 'active');
select is((select window_hours::int from pg_temp.pair('a1', 'a2')), 24,
  'upgrading to Elite after the match leaves its window alone');
select is((select expires_at from pg_temp.pair('a1', 'a2')), (select expires_at from before_upgrade),
  'and its deadline');
select throws_ok(
  format($$ update public.matches set expires_at = expires_at + interval '1 day' where id = %L $$,
         (select id from pg_temp.pair('a1', 'a2'))),
  'PT409', 'MATCH_TERMS_FIXED', 'a deadline can''t be moved, even by the database''s own functions');
select throws_ok(
  format($$ update public.matches set window_hours = 168 where id = %L $$,
         (select id from pg_temp.pair('a1', 'a2'))),
  'PT409', 'MATCH_TERMS_FIXED', 'nor the window');

-- The deadline, by the server's clock ------------------------------------------------------------
-- b1 ends exactly now; b2 a microsecond from now.
do $$ begin
  perform pg_temp.make('b1', 'a1', 'a5', now());
  perform pg_temp.make('b2', 'a1', 'a6', now() + interval '1 microsecond');
end $$;

select throws_ok($$ select pg_temp.say('b1', 'a1') $$, 'PT410', 'MATCH_EXPIRED',
  'a message exactly at the deadline is refused');
select lives_ok($$ select pg_temp.say('b2', 'a1') $$, 'a message just before it is accepted');
select lives_ok(
  $$ insert into public.messages (match_id, sender_id, body, client_request_id, created_at)
     values (pg_temp.id('b2'), pg_temp.id('a1'), 'from the past', gen_random_uuid(), now() - interval '1 day') $$,
  'a message claiming an earlier time is still taken');
select is((select count(*)::int from public.messages where match_id = pg_temp.id('b2') and created_at <> now()), 0,
  'every message carries the server''s time, whatever the phone said');
select is((select low_first_message_at = now() and high_first_message_at is null and status = 'active'
             and chat_opened_at is null from pg_temp.k('b2')),
  true, 'one person writing stores their first message; the chat isn''t open yet');

-- Both write in time -----------------------------------------------------------------------------
select lives_ok($$ select pg_temp.say('b2', 'a6') $$, 'the other person replies before the deadline');
select is((select status::text || ':' || (chat_opened_at = now())::text from pg_temp.k('b2')),
  'chat_open:true', 'the chat opens the moment both have written');
select is((select high_first_message_at = now() from pg_temp.k('b2')), true,
  'and their first message is stored too');

-- b3: a chat that opened yesterday, whose deadline has since passed.
do $$ begin
  perform pg_temp.make('b3', 'a2', 'a5', now() - interval '1 hour', 'chat_open',
    now() - interval '1 day', now() - interval '20 hours', now() - interval '20 hours');
end $$;
select lives_ok($$ select pg_temp.say('b3', 'a2') $$, 'an open chat stays writable after the deadline');
select is((select public.status_now(m) from pg_temp.k('b3') m), 'chat_open'::public.match_status,
  'and reads as open');

-- b4: a2 wrote an hour ago and writes again; a6 hasn't written.
do $$ begin
  perform pg_temp.make('b4', 'a2', 'a6', now() + interval '2 hours', 'active', now() - interval '1 hour');
  perform pg_temp.say('b4', 'a2');
end $$;
select is((select low_first_message_at = now() - interval '1 hour' and status = 'active' from pg_temp.k('b4')),
  true, 'a second message doesn''t change when someone first wrote, or open the chat');
select throws_ok(
  $$ update public.matches set low_first_message_at = now() where id = pg_temp.id('b4') $$,
  'PT409', 'MATCH_TERMS_FIXED', 'a stored first message can''t be rewritten');

-- Reading before the job has run -----------------------------------------------------------------
-- b5: a5 wrote, a6 didn't, and the deadline passed a minute ago. b6 still has an hour.
do $$ begin
  perform pg_temp.make('b5', 'a5', 'a6', now() - interval '1 minute', 'active', now() - interval '3 hours');
  perform pg_temp.make('b6', 'a5', 'a7', now() + interval '1 hour');
end $$;
select is((select status::text || ':' || public.status_now(m)::text from pg_temp.k('b5') m),
  'active:expired', 'a match past its deadline reads as expired before the job marks it');
select is((select public.status_now(m) from pg_temp.k('b6') m), 'active'::public.match_status,
  'one with time left reads as active');
select throws_ok($$ select pg_temp.say('b5', 'a6') $$, 'PT410', 'MATCH_EXPIRED',
  'and a late reply is refused without waiting for the job');

-- The expiry job -------------------------------------------------------------------------------
select ok(private.expire_matches() >= 2, 'the job marks the overdue matches');
select is((select status from pg_temp.k('b5')), 'expired'::public.match_status,
  'only one person wrote, so the match becomes read-only');
select is((select status from pg_temp.k('b1')), 'expired'::public.match_status,
  'a match ending exactly now is expired too');
select is((select status from pg_temp.k('b6')), 'active'::public.match_status,
  'a match with time left is left alone');
select is((select status from pg_temp.k('b3')), 'chat_open'::public.match_status,
  'an open chat is never closed, though its deadline has passed');
select is((select status from pg_temp.k('b2')), 'chat_open'::public.match_status,
  'nor one that opened in time');
select throws_ok($$ select pg_temp.say('b5', 'a5') $$, 'PT410', 'MATCH_EXPIRED',
  'nobody can write in an expired match');
select is(private.expire_matches(), 0, 'running it again changes nothing');

-- Status only moves forward ------------------------------------------------------------------------
select throws_ok($$ update public.matches set status = 'active' where id = pg_temp.id('b5') $$,
  'PT409', 'MATCH_TERMS_FIXED', 'an expired match can''t be reopened');
select throws_ok($$ update public.matches set status = 'expired' where id = pg_temp.id('b3') $$,
  'PT409', 'MATCH_TERMS_FIXED', 'an open chat can''t be expired');
select throws_ok($$ update public.matches set status = 'expired' where id = pg_temp.id('b6') $$,
  'PT409', 'MATCH_TERMS_FIXED', 'nor a match before its deadline');
select throws_ok($$ update public.matches set status = 'chat_open' where id = pg_temp.id('b6') $$,
  'PT409', 'MATCH_TERMS_FIXED', 'a chat opens only when both have written');
do $$ begin update public.matches set status = 'unmatched' where id = pg_temp.id('b6'); end $$;
select throws_ok($$ select pg_temp.say('b6', 'a5') $$, 'PT403', 'MATCH_CLOSED',
  'nobody can write after an unmatch, even with time left');

-- Who can do what ------------------------------------------------------------------------------
select ok(
  has_function_privilege('authenticated', 'public.status_now(public.matches)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'private.expire_matches(integer)', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.expire_matches(integer)', 'EXECUTE')
    and not has_table_privilege('authenticated', 'public.messages', 'INSERT')
    and not has_table_privilege('authenticated', 'public.matches', 'UPDATE'),
  'members read the status; only the scheduled job expires matches; nobody writes directly');
select is((select schedule from cron.job where jobname = 'expire-matches'), '* * * * *',
  'the job runs every minute');

select * from finish();
rollback;
