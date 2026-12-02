-- Google and Apple sign-in (FT-015; PRD A02; Security & Access 2.3; edge case A02 "Google and
-- phone login collide").
--
-- A Google or Apple sign-up has an account but no member until it adds a phone: the member row is
-- made when the phone is confirmed (20261130000100_phone_sign_in.sql). Two things follow:
--
--   1. public.discard_my_unfinished_sign_in: when the number such an account tries to add already
--      has an account, the app drops the unfinished one and signs in to the original with a phone
--      code. Otherwise the Google or Apple sign-in stays on the unfinished account, where it can't
--      be added to the original, and the daily clean-up keeps it (it skips accounts with Google or
--      Apple). Only an account with no member and no staff row can drop itself.
--   2. Adding Google or Apple to an account from the app (linkIdentity) needs Supabase's manual
--      linking on, and that also lets anyone signed in remove a sign-in method. Removing the phone
--      or email one clears the account's confirmed phone or email, which would free the number for
--      a second account. That is refused for members and staff; Google and Apple can still be
--      removed. (A member's or staff account itself can't be deleted: their rows restrict it.)

-- 1. Dropping an unfinished social sign-up -----------------------------------------------------
create function public.discard_my_unfinished_sign_in()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null
     or exists (select 1 from public.members m where m.id = v_user)
     or exists (select 1 from public.staff s where s.auth_user_id = v_user) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  -- Its sign-in methods and sessions go with it, so its token is refused from now on.
  delete from auth.users u where u.id = v_user;
end;
$$;
revoke all on function public.discard_my_unfinished_sign_in() from public, anon;
grant execute on function public.discard_my_unfinished_sign_in() to authenticated;

-- 2. Keeping the phone and email sign-in methods ------------------------------------------------
create function private.keep_contact_sign_in()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.provider in ('phone', 'email')
     and (exists (select 1 from public.members m where m.id = old.user_id)
          or exists (select 1 from public.staff s where s.auth_user_id = old.user_id)) then
    raise exception 'SIGN_IN_METHOD_REQUIRED' using errcode = 'PT409';
  end if;
  return old;
end;
$$;
revoke all on function private.keep_contact_sign_in() from public, anon, authenticated, service_role;

create trigger keep_contact_sign_in
  before delete on auth.identities
  for each row execute function private.keep_contact_sign_in();
