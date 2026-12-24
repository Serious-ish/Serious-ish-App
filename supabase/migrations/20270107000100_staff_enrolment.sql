-- Finishing a staff member's two-step sign-in (FT-048; Security & Access 2.6, P05; SEC-01).
--
-- No staff function works until staff.mfa_enrolled_at is set (FT-011), and until now nothing set
-- it. The moderation page calls this once a new staff member has confirmed the first code from
-- their authenticator app. It takes no input: it marks the caller only, and only when their
-- session has passed that step and Supabase Auth holds a verified authenticator app for them.
create function public.finish_staff_enrolment()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_staff public.staff%rowtype;
begin
  select * into v_staff from public.staff s where s.auth_user_id = v_uid and s.active for update;
  if not found then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  if coalesce((select auth.jwt()) ->> 'aal', '') <> 'aal2'
     or not exists (select 1 from auth.mfa_factors f
                    where f.user_id = v_uid and f.factor_type::text = 'totp'
                      and f.status::text = 'verified') then
    raise exception 'STAFF_MFA_REQUIRED' using errcode = 'PT401';
  end if;
  if v_staff.mfa_enrolled_at is not null then
    return;
  end if;

  update public.staff set mfa_enrolled_at = now() where auth_user_id = v_uid;
  -- After the update, because only enrolled staff can be audited. If it fails, so does the update.
  perform private.audit_first('staff.mfa_enrolled', 'staff', v_uid);
end;
$$;
revoke all on function public.finish_staff_enrolment() from public, anon;
grant execute on function public.finish_staff_enrolment() to authenticated;
