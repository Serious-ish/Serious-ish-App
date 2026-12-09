-- Date of birth and the under-18 block (FT-017; PRD A08, A09 and rule A4; Security & Access
-- errors V01 and V02, edge case F06).
--
-- The date of birth is asked once, at the top of profile step 1, "The basics", after the name
-- and email. The server works out the age; the app only checks that the date is real.
--
--   1. public.save_my_date_of_birth: saves the member's own date (it then locks, 20261201000100)
--      and says whether they are 18 or over, by today's date in Toronto. Under 18, the member's
--      age check is set to blocked, so the block screen (A09) shows on every launch and another
--      date can't be tried. An impossible, future or pre-1900 date is refused (DOB_INVALID, V02).
--   2. public.my_sign_up_details also returns the age, which is all the profile ever shows.
--   3. No profile row and no going live without a date of birth that is 18 or over (UNDER_18, V01;
--      DOB_REQUIRED), whatever later code does it: the profile functions (FT-022) and go live
--      (FT-020) are covered before they exist.

-- Age in whole years on today's date in Toronto (the launch city; TRD 1.2).
create function private.age_on_today(p_date_of_birth date)
returns integer
language sql
stable
set search_path = ''
as $$
  select extract(year from age((now() at time zone 'America/Toronto')::date, p_date_of_birth))::integer;
$$;

-- 1. Saving the date of birth -----------------------------------------------------------------
-- p_date is 'YYYY-MM-DD'. Text rather than date, so an impossible date gets DOB_INVALID instead
-- of the database's own error. Returns 'adult' or 'under_18'.
create function public.save_my_date_of_birth(p_date text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_date date;
begin
  -- During sign-up only, once the name is saved: a live member's date changes through support.
  if not exists (select 1 from public.members m where m.id = v_member and m.status = 'pending')
     or not exists (select 1 from public.member_identity i where i.member_id = v_member) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;

  if p_date is null or p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'DOB_INVALID' using errcode = 'PT422';
  end if;
  begin
    v_date := make_date(substr(p_date, 1, 4)::integer, substr(p_date, 6, 2)::integer,
                        substr(p_date, 9, 2)::integer);
  exception when others then
    -- 31 February, 29 February outside a leap year, month 13 and so on (edge case F06).
    raise exception 'DOB_INVALID' using errcode = 'PT422';
  end;
  if v_date <= date '1900-01-01' or v_date > (now() at time zone 'America/Toronto')::date then
    raise exception 'DOB_INVALID' using errcode = 'PT422';
  end if;

  -- The same date again changes nothing; a different one fails with DOB_LOCKED (the lock trigger).
  update public.member_identity set date_of_birth = v_date where member_id = v_member;

  if private.age_on_today(v_date) < 18 then
    update public.members set age_check_status = 'blocked' where id = v_member;
    return 'under_18';
  end if;
  return 'adult';
end;
$$;

-- 2. The age, for the member's own screens ------------------------------------------------------
create or replace function public.my_sign_up_details()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'first_name', i.first_name,
    'last_name', i.last_name,
    'has_date_of_birth', i.date_of_birth is not null,
    'age', private.age_on_today(i.date_of_birth))
  from public.member_identity i
  where i.member_id = (select auth.uid());
$$;

-- 3. No profile and no going live under 18 ----------------------------------------------------
create function private.require_adult(p_member uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_date date;
begin
  select i.date_of_birth into v_date from public.member_identity i where i.member_id = p_member;
  if exists (select 1 from public.members m where m.id = p_member and m.age_check_status = 'blocked')
     or (v_date is not null and private.age_on_today(v_date) < 18) then
    raise exception 'UNDER_18' using errcode = 'PT403';
  end if;
  if v_date is null then
    raise exception 'DOB_REQUIRED' using errcode = 'PT409';
  end if;
end;
$$;

create function private.adult_profile_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_adult(new.member_id);
  return new;
end;
$$;
create trigger profiles_adult_only before insert on public.profiles
  for each row execute function private.adult_profile_only();

-- Going live is pending to active. Unpausing and reinstatement are not checked here.
create function private.adult_goes_live_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'pending' and new.status = 'active' then
    perform private.require_adult(new.id);
  end if;
  return new;
end;
$$;
create trigger members_adult_goes_live_only before update of status on public.members
  for each row execute function private.adult_goes_live_only();

-- Grants ------------------------------------------------------------------------------------
revoke all on function private.age_on_today(date) from public, anon, authenticated, service_role;
revoke all on function private.require_adult(uuid) from public, anon, authenticated, service_role;
revoke all on function private.adult_profile_only() from public, anon, authenticated, service_role;
revoke all on function private.adult_goes_live_only()
  from public, anon, authenticated, service_role;
revoke all on function public.save_my_date_of_birth(text) from public, anon;
grant execute on function public.save_my_date_of_birth(text) to authenticated;
