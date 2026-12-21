-- Usage limits and quotas (FT-055; PRD F4, C2, C3, B05; TRD 4.8, 4.12, 5 record_swipe; Security &
-- Access usage_counters, N01, N04, N08, N16).
--
-- The plan sets the allowance and the counter records how much of it this period has used. Free:
-- 20 likes a day, 1 rewind a day, 1 SuperLike a week. Spark: unlimited likes and rewinds, 5
-- SuperLikes a week. Elite: unlimited likes and rewinds, 15 SuperLikes a week (public.plan_limits).
-- Likes and rewinds reset at midnight Toronto time and SuperLikes at midnight on Monday
-- (private.quota_period, FT-006). A SuperLike counts against its own limit only, not the daily likes
-- (PRD C2).
--
-- Only the server's clock and the server's record of the plan count, so changing the phone's
-- clock or time zone, or reinstalling the app, changes nothing. The action functions (record_swipe
-- in FT-030, rewind in FT-033) call private.charge_usage in the same transaction as the action, so
-- the action and its charge happen together or not at all. The Free daily like count never reaches
-- the app: members learn only whether a like is available.

-- 1. The plan the server has confirmed -------------------------------------------------------
-- A paid tier counts while its entitlement is active or in the store's grace period and has not
-- ended. Anything else, including no entitlement row, is Free. The app never decides the plan
-- (FT-056 writes entitlements from RevenueCat's signed webhook).
create function private.member_tier(p_member uuid)
returns public.plan_tier
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select e.tier from public.entitlements e
      where e.member_id = p_member
        and e.status in ('active', 'grace')
        and (e.valid_until is null or e.valid_until > now())),
    'free'
  );
$$;
revoke all on function private.member_tier(uuid) from public, anon, authenticated;

-- The allowance for one kind on one plan. Null means unlimited, which is different from 0.
create function private.usage_allowance(p_tier public.plan_tier, p_kind public.usage_kind)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case p_kind
           when 'like' then l.likes_per_day
           when 'rewind' then l.rewinds_per_day
           when 'superlike' then l.superlikes_per_week
         end
    from public.plan_limits l
   where l.tier = p_tier;
$$;
revoke all on function private.usage_allowance(public.plan_tier, public.usage_kind)
  from public, anon, authenticated;

-- 2. Charges, one per request ----------------------------------------------------------------
-- The request ID a charge was made for. A retried or repeated request finds its charge here and
-- is not charged again, even if the action function calling charge_usage forgot to look first.
create table private.usage_charges (
  member_id uuid not null references public.members (id) on delete cascade,
  client_request_id uuid not null,
  kind public.usage_kind not null,
  period_start timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (member_id, client_request_id)
);
create index usage_charges_created_at_idx on private.usage_charges (created_at);
alter table private.usage_charges enable row level security;
revoke all on private.usage_charges from public, anon, authenticated, service_role;

-- Uses one allowance of p_kind for p_request_id, or raises LIKE_LIMIT, REWIND_LIMIT or
-- SUPERLIKE_LIMIT (PT429) when none is left.
-- Call it inside the action's own transaction, after private.lock_request(member, request_id), so a
-- double tap, a retry after a timeout or two phones acting at once use at most one allowance:
--   * the request lock makes a second copy of the same request wait, then find its charge;
--   * the counter row is locked, so different requests at the same moment are counted one at a
--     time and the 21st Free like is refused however close together they arrive.
-- Every charge is counted, unlimited plans included, so a later downgrade starts from the true
-- count for the period. Returns true when this call charged, false when the request was already
-- charged.
create function private.charge_usage(p_member uuid, p_kind public.usage_kind, p_request_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_charged public.usage_kind;
  v_period timestamptz;
  v_allowance integer;
  v_used integer;
begin
  perform private.lock_request(p_member, p_request_id);

  select c.kind into v_charged
    from private.usage_charges c
   where c.member_id = p_member and c.client_request_id = p_request_id;
  if found then
    if v_charged <> p_kind then
      raise exception 'REQUEST_ID_REUSED' using errcode = 'PT409';
    end if;
    return false;
  end if;

  select q.period_start into v_period from private.quota_period(p_kind, now()) q;
  v_allowance := private.usage_allowance(private.member_tier(p_member), p_kind);

  insert into public.usage_counters (member_id, kind, period_start)
  values (p_member, p_kind, v_period)
  on conflict (member_id, kind, period_start) do nothing;

  select u.used into v_used
    from public.usage_counters u
   where u.member_id = p_member and u.kind = p_kind and u.period_start = v_period
     for update;

  if v_allowance is not null and v_used >= v_allowance then
    -- One code per kind, so the app shows D03, D04 or D05.
    case p_kind
      when 'like' then raise exception 'LIKE_LIMIT' using errcode = 'PT429';
      when 'rewind' then raise exception 'REWIND_LIMIT' using errcode = 'PT429';
      else raise exception 'SUPERLIKE_LIMIT' using errcode = 'PT429';
    end case;
  end if;

  update public.usage_counters u
     set used = u.used + 1
   where u.member_id = p_member and u.kind = p_kind and u.period_start = v_period;
  insert into private.usage_charges (member_id, client_request_id, kind, period_start)
  values (p_member, p_request_id, p_kind, v_period);
  return true;
end;
$$;
revoke all on function private.charge_usage(uuid, public.usage_kind, uuid)
  from public, anon, authenticated;

-- 3. What the member may see -------------------------------------------------------------------
-- The safe usage state for the Discover buttons and the limit-reached screen (B05): the plan, and
-- for each kind whether one is available now, when the period resets, and how many are left
-- where that may be shown. For Free likes "left" is always null: only available or not.
--   {"tier": "free",
--    "like":      {"available": true, "unlimited": false, "left": null, "resets_at": "..."},
--    "rewind":    {"available": true, "unlimited": false, "left": 1,    "resets_at": "..."},
--    "superlike": {"available": false, "unlimited": false, "left": 0,   "resets_at": "..."}}
create function public.my_usage()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_tier public.plan_tier;
  v_kind public.usage_kind;
  v_allowance integer;
  v_used integer;
  v_period record;
  v_result jsonb;
begin
  if v_member is null or not exists (select 1 from public.members m where m.id = v_member) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  v_tier := private.member_tier(v_member);
  v_result := jsonb_build_object('tier', v_tier);

  foreach v_kind in array enum_range(null::public.usage_kind) loop
    select q.period_start, q.period_end into v_period from private.quota_period(v_kind, now()) q;
    v_allowance := private.usage_allowance(v_tier, v_kind);
    select coalesce((select u.used from public.usage_counters u
                      where u.member_id = v_member and u.kind = v_kind
                        and u.period_start = v_period.period_start), 0)
      into v_used;
    v_result := v_result || jsonb_build_object(v_kind::text, jsonb_build_object(
      'available', v_allowance is null or v_used < v_allowance,
      'unlimited', v_allowance is null,
      'left', case
                when v_allowance is null then null
                when v_tier = 'free' and v_kind = 'like' then null
                else greatest(v_allowance - v_used, 0)
              end,
      'resets_at', v_period.period_end));
  end loop;
  return v_result;
end;
$$;
revoke all on function public.my_usage() from public, anon;
grant execute on function public.my_usage() to authenticated;

-- 4. Housekeeping ------------------------------------------------------------------------------
-- A charge only matters while a retry of its request can still arrive; counters keep the totals.
-- Charges older than 30 days are removed nightly.
select cron.schedule('prune-usage-charges', '47 3 * * *',
  $$delete from private.usage_charges where created_at < now() - interval '30 days'$$);
