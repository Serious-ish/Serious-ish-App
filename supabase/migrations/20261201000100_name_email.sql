-- Name, email and email code (FT-014; PRD A05 to A07; Security & Access 2.1 rows 03 and 04).
--
-- The first and last name are saved after the phone step, before the date of birth (A08, FT-017).
-- They sit in member_identity, which no member or staff role can read directly; only the first
-- name is ever shown to others (through the profile's display name, FT-022). The email lives in
-- auth.users: Supabase Auth sends the six-digit code (through Resend) and checks it.
--
--   1. member_identity takes the name first: the date of birth stays empty until A08 and, once
--      set, cannot change (the PRD's "locked after this step"; corrections go through support).
--   2. public.save_my_name: the member's own first and last name, trimmed, refused if empty,
--      only spaces or emoji, or longer than 50 characters (NAME_INVALID, P01).
--   3. public.my_sign_up_details: the member's own name and whether the date of birth is in, so
--      the app reopens on the right step with the name already filled in.
--   4. A member cannot go live (pending to active) without a confirmed phone and a confirmed
--      email (EMAIL_NOT_VERIFIED), whatever later code does it. Unpausing and reinstatement are
--      not going live, so they are not checked.

-- 1. Name before date of birth ----------------------------------------------------------------
alter table public.member_identity
  alter column date_of_birth drop not null,
  alter column dob_locked_at drop not null,
  alter column dob_locked_at drop default;

create function private.lock_date_of_birth()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.date_of_birth is not null
     and new.date_of_birth is distinct from old.date_of_birth then
    raise exception 'DOB_LOCKED' using errcode = 'PT409';
  end if;
  if new.date_of_birth is not null and new.dob_locked_at is null then
    new.dob_locked_at := now();
  end if;
  return new;
end;
$$;
create trigger member_identity_lock_dob before insert or update on public.member_identity
  for each row execute function private.lock_date_of_birth();

-- 2. Saving the name ----------------------------------------------------------------------------
-- Spaces collapsed, ends trimmed. Refused: empty or only spaces (edge case F02), any emoji or
-- control character, more than 50 characters (F03).
create function private.clean_name(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if v = ''
     or char_length(v) > 50
     or v ~ '[[:cntrl:]]'
     or v ~ '[\U0001F000-\U0001FAFF☀-➿️‍]' then
    raise exception 'NAME_INVALID' using errcode = 'PT422';
  end if;
  return v;
end;
$$;

create function public.save_my_name(p_first_name text, p_last_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_first text := private.clean_name(p_first_name);
  v_last text := private.clean_name(p_last_name);
begin
  -- Only during sign-up: a live member's name changes through support (Security & Access 2.5).
  if not exists (select 1 from public.members where id = v_member and status = 'pending') then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  insert into public.member_identity (member_id, first_name, last_name)
  values (v_member, v_first, v_last)
  on conflict (member_id) do update
    set first_name = excluded.first_name, last_name = excluded.last_name;
end;
$$;

-- 3. Where sign-up stands --------------------------------------------------------------------
-- The member's own name (to fill the form again after Change email, say) and whether the date of
-- birth is in. The email and whether it is confirmed come from the member's own session.
create function public.my_sign_up_details()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'first_name', i.first_name,
    'last_name', i.last_name,
    'has_date_of_birth', i.date_of_birth is not null)
  from public.member_identity i
  where i.member_id = (select auth.uid());
$$;

-- 4. No going live without a confirmed email -------------------------------------------------
create function private.require_confirmed_contacts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'pending' and new.status = 'active' and not exists (
       select 1 from auth.users u
        where u.id = new.id and u.phone_confirmed_at is not null
          and u.email is not null and u.email_confirmed_at is not null) then
    raise exception 'EMAIL_NOT_VERIFIED' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
create trigger members_require_confirmed_contacts before update of status on public.members
  for each row execute function private.require_confirmed_contacts();

-- Grants ------------------------------------------------------------------------------------
revoke all on function private.lock_date_of_birth() from public, anon, authenticated, service_role;
revoke all on function private.clean_name(text) from public, anon, authenticated, service_role;
revoke all on function private.require_confirmed_contacts()
  from public, anon, authenticated, service_role;
revoke all on function public.save_my_name(text, text) from public, anon;
revoke all on function public.my_sign_up_details() from public, anon;
grant execute on function public.save_my_name(text, text) to authenticated;
grant execute on function public.my_sign_up_details() to authenticated;
