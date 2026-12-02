-- Account linking, revoked sessions and sign-ups per network (FT-016, part one; Security & Access
-- 2.3 and 2.4; edge case A02 "Google and phone login collide").
--
-- 1. A Google or Apple sign-in never joins an existing account on its own. Supabase Auth links a
--    new social sign-in to any account with the same email, and that cannot be turned off. Here
--    the link itself is refused for a member or staff account unless the account holder asked
--    for it within the last 5 minutes, from a session that entered a phone code in the last 10
--    minutes (allow_sign_in_link). The refused sign-in fails without saying an account exists;
--    the app shows A13 ("Try your phone instead").
-- 2. A signed-out or revoked session is refused on its next request, not when its token runs
--    out an hour later. Every Data API request checks that the token's session still exists, and
--    so does the photo upload rule.
-- 3. At most 10 new accounts an hour from one network address, checked when Supabase Auth is
--    about to create one. Supabase's own per-address limit covers codes for existing accounts.

-- 1. Linking a sign-in to an existing account ----------------------------------------------------
create table private.sign_in_link_allowances (
  user_id uuid primary key references auth.users (id) on delete cascade,
  expires_at timestamptz not null
);
alter table private.sign_in_link_allowances enable row level security;
revoke all on private.sign_in_link_allowances from public, anon, authenticated, service_role;

-- True when this session entered a phone code within the last 10 minutes (Security & Access
-- 2.4: "fresh phone code when authentication is older than ten minutes"). Email sign-in by code
-- is turned off in every project (README), so a code here is a phone code.
create function private.has_fresh_phone_code()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) a
    where a ->> 'method' = 'otp'
      and (a ->> 'timestamp')::bigint > extract(epoch from now()) - 600
  );
$$;
revoke all on function private.has_fresh_phone_code() from public, anon;
grant execute on function private.has_fresh_phone_code() to authenticated;

-- Opens a 5-minute window in which the caller can add a Google or Apple sign-in to their
-- account (manual linking, FT-015 and FT-066). Returns when the window closes.
create function public.allow_sign_in_link()
returns timestamptz
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_until timestamptz := now() + interval '5 minutes';
begin
  if not exists (
    select 1 from public.members m
    where m.id = (select auth.uid()) and m.deleted_at is null
  ) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  if not private.has_fresh_phone_code() then
    raise exception 'PHONE_PROOF_REQUIRED' using errcode = 'PT403';
  end if;
  insert into private.sign_in_link_allowances (user_id, expires_at)
  values ((select auth.uid()), v_until)
  on conflict (user_id) do update set expires_at = excluded.expires_at;
  return v_until;
end;
$$;
revoke all on function public.allow_sign_in_link() from public, anon;
grant execute on function public.allow_sign_in_link() to authenticated;

-- Runs inside Supabase Auth's own transaction whenever a sign-in method is added to an account.
-- Phone and email are confirmed by our own codes; everything else (Google, Apple) is refused
-- for an existing member or staff account without a live allowance, which it then uses up.
-- A brand-new account has neither, so a first social sign-in goes through (DEC-01: it stays
-- pending until the phone and email steps pass).
create function private.guard_sign_in_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.provider in ('phone', 'email') then
    return new;
  end if;
  if exists (select 1 from public.members m where m.id = new.user_id)
     or exists (select 1 from public.staff s where s.auth_user_id = new.user_id) then
    delete from private.sign_in_link_allowances a
     where a.user_id = new.user_id and a.expires_at > now();
    if not found then
      raise exception 'SIGN_IN_LINK_NOT_ALLOWED' using errcode = 'PT403';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_sign_in_link() from public, anon, authenticated, service_role;

create trigger guard_sign_in_link
  before insert or update of user_id on auth.identities
  for each row execute function private.guard_sign_in_link();

-- 2. Revoked sessions --------------------------------------------------------------------------
-- Signing out (on this phone or everywhere) and staff revoking a session delete the session
-- row; a token for it is refused from then on.
create function private.session_is_live()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.sessions s
    where s.id = (nullif(auth.jwt() ->> 'session_id', ''))::uuid
      and (s.not_after is null or s.not_after > now())
  );
$$;
revoke all on function private.session_is_live() from public, anon;
grant execute on function private.session_is_live() to authenticated;

-- Runs before every Data API request (db-pre-request). It lives in its own schema because the
-- signed-out role has to be able to run it and must not reach anything in private.
create schema request_guard;
revoke all on schema request_guard from public;
grant usage on schema request_guard to anon, authenticated, service_role;

create function request_guard.check_request()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) = 'authenticated' and not private.session_is_live() then
    raise exception 'SESSION_REVOKED' using errcode = 'PT401';
  end if;
end;
$$;
revoke all on function request_guard.check_request() from public;
grant execute on function request_guard.check_request() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'request_guard.check_request';
notify pgrst, 'reload config';

-- Storage does not go through the Data API, so the upload rule checks the session itself.
-- Same as in 20261123000100_photo_storage.sql, plus the session check.
create or replace function private.photo_upload_allowed(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_is_live() and exists (
    select 1
    from public.photos p
    join public.members m on m.id = p.member_id
    where p.storage_path = p_name
      and p.member_id = (select auth.uid())
      and p.moderation_status = 'uploaded'
      and m.status in ('pending', 'active')
      and m.deleted_at is null
  );
$$;

-- 3. New accounts per network address ------------------------------------------------------------
-- A hash of the address and the time, kept for a day. Never the address itself.
create table private.sign_up_networks (
  id bigint generated always as identity primary key,
  network_hash bytea not null,
  created_at timestamptz not null default now()
);
create index sign_up_networks_hash_time on private.sign_up_networks (network_hash, created_at desc);
alter table private.sign_up_networks enable row level security;
revoke all on private.sign_up_networks from public, anon, authenticated, service_role;

insert into public.app_config (key, value_json) values ('sign_ups_per_network_per_hour', '10');

-- Private and loopback addresses are never a member's own connection (local development, or a
-- request that reached Auth without its address); they are not counted.
create function private.is_public_address(p_ip text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v inet;
begin
  begin
    v := p_ip::inet;
  exception when others then
    return false;
  end;
  return not (v << '10.0.0.0/8' or v << '172.16.0.0/12' or v << '192.168.0.0/16'
              or v << '127.0.0.0/8' or v << '169.254.0.0/16' or v << '100.64.0.0/10'
              or v << '::1/128' or v << 'fc00::/7' or v << 'fe80::/10');
end;
$$;
revoke all on function private.is_public_address(text) from public, anon, authenticated, service_role;
grant execute on function private.is_public_address(text) to supabase_auth_admin;

-- Same as in 20261130000100_phone_sign_in.sql (+1 numbers only), plus the per-network limit.
create or replace function private.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_phone text := nullif(event -> 'user' ->> 'phone', '');
  v_ip text := event -> 'metadata' ->> 'ip_address';
  v_hash bytea;
  v_per_hour int;
begin
  -- Social sign-in (FT-015) arrives without a phone; the phone step still follows.
  if v_phone is not null and not private.is_supported_phone(v_phone) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 422, 'message', 'UNSUPPORTED_COUNTRY'));
  end if;

  if private.is_public_address(v_ip) then
    v_hash := extensions.digest(v_ip, 'sha256');
    perform pg_advisory_xact_lock(hashtextextended(encode(v_hash, 'hex'), 0));
    select (value_json #>> '{}')::int into v_per_hour
      from public.app_config where key = 'sign_ups_per_network_per_hour';
    if (select count(*) from private.sign_up_networks n
         where n.network_hash = v_hash and n.created_at > now() - interval '1 hour')
       >= coalesce(v_per_hour, 10) then
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 429, 'message', 'TOO_MANY_SIGN_UPS'));
    end if;
    insert into private.sign_up_networks (network_hash) values (v_hash);
  end if;
  return '{}'::jsonb;
end;
$$;

grant select on public.app_config to supabase_auth_admin;
grant select, insert on private.sign_up_networks to supabase_auth_admin;

create function private.prune_sign_up_networks()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.sign_up_networks where created_at < now() - interval '1 day';
$$;
revoke all on function private.prune_sign_up_networks()
  from public, anon, authenticated, service_role;
select cron.schedule('prune-sign-up-networks', '23 * * * *',
  'select private.prune_sign_up_networks()');
