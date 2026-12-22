-- Report evidence protection, retention and purge (FT-047; TRD 4.7 report_evidence and TRD-03;
-- Security & Access 4.5, 5.3, 5.4, 8.1; FD-004).
--
-- Evidence is a minimal snapshot (a profile, an event, or a reported message with at most ten
-- around it). It is encrypted the moment it is captured and only ever decrypted inside
-- case_for_review, after the moderator's role, assignment, fresh authenticator step and audit
-- entry have all been checked. Nobody reads the table directly: not members, not staff, not
-- the moderation page.
--
-- The key: a random 256-bit key per environment, made inside Supabase Vault by this migration.
-- Nobody ever sees or types it. report_evidence.key_version says which key sealed each row, so
-- a rotation (private.rotate_evidence_key below) can re-seal everything without a schema change.
-- Until the founder signs off key custody (FD-004), nothing member-facing may call the evidence
-- "encrypted" (FD-006).
--
-- Retention (approved starting values, Security & Access 8.1): kept while the case is open or
-- appealed, then 90 days after the final decision if dismissed, 12 months for a warning or a
-- hold, up to 24 months for serious or urgent cases, or longer under a documented legal hold.
-- A daily job deletes what has run out.

-- Keys ------------------------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets s where s.name = 'evidence_key_v1') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'base64'),
      'evidence_key_v1',
      'Report evidence key, version 1 (FT-047). Made inside the database; never copy it out.');
  end if;
end;
$$;

-- Which key seals new evidence, and how long each kind is kept. Staff-only settings: the member
-- policy on app_config does not expose them.
insert into public.app_config (key, value_json) values
  ('evidence_key_version', '"v1"'),
  ('evidence_retention_days', '{"dismissed": 90, "warning_or_hold": 365, "serious_or_urgent": 730}');

alter table public.report_evidence
  add constraint report_evidence_key_version_check check (key_version ~ '^v[0-9]{1,4}$');

-- The key for one version, or EVIDENCE_KEY_UNAVAILABLE. Never returned to any caller.
create function private.evidence_key(p_version text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text;
begin
  if coalesce(p_version, '') ~ '^v[0-9]{1,4}$' then
    select s.decrypted_secret into v_key
    from vault.decrypted_secrets s where s.name = 'evidence_key_' || p_version;
  end if;
  if v_key is null then
    raise exception 'EVIDENCE_KEY_UNAVAILABLE' using errcode = 'PT503';
  end if;
  return v_key;
end;
$$;
revoke all on function private.evidence_key(text) from public, anon, authenticated, service_role;

create function private.evidence_retention_days(p_tier text)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select (c.value_json ->> p_tier)::int from public.app_config c
      where c.key = 'evidence_retention_days'),
    case p_tier when 'dismissed' then 90 when 'warning_or_hold' then 365 else 730 end);
$$;
revoke all on function private.evidence_retention_days(text) from public, anon, authenticated, service_role;

-- Sealing and opening ----------------------------------------------------------------------------
-- No compression before encryption, so a payload's size says nothing about its contents.
create function private.seal_evidence(p_content text, p_version text)
returns bytea
language sql
stable
security definer
set search_path = ''
as $$
  select extensions.pgp_sym_encrypt(p_content, private.evidence_key(p_version),
                                    'cipher-algo=aes256, compress-algo=0');
$$;
revoke all on function private.seal_evidence(text, text) from public, anon, authenticated, service_role;

create function private.open_evidence(p_payload bytea, p_version text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text := private.evidence_key(p_version);
begin
  return extensions.pgp_sym_decrypt(p_payload, v_key)::jsonb;
exception when others then
  -- Never pass on the error text: it can quote the payload.
  raise exception 'EVIDENCE_KEY_UNAVAILABLE' using errcode = 'PT503';
end;
$$;
revoke all on function private.open_evidence(bytea, text) from public, anon, authenticated, service_role;

-- Capturing evidence. Called only by the reporting functions (create_report, FT-049) in the same
-- step as the report itself. Until the case is decided it carries the longest expiry; the purge
-- never touches an open or appealed case either way.
create function private.capture_evidence(
  p_report uuid,
  p_kind text,
  p_content jsonb,
  p_context_count int default 0
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_created timestamptz;
  v_version text;
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('profile_snapshot', 'message_context', 'event_snapshot')
     or p_content is null or jsonb_typeof(p_content) <> 'object'
     or coalesce(p_context_count, -1) not between 0 and 10
     or (p_kind <> 'message_context' and p_context_count <> 0)
     or octet_length(p_content::text) > 65536 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  select r.created_at into v_created from public.reports r where r.id = p_report;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  select c.value_json #>> '{}' into v_version from public.app_config c where c.key = 'evidence_key_version';

  insert into public.report_evidence (report_id, evidence_kind, payload, key_version, context_count, expires_at)
  values (p_report, p_kind, private.seal_evidence(p_content::text, v_version), v_version, p_context_count,
          v_created + make_interval(days => private.evidence_retention_days('serious_or_urgent')))
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function private.capture_evidence(uuid, text, jsonb, int) from public, anon, authenticated, service_role;

-- Retention after a decision -----------------------------------------------------------------------
-- Every decision on a case re-dates its evidence from the latest decision, using the strictest
-- tier any decision, the urgency or a hold calls for:
--   dismissed (90 days): dismiss;
--   warning or hold (12 months): warn, remove_content, reinstate, or any report that placed a hold;
--   serious or urgent (24 months): suspend, ban, or any urgent report.
-- Escalating is not a decision: it hands the case back and changes nothing here.
create function private.refresh_evidence_expiry(p_report uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_decided timestamptz;
  v_rank int;
  v_floor int;
begin
  select max(a.created_at),
         max(case a.action
               when 'dismiss' then 1
               when 'warn' then 2 when 'remove_content' then 2 when 'reinstate' then 2
               when 'suspend' then 3 when 'ban' then 3 end)
    into v_decided, v_rank
  from public.moderator_actions a
  where a.report_id = p_report and a.action <> 'escalate';
  if v_decided is null then
    return;
  end if;

  select case when r.urgency = 'urgent' then 3
              when exists (select 1 from public.member_holds h where h.report_id = r.id) then 2
              else 1 end
    into v_floor
  from public.reports r where r.id = p_report;

  update public.report_evidence e
  set expires_at = v_decided + make_interval(days => private.evidence_retention_days(
        case greatest(v_rank, v_floor)
          when 1 then 'dismissed' when 2 then 'warning_or_hold' else 'serious_or_urgent' end))
  where e.report_id = p_report;
end;
$$;
revoke all on function private.refresh_evidence_expiry(uuid) from public, anon, authenticated, service_role;

create function private.moderator_actions_date_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.refresh_evidence_expiry(new.report_id);
  return null;
end;
$$;
revoke all on function private.moderator_actions_date_evidence() from public, anon, authenticated, service_role;
create trigger moderator_actions_date_evidence after insert on public.moderator_actions
  for each row execute function private.moderator_actions_date_evidence();

-- Legal holds -------------------------------------------------------------------------------------
-- A documented reason to keep a case's evidence past its date (Security & Access 8.1). Only an
-- admin places or lifts one, with an incident ID and a written reason, and both are audited.
create table private.evidence_legal_holds (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete restrict,
  incident_id text not null check (incident_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'),
  reason text not null check (char_length(btrim(reason)) between 20 and 1000),
  placed_by uuid not null references public.staff (auth_user_id) on delete restrict,
  placed_at timestamptz not null default now(),
  lifted_by uuid references public.staff (auth_user_id) on delete restrict,
  lifted_at timestamptz,
  check ((lifted_at is null) = (lifted_by is null)),
  check (lifted_at is null or lifted_at >= placed_at)
);
create unique index evidence_legal_holds_active_key on private.evidence_legal_holds (report_id)
  where lifted_at is null;
alter table private.evidence_legal_holds enable row level security;
revoke all on private.evidence_legal_holds from public, anon, authenticated;

create function public.place_evidence_legal_hold(p_report uuid, p_incident_id text, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  if coalesce(p_incident_id, '') !~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'
     or coalesce(char_length(btrim(p_reason)), 0) not between 20 and 1000 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  if not exists (select 1 from public.reports r where r.id = p_report) then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  select h.id into v_id from private.evidence_legal_holds h
  where h.report_id = p_report and h.lifted_at is null;
  if v_id is not null then
    return v_id;
  end if;

  perform private.audit_first('evidence.legal_hold_place', 'report', p_report, p_report,
    jsonb_build_object('incident_id', p_incident_id));
  insert into private.evidence_legal_holds (report_id, incident_id, reason, placed_by)
  values (p_report, p_incident_id, btrim(p_reason), (select auth.uid()))
  returning id into v_id;
  return v_id;
end;
$$;

create function public.lift_evidence_legal_hold(p_hold uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report uuid;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  select h.report_id into v_report from private.evidence_legal_holds h
  where h.id = p_hold and h.lifted_at is null for update;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;
  perform private.audit_first('evidence.legal_hold_lift', 'report', v_report, v_report,
    jsonb_build_object('hold_id', p_hold));
  update private.evidence_legal_holds
  set lifted_at = now(), lifted_by = (select auth.uid())
  where id = p_hold;
end;
$$;

revoke all on function public.place_evidence_legal_hold(uuid, text, text) from public, anon;
revoke all on function public.lift_evidence_legal_hold(uuid) from public, anon;
grant execute on function public.place_evidence_legal_hold(uuid, text, text) to authenticated;
grant execute on function public.lift_evidence_legal_hold(uuid) to authenticated;

-- Opening a case ------------------------------------------------------------------------------------
-- As before (FT-011, founder decisions), but the assigned moderator now gets the opened snapshot
-- instead of the stored bytes. It is opened only after the audit entry is written; if a key is
-- missing the whole call fails, so the view is not recorded as having shown anything.
create or replace function public.case_for_review(p_report uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grant uuid;
  v_case jsonb;
  v_evidence jsonb;
begin
  v_grant := private.case_access(p_report, true);
  perform private.audit_first('case.view', 'report', p_report, p_report,
    case when v_grant is null then '{}'::jsonb
         else jsonb_build_object('via', 'break_glass', 'grant_id', v_grant) end);

  if v_grant is null then
    -- The assigned moderator sees the evidence itself.
    select jsonb_build_object('evidence', coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id,
             'kind', e.evidence_kind,
             'context_count', e.context_count,
             'content', private.open_evidence(e.payload, e.key_version),
             'expires_at', e.expires_at) order by e.created_at), '[]'::jsonb))
      into v_evidence
      from public.report_evidence e
     where e.report_id = p_report and e.expires_at > now();
  else
    -- Break-glass: how many items there are and when each expires, nothing else.
    select jsonb_build_object(
             'evidence_count', count(*),
             'evidence_expires_at', coalesce(jsonb_agg(e.expires_at order by e.expires_at),
                                             '[]'::jsonb))
      into v_evidence
      from public.report_evidence e
     where e.report_id = p_report and e.expires_at > now();
  end if;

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
    'read_only', v_grant is not null) || v_evidence
  into v_case
  from public.reports r where r.id = p_report;
  return v_case;
end;
$$;

-- The purge -----------------------------------------------------------------------------------------
-- Each run is recorded with a count and, if it failed, a short code (never error text). A failed
-- run deletes nothing and the next day's run tries again.
create table private.evidence_purge_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  purged int check (purged >= 0),
  error_code text check (error_code is null or error_code ~ '^[a-z0-9_]{1,40}$')
);
alter table private.evidence_purge_runs enable row level security;
revoke all on private.evidence_purge_runs from public, anon, authenticated;

create function private.purge_expired_evidence()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
  v_count int := 0;
begin
  insert into private.evidence_purge_runs default values returning id into v_run;
  begin
    with gone as (
      delete from public.report_evidence e
      using public.reports r
      where r.id = e.report_id
        and e.expires_at <= now()
        and r.status = 'resolved'
        and not exists (select 1 from private.evidence_legal_holds h
                        where h.report_id = e.report_id and h.lifted_at is null)
      returning 1)
    select count(*)::int into v_count from gone;
    update private.evidence_purge_runs set finished_at = now(), purged = v_count where id = v_run;
  exception when others then
    update private.evidence_purge_runs
    set finished_at = now(), error_code = 'sqlstate_' || lower(sqlstate)
    where id = v_run;
    v_count := 0;
  end;
  return v_count;
end;
$$;
revoke all on function private.purge_expired_evidence() from public, anon, authenticated, service_role;

select cron.schedule('purge-expired-evidence', '17 4 * * *', 'select private.purge_expired_evidence()');

-- Rotating the key -------------------------------------------------------------------------------
-- Run by an operator as the database owner (never through the API): makes the next key in Vault,
-- re-seals every row with it and makes it current, all in one transaction. The old key stays in
-- Vault until the backups that used it have rolled off (about 35 days), then is deleted by hand.
create function private.rotate_evidence_key()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text;
  v_new text;
begin
  select c.value_json #>> '{}' into v_old from public.app_config c
  where c.key = 'evidence_key_version' for update;
  v_new := 'v' || (substr(v_old, 2)::int + 1);
  if exists (select 1 from vault.secrets s where s.name = 'evidence_key_' || v_new) then
    raise exception 'EVIDENCE_KEY_EXISTS' using errcode = 'PT409';
  end if;

  perform vault.create_secret(
    encode(extensions.gen_random_bytes(32), 'base64'),
    'evidence_key_' || v_new,
    'Report evidence key, version ' || substr(v_new, 2) || ' (FT-047). Made inside the database; never copy it out.');

  update public.report_evidence e
  set payload = private.seal_evidence(private.open_evidence(e.payload, e.key_version)::text, v_new),
      key_version = v_new
  where e.key_version <> v_new;

  update public.app_config set value_json = to_jsonb(v_new) where key = 'evidence_key_version';
  return v_new;
end;
$$;
revoke all on function private.rotate_evidence_key() from public, anon, authenticated, service_role;
