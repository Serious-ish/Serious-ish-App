-- Five tries per phone code, per-network and per-device limits on wrong codes, and an alert when
-- texts spike (FT-016 part two; Security & Access 2.4 "Wrong attempts" and "Abuse protection",
-- edge cases A03, A04 and A06).
--
-- Supabase Auth checks its codes with no limit per code: anyone can call its verify endpoint
-- directly, and it limits only by network address. So the code a member gets is not Supabase's.
--
--   1. Supabase makes its code and passes it to the send-sms Edge Function (Send SMS hook). The
--      function makes a second, random six-digit code, texts that one, and stores here a keyed
--      hash of it and Supabase's code sealed with a key the database never sees
--      (PHONE_CODE_KEY, an Edge Function secret). Nobody ever sees Supabase's code.
--   2. The app sends the code to the verify-phone-code Edge Function, which asks
--      public.check_phone_code here. Five wrong tries end the code (a new one is needed); a code
--      is good for one use and 5 minutes. Only a right code unseals Supabase's, which the function
--      hands to Supabase Auth to start the session.
--   3. Wrong codes are also counted per network address and per app install, by hash only.
--
-- Supabase's own test numbers (local and staging) get no hook call and so have no row here; the
-- function lets those through by an allow-list that production never sets.

-- 1. Settings ---------------------------------------------------------------------------------
insert into public.app_config (key, value_json) values
  ('phone_code_checks', jsonb_build_object(
    'max_wrong_per_code', 5,
    'wrong_per_network_per_hour', 20,
    'wrong_per_device_per_hour', 10,
    'code_lifetime_seconds', 300,
    'sends_alert_per_hour', 100));

-- 2. Codes waiting to be entered ---------------------------------------------------------------
-- One per account and purpose: a new code replaces the last, as Supabase's own does.
create table private.phone_codes (
  user_id uuid not null references auth.users (id) on delete cascade,
  purpose text not null check (purpose in ('sms', 'phone_change')),
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  sealed_code text not null check (char_length(sealed_code) between 20 and 200),
  wrong_tries smallint not null default 0 check (wrong_tries >= 0),
  sent_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (user_id, purpose)
);
alter table private.phone_codes enable row level security;
revoke all on private.phone_codes from public, anon, authenticated, service_role;

-- Wrong codes by network and app install: hashes and times only, kept for a day.
create table private.phone_code_misses (
  id bigint generated always as identity primary key,
  network_hash bytea,
  device_hash bytea,
  created_at timestamptz not null default now()
);
create index phone_code_misses_network on private.phone_code_misses (network_hash, created_at desc)
  where network_hash is not null;
create index phone_code_misses_device on private.phone_code_misses (device_hash, created_at desc)
  where device_hash is not null;
alter table private.phone_code_misses enable row level security;
revoke all on private.phone_code_misses from public, anon, authenticated, service_role;

create function private.phone_code_setting(p_key text, p_default int)
returns int
language sql
stable
set search_path = ''
as $$
  select coalesce((select (value_json ->> p_key)::int from public.app_config
                    where key = 'phone_code_checks'), p_default);
$$;
revoke all on function private.phone_code_setting(text, int) from public, anon, authenticated, service_role;

-- 3. Storing a code (send-sms, server key) -------------------------------------------------------
create function public.store_phone_code(
  p_user_id uuid, p_purpose text, p_code_hash text, p_sealed_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_purpose is null or p_purpose not in ('sms', 'phone_change')
     or coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$'
     or coalesce(char_length(p_sealed_code), 0) not between 20 and 200 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  insert into private.phone_codes (user_id, purpose, code_hash, sealed_code, expires_at)
  values (p_user_id, p_purpose, p_code_hash, p_sealed_code,
          now() + make_interval(secs => private.phone_code_setting('code_lifetime_seconds', 300)))
  on conflict (user_id, purpose) do update
    set code_hash = excluded.code_hash, sealed_code = excluded.sealed_code, wrong_tries = 0,
        sent_at = now(), expires_at = excluded.expires_at;
end;
$$;
revoke all on function public.store_phone_code(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.store_phone_code(uuid, text, text, text) to service_role;

-- Texting failed, so the code never arrived: it is dropped rather than left to be guessed.
create function public.drop_phone_code(p_user_id uuid, p_purpose text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.phone_codes where user_id = p_user_id and purpose = p_purpose;
$$;
revoke all on function public.drop_phone_code(uuid, text) from public, anon, authenticated;
grant execute on function public.drop_phone_code(uuid, text) to service_role;

-- 4. Checking a code (verify-phone-code, server key) ---------------------------------------------
-- p_phone: the number's digits ("1" and ten digits). p_user_id: the signed-in account when adding
-- a phone ('phone_change'); null when signing in ('sms'). p_code_hash: the function's keyed hash
-- of what was typed. p_network / p_device: the caller's address and app install ID, hashed here.
--
-- Outcomes: 'ok' (with Supabase's sealed code; the row is gone, so a code works once), 'wrong',
-- 'locked' (the fifth wrong try, or any try after it: a new code is needed), 'expired',
-- 'no_code' (none waiting: also a test number) and 'too_many' (this network or install has had
-- too many wrong codes in the last hour; nothing is checked). A number with no account gives
-- 'no_code', like a number whose code was used: neither says whether an account exists.
create function public.check_phone_code(
  p_phone text, p_user_id uuid, p_code_hash text, p_network text, p_device text)
returns table (outcome text, user_id uuid, sealed_code text, tries_left int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_purpose text := case when p_user_id is null then 'sms' else 'phone_change' end;
  v_network bytea := case when private.is_public_address(p_network)
                          then extensions.digest(p_network, 'sha256') end;
  v_device bytea := case when p_device ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                         then extensions.digest(lower(p_device), 'sha256') end;
  v_max int := private.phone_code_setting('max_wrong_per_code', 5);
  v_user uuid;
  v_row private.phone_codes;
begin
  if coalesce(p_phone, '') !~ '^1[0-9]{10}$' or coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  if (v_network is not null and (select count(*) from private.phone_code_misses m
        where m.network_hash = v_network and m.created_at > now() - interval '1 hour')
        >= private.phone_code_setting('wrong_per_network_per_hour', 20))
     or (v_device is not null and (select count(*) from private.phone_code_misses m
        where m.device_hash = v_device and m.created_at > now() - interval '1 hour')
        >= private.phone_code_setting('wrong_per_device_per_hour', 10)) then
    return query select 'too_many'::text, null::uuid, null::text, null::int;
    return;
  end if;

  if v_purpose = 'sms' then
    select u.id into v_user from auth.users u where u.phone = p_phone;
  else
    select u.id into v_user from auth.users u where u.id = p_user_id and u.phone_change = p_phone;
  end if;

  select * into v_row from private.phone_codes c
   where c.user_id = v_user and c.purpose = v_purpose
   for update;

  if v_row.user_id is null then
    insert into private.phone_code_misses (network_hash, device_hash) values (v_network, v_device);
    return query select 'no_code'::text, null::uuid, null::text, null::int;
  elsif v_row.expires_at <= now() then
    delete from private.phone_codes c where c.user_id = v_user and c.purpose = v_purpose;
    return query select 'expired'::text, null::uuid, null::text, null::int;
  elsif v_row.wrong_tries >= v_max then
    return query select 'locked'::text, null::uuid, null::text, 0;
  elsif v_row.code_hash <> p_code_hash then
    update private.phone_codes c set wrong_tries = c.wrong_tries + 1
     where c.user_id = v_user and c.purpose = v_purpose;
    insert into private.phone_code_misses (network_hash, device_hash) values (v_network, v_device);
    return query select case when v_row.wrong_tries + 1 >= v_max then 'locked' else 'wrong' end,
                        null::uuid, null::text, greatest(v_max - v_row.wrong_tries - 1, 0);
  else
    delete from private.phone_codes c where c.user_id = v_user and c.purpose = v_purpose;
    return query select 'ok'::text, v_user, v_row.sealed_code, null::int;
  end if;
end;
$$;
revoke all on function public.check_phone_code(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.check_phone_code(text, uuid, text, text, text) to service_role;

-- 5. Clean-up -----------------------------------------------------------------------------------
create function private.prune_phone_codes()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.phone_codes where expires_at < now() - interval '1 hour';
  delete from private.phone_code_misses where created_at < now() - interval '1 day';
$$;
revoke all on function private.prune_phone_codes() from public, anon, authenticated, service_role;
select cron.schedule('prune-phone-codes', '19 * * * *', 'select private.prune_phone_codes()');

-- 6. Warning operations when texts spike (Security & Access 2.4: "warn operations of SMS-cost
-- spikes") ---------------------------------------------------------------------------------------
alter table private.ops_alerts drop constraint ops_alerts_kind_check;
alter table private.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('break_glass', 'sms_spike'));

create index phone_code_sends_sent_time on private.phone_code_sends (requested_at desc)
  where outcome = 'sent';

-- Same as in 20261130000100_phone_sign_in.sql, plus: once the texts sent across all numbers in the
-- last hour reach sends_alert_per_hour, one alert is queued (at most one an hour).
create or replace function public.claim_phone_code_send(p_user_id uuid, p_phone text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_gap int;
  v_per_hour int;
  v_last timestamptz;
  v_hour int;
  v_outcome text;
  v_sent_hour int;
  v_alert_at int := private.phone_code_setting('sends_alert_per_hour', 100);
begin
  if p_user_id is null then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('phone_code:' || p_user_id::text, 0));

  select (value_json #>> '{}')::int into v_gap
    from public.app_config where key = 'phone_code_gap_seconds';
  select (value_json #>> '{}')::int into v_per_hour
    from public.app_config where key = 'phone_codes_per_hour';

  select max(requested_at) filter (where outcome = 'sent'),
         count(*) filter (where outcome = 'sent' and requested_at > now() - interval '1 hour')
    into v_last, v_hour
    from private.phone_code_sends
   where user_id = p_user_id and requested_at > now() - interval '1 hour';

  v_outcome := case
    when not private.is_supported_phone(p_phone) then 'unsupported_country'
    when v_last is not null and v_last > now() - make_interval(secs => coalesce(v_gap, 60))
      then 'too_soon'
    when v_hour >= coalesce(v_per_hour, 5) then 'hourly_limit'
    else 'sent'
  end;

  insert into private.phone_code_sends (user_id, outcome) values (p_user_id, v_outcome);

  if v_outcome = 'sent' then
    select count(*) into v_sent_hour from private.phone_code_sends s
     where s.outcome = 'sent' and s.requested_at > now() - interval '1 hour';
    if v_sent_hour >= v_alert_at then
      perform pg_advisory_xact_lock(hashtextextended('sms_spike_alert', 0));
      if not exists (select 1 from private.ops_alerts a
                      where a.kind = 'sms_spike' and a.created_at > now() - interval '1 hour') then
        insert into private.ops_alerts (kind, payload)
        values ('sms_spike', jsonb_build_object('sent_last_hour', v_sent_hour,
                                                'threshold', v_alert_at, 'at', now()));
      end if;
    end if;
  end if;
  return case when v_outcome = 'sent' then 'ok' else v_outcome end;
end;
$$;
