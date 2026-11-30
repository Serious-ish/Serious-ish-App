-- Staff sign-in security and audited case actions (FT-011; TRD 4.7; Security & Access 2.6,
-- 3.2, 3.4, 5.3 to 5.5, R05 to R07, P05 to P16; SEC-01, SEC-02, SEC-07).
--
-- The moderation page (FT-048) holds only the publishable key. Staff reach cases through the
-- functions below, under their own session. Every staff call:
--
--   1. checks an active staff account with the right role (P11: re-checked on every call);
--   2. checks the session passed the authenticator step (aal2) within the last 15 minutes
--      (SEC-02 "staff sensitive recheck"), from the time Supabase Auth records in the token;
--   3. checks the case is assigned to the caller (R07), unless an admin holds a short,
--      reasoned break-glass grant for that one case (read only);
--   4. writes the audit entry before anything is shown or changed. If the audit write fails,
--      the call fails as a whole: no evidence is returned and nothing changes (R06, P12).
--
-- What a decision does to the member (holds, suspensions) is FT-052 and FT-053; evidence
-- protection is FT-047. Their functions build on these checks.

-- How long a passed authenticator step counts for sensitive staff actions (SEC-02).
-- Staff-only setting: the member policy on app_config does not expose it.
insert into public.app_config (key, value_json) values ('staff_step_up_minutes', '15');

-- Checking the caller ------------------------------------------------------------------------
-- Returns the caller's role, or raises:
--   NOT_ALLOWED (PT403): not an active staff account with one of p_roles;
--   STAFF_MFA_REQUIRED (PT401): no second factor enrolled, or this session did not pass it (R05, P05);
--   STAFF_STEP_UP_REQUIRED (PT401): it passed it more than staff_step_up_minutes ago (R05, P06, R09).
-- The second step must be the authenticator app (TOTP); staff never use SMS (SEC-01).
create function private.require_staff(p_roles public.staff_role[])
returns public.staff_role
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_jwt jsonb := coalesce((select auth.jwt()), '{}');
  v_staff public.staff%rowtype;
  v_passed_at timestamptz;
  v_minutes int;
begin
  select * into v_staff from public.staff s where s.auth_user_id = (select auth.uid()) and s.active;
  if v_staff.auth_user_id is null or not (v_staff.role = any (p_roles)) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;

  if v_staff.mfa_enrolled_at is null or coalesce(v_jwt ->> 'aal', '') <> 'aal2' then
    raise exception 'STAFF_MFA_REQUIRED' using errcode = 'PT401';
  end if;

  -- Supabase Auth lists each method the session passed in "amr", with a Unix time.
  select max(to_timestamp((m ->> 'timestamp')::double precision)) into v_passed_at
  from jsonb_array_elements(
         case when jsonb_typeof(v_jwt -> 'amr') = 'array' then v_jwt -> 'amr' else '[]' end) m
  where m ->> 'method' = 'totp' and m ->> 'timestamp' ~ '^\d{1,12}(\.\d+)?$';

  select (c.value_json #>> '{}')::int into v_minutes
  from public.app_config c where c.key = 'staff_step_up_minutes';

  if v_passed_at is null
     or v_passed_at < now() - make_interval(mins => coalesce(v_minutes, 15)) then
    raise exception 'STAFF_STEP_UP_REQUIRED' using errcode = 'PT401';
  end if;

  return v_staff.role;
end;
$$;
revoke all on function private.require_staff(public.staff_role[]) from public, anon, authenticated, service_role;

-- Writes the caller's audit entry, or fails the whole call with AUDIT_UNAVAILABLE (R06): the
-- caller then shows nothing and changes nothing, because it all runs in one transaction.
create function private.audit_first(
  p_action text,
  p_subject_type text,
  p_subject_id uuid,
  p_report_id uuid default null,
  p_metadata jsonb default '{}'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  return private.write_audit(p_action, p_subject_type, p_subject_id, p_report_id, p_metadata);
exception when others then
  raise exception 'AUDIT_UNAVAILABLE' using errcode = 'PT503';
end;
$$;
revoke all on function private.audit_first(text, text, uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- Break-glass grants ----------------------------------------------------------------------------
-- Emergency, read-only access by an admin to one named case, for at most an hour, with an
-- incident ID and a written reason (Security & Access 5.5, P16). Starting one emails the owner
-- (ops_alerts below) and is in the audit log for the second developer to review afterwards.
create table private.break_glass_grants (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff (auth_user_id) on delete restrict,
  report_id uuid not null references public.reports (id) on delete restrict,
  incident_id text not null check (incident_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'),
  reason text not null check (char_length(btrim(reason)) between 20 and 1000),
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz,
  check (expires_at > started_at and expires_at <= started_at + interval '60 minutes'),
  check (ended_at is null or ended_at >= started_at)
);
create index break_glass_grants_active_idx on private.break_glass_grants (staff_id, report_id)
  where ended_at is null;
alter table private.break_glass_grants enable row level security;
revoke all on private.break_glass_grants from public, anon, authenticated;

-- Case takeovers ------------------------------------------------------------------------------
-- A moderator asks for a case assigned to someone else; an admin approves or rejects it (R07:
-- reassignment only through the admin process).
create table private.case_takeovers (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete restrict,
  requested_by uuid not null references public.staff (auth_user_id) on delete restrict,
  reason text not null check (char_length(btrim(reason)) between 10 and 500),
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected')),
  decided_by uuid references public.staff (auth_user_id) on delete restrict,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'requested') = (decided_by is null)),
  check (decided_by is null or decided_by <> requested_by)
);
create unique index case_takeovers_one_open_key on private.case_takeovers (report_id, requested_by)
  where status = 'requested';
alter table private.case_takeovers enable row level security;
revoke all on private.case_takeovers from public, anon, authenticated;

-- Alerts to the owner ---------------------------------------------------------------------------
-- A queue the ops-alerts Edge Function empties by email (Resend). Payloads hold IDs and times
-- only: never a reason, a name or case contents.
create table private.ops_alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('break_glass')),
  payload jsonb not null,
  created_at timestamptz not null default now(),
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text check (last_error is null or last_error ~ '^[a-z0-9_]{1,40}$')
);
create index ops_alerts_pending_idx on private.ops_alerts (next_attempt_at) where sent_at is null;
alter table private.ops_alerts enable row level security;
revoke all on private.ops_alerts from public, anon, authenticated;

-- Case access ---------------------------------------------------------------------------------
-- Returns null for the assigned moderator, or the grant ID for an admin's break-glass read.
create function private.case_access(p_report uuid, p_read_only boolean)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role public.staff_role;
  v_assigned uuid;
  v_grant uuid;
begin
  v_role := private.require_staff(
    case when p_read_only then array['moderator', 'admin']::public.staff_role[]
         else array['moderator']::public.staff_role[] end);

  select r.assigned_to into v_assigned from public.reports r where r.id = p_report;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  if v_role = 'moderator' then
    if v_assigned is distinct from (select auth.uid()) then
      raise exception 'CASE_ASSIGNED_ELSEWHERE' using errcode = 'PT403';
    end if;
    return null;
  end if;

  select g.id into v_grant from private.break_glass_grants g
  where g.staff_id = (select auth.uid()) and g.report_id = p_report
    and g.ended_at is null and g.expires_at > now()
  order by g.expires_at desc limit 1;
  if v_grant is null then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  return v_grant;
end;
$$;
revoke all on function private.case_access(uuid, boolean) from public, anon, authenticated, service_role;

-- The queue -----------------------------------------------------------------------------------
-- Open cases a moderator may take or already holds, urgent first, then by deadline. No
-- evidence and no reporter: just enough to choose a case.
create function public.case_queue()
returns table (
  id uuid,
  reason public.report_reason,
  urgency text,
  status public.report_status,
  assigned_to_me boolean,
  sla_due_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_staff(array['moderator']::public.staff_role[]);
  return query
    select r.id, r.reason, r.urgency, r.status, r.assigned_to is not null, r.sla_due_at, r.created_at
    from public.reports r
    where r.status in ('new', 'in_review')
      and (r.assigned_to is null or r.assigned_to = (select auth.uid()))
    order by (r.urgency = 'urgent') desc, r.sla_due_at, r.created_at;
end;
$$;

-- Taking an unassigned case. Calling it again for one's own case changes nothing.
create function public.claim_case(p_report uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.reports%rowtype;
begin
  perform private.require_staff(array['moderator']::public.staff_role[]);
  select * into v_report from public.reports r where r.id = p_report for update;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  elsif v_report.assigned_to = (select auth.uid()) then
    return;
  elsif v_report.status = 'resolved' then
    raise exception 'CASE_CLOSED' using errcode = 'PT409';
  elsif v_report.assigned_to is not null then
    raise exception 'CASE_ASSIGNED_ELSEWHERE' using errcode = 'PT403';
  end if;

  perform private.audit_first('case.claim', 'report', p_report, p_report);
  update public.reports
  set assigned_to = (select auth.uid()),
      status = case when status = 'new' then 'in_review'::public.report_status else status end
  where id = p_report;
end;
$$;

-- Opening a case. The audit entry is written first; if it cannot be, nothing is returned.
-- The reporter is never included. Evidence past its expiry is left out; how the payload is
-- protected and opened is FT-047, so it is returned as stored (base64).
create function public.case_for_review(p_report uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grant uuid;
  v_case jsonb;
begin
  v_grant := private.case_access(p_report, true);
  perform private.audit_first('case.view', 'report', p_report, p_report,
    case when v_grant is null then '{}'::jsonb
         else jsonb_build_object('via', 'break_glass', 'grant_id', v_grant) end);

  select jsonb_build_object(
    'id', r.id,
    'reason', r.reason,
    'urgency', r.urgency,
    'status', r.status,
    'sla_due_at', r.sla_due_at,
    'created_at', r.created_at,
    'reported_member_id', r.reported_member_id,
    'reported_message_id', r.reported_message_id,
    'reported_event_id', r.reported_event_id,
    'read_only', v_grant is not null,
    'evidence', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id,
               'kind', e.evidence_kind,
               'context_count', e.context_count,
               'key_version', e.key_version,
               'payload', encode(e.payload, 'base64'),
               'expires_at', e.expires_at) order by e.created_at)
      from public.report_evidence e
      where e.report_id = r.id and e.expires_at > now()), '[]'::jsonb))
  into v_case
  from public.reports r where r.id = p_report;
  return v_case;
end;
$$;

-- Recording a decision on one's own case. Permanent bans need a second approver (SEC-07),
-- which arrives with enforcement (FT-053). Escalating hands the case back to the queue.
create function public.decide_case(
  p_report uuid,
  p_action public.moderation_action,
  p_reason_note text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.report_status;
  v_action_id uuid;
begin
  perform private.require_staff(array['moderator']::public.staff_role[]);
  select r.status into v_status from public.reports r where r.id = p_report for update;
  perform private.case_access(p_report, false);

  if p_action is null or coalesce(btrim(p_reason_note), '') = '' or char_length(p_reason_note) > 2000 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  elsif p_action = 'ban' then
    raise exception 'SECOND_APPROVAL_REQUIRED' using errcode = 'PT403';
  elsif v_status = 'resolved' then
    raise exception 'CASE_CLOSED' using errcode = 'PT409';
  end if;

  perform private.audit_first('case.decide', 'report', p_report, p_report,
    jsonb_build_object('action', p_action));

  insert into public.moderator_actions (report_id, staff_id, action, reason_note)
  values (p_report, (select auth.uid()), p_action, btrim(p_reason_note))
  returning id into v_action_id;

  update public.reports
  set status = case when p_action = 'escalate' then 'in_review'::public.report_status
                    else 'resolved'::public.report_status end,
      resolved_at = case when p_action = 'escalate' then null else now() end,
      assigned_to = case when p_action = 'escalate' then null else assigned_to end
  where id = p_report;
  return v_action_id;
end;
$$;

-- Takeovers -----------------------------------------------------------------------------------
create function public.request_case_takeover(p_report uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.reports%rowtype;
  v_id uuid;
begin
  perform private.require_staff(array['moderator']::public.staff_role[]);
  if coalesce(char_length(btrim(p_reason)), 0) not between 10 and 500 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  select * into v_report from public.reports r where r.id = p_report;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  elsif v_report.status = 'resolved' then
    raise exception 'CASE_CLOSED' using errcode = 'PT409';
  elsif v_report.assigned_to is null or v_report.assigned_to = (select auth.uid()) then
    -- Nothing to take over: an unassigned case is claimed, one's own case is already open.
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  perform private.audit_first('case.takeover_request', 'report', p_report, p_report);
  insert into private.case_takeovers (report_id, requested_by, reason)
  values (p_report, (select auth.uid()), btrim(p_reason))
  on conflict (report_id, requested_by) where status = 'requested' do nothing
  returning id into v_id;
  if v_id is null then
    select t.id into v_id from private.case_takeovers t
    where t.report_id = p_report and t.requested_by = (select auth.uid()) and t.status = 'requested';
  end if;
  return v_id;
end;
$$;

-- Open takeover requests, for an admin to decide.
create function public.list_case_takeovers()
returns table (id uuid, report_id uuid, requested_by uuid, reason text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  return query
    select t.id, t.report_id, t.requested_by, t.reason, t.created_at
    from private.case_takeovers t where t.status = 'requested' order by t.created_at;
end;
$$;

create function public.decide_case_takeover(p_takeover uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_takeover private.case_takeovers%rowtype;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if p_approve is null then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  select * into v_takeover from private.case_takeovers t
  where t.id = p_takeover and t.status = 'requested' for update;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;
  -- The moderator must still be able to take the case (P11).
  if p_approve and not exists (
       select 1 from public.staff s
       where s.auth_user_id = v_takeover.requested_by and s.active and s.role = 'moderator'
         and s.mfa_enrolled_at is not null) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;

  perform private.audit_first(
    case when p_approve then 'case.takeover_approve' else 'case.takeover_reject' end,
    'report', v_takeover.report_id, v_takeover.report_id,
    jsonb_build_object('takeover_id', v_takeover.id, 'requested_by', v_takeover.requested_by));

  if p_approve then
    update public.reports
    set assigned_to = v_takeover.requested_by,
        status = case when status = 'new' then 'in_review'::public.report_status else status end
    where id = v_takeover.report_id and status <> 'resolved';
    if not found then
      raise exception 'CASE_CLOSED' using errcode = 'PT409';
    end if;
  end if;
  update private.case_takeovers
  set status = case when p_approve then 'approved' else 'rejected' end,
      decided_by = (select auth.uid()), decided_at = now()
  where id = v_takeover.id;
end;
$$;

-- Break-glass ---------------------------------------------------------------------------------
create function public.start_break_glass(
  p_report uuid,
  p_incident_id text,
  p_reason text,
  p_minutes int default 30
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grant uuid;
  v_expires timestamptz;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if coalesce(p_incident_id, '') !~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'
     or coalesce(char_length(btrim(p_reason)), 0) not between 20 and 1000
     or coalesce(p_minutes, 0) not between 5 and 60 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  if not exists (select 1 from public.reports r where r.id = p_report) then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  v_expires := now() + make_interval(mins => p_minutes);
  perform private.audit_first('break_glass.start', 'report', p_report, p_report,
    jsonb_build_object('incident_id', p_incident_id, 'minutes', p_minutes));

  insert into private.break_glass_grants (staff_id, report_id, incident_id, reason, expires_at)
  values ((select auth.uid()), p_report, p_incident_id, btrim(p_reason), v_expires)
  returning id into v_grant;

  insert into private.ops_alerts (kind, payload)
  values ('break_glass', jsonb_build_object(
    'grant_id', v_grant, 'report_id', p_report, 'staff_id', (select auth.uid()),
    'incident_id', p_incident_id, 'expires_at', v_expires));

  return jsonb_build_object('grant_id', v_grant, 'expires_at', v_expires);
end;
$$;

create function public.end_break_glass(p_grant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report uuid;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  select g.report_id into v_report from private.break_glass_grants g
  where g.id = p_grant and g.staff_id = (select auth.uid()) and g.ended_at is null for update;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;
  perform private.audit_first('break_glass.end', 'report', v_report, v_report,
    jsonb_build_object('grant_id', p_grant));
  update private.break_glass_grants set ended_at = least(now(), expires_at) where id = p_grant;
end;
$$;

-- Staff functions run under the caller's own session; signed-out callers cannot reach them.
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.case_queue()',
    'public.claim_case(uuid)',
    'public.case_for_review(uuid)',
    'public.decide_case(uuid, public.moderation_action, text)',
    'public.request_case_takeover(uuid, text)',
    'public.list_case_takeovers()',
    'public.decide_case_takeover(uuid, boolean)',
    'public.start_break_glass(uuid, text, text, int)',
    'public.end_break_glass(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;

-- Sending alerts --------------------------------------------------------------------------------
-- Called only by the ops-alerts Edge Function with the server key. Hands out up to p_limit due
-- alerts; each try pushes the next one back (1, 2, 4 ... minutes, at most an hour), so a
-- crashed send is retried. After 10 tries an alert stays unsent for an operator to look at.
create function public.claim_ops_alerts(p_limit int default 10)
returns table (id uuid, kind text, payload jsonb, attempts int)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update private.ops_alerts a
    set attempts = a.attempts + 1,
        next_attempt_at = now() + least(interval '60 minutes', make_interval(mins => power(2, a.attempts)::int))
    where a.id in (
      select q.id from private.ops_alerts q
      where q.sent_at is null and q.next_attempt_at <= now() and q.attempts < 10
      order by q.created_at
      limit greatest(1, least(coalesce(p_limit, 10), 50))
      for update skip locked)
    returning a.id, a.kind, a.payload, a.attempts;
end;
$$;

-- Marks one alert sent (p_error null) or records why it was not (a short code, never text from
-- the email provider).
create function public.complete_ops_alert(p_id uuid, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_error is not null and p_error !~ '^[a-z0-9_]{1,40}$' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  update private.ops_alerts
  set sent_at = case when p_error is null then now() else sent_at end,
      last_error = p_error
  where id = p_id and sent_at is null;
end;
$$;
revoke all on function public.claim_ops_alerts(int) from public, anon, authenticated;
revoke all on function public.complete_ops_alert(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_ops_alerts(int) to service_role;
grant execute on function public.complete_ops_alert(uuid, text) to service_role;

-- Every minute, if an alert is due, wake the ops-alerts Edge Function. Its address and secret
-- live in Vault ('project_url', 'ops_alerts_secret'), set once per environment; until they are,
-- nothing is called and alerts wait in the queue.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create function private.dispatch_ops_alerts()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (select 1 from private.ops_alerts a
                 where a.sent_at is null and a.next_attempt_at <= now() and a.attempts < 10) then
    return;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'project_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'ops_alerts_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/ops-alerts',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
end;
$$;
revoke all on function private.dispatch_ops_alerts() from public, anon, authenticated, service_role;

select cron.schedule('dispatch-ops-alerts', '* * * * *', 'select private.dispatch_ops_alerts()');
