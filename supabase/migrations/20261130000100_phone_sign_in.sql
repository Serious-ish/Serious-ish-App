-- Phone sign-up and sign-in (FT-013; PRD A1; Security & Access 2.3, 2.4 and 6.2 A01 to A08).
--
-- Supabase Auth makes the six-digit code, keeps it for 5 minutes (the project's SMS OTP expiry)
-- and checks it. Supabase does not text it: its Send SMS hook passes the code to our send-sms
-- Edge Function, which asks public.claim_phone_code_send here whether this phone may get a code
-- now, then texts it through Twilio. That gives the approved per-phone limits and a log of every
-- refusal, which Supabase's own limits (per network address) do not.
--
--   1. private.hook_before_user_created refuses a new sign-in record for a number outside +1
--      (Canada and US, SEC-03), so no account row and no text exist for it (A02).
--   2. public.claim_phone_code_send: +1 only; at least 60 seconds between codes and at most
--      five per phone per hour. Every request is logged, refusals included, by account ID and
--      outcome only, never the phone number (TRD 7.8 logging rule).
--   3. private.create_member_on_phone_confirmed: the first confirmed phone creates exactly one
--      members row; the same number later signs in to that account (PRD A1, Security 2.3).

-- 1. Refuse numbers outside +1 before an account exists ------------------------------------
-- Supabase stores phone numbers as digits without the "+". A +1 number is 1 followed by a
-- 10-digit North American number whose area code and exchange do not start with 0 or 1.
create function private.is_supported_phone(p_phone text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_phone ~ '^1[2-9][0-9]{2}[2-9][0-9]{6}$', false);
$$;

create function private.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_phone text := nullif(event -> 'user' ->> 'phone', '');
begin
  -- Social sign-in (FT-015) arrives without a phone; the phone step still follows.
  if v_phone is not null and not private.is_supported_phone(v_phone) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 422, 'message', 'UNSUPPORTED_COUNTRY'));
  end if;
  return '{}'::jsonb;
end;
$$;

-- 2. Per-phone sending limits ---------------------------------------------------------------
create table private.phone_code_sends (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  requested_at timestamptz not null default now(),
  outcome text not null check (outcome in (
    'sent', 'send_failed', 'too_soon', 'hourly_limit', 'unsupported_country'))
);
create index phone_code_sends_user_time on private.phone_code_sends (user_id, requested_at desc);
alter table private.phone_code_sends enable row level security;
revoke all on private.phone_code_sends from public, anon, authenticated, service_role;

insert into public.app_config (key, value_json) values
  ('phone_code_gap_seconds', '60'),
  ('phone_codes_per_hour', '5');

-- Called by the send-sms Edge Function (server key) for each code Supabase asks it to text.
-- Returns 'ok' to send, or the refusal: 'too_soon' (A05), 'hourly_limit' (A06) or
-- 'unsupported_country' (A02). Concurrent requests for one account are taken one at a time.
create function public.claim_phone_code_send(p_user_id uuid, p_phone text)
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
  return case when v_outcome = 'sent' then 'ok' else v_outcome end;
end;
$$;

-- When Twilio does not take the text, the claimed send is marked failed so it does not count
-- toward the limits (the person can try again straight away; A08).
create function public.mark_phone_code_failed(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.phone_code_sends set outcome = 'send_failed'
   where id = (select id from private.phone_code_sends
                where user_id = p_user_id and outcome = 'sent'
                order by requested_at desc limit 1);
$$;

-- Send log rows are kept for a day: long enough for the hourly limit and to look into abuse.
create function private.prune_phone_code_sends()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.phone_code_sends where requested_at < now() - interval '1 day';
$$;
select cron.schedule('prune-phone-code-sends', '17 * * * *',
  'select private.prune_phone_code_sends()');

-- 3. One account per confirmed phone ---------------------------------------------------------
create function private.create_member_on_phone_confirmed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.phone_confirmed_at is not null
     and (tg_op = 'INSERT' or old.phone_confirmed_at is null) then
    insert into public.members (id) values (new.id) on conflict (id) do nothing;
  end if;
  return new;
end;
$$;

create trigger create_member_on_phone_confirmed
  after insert or update of phone_confirmed_at on auth.users
  for each row execute function private.create_member_on_phone_confirmed();

-- Grants ------------------------------------------------------------------------------------
revoke all on function private.is_supported_phone(text) from public, anon, authenticated;
revoke all on function private.hook_before_user_created(jsonb)
  from public, anon, authenticated, service_role;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.hook_before_user_created(jsonb) to supabase_auth_admin;
grant execute on function private.is_supported_phone(text) to supabase_auth_admin;

revoke all on function public.claim_phone_code_send(uuid, text) from public, anon, authenticated;
revoke all on function public.mark_phone_code_failed(uuid) from public, anon, authenticated;
grant execute on function public.claim_phone_code_send(uuid, text) to service_role;
grant execute on function public.mark_phone_code_failed(uuid) to service_role;

revoke all on function private.prune_phone_code_sends()
  from public, anon, authenticated, service_role;
revoke all on function private.create_member_on_phone_confirmed()
  from public, anon, authenticated, service_role;
