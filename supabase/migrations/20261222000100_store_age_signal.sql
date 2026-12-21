-- The app-store age signal (FT-018; PRD A6 and A09; TRD 2.3 expo-age-range, TRD-08; Security &
-- Access: "app-store age signal" against a minor lying about their age).
--
-- Where the phone provides one, the app reads the store's age signal (Apple's Declared Age Range,
-- Google Play Age Signals) at the date-of-birth step and reports it here. The server decides:
--
--   * Under 18 (the upper bound is below 18), from any source, self-declared included: the
--     member's age check is set to blocked, exactly as for an under-18 date of birth (FT-017). The
--     status gate opens the block screen (A09), and no profile or going live is possible
--     (private.require_adult). A later adult signal never lifts it; that is a support decision.
--   * 18 or over: recorded, but it passes nothing. The date of birth and the mandatory selfie
--     check (FT-019) still decide. TRD-08: an extra layer only.
--   * Missing, withheld or unclear (no bounds, or a range that spans 18): nothing is recorded and
--     nothing changes.
--
-- The app only reports what the phone said. A tampered phone can claim an adult signal, which
-- passes nothing, or a minor one, which only blocks itself.
--
-- Kept in public.verifications (kind store_age_signal), one row per member, with the reported age
-- range and how it was declared (decided 21 December 2026: the outcome and
-- age range). Members still see only the broad status of their own row: the new columns are not
-- granted to them. This is the one verification the member's own report sets, rather than a signed
-- webhook or a reviewer (TRD 4.5), because the store gives the app no signed result to check.

-- 1. The reported range ----------------------------------------------------------------------
alter table public.verifications
  add column age_lower_bound smallint check (age_lower_bound between 0 and 150),
  add column age_upper_bound smallint check (age_upper_bound between 0 and 150),
  -- Apple: self_declared, guardian_declared, confirmed. Google: tier_a (self-declared), tier_b
  -- (guardian), tier_c (card, email, selfie or ID), tier_d (ID with selfie, or a digital ID).
  add column age_signal_source text check (age_signal_source in (
    'self_declared', 'guardian_declared', 'confirmed', 'tier_a', 'tier_b', 'tier_c', 'tier_d')),
  add constraint verifications_age_bounds_order
    check (age_lower_bound is null or age_upper_bound is null or age_lower_bound <= age_upper_bound),
  add constraint verifications_age_fields_store_only
    check (kind = 'store_age_signal'
           or (age_lower_bound is null and age_upper_bound is null and age_signal_source is null));

create unique index verifications_store_age_signal_key on public.verifications (member_id)
  where kind = 'store_age_signal';

-- 2. Reporting it ------------------------------------------------------------------------------
-- p_platform: 'ios' or 'android'. p_lower_bound / p_upper_bound: the range the phone reported
-- (either may be null). p_source: how it was declared, from the list above, or null.
-- Returns 'under_18', 'adult' or 'none'.
create function public.report_store_age_signal(
  p_platform text, p_lower_bound integer, p_upper_bound integer, p_source text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_outcome text;
begin
  -- During sign-up only: a live member's age is not re-decided from the phone.
  if not exists (select 1 from public.members m where m.id = v_member and m.status = 'pending') then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;

  if p_platform is null or p_platform not in ('ios', 'android')
     or (p_lower_bound is not null and p_lower_bound not between 0 and 150)
     or (p_upper_bound is not null and p_upper_bound not between 0 and 150)
     or (p_lower_bound is not null and p_upper_bound is not null and p_lower_bound > p_upper_bound)
     or (p_source is not null and p_source not in (
           'self_declared', 'guardian_declared', 'confirmed', 'tier_a', 'tier_b', 'tier_c', 'tier_d'))
  then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  v_outcome := case
    when p_upper_bound is not null and p_upper_bound < 18 then 'under_18'
    when p_lower_bound is not null and p_lower_bound >= 18 then 'adult'
    else 'none'
  end;
  if v_outcome = 'none' then
    return 'none';
  end if;

  -- One row per member. An under-18 record is never replaced by a later adult one.
  insert into public.verifications as v
    (member_id, kind, vendor, status, decided_at, age_lower_bound, age_upper_bound, age_signal_source)
  values
    (v_member, 'store_age_signal', case p_platform when 'ios' then 'apple' else 'google' end,
     case v_outcome when 'under_18' then 'failed' else 'passed' end::public.verification_status,
     now(), p_lower_bound, p_upper_bound, p_source)
  on conflict (member_id) where kind = 'store_age_signal' do update
    set vendor = excluded.vendor,
        status = excluded.status,
        decided_at = excluded.decided_at,
        age_lower_bound = excluded.age_lower_bound,
        age_upper_bound = excluded.age_upper_bound,
        age_signal_source = excluded.age_signal_source
    where v.status <> 'failed' or excluded.status = 'failed';

  if v_outcome = 'under_18' then
    update public.members set age_check_status = 'blocked' where id = v_member;
  end if;
  return v_outcome;
end;
$$;
revoke all on function public.report_store_age_signal(text, integer, integer, text) from public, anon;
grant execute on function public.report_store_age_signal(text, integer, integer, text) to authenticated;
