-- Event host vetting, agreements and safe booking links (FT-061 acceptance criteria; Security &
-- Access E02, E03, S19, S20).
begin;
-- Run as the database owner everywhere (hosted projects connect with a separate CLI login role).
set local role postgres;
create extension if not exists pgtap with schema extensions;
-- Find pgTAP wherever it is installed (the CLI uses a different schema on hosted projects).
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(72);

-- Fixtures -------------------------------------------------------------------------------------
-- a1 admin, c1 moderator, b1 an active member.
create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000610' || p)::uuid;
$$;
create function pg_temp.as_user(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', pg_temp.id(p_id), 'role', 'authenticated', 'aal', 'aal2',
    'amr', json_build_array(
      json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 3600),
      json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - 60)))::text, true);
$$;
create function pg_temp.as_owner() returns void language sql as $$
  select set_config('request.jwt.claims', '', true);
$$;
-- A draft event, written the way a server tool (FT-062) would.
create function pg_temp.event(p_host uuid, p_url text) returns uuid language sql as $$
  insert into public.events (host_id, title, description, category, starts_at, ends_at,
                             venue_name, area_label, organizer_url)
  values (p_host, 'Board game night', 'Games and snacks.', 'social', now() + interval '3 days',
          now() + interval '3 days 3 hours', 'The Library', 'Annex', p_url)
  returning id;
$$;
-- What the checker reports for an event's queued link.
create function pg_temp.result(p_event uuid, p_outcome text, p_status int default null) returns text
language sql as $$
  select public.complete_event_link_check(p_event,
    (select c.url from private.event_link_checks c where c.event_id = p_event), p_outcome, p_status);
$$;
create function pg_temp.member_sees(p_event uuid) returns boolean language plpgsql as $$
declare
  v boolean;
begin
  perform pg_temp.as_user('b1');
  set local role authenticated;
  select exists (select 1 from public.events e where e.id = p_event) into v;
  reset role;
  set local role postgres;
  perform pg_temp.as_owner();
  return v;
end;
$$;
grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users (id, aud, role, email, email_confirmed_at, encrypted_password, created_at, updated_at)
select pg_temp.id(x), 'authenticated', 'authenticated', 'hosts-' || x || '@example.test', now(),
       'not-a-real-hash', now(), now()
from unnest(array['a1', 'b1', 'c1']) x;
insert into public.staff (auth_user_id, role, active, mfa_enrolled_at)
values (pg_temp.id('a1'), 'admin', true, now()), (pg_temp.id('c1'), 'moderator', true, now());
insert into public.members (id, status) values (pg_temp.id('b1'), 'active')
on conflict (id) do update set status = 'active';

create temp table t (k text primary key, v uuid);
grant all on t to authenticated;

-- 1. Only admins manage hosts -------------------------------------------------------------------
select pg_temp.as_user('b1');
set local role authenticated;
select throws_ok($$ select public.create_host('Toronto Board Games') $$, 'PT403', 'NOT_ALLOWED',
  'a member cannot add a host');
reset role;
select pg_temp.as_user('c1');
set local role authenticated;
select throws_ok($$ select public.create_host('Toronto Board Games') $$, 'PT403', 'NOT_ALLOWED',
  'a moderator cannot add a host');
reset role;

select pg_temp.as_user('a1');
set local role authenticated;
select throws_ok($$ select public.create_host('Toronto Board Games', 'http://tbg.example') $$,
  'PT422', 'INVALID_REQUEST', 'a host website must be HTTPS');
insert into t values ('h1', public.create_host('Toronto Board Games', 'https://tbg.example'));
insert into t values ('h2', public.create_host('Second Host'));
reset role;
select is((select status from public.hosts where id = (select v from t where k = 'h1')), 'pending',
  'a new host starts pending');
select is((select count(*)::int from public.audit_log
            where action = 'host.created' and subject_id = (select v from t where k = 'h1')
              and actor_staff_id = pg_temp.id('a1')), 1, 'adding a host is audited against the admin');

-- 2. An unapproved host cannot publish; approval needs an agreement ----------------------------
set local role authenticated;
select throws_ok(format($$ select public.decide_host(%L, 'approved', 'Known organiser') $$,
  (select v from t where k = 'h1')), 'PT409', 'AGREEMENT_REQUIRED',
  'a host without an agreement cannot be approved');
select throws_ok(format($$ select public.record_host_agreement(%L, 'v1', now(), now() - interval '1 day') $$,
  (select v from t where k = 'h1')), 'PT422', 'INVALID_REQUEST',
  'an agreement must end after it was signed');
select throws_ok(format($$ select public.record_host_agreement(%L, 'v1', now(), now() + interval '1 year', 'elsewhere/file.pdf') $$,
  (select v from t where k = 'h1')), 'PT422', 'INVALID_REQUEST',
  'the signed file must be in the host''s own agreements folder');
select lives_ok(format($$ select public.record_host_agreement(%L, 'v1', now() - interval '1 day',
  now() + interval '1 year', 'host-agreements/%s/signed-v1.pdf') $$,
  (select v from t where k = 'h1'), (select v from t where k = 'h1')),
  'an admin records a signed agreement and when it expires');
select lives_ok(format($$ select public.record_host_agreement(%L, 'v1', now() - interval '1 day', now() + interval '1 year') $$,
  (select v from t where k = 'h2')), 'the second host signs too');
select throws_ok(format($$ select public.decide_host(%L, 'approved', '  ') $$,
  (select v from t where k = 'h1')), 'PT422', 'INVALID_REQUEST', 'an approval needs a reason');
select lives_ok(format($$ select public.decide_host(%L, 'approved', 'Ran three safe events with us') $$,
  (select v from t where k = 'h1')), 'an admin approves a host with an agreement in force');
reset role;
select results_eq(
  format($$ select status, approved_by from public.hosts where id = %L $$, (select v from t where k = 'h1')),
  $$ values ('approved'::text, pg_temp.id('a1')) $$, 'the host is approved, by that admin');
select is((select count(*)::int from public.audit_log
            where subject_id = (select v from t where k = 'h1')
              and action in ('host.agreement_recorded', 'host.status_changed')), 2,
  'the agreement and the approval are both audited');
select is((select metadata ->> 'to' from public.audit_log
            where subject_id = (select v from t where k = 'h1') and action = 'host.status_changed'),
  'approved', 'the audit entry says what the host became');

-- 3. Booking links: HTTPS, on an approved site ---------------------------------------------------
set local role authenticated;
select lives_ok($$ select public.add_link_site('Eventbrite.CA') $$, 'an admin approves a site');
select throws_ok($$ select public.add_link_site('eventbrite.ca') $$, 'PT409', 'ALREADY_APPROVED',
  'the same site cannot be added twice');
select throws_ok($$ select public.add_link_site('https://lu.ma/x') $$, 'PT422', 'INVALID_REQUEST',
  'a site is a bare domain');
select lives_ok($$ select public.add_link_site('lu.ma') $$, 'a second site');
reset role;
select is((select array_agg(domain order by domain) from private.link_sites),
  array['eventbrite.ca', 'lu.ma'], 'sites are kept in lower case');
select is((select count(*)::int from public.audit_log where action = 'link_site.added'), 2,
  'each approved site is audited');

select is(private.link_problem('http://www.eventbrite.ca/e/1'), 'not_https', 'plain HTTP is refused');
select is(private.link_problem('https://user:pw@www.eventbrite.ca/e/1'), 'has_credentials',
  'a link with a password in it is refused');
select is(private.link_problem('https://www.eventbrite.ca:8443/e/1'), 'bad_port', 'an odd port is refused');
select is(private.link_problem('https://www.eventbrite.ca:443/e/1'), null, 'port 443 is the normal one');
select is(private.link_problem('https://142.250.80.4/e/1'), 'ip_address', 'a bare IP address is refused');
select is(private.link_problem('https://tickets.example.com/e/1'), 'site_not_approved',
  'a site staff did not approve is refused');
select is(private.link_problem('https://www.eventbrite.ca/e/1?aff=x'), null,
  'a page on an approved site''s subdomain is fine');
select is(private.link_problem('https://evil-eventbrite.ca/e/1'), 'site_not_approved',
  'a look-alike domain is not the approved one');
select is(private.link_problem('https://eventbrite.ca.evil.com/e/1'), 'site_not_approved',
  'an approved name inside another domain is not approved');
select is(private.link_problem('javascript:alert(1)'), 'not_https', 'a script link is refused');

-- 4. Links are opened before an event can be published ---------------------------------------------
-- Events are written here as a server tool would (FT-062 adds the staff editor).
select pg_temp.as_owner();
select throws_ok(format($$ select pg_temp.event(%L, 'http://www.eventbrite.ca/e/1') $$,
  (select v from t where k = 'h1')), 'PT422', 'LINK_NOT_ALLOWED', 'an event cannot have an HTTP link');
select throws_ok(format($$ select pg_temp.event(%L, 'https://tickets.example.com/e/1') $$,
  (select v from t where k = 'h1')), 'PT422', 'LINK_NOT_ALLOWED',
  'an event cannot link to a site that is not approved');
insert into t values ('e1', pg_temp.event((select v from t where k = 'h1'), 'https://www.eventbrite.ca/e/1'));
select results_eq(
  format($$ select link_status, (select count(*)::int from private.event_link_checks where event_id = %L)
              from public.events where id = %L $$, (select v from t where k = 'e1'), (select v from t where k = 'e1')),
  $$ values ('pending'::text, 1) $$, 'a new link waits to be opened, and is queued');
select is((select actor_service from public.audit_log
            where action = 'event.link_changed' and subject_id = (select v from t where k = 'e1')),
  'db:events', 'the new link is audited');
select throws_ok(format($$ update public.events set status = 'approved' where id = %L $$,
  (select v from t where k = 'e1')), 'PT409', 'LINK_NOT_CHECKED',
  'an event cannot be published before its link has been opened');

select is(pg_temp.result((select v from t where k = 'e1'), 'ok', 200), 'ok', 'a link that answers is ok');
select is((select count(*)::int from private.event_link_checks where event_id = (select v from t where k = 'e1')),
  0, 'its check is closed');
select is((select count(*)::int from public.audit_log
            where action = 'event.link_ok' and subject_id = (select v from t where k = 'e1')
              and actor_service = 'link:checker'), 1, 'the result is audited');
select lives_ok(format($$ update public.events set status = 'approved' where id = %L $$,
  (select v from t where k = 'e1')), 'an event with a ready host and a checked link publishes');
select ok(pg_temp.member_sees((select v from t where k = 'e1')), 'members see it');

insert into t values ('e2', pg_temp.event((select v from t where k = 'h2'), 'https://lu.ma/two'));
do $$ begin perform pg_temp.result((select v from t where k = 'e2'), 'ok', 200); end $$;
select throws_ok(format($$ update public.events set status = 'approved' where id = %L $$,
  (select v from t where k = 'e2')), 'PT409', 'HOST_NOT_READY', 'an unapproved host cannot publish (E03)');

-- 5. A missing or expired agreement stops publishing and hides events (S20) -------------------------
insert into t values ('e3', pg_temp.event((select v from t where k = 'h1'), 'https://www.eventbrite.ca/e/3'));
do $$ begin perform pg_temp.result((select v from t where k = 'e3'), 'ok', 200); end $$;
update public.hosts set agreement_signed_at = now() - interval '2 years',
                        agreement_expires_at = now() - interval '1 minute'
 where id = (select v from t where k = 'h1');
select ok(not pg_temp.member_sees((select v from t where k = 'e1')), 'an expired agreement hides the host''s events');
select throws_ok(format($$ update public.events set status = 'approved' where id = %L $$,
  (select v from t where k = 'e3')), 'PT409', 'HOST_NOT_READY', 'and stops new publishing');
update public.hosts set agreement_signed_at = now() - interval '1 day', agreement_expires_at = now() + interval '1 year'
 where id = (select v from t where k = 'h1');
select ok(pg_temp.member_sees((select v from t where k = 'e1')), 'a renewed agreement shows them again');

update public.app_config set value_json = '"v2"' where key = 'host_agreement_version';
select ok(not pg_temp.member_sees((select v from t where k = 'e1')),
  'a new required agreement version hides hosts who signed only the old one');
update public.app_config set value_json = '"v1"' where key = 'host_agreement_version';

select pg_temp.as_user('a1');
set local role authenticated;
select lives_ok(format($$ select public.set_host_insurance(%L, true, (now() at time zone 'America/Toronto')::date - 1) $$,
  (select v from t where k = 'h1')), 'an admin records that a host needs insurance');
reset role;
select pg_temp.as_owner();
select ok(not pg_temp.member_sees((select v from t where k = 'e1')), 'expired insurance hides the host''s events');
update public.hosts set insurance_expires_at = current_date + 30 where id = (select v from t where k = 'h1');
select ok(pg_temp.member_sees((select v from t where k = 'e1')), 'and cover in date shows them');

select pg_temp.as_user('a1');
set local role authenticated;
select lives_ok(format($$ select public.decide_host(%L, 'paused', 'Complaint under review') $$,
  (select v from t where k = 'h1')), 'an admin pauses a host');
reset role;
select ok(not pg_temp.member_sees((select v from t where k = 'e1')), 'a paused host''s events are hidden');
select pg_temp.as_user('a1');
set local role authenticated;
do $$ begin perform public.decide_host((select v from t where k = 'h1'), 'approved', 'Review closed'); end $$;
reset role;
select pg_temp.as_owner();

-- 6. A redirecting or broken link is blocked and staff are warned (E02, S19) -----------------------
delete from private.ops_alerts where kind = 'event_link_blocked';
do $$ begin perform private.queue_event_link_rechecks(); end $$;
select is((select count(*)::int from private.event_link_checks where event_id = (select v from t where k = 'e1')),
  1, 'the nightly recheck queues published events');
select is(pg_temp.result((select v from t where k = 'e1'), 'redirect', 302), 'blocked',
  'a link that now redirects is blocked');
select ok(not pg_temp.member_sees((select v from t where k = 'e1')), 'and the event is hidden at once');
select results_eq(
  $$ select payload ->> 'problem', payload ->> 'event_id' from private.ops_alerts where kind = 'event_link_blocked' $$,
  format($$ values ('redirect'::text, %L::text) $$, (select v from t where k = 'e1')),
  'staff get one warning, with the event and the reason');
select is((select metadata ->> 'http_status' from public.audit_log
            where action = 'event.link_blocked' and subject_id = (select v from t where k = 'e1')),
  '302', 'the block is audited');

-- A result for a link the event no longer has changes nothing.
insert into t values ('e4', pg_temp.event((select v from t where k = 'h1'), 'https://www.eventbrite.ca/e/4'));
update public.events set organizer_url = 'https://www.eventbrite.ca/e/4b' where id = (select v from t where k = 'e4');
select is(public.complete_event_link_check((select v from t where k = 'e4'),
  'https://www.eventbrite.ca/e/4', 'broken', 404), 'pending', 'a result for an old link is ignored');

-- A site that does not answer is tried again, then blocked.
select is(pg_temp.result((select v from t where k = 'e4'), 'unreachable', 503), 'pending',
  'a site that does not answer is tried again');
update private.event_link_checks set attempts = 5 where event_id = (select v from t where k = 'e4');
select is(pg_temp.result((select v from t where k = 'e4'), 'unreachable'), 'blocked',
  'after the last try it is blocked');
select is((select link_problem from public.events where id = (select v from t where k = 'e4')), 'unreachable',
  'with the reason');

-- 7. Link changes by staff are audited, and checked again ---------------------------------------------
select pg_temp.as_user('a1');
set local role authenticated;
select throws_ok(format($$ select public.set_event_link(%L, 'https://tickets.example.com/e/1') $$,
  (select v from t where k = 'e1')), 'PT422', 'LINK_NOT_ALLOWED', 'staff cannot set an unapproved link');
select lives_ok(format($$ select public.set_event_link(%L, 'https://www.eventbrite.ca/e/1-final') $$,
  (select v from t where k = 'e1')), 'an admin fixes the link');
reset role;
select results_eq(
  format($$ select metadata ->> 'from', metadata ->> 'to' from public.audit_log
             where action = 'event.link_changed' and subject_id = %L and actor_staff_id = %L
               and metadata ->> 'from' is not null $$,
         (select v from t where k = 'e1'), pg_temp.id('a1')),
  $$ values ('https://www.eventbrite.ca/e/1'::text, 'https://www.eventbrite.ca/e/1-final'::text) $$,
  'the change is audited against the admin, old and new link');
select is((select link_status from public.events where id = (select v from t where k = 'e1')), 'pending',
  'the new link is opened before the event shows again');

-- Removing a site blocks the events that link to it.
select pg_temp.as_user('a1');
set local role authenticated;
select is(public.remove_link_site('lu.ma'), 1, 'removing a site blocks its events');
reset role;
select is((select link_problem from public.events where id = (select v from t where k = 'e2')), 'site_removed',
  'with the reason');
select pg_temp.as_owner();

-- 8. Who can reach what -----------------------------------------------------------------------------
select ok(not has_function_privilege('authenticated', 'public.complete_event_link_check(uuid, text, text, int, text)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.claim_event_link_checks(int)', 'EXECUTE')
          and has_function_privilege('service_role', 'public.complete_event_link_check(uuid, text, text, int, text)', 'EXECUTE'),
  'only the server reports link results');
select ok(not has_function_privilege('anon', 'public.decide_host(uuid, text, text)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.add_link_site(text)', 'EXECUTE'),
  'signed-out callers cannot reach the staff tools');
select ok(not has_column_privilege('authenticated', 'public.events', 'link_status', 'SELECT')
          and not has_column_privilege('authenticated', 'public.hosts', 'agreement_document_path', 'SELECT'),
  'members cannot read link checks or agreement files');
select is((select count(*)::int from cron.job
            where jobname in ('queue-event-link-rechecks', 'dispatch-event-link-checks')), 2,
  'the nightly recheck and the checker''s wake-up are scheduled');

-- 9. No Serious-ish ticket, QR code or payment in version 1 ----------------------------------------
select is((select count(*)::int from information_schema.tables
            where table_schema in ('public', 'private')
              and table_name ~ '(ticket|order|check_?in|qr|payment)'), 0,
  'there are no ticket, order, check-in, QR or payment tables');
select is((select count(*)::int from information_schema.columns
            where table_schema = 'public' and table_name in ('events', 'hosts')
              and column_name ~ '(price|amount|currency|ticket|qr)'), 0,
  'events and hosts hold no price or ticket');

select * from finish();
rollback;
