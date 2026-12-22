-- Spark and Elite through store billing (FT-056; PRD F1, F2, F5; TRD 4.8 subscriptions and
-- entitlements, 5 revenuecat-webhook; Security & Access 5.2, S02, S03).
--
-- The plan is decided here, only from RevenueCat's current state. After every verified webhook,
-- and when a member's app asks after a purchase or restore, an Edge Function fetches the member's
-- state from RevenueCat with the secret key and calls public.apply_store_state with it
-- (supabase/functions/_shared/store-plan.ts). The app can never set a plan, and an event's own
-- fields never set one either, so duplicates, late or out-of-order events, refunds and transfers
-- all end in RevenueCat's current answer.
--
-- entitlements is what every feature reads (private.member_tier). subscriptions is the purchase
-- history for the plans screen.

-- 1. Saving the current state ---------------------------------------------------------------
-- p_state (built by storeStateFrom in _shared/store-plan.ts):
--   {"checked_at": "...",
--    "entitlement": {"tier": "elite", "status": "active", "valid_until": "...", "product_id": "elite_month"} | null,
--    "subscriptions": [{"product_id", "tier", "term", "store", "status", "period_start",
--                       "current_period_end", "will_renew"}]}
--
-- One member at a time. An answer older than the last one saved is ignored, so two checks that
-- finish out of order cannot put an older plan back. Returns the plan now in force ('free',
-- 'spark' or 'elite'), or null if there is no such member.
--
-- p_event is RevenueCat's ID for the webhook event that led to this check, or null when the
-- member's app asked (sync-plan). It is kept on the purchases it touched
-- (subscriptions.last_webhook_event_id) and in the plan.changed audit entry, so every change can
-- be traced to the event that caused it (FT-058).
--
-- RevenueCat's subscriber reply has no original transaction ID, so a purchase is keyed by member
-- and product ('rc:<member>:<product>'): a renewal updates the same row, and a product that no
-- longer appears (it expired long ago, or was transferred away) is marked expired.
create function public.apply_store_state(p_member uuid, p_state jsonb, p_event text default null)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_checked timestamptz;
  v_last timestamptz;
  v_before public.plan_tier;
  v_tier public.plan_tier;
  v_ent jsonb := p_state -> 'entitlement';
  v_keys text[] := '{}';
  v_sub jsonb;
  v_key text;
  v_source uuid;
  v_event uuid;
begin
  if p_member is null or jsonb_typeof(p_state) is distinct from 'object'
     or jsonb_typeof(p_state -> 'subscriptions') is distinct from 'array'
     or jsonb_array_length(p_state -> 'subscriptions') > 50
     or jsonb_typeof(v_ent) not in ('object', 'null')
     or (jsonb_typeof(v_ent) = 'object' and (
           v_ent ->> 'tier' is null or v_ent ->> 'tier' not in ('spark', 'elite')
           or v_ent ->> 'status' is null or v_ent ->> 'status' not in ('active', 'grace'))) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  begin
    v_checked := (p_state ->> 'checked_at')::timestamptz;
  exception when others then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end;
  if v_checked is null or v_checked > now() + interval '5 minutes' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  if not exists (select 1 from public.members m where m.id = p_member) then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('store-plan:' || p_member::text, 0));

  if p_event is not null then
    select w.id into v_event from public.webhook_events w
     where w.provider = 'revenuecat' and w.provider_event_id = p_event;
  end if;

  select e.last_synced_at, e.tier into v_last, v_before
    from public.entitlements e where e.member_id = p_member;
  if found and v_checked < v_last then
    return private.member_tier(p_member)::text;
  end if;

  -- The purchase history.
  for v_sub in select * from jsonb_array_elements(p_state -> 'subscriptions') loop
    v_key := 'rc:' || p_member::text || ':' || (v_sub ->> 'product_id');
    begin
      insert into public.subscriptions as s
        (member_id, product_id, tier, term, store, original_transaction_id, status,
         period_start, current_period_end, will_renew, last_webhook_event_id)
      values (p_member, v_sub ->> 'product_id', (v_sub ->> 'tier')::public.plan_tier,
              v_sub ->> 'term', (v_sub ->> 'store')::public.store_kind, v_key,
              (v_sub ->> 'status')::public.subscription_status,
              (v_sub ->> 'period_start')::timestamptz, (v_sub ->> 'current_period_end')::timestamptz,
              (v_sub ->> 'will_renew')::boolean, v_event)
      on conflict (store, original_transaction_id) do update
        set tier = excluded.tier, term = excluded.term, status = excluded.status,
            period_start = excluded.period_start,
            current_period_end = excluded.current_period_end,
            will_renew = excluded.will_renew,
            last_webhook_event_id = coalesce(excluded.last_webhook_event_id, s.last_webhook_event_id);
    exception
      when check_violation or not_null_violation or invalid_text_representation
           or invalid_datetime_format or datetime_field_overflow then
        raise exception 'INVALID_REQUEST' using errcode = 'PT422';
    end;
    v_keys := v_keys || v_key;
  end loop;

  update public.subscriptions s
     set status = 'expired', will_renew = false,
         last_webhook_event_id = coalesce(v_event, s.last_webhook_event_id)
   where s.member_id = p_member
     and not (s.original_transaction_id = any (v_keys))
     and s.status in ('active', 'grace', 'canceled_but_active');

  -- The plan in force.
  if jsonb_typeof(v_ent) = 'object' then
    v_tier := (v_ent ->> 'tier')::public.plan_tier;
    select s.id into v_source from public.subscriptions s
     where s.member_id = p_member
       and s.original_transaction_id = 'rc:' || p_member::text || ':' || (v_ent ->> 'product_id')
     limit 1;
  else
    v_tier := 'free';
  end if;

  insert into public.entitlements as e
    (member_id, tier, status, valid_until, source_subscription_id, last_synced_at)
  values (p_member, v_tier,
          case when v_tier = 'free' then 'active' else v_ent ->> 'status' end,
          case when v_tier = 'free' then null else (v_ent ->> 'valid_until')::timestamptz end,
          v_source, v_checked)
  on conflict (member_id) do update
    set tier = excluded.tier, status = excluded.status, valid_until = excluded.valid_until,
        source_subscription_id = excluded.source_subscription_id,
        last_synced_at = excluded.last_synced_at;

  -- The current state is in place, so an open request to check it is done.
  delete from private.webhook_reconcile_requests r
   where r.provider = 'revenuecat' and r.subject = p_member::text;

  if v_tier is distinct from coalesce(v_before, 'free') then
    perform private.write_service_audit('store:revenuecat', 'plan.changed', 'member', p_member,
      jsonb_build_object('from', coalesce(v_before, 'free'), 'to', v_tier,
                         'webhook_event_id', v_event,
                         'source', case when p_event is null then 'app' else 'webhook' end));
  end if;
  return private.member_tier(p_member)::text;
end;
$$;
revoke all on function public.apply_store_state(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.apply_store_state(uuid, jsonb, text) to service_role;

-- 2. When RevenueCat cannot be reached ------------------------------------------------------
-- The webhook answers 500 so RevenueCat delivers the event again, but RevenueCat stops after about
-- 80 minutes and the event itself is already recorded as processed. So each member whose plan
-- could not be fetched also gets a state check, which FT-058's job works through.
alter table private.webhook_reconcile_requests
  drop constraint webhook_reconcile_requests_reason_check,
  add constraint webhook_reconcile_requests_reason_check
    check (reason in ('out_of_order', 'stale', 'transfer', 'apply_failed', 'lookup_failed'));

create function public.request_store_check(p_members text[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_members is null or cardinality(p_members) > 21
     or exists (select 1 from unnest(p_members) m where coalesce(btrim(m), '') = '' or char_length(m) > 200) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  insert into private.webhook_reconcile_requests (provider, subject, reason)
  select 'revenuecat', m, 'lookup_failed' from unnest(p_members) m group by m
  on conflict (provider, subject) do update
    set reason = excluded.reason, requested_at = now();
end;
$$;
revoke all on function public.request_store_check(text[]) from public, anon, authenticated;
grant execute on function public.request_store_check(text[]) to service_role;

