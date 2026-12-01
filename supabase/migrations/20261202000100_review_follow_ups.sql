-- Follow-ups from the post-merge reviews of #16 and #17.
--
-- 1. Webhook ordering (FT-056 groundwork): an event older than one that failed for the same subject
--    is superseded, not applied. A failed event queues a state check, and the state that check puts
--    in place must not be overwritten by an older event that arrives late.
-- 2. Case takeovers (FT-011): approving one request closes the other open requests for the same
--    case, so a second approval cannot move it away from the moderator who just got it.
--
-- Both functions keep their signatures, so their grants carry over.

create or replace function public.receive_webhook_event(
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_subject text,
  p_occurred_at timestamptz,
  p_payload_hash text,
  p_also_affects text[] default '{}'
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_latest timestamptz;
  v_service text := 'webhook:' || p_provider;
  v_outcome text;
  v_others text[];
  v_subject text;
  v_error text;
begin
  if p_provider is null or p_provider not in ('revenuecat', 'age_check')
     or coalesce(btrim(p_event_id), '') = ''
     or coalesce(btrim(p_event_type), '') = ''
     or coalesce(btrim(p_subject), '') = ''
     or p_occurred_at is null
     or coalesce(p_payload_hash, '') !~ '^[0-9a-f]{64}$'
     -- A few minutes of clock difference is normal; an event from the future is not.
     or p_occurred_at > now() + interval '5 minutes'
     or coalesce(cardinality(p_also_affects), 0) > 20
     or exists (select 1 from unnest(p_also_affects) s
                where coalesce(btrim(s), '') = '' or char_length(s) > 200) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  select coalesce(array_agg(distinct s order by s), '{}') into v_others
  from unnest(coalesce(p_also_affects, '{}')) s
  where s <> p_subject;

  -- Events about the same member or session are handled one at a time, so ordering holds.
  -- Every member the event names is locked, always in the same order, so two transfers between
  -- the same members cannot deadlock.
  for v_subject in
    select s from unnest(array_append(v_others, p_subject)) s group by s order by s
  loop
    perform pg_advisory_xact_lock(hashtextextended('webhook:' || p_provider || ':' || v_subject, 0));
  end loop;

  insert into public.webhook_events
    (provider, provider_event_id, payload_hash, event_type, subject, occurred_at, status)
  values (p_provider, p_event_id, p_payload_hash, p_event_type, p_subject, p_occurred_at, 'processing')
  on conflict (provider, provider_event_id) do nothing
  returning id into v_id;

  -- Seen before: one state change and one audit entry already exist.
  if v_id is null then
    return 'duplicate';
  end if;

  -- The newest event already handled for this subject. A failed one counts too: its state check
  -- (FT-058) puts the provider's current state in place, so an older event must not apply after it.
  select max(occurred_at) into v_latest
  from public.webhook_events
  where provider = p_provider and subject = p_subject and status in ('processed', 'failed');

  if p_occurred_at < now() - interval '1 day' then
    v_outcome := 'stale';
  elsif v_latest is not null and p_occurred_at < v_latest then
    v_outcome := 'superseded';
  else
    v_outcome := 'processed';
  end if;

  if v_outcome = 'processed' then
    begin
      perform private.apply_webhook_event(v_id, p_provider, p_event_type, p_subject);
    exception when others then
      -- Undo only what applying did, keep the event, and ask the provider what is true now.
      v_outcome := 'failed';
      v_error := sqlstate;
    end;
  end if;

  if v_outcome <> 'processed' then
    -- Never apply an old state over a newer one, or leave a failed one behind.
    insert into private.webhook_reconcile_requests (provider, subject, reason, last_event_id)
    values (p_provider, p_subject,
            case v_outcome when 'stale' then 'stale' when 'failed' then 'apply_failed'
                           else 'out_of_order' end,
            v_id)
    on conflict (provider, subject) do update
      set reason = excluded.reason, last_event_id = excluded.last_event_id, requested_at = now();
  end if;

  -- Whatever happened to the event itself, the other members it names are checked.
  insert into private.webhook_reconcile_requests (provider, subject, reason, last_event_id)
  select p_provider, s, 'transfer', v_id from unnest(v_others) s
  on conflict (provider, subject) do update
    set reason = excluded.reason, last_event_id = excluded.last_event_id, requested_at = now();

  update public.webhook_events
  set status = v_outcome, processed_at = now(), error_code = v_error
  where id = v_id;
  perform private.write_service_audit(v_service, 'webhook.' || v_outcome, 'webhook_event', v_id,
    jsonb_build_object('event_type', p_event_type, 'also_affects', cardinality(v_others)));
  return v_outcome;
end;
$$;

create or replace function public.decide_case_takeover(p_takeover uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_takeover private.case_takeovers%rowtype;
  v_closed int := 0;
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

  -- Lock the case's other open requests now, so none can be approved alongside this one.
  if p_approve then
    perform 1 from private.case_takeovers t
    where t.report_id = v_takeover.report_id and t.status = 'requested' and t.id <> v_takeover.id
    for update;
    get diagnostics v_closed = row_count;
  end if;

  perform private.audit_first(
    case when p_approve then 'case.takeover_approve' else 'case.takeover_reject' end,
    'report', v_takeover.report_id, v_takeover.report_id,
    jsonb_build_object('takeover_id', v_takeover.id, 'requested_by', v_takeover.requested_by,
                       'other_requests_closed', v_closed));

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
  -- One approval settles who has the case: the other open requests for it are closed, so a later
  -- approval cannot move it away from the moderator who just got it.
  if p_approve then
    update private.case_takeovers
    set status = 'rejected', decided_by = (select auth.uid()), decided_at = now()
    where report_id = v_takeover.report_id and status = 'requested' and id <> v_takeover.id;
  end if;
end;
$$;
