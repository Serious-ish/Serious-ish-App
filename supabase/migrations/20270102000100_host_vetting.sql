-- Event host vetting, agreements and safe booking links (FT-061; TRD 4.9; Security & Access 4.7,
-- E02, E03, S19, S20; FD-005).
--
-- An event reaches members only while three things hold, checked in the database whichever tool
-- publishes it (FT-062's moderation page included):
--
--   1. its host is approved by staff;
--   2. the host's agreement is the version currently required, signed, and not expired (and, if
--      the host needs insurance, the cover has not run out). A lapse hides the host's events at
--      once and stops new publishing until staff record a new agreement (S20);
--   3. its booking link is HTTPS, on a site staff approved, and answered directly when the
--      check-event-links Edge Function last opened it. A redirect, a broken page or a link that
--      stops answering blocks the link, hides the event and emails staff (E02, S19).
--
-- Link-out is the only ticket flow in version 1: there are no orders, tickets, QR codes or
-- payments here, and nothing in the schema holds a price.
--
-- Every host decision, agreement, approved-site change and link change goes in the audit log.
-- Host and site management is admin only for now; FT-062 decides which moderators may publish.

-- 1. Hosts and their agreements ---------------------------------------------------------------
-- The agreement version every host must have signed (FD-005). Raising it makes every host sign
-- the new one before their events show again. Staff-only setting: the member policy on
-- app_config does not expose it.
insert into public.app_config (key, value_json) values ('host_agreement_version', '"v1"');

-- No host exists in any environment yet, so the expiry can be required with the agreement.
alter table public.hosts
  add column agreement_expires_at timestamptz,
  add column insurance_required boolean not null default false,
  add constraint hosts_agreement_version_check
    check (agreement_version is null or agreement_version ~ '^v[0-9]{1,4}$'),
  add constraint hosts_agreement_complete_check
    check ((agreement_version is null) = (agreement_signed_at is null)
           and (agreement_version is null) = (agreement_expires_at is null)),
  add constraint hosts_agreement_dates_check
    check (agreement_expires_at is null or agreement_expires_at > agreement_signed_at),
  add constraint hosts_agreement_document_check
    check (agreement_document_path is null
           or agreement_document_path ~ ('^host-agreements/' || id::text || '/[A-Za-z0-9._-]{1,120}$')),
  add constraint hosts_vetting_note_check
    check (vetting_note is null or char_length(vetting_note) <= 2000),
  -- An approved host was approved by someone and has a reason on file.
  add constraint hosts_approval_check
    check (status <> 'approved' or (approved_by is not null and coalesce(btrim(vetting_note), '') <> ''));

-- True while the host has signed the required agreement, it has not expired, and any insurance
-- they need is in date.
create function private.agreement_in_force(p_host uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select h.agreement_version = (select c.value_json #>> '{}' from public.app_config c
                                   where c.key = 'host_agreement_version')
       and h.agreement_signed_at <= now()
       and h.agreement_expires_at > now()
       and (not h.insurance_required
            or h.insurance_expires_at >= (now() at time zone 'America/Toronto')::date)
    from public.hosts h where h.id = p_host), false);
$$;
revoke all on function private.agreement_in_force(uuid) from public, anon, authenticated, service_role;

-- True while the host's events may be shown and published.
create function private.host_ready(p_host uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.hosts h where h.id = p_host and h.status = 'approved')
     and private.agreement_in_force(p_host);
$$;
revoke all on function private.host_ready(uuid) from public, anon;
grant execute on function private.host_ready(uuid) to authenticated, service_role;

-- 2. Sites booking links may point to -----------------------------------------------------------
-- A domain approves itself and its subdomains: eventbrite.ca covers www.eventbrite.ca.
create table private.link_sites (
  id uuid primary key default gen_random_uuid(),
  domain text not null unique
    check (domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' and char_length(domain) <= 253),
  added_by uuid references public.staff (auth_user_id) on delete set null,
  created_at timestamptz not null default now()
);
alter table private.link_sites enable row level security;
revoke all on private.link_sites from public, anon, authenticated;

-- Why a booking link cannot be used, or null if it can (before it is opened):
--   malformed, not_https, has_credentials, bad_port, ip_address, site_not_approved.
create function private.link_problem(p_url text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[];
  v_authority text;
  v_host text;
begin
  if p_url is null or char_length(p_url) > 2000 or p_url ~ '[\s<>"\\^`{|}]' then
    return 'malformed';
  end if;
  if lower(p_url) !~ '^https://' then
    return 'not_https';
  end if;
  v_parts := regexp_match(p_url, '^[Hh][Tt][Tt][Pp][Ss]://([^/?#]+)([/?#].*)?$');
  if v_parts is null then
    return 'malformed';
  end if;
  v_authority := lower(v_parts[1]);
  if v_authority like '%@%' then
    return 'has_credentials';
  end if;
  if v_authority ~ ':' then
    if v_authority !~ ':443$' then
      return 'bad_port';
    end if;
    v_authority := left(v_authority, -4);
  end if;
  v_host := rtrim(v_authority, '.');
  if v_host ~ '^\[' or v_host ~ '^[0-9.]+$' then
    return 'ip_address';
  end if;
  if v_host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' then
    return 'malformed';
  end if;
  if not exists (select 1 from private.link_sites s
                  where v_host = s.domain or v_host like '%.' || s.domain) then
    return 'site_not_approved';
  end if;
  return null;
end;
$$;
revoke all on function private.link_problem(text) from public, anon, authenticated, service_role;

-- 3. Booking link state on each event ------------------------------------------------------------
-- pending: changed and not opened yet; ok: answered directly; blocked: see link_problem.
alter table public.events
  add column link_status text not null default 'pending'
    check (link_status in ('pending', 'ok', 'blocked')),
  add column link_problem text
    check (link_problem is null or link_problem in (
      'redirect', 'broken', 'unreachable', 'site_removed')),
  add column link_checked_at timestamptz,
  add constraint events_link_blocked_check
    check ((link_status = 'blocked') = (link_problem is not null));

-- Links waiting to be opened by check-event-links. One row per event: a new link replaces the
-- old one's row, and a result for a link the event no longer has is ignored.
create table private.event_link_checks (
  event_id uuid primary key references public.events (id) on delete cascade,
  url text not null,
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or last_error ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now()
);
create index event_link_checks_due_idx on private.event_link_checks (next_attempt_at);
alter table private.event_link_checks enable row level security;
revoke all on private.event_link_checks from public, anon, authenticated;

-- How many times a link that does not answer is tried before it is blocked.
insert into public.app_config (key, value_json) values ('event_link_max_attempts', '5');

-- Staff hear about a blocked link by email.
alter table private.ops_alerts drop constraint ops_alerts_kind_check;
alter table private.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('break_glass', 'sms_spike', 'retention_failed', 'event_link_blocked'));

-- Writes an audit entry as the signed-in staff member, or as the named service when the change
-- did not come from staff (the link checker, a server script).
create function private.audit_as_caller(
  p_service text,
  p_action text,
  p_subject_type text,
  p_subject_id uuid,
  p_metadata jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select private.current_staff_role()) is not null then
    perform private.write_audit(p_action, p_subject_type, p_subject_id, null, p_metadata);
  else
    perform private.write_service_audit(p_service, p_action, p_subject_type, p_subject_id, p_metadata);
  end if;
end;
$$;
revoke all on function private.audit_as_caller(text, text, text, uuid, jsonb)
  from public, anon, authenticated, service_role;

-- Blocks an event's link: hides the event, closes its check and emails staff.
create function private.block_event_link(p_event uuid, p_problem text, p_detail jsonb default '{}')
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.event_link_checks where event_id = p_event;
  -- Already blocked: staff were told the first time.
  update public.events
     set link_status = 'blocked', link_problem = p_problem, link_checked_at = now()
   where id = p_event and link_status <> 'blocked';
  if not found then
    return;
  end if;
  perform private.audit_as_caller('link:checker', 'event.link_blocked', 'event', p_event,
    jsonb_build_object('problem', p_problem) || coalesce(p_detail, '{}'));
  insert into private.ops_alerts (kind, payload)
  values ('event_link_blocked',
          jsonb_build_object('event_id', p_event, 'problem', p_problem, 'at', now()));
end;
$$;
revoke all on function private.block_event_link(uuid, text, jsonb)
  from public, anon, authenticated, service_role;

-- 4. The publishing guard ------------------------------------------------------------------------
-- Runs on every write to events, whoever makes it. A new or changed link must be safe on paper
-- (else LINK_NOT_ALLOWED) and goes back to pending until it is opened. Publishing needs a ready
-- host (HOST_NOT_READY, E03) and a link that has been opened and answered (LINK_NOT_CHECKED).
create function private.guard_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_problem text;
begin
  if tg_op = 'INSERT' or new.organizer_url is distinct from old.organizer_url then
    v_problem := private.link_problem(new.organizer_url);
    if v_problem is not null then
      raise exception 'LINK_NOT_ALLOWED' using errcode = 'PT422', detail = v_problem;
    end if;
    new.link_status := 'pending';
    new.link_problem := null;
    new.link_checked_at := null;
  end if;

  if new.status = 'approved' and (tg_op = 'INSERT' or old.status <> 'approved') then
    if not private.host_ready(new.host_id) then
      raise exception 'HOST_NOT_READY' using errcode = 'PT409';
    end if;
    if new.link_status <> 'ok' then
      raise exception 'LINK_NOT_CHECKED' using errcode = 'PT409';
    end if;
  end if;
  return new;
end;
$$;
create trigger events_guard before insert or update on public.events
  for each row execute function private.guard_event();

-- Queues a new or changed link to be opened, and audits the change.
create function private.after_event_link_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.event_link_checks (event_id, url)
  values (new.id, new.organizer_url)
  on conflict (event_id) do update
    set url = excluded.url, attempts = 0, next_attempt_at = now(), last_error = null,
        created_at = now();
  perform private.audit_as_caller('db:events', 'event.link_changed', 'event', new.id,
    jsonb_build_object('from', case when tg_op = 'UPDATE' then old.organizer_url end,
                       'to', new.organizer_url));
  return null;
end;
$$;
create trigger events_link_insert after insert on public.events
  for each row execute function private.after_event_link_change();
create trigger events_link_update after update of organizer_url on public.events
  for each row when (new.organizer_url is distinct from old.organizer_url)
  execute function private.after_event_link_change();

-- Members see only events whose host is ready and whose link has been checked.
drop policy events_select_current on public.events;
create policy events_select_current on public.events
  for select to authenticated
  using (
    status = 'approved'
    and link_status = 'ok'
    and ends_at > now()
    and (select private.is_active_member())
    and private.host_ready(host_id)
  );

-- 5. Staff tools (admin) --------------------------------------------------------------------------
-- Adds a host, pending until approved.
create function public.create_host(p_public_name text, p_public_website text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if coalesce(btrim(p_public_name), '') = '' or char_length(p_public_name) > 120
     or (p_public_website is not null
         and (char_length(p_public_website) > 2000 or private.link_problem(p_public_website)
              in ('malformed', 'not_https', 'has_credentials', 'bad_port', 'ip_address'))) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  perform private.audit_first('host.created', 'host', v_id);
  insert into public.hosts (id, public_name, public_website)
  values (v_id, btrim(p_public_name), p_public_website);
  return v_id;
end;
$$;

-- Records the agreement a host signed, and when it runs out (FD-005: every agreement expires).
-- The signed file, if kept, is at host-agreements/<host id>/<file> in private storage.
create function public.record_host_agreement(
  p_host uuid,
  p_version text,
  p_signed_at timestamptz,
  p_expires_at timestamptz,
  p_document_path text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if p_version is null or p_version !~ '^v[0-9]{1,4}$'
     or p_signed_at is null or p_signed_at > now() + interval '5 minutes'
     or p_expires_at is null or p_expires_at <= p_signed_at
     or (p_document_path is not null
         and p_document_path !~ ('^host-agreements/' || p_host::text || '/[A-Za-z0-9._-]{1,120}$')) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  perform 1 from public.hosts h where h.id = p_host for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'PT404';
  end if;
  perform private.audit_first('host.agreement_recorded', 'host', p_host, null,
    jsonb_build_object('version', p_version, 'signed_at', p_signed_at, 'expires_at', p_expires_at,
                       'document', p_document_path is not null));
  update public.hosts
     set agreement_version = p_version, agreement_signed_at = p_signed_at,
         agreement_expires_at = p_expires_at, agreement_document_path = p_document_path
   where id = p_host;
end;
$$;

-- Whether the host needs insurance cover, and until when they have it.
create function public.set_host_insurance(p_host uuid, p_required boolean, p_expires_on date default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if p_required is null or (p_required and p_expires_on is null) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  perform 1 from public.hosts h where h.id = p_host for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'PT404';
  end if;
  perform private.audit_first('host.insurance_set', 'host', p_host, null,
    jsonb_build_object('required', p_required, 'expires_on', p_expires_on));
  update public.hosts
     set insurance_required = p_required, insurance_expires_at = p_expires_on
   where id = p_host;
end;
$$;

-- Approves, pauses or rejects a host, with the reason. Approval needs an agreement in force
-- (AGREEMENT_REQUIRED). Pausing or rejecting hides the host's events at once.
create function public.decide_host(p_host uuid, p_status text, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before text;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if p_status is null or p_status not in ('approved', 'paused', 'rejected')
     or coalesce(btrim(p_note), '') = '' or char_length(p_note) > 2000 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  select h.status into v_before from public.hosts h where h.id = p_host for update;
  if v_before is null then
    raise exception 'NOT_FOUND' using errcode = 'PT404';
  end if;
  if p_status = 'approved' and not private.agreement_in_force(p_host) then
    raise exception 'AGREEMENT_REQUIRED' using errcode = 'PT409';
  end if;
  perform private.audit_first('host.status_changed', 'host', p_host, null,
    jsonb_build_object('from', v_before, 'to', p_status));
  update public.hosts
     set status = p_status,
         approved_by = case when p_status = 'approved' then (select auth.uid()) else approved_by end,
         vetting_note = btrim(p_note)
   where id = p_host;
end;
$$;

-- Approves a site for booking links (a bare domain, such as eventbrite.ca).
create function public.add_link_site(p_domain text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_domain text := lower(rtrim(btrim(p_domain), '.'));
  v_id uuid := gen_random_uuid();
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if v_domain is null or v_domain !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
     or char_length(v_domain) > 253 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  if exists (select 1 from private.link_sites s where s.domain = v_domain) then
    raise exception 'ALREADY_APPROVED' using errcode = 'PT409';
  end if;
  perform private.audit_first('link_site.added', 'link_site', v_id, null,
    jsonb_build_object('domain', v_domain));
  insert into private.link_sites (id, domain, added_by) values (v_id, v_domain, (select auth.uid()));
  return v_id;
end;
$$;

-- Removes an approved site. Events linking to it are blocked straight away.
create function public.remove_link_site(p_domain text)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_site private.link_sites%rowtype;
  v_event uuid;
  v_count int := 0;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  select * into v_site from private.link_sites s where s.domain = lower(rtrim(btrim(p_domain), '.'))
    for update;
  if v_site.id is null then
    raise exception 'NOT_FOUND' using errcode = 'PT404';
  end if;
  perform private.audit_first('link_site.removed', 'link_site', v_site.id, null,
    jsonb_build_object('domain', v_site.domain));
  delete from private.link_sites where id = v_site.id;
  for v_event in
    select e.id from public.events e
     where e.link_status <> 'blocked' and private.link_problem(e.organizer_url) = 'site_not_approved'
  loop
    perform private.block_event_link(v_event, 'site_removed', jsonb_build_object('domain', v_site.domain));
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create function public.list_link_sites()
returns table (id uuid, domain text, added_by uuid, created_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_staff(array['admin', 'moderator']::public.staff_role[]);
  return query select s.id, s.domain, s.added_by, s.created_at from private.link_sites s
                order by s.domain;
end;
$$;

-- Changes an event's booking link. It is checked again before the event shows.
create function public.set_event_link(p_event uuid, p_url text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  perform 1 from public.events e where e.id = p_event for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'PT404';
  end if;
  -- The guard rejects an unsafe link; the link-change trigger writes the audit entry.
  update public.events set organizer_url = btrim(p_url) where id = p_event;
end;
$$;

-- Opens an event's current link again now: after a site is approved, or a blocked page is fixed.
create function public.recheck_event_link(p_event uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_problem text;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  select e.organizer_url into v_url from public.events e where e.id = p_event for update;
  if v_url is null then
    raise exception 'NOT_FOUND' using errcode = 'PT404';
  end if;
  v_problem := private.link_problem(v_url);
  if v_problem is not null then
    raise exception 'LINK_NOT_ALLOWED' using errcode = 'PT422', detail = v_problem;
  end if;
  perform private.audit_first('event.link_recheck', 'event', p_event);
  insert into private.event_link_checks (event_id, url) values (p_event, v_url)
  on conflict (event_id) do update
    set url = excluded.url, attempts = 0, next_attempt_at = now(), last_error = null;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.create_host(text, text)',
    'public.record_host_agreement(uuid, text, timestamptz, timestamptz, text)',
    'public.set_host_insurance(uuid, boolean, date)',
    'public.decide_host(uuid, text, text)',
    'public.add_link_site(text)',
    'public.remove_link_site(text)',
    'public.list_link_sites()',
    'public.set_event_link(uuid, text)',
    'public.recheck_event_link(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

-- 6. The link checker (check-event-links, server key only) -------------------------------------
-- Hands out up to p_limit due links; each try pushes the next one back (1, 2, 4 ... minutes, at
-- most an hour), so a crashed check is tried again.
create function public.claim_event_link_checks(p_limit int default 20)
returns table (event_id uuid, url text, attempts int)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update private.event_link_checks c
       set attempts = c.attempts + 1,
           next_attempt_at = now() + least(interval '60 minutes',
                                           make_interval(mins => power(2, c.attempts)::int))
     where c.event_id in (
       select q.event_id from private.event_link_checks q
        where q.next_attempt_at <= now()
        order by q.next_attempt_at
        limit greatest(1, least(coalesce(p_limit, 20), 50))
        for update skip locked)
    returning c.event_id, c.url, c.attempts;
end;
$$;

-- Reports what opening a link gave:
--   ok: it answered 2xx itself;
--   redirect: it sent the visitor elsewhere (3xx). Staff must enter the final page;
--   broken: the page is gone or refused for good (404, 410 and other 4xx);
--   unreachable: no answer, a time-out, 401/403/429 or 5xx. Tried again, then blocked.
-- A result for a link the event no longer has is ignored. Returns the event's link status.
create function public.complete_event_link_check(
  p_event uuid,
  p_url text,
  p_outcome text,
  p_http_status int default null,
  p_error text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_check private.event_link_checks%rowtype;
  v_max int;
begin
  if p_outcome is null or p_outcome not in ('ok', 'redirect', 'broken', 'unreachable')
     or (p_http_status is not null and (p_http_status < 100 or p_http_status > 599))
     or (p_error is not null and p_error !~ '^[a-z0-9_]{1,40}$') then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  perform 1 from public.events e where e.id = p_event for update;
  select * into v_check from private.event_link_checks c where c.event_id = p_event for update;
  if v_check.event_id is null or v_check.url is distinct from p_url then
    return (select e.link_status from public.events e where e.id = p_event);
  end if;

  if p_outcome = 'ok' then
    delete from private.event_link_checks where event_id = p_event;
    update public.events
       set link_status = 'ok', link_problem = null, link_checked_at = now()
     where id = p_event and organizer_url = p_url;
    if (select e.link_status from public.events e where e.id = p_event) = 'ok' then
      perform private.write_service_audit('link:checker', 'event.link_ok', 'event', p_event,
        jsonb_build_object('http_status', p_http_status));
    end if;
  elsif p_outcome in ('redirect', 'broken') then
    perform private.block_event_link(p_event, p_outcome,
      jsonb_build_object('http_status', p_http_status));
  else
    select (c.value_json #>> '{}')::int into v_max from public.app_config c
     where c.key = 'event_link_max_attempts';
    if v_check.attempts >= coalesce(v_max, 5) then
      perform private.block_event_link(p_event, 'unreachable',
        jsonb_build_object('http_status', p_http_status, 'error', p_error));
    else
      update private.event_link_checks
         set last_error = coalesce(p_error, case when p_http_status is not null
                                                 then 'http_' || p_http_status end)
       where event_id = p_event;
    end if;
  end if;
  return (select e.link_status from public.events e where e.id = p_event);
end;
$$;
revoke all on function public.claim_event_link_checks(int) from public, anon, authenticated;
revoke all on function public.complete_event_link_check(uuid, text, text, int, text)
  from public, anon, authenticated;
grant execute on function public.claim_event_link_checks(int) to service_role;
grant execute on function public.complete_event_link_check(uuid, text, text, int, text) to service_role;

-- Every night, every published upcoming event's link is opened again, so a page that broke or
-- started redirecting is caught (E02).
create function private.queue_event_link_rechecks()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into private.event_link_checks (event_id, url)
  select e.id, e.organizer_url from public.events e
   where e.status = 'approved' and e.link_status = 'ok' and e.ends_at > now()
  on conflict (event_id) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.queue_event_link_rechecks() from public, anon, authenticated, service_role;

-- Every minute, if a link is due, wake check-event-links. Its address and secret live in Vault
-- ('project_url', 'event_links_secret'), set once per environment; until they are, nothing is
-- called and links stay pending (so nothing can be published).
create function private.dispatch_event_link_checks()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (select 1 from private.event_link_checks c where c.next_attempt_at <= now()) then
    return;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'project_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s
   where s.name = 'event_links_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/check-event-links',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;
revoke all on function private.dispatch_event_link_checks() from public, anon, authenticated, service_role;

select cron.schedule('queue-event-link-rechecks', '17 5 * * *', 'select private.queue_event_link_rechecks()');
select cron.schedule('dispatch-event-link-checks', '* * * * *', 'select private.dispatch_event_link_checks()');
