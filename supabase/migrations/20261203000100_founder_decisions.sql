-- The founder's answers to the review questions on FT-007, FT-011 and FT-013 (1 December 2026).
--
-- 1. Break-glass reads leave out the evidence. Security & Access 5.5: break-glass is for service
--    recovery, "never routine moderation", and "must not become a way to browse member
--    conversations". An admin on a break-glass grant sees the case and how many evidence items
--    it has and when they expire, never their contents.
-- 2. A member can reserve at most 30 photo slots in any 24 hours, so uploading and removing in a
--    loop cannot run up storage or photo screening (FT-023). No real member comes near it.
-- 3. A phone sign-up whose code was never entered is deleted after 7 days. It holds a phone
--    number and nothing else: no member row, no name, no confirmed email. Recorded in the
--    README's retention notes; Security & Access 8.1 is being updated to match.
-- The fourth answer, no identify() in analytics, needs no change: the app never calls it.

-- 1. Break-glass without evidence ---------------------------------------------------------------
-- Same as in 20261126000300_staff_access.sql, except for what a break-glass read returns.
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
             'key_version', e.key_version,
             'payload', encode(e.payload, 'base64'),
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

-- 2. A daily cap on photo slots ----------------------------------------------------------------
insert into public.app_config (key, value_json) values ('photo_slots_per_day', '30');

-- Same as in 20261123000100_photo_storage.sql, plus the cap. Every reservation counts, whatever
-- happened to the photo afterwards, over the last 24 hours.
create or replace function public.create_photo_slot(p_position smallint)
returns table (photo_id uuid, storage_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_id uuid := gen_random_uuid();
  v_path text;
  v_per_day int;
begin
  if not exists (
    select 1 from public.members m
    where m.id = v_member and m.status in ('pending', 'active') and m.deleted_at is null
  ) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  if p_position is null or p_position not between 1 and 6 then
    raise exception 'INVALID_POSITION' using errcode = 'PT422';
  end if;

  -- One reservation at a time per member, so two taps cannot race for the same slot or the cap.
  perform pg_advisory_xact_lock(hashtextextended(v_member::text, 0));

  select (value_json #>> '{}')::int into v_per_day
    from public.app_config where key = 'photo_slots_per_day';
  if (select count(*) from public.photos p
       where p.member_id = v_member and p.created_at > now() - interval '24 hours')
     >= coalesce(v_per_day, 30) then
    raise exception 'PHOTO_SLOT_LIMIT' using errcode = 'PT429';
  end if;

  -- An unscreened upload in this position is replaced.
  update public.photos
     set moderation_status = 'removed'
   where member_id = v_member and position = p_position and moderation_status = 'uploaded';

  if exists (
    select 1 from public.photos
    where member_id = v_member and position = p_position and moderation_status <> 'removed'
  ) then
    raise exception 'POSITION_TAKEN' using errcode = 'PT409';
  end if;

  v_path := v_member::text || '/' || v_id::text || '.jpg';
  insert into public.photos (id, member_id, storage_path, position)
  values (v_id, v_member, v_path, p_position);

  return query select v_id, v_path;
end;
$$;
revoke all on function public.create_photo_slot(smallint) from public, anon;
grant execute on function public.create_photo_slot(smallint) to authenticated;

-- 3. Unconfirmed phone sign-ups go after 7 days --------------------------------------------------
-- Only a phone sign-up that never got as far as entering its code: phone not confirmed, no
-- member row, no confirmed email, and no other way of signing in (a Google or Apple account,
-- FT-015, is never touched). Deleting the sign-in record also deletes its identities and
-- sessions. Runs daily; returns how many were deleted.
create function private.prune_unconfirmed_sign_ups()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from auth.users u
   where u.phone is not null
     and u.phone_confirmed_at is null
     and u.email_confirmed_at is null
     and u.created_at < now() - interval '7 days'
     and not exists (select 1 from public.members m where m.id = u.id)
     and not exists (select 1 from auth.identities i
                      where i.user_id = u.id and i.provider <> 'phone');
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
revoke all on function private.prune_unconfirmed_sign_ups()
  from public, anon, authenticated, service_role;

select cron.schedule('prune-unconfirmed-sign-ups', '41 3 * * *',
  'select private.prune_unconfirmed_sign_ups()');
