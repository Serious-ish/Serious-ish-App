-- Plan reconciliation (FT-058; TRD 4.8 and 5 revenuecat-webhook; Security & Access 5.2, S02, S03).
--
-- FT-056 saves a member's plan from RevenueCat's current answer after every webhook and after the
-- app's sync-plan call. When that answer can't be had, or an event arrives old, out of order or on
-- someone else's behalf, the member gets a state check (private.webhook_reconcile_requests). This
-- works through them:
--
--   1. Every check can be retried, with a growing wait, and remembers why the last try failed. Once
--      any check has failed 6 times (about an hour), the owner gets one alert a day saying how many
--      members are waiting.
--   2. Every minute while a check is due, the reconcile-plans Edge Function is woken. It takes a batch,
--      fetches each member's state from RevenueCat and saves it (apply_store_state, source
--      'reconcile'), which closes the check.
--   3. Every hour, a member whose paid access (period or grace) ended without a renewal being saved is
--      checked too, so a renewal whose webhook was lost doesn't cost them their plan for long. Once a
--      day every paid plan not saved in the last day is checked, so a lost refund or revoke is found
--      within a day rather than at the end of the period.
--   4. A plan change made by a check names the webhook event that led to it, where there was one. A
--      change the app saved first (sync-plan, which has no event) gets a plan.confirmed entry naming
--      the webhook event that confirms it, so every change can still be traced to RevenueCat.
--
-- Access never waits for any of this: private.member_tier reads valid_until, so a plan whose period
-- has ended is Free at once, whatever the app last read.

-- 1. Retries -------------------------------------------------------------------------------------
alter table private.webhook_reconcile_requests
  add column attempts smallint not null default 0 check (attempts >= 0),
  add column next_attempt_at timestamptz not null default now(),
  add column last_error text check (last_error ~ '^[a-z0-9_]{1,40}$'),
  drop constraint webhook_reconcile_requests_reason_check,
  add constraint webhook_reconcile_requests_reason_check
    check (reason in ('out_of_order', 'stale', 'transfer', 'apply_failed', 'lookup_failed',
                      'renewal_due'));
create index webhook_reconcile_requests_due on private.webhook_reconcile_requests (next_attempt_at)
  where provider = 'revenuecat';

insert into public.app_config (key, value_json) values ('store_check_alert_after', '6');

alter table private.ops_alerts drop constraint ops_alerts_kind_check;
alter table private.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('break_glass', 'sms_spike', 'retention_failed', 'event_link_blocked',
                  'store_check_stuck'));

-- A check made because RevenueCat couldn't be reached now names the event, as the others do.
drop function public.request_store_check(text[]);
create function public.request_store_check(p_members text[], p_event text default null)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_event uuid;
begin
  if p_members is null or cardinality(p_members) > 21
     or exists (select 1 from unnest(p_members) m where coalesce(btrim(m), '') = '' or char_length(m) > 200) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  if p_event is not null then
    select w.id into v_event from public.webhook_events w
     where w.provider = 'revenuecat' and w.provider_event_id = p_event;
  end if;
  insert into private.webhook_reconcile_requests (provider, subject, reason, last_event_id)
  select 'revenuecat', m, 'lookup_failed', v_event from unnest(p_members) m group by m
  on conflict (provider, subject) do update
    set reason = excluded.reason, requested_at = now(), next_attempt_at = now(),
        last_event_id = coalesce(excluded.last_event_id, webhook_reconcile_requests.last_event_id);
end;
$$;
revoke all on function public.request_store_check(text[], text) from public, anon, authenticated;
grant execute on function public.request_store_check(text[], text) to service_role;

-- Saving a state says where it came from: the app (sync-plan), a webhook, or a state check.
drop function public.apply_store_state(uuid, jsonb, text);
create function public.apply_store_state(
  p_member uuid, p_state jsonb, p_event text default null, p_source text default null)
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
     or coalesce(p_source, 'app') not in ('app', 'webhook', 'reconcile')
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
                         'source', coalesce(p_source,
                                           case when p_event is null then 'app' else 'webhook' end)));
  elsif v_event is not null and (
          -- The latest entry is a change with no event, not yet confirmed.
          select a.action = 'plan.changed' and a.metadata ->> 'webhook_event_id' is null
            from public.audit_log a
           where a.subject_type = 'member' and a.subject_id = p_member
             and a.action in ('plan.changed', 'plan.confirmed')
           order by a.created_at desc limit 1) then
    -- The app saved this change before RevenueCat's event arrived: name the event that confirms it.
    perform private.write_service_audit('store:revenuecat', 'plan.confirmed', 'member', p_member,
      jsonb_build_object('tier', v_tier, 'webhook_event_id', v_event,
                         'source', coalesce(p_source, 'webhook')));
  end if;
  return private.member_tier(p_member)::text;
end;
$$;
revoke all on function public.apply_store_state(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.apply_store_state(uuid, jsonb, text, text) to service_role;

-- 2. Working through the checks (reconcile-plans, server key) ------------------------------------
-- Hands out up to p_limit due checks, each with the RevenueCat event that led to it, if any. Each is
-- held for 5 minutes, so a run that dies part-way is picked up again by a later one.
create function public.claim_store_checks(p_limit int default 20)
returns table (subject text, event_id text, reason text, attempts smallint)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select r.provider, r.subject from private.webhook_reconcile_requests r
     where r.provider = 'revenuecat' and r.next_attempt_at <= now()
     order by r.next_attempt_at, r.requested_at
     limit least(greatest(coalesce(p_limit, 20), 1), 50)
     for update skip locked
  ), held as (
    update private.webhook_reconcile_requests r
       set attempts = least(r.attempts + 1, 32000), next_attempt_at = now() + interval '5 minutes'
      from due
     where r.provider = due.provider and r.subject = due.subject
    returning r.subject, r.reason, r.attempts, r.last_event_id
  )
  select h.subject, w.provider_event_id, h.reason, h.attempts
    from held h left join public.webhook_events w on w.id = h.last_event_id;
end;
$$;
revoke all on function public.claim_store_checks(int) from public, anon, authenticated;
grant execute on function public.claim_store_checks(int) to service_role;

-- A check that could not be done: RevenueCat couldn't be reached, or the save failed. It waits 2, 4,
-- 8 ... minutes, at most 6 hours, before the next try. Once a check has failed store_check_alert_after
-- times (6, about an hour), the owner gets one alert a day in all, with how many members are waiting:
-- a wrong key or an outage is one email, not one per member. p_error is a short code, never the
-- provider's text.
create function public.fail_store_check(p_subject text, p_error text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.webhook_reconcile_requests;
  v_alert_after int := coalesce((select (c.value_json #>> '{}')::int from public.app_config c
                                  where c.key = 'store_check_alert_after'), 6);
begin
  if coalesce(p_error, '') !~ '^[a-z0-9_]{1,40}$' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  update private.webhook_reconcile_requests r
     set last_error = p_error,
         next_attempt_at = now() + least(make_interval(mins => power(2, least(r.attempts, 12))::int),
                                          interval '6 hours')
   where r.provider = 'revenuecat' and r.subject = p_subject
  returning * into v_row;
  if not found then
    return;
  end if;
  if v_row.attempts >= v_alert_after then
    -- One at a time, so two runs failing together can't both send it.
    perform pg_advisory_xact_lock(hashtext('store_check_stuck'));
    if not exists (select 1 from private.ops_alerts a
                    where a.kind = 'store_check_stuck' and a.created_at > now() - interval '1 day') then
      insert into private.ops_alerts (kind, payload)
      select 'store_check_stuck',
             jsonb_build_object('members', count(*), 'attempts', max(r.attempts), 'error', p_error,
                                'at', now())
        from private.webhook_reconcile_requests r
       where r.provider = 'revenuecat' and r.attempts >= v_alert_after;
    end if;
  end if;
end;
$$;
revoke all on function public.fail_store_check(text, text) from public, anon, authenticated;
grant execute on function public.fail_store_check(text, text) to service_role;

-- A check for someone RevenueCat knows who is not, or no longer, a member: there is nothing to save.
create function public.drop_store_check(p_subject text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from private.webhook_reconcile_requests r
   where r.provider = 'revenuecat' and r.subject = p_subject
     and not exists (select 1 from public.members m where m.id::text = p_subject);
$$;
revoke all on function public.drop_store_check(text) from public, anon, authenticated;
grant execute on function public.drop_store_check(text) to service_role;

-- Wakes reconcile-plans while a check is due. Needs Vault 'project_url' and 'store_checks_secret'
-- (the function's STORE_CHECKS_SECRET); until both are set it does nothing.
create function private.dispatch_store_checks()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (select 1 from private.webhook_reconcile_requests r
                  where r.provider = 'revenuecat' and r.next_attempt_at <= now()) then
    return;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'project_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s
   where s.name = 'store_checks_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/reconcile-plans',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;
revoke all on function private.dispatch_store_checks() from public, anon, authenticated, service_role;
select cron.schedule('dispatch-store-checks', '* * * * *', 'select private.dispatch_store_checks()');

-- 3. Renewals and refunds that never arrived ----------------------------------------------------------
-- Paid access (the period, or the grace after it) that ended in the last 3 days, on a purchase that
-- was set to renew, with nothing saved since: RevenueCat is asked whether it renewed. A check already
-- open is left as it is.
create function private.queue_renewal_checks()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into private.webhook_reconcile_requests (provider, subject, reason)
  select 'revenuecat', e.member_id::text, 'renewal_due'
    from public.entitlements e
    join public.members m on m.id = e.member_id and m.deleted_at is null
   where e.tier <> 'free'
     and e.valid_until <= now() and e.valid_until > now() - interval '3 days'
     and e.last_synced_at < e.valid_until
     and exists (select 1 from public.subscriptions s
                  where s.member_id = e.member_id and s.will_renew
                    and s.status in ('active', 'grace'))
  on conflict (provider, subject) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.queue_renewal_checks() from public, anon, authenticated, service_role;
select cron.schedule('queue-renewal-checks', '41 * * * *', 'select private.queue_renewal_checks()');

-- Every paid plan still in force that hasn't been saved in the last day: a refund or revoke whose
-- webhook was lost is found within a day, not when the period ends (up to 3 months on a quarterly
-- plan). Spread over the day by the worker's batches.
create function private.queue_daily_checks()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into private.webhook_reconcile_requests (provider, subject, reason)
  select 'revenuecat', e.member_id::text, 'stale'
    from public.entitlements e
    join public.members m on m.id = e.member_id and m.deleted_at is null
   where e.tier <> 'free' and e.valid_until > now()
     and e.last_synced_at < now() - interval '1 day'
  on conflict (provider, subject) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.queue_daily_checks() from public, anon, authenticated, service_role;
select cron.schedule('queue-daily-checks', '23 9 * * *', 'select private.queue_daily_checks()');
