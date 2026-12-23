-- Changing the phone or email on an account (FT-066; PRD C07 and H2; Security & Access 2.4 and 2.5).
--
--   1. The member proves it is them with a code sent to the phone or email already on the account.
--      That holds for 10 minutes, and only for the session that entered it.
--   2. They enter a new phone or email. One already in use is refused; otherwise a code goes to it.
--   3. The right code changes it, signs out the account's other phones and hands the old phone or
--      email back to the change-contact Edge Function, which sends it a notice.
--
-- The codes are ours, not Supabase Auth's, whose email change asks for two codes and which cannot
-- check a code sent to the current email. They follow the sign-in rules: six digits, 5 minutes, one
-- use, five tries, 60 seconds apart, five an hour. The function keeps only a keyed hash here.
--
-- Supabase Auth would still let anyone holding a session swap the phone with one code, to the new
-- number alone. guard_contact_change refuses every change that did not come through step 3.

-- 1. Codes -------------------------------------------------------------------------------------
-- A row without a code_hash is a number or email that was refused because it is in use. It counts
-- toward the hourly limit, so this can't be used to look up who has an account.
create table private.contact_codes (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references auth.users (id) on delete cascade,
  session_id uuid not null,
  step text not null check (step in ('current', 'new')),
  channel text not null check (channel in ('phone', 'email')),
  destination text not null check (char_length(destination) <= 254),
  code_hash text check (code_hash ~ '^[0-9a-f]{64}$'),
  wrong_tries smallint not null default 0 check (wrong_tries >= 0),
  sent_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index contact_codes_member on private.contact_codes (member_id, sent_at desc);
create index contact_codes_destination on private.contact_codes (destination, sent_at desc);
alter table private.contact_codes enable row level security;
revoke all on private.contact_codes from public, anon, authenticated, service_role;

-- Numbers and emails are kept for a day at most.
create function private.prune_contact_codes()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.contact_codes where sent_at < now() - interval '1 day';
$$;
revoke all on function private.prune_contact_codes() from public, anon, authenticated, service_role;
select cron.schedule('prune-contact-codes', '29 * * * *', 'select private.prune_contact_codes()');

-- A phone sign-up whose code was never entered. It holds the number without having proved it, so it
-- never stands in the way of someone who has (the daily clean-up removes the same ones after 7 days).
create function private.is_unproven_sign_up(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
     where u.id = p_user_id and u.phone_confirmed_at is null and u.email_confirmed_at is null
       and not exists (select 1 from public.members m where m.id = u.id)
       and not exists (select 1 from auth.identities i
                        where i.user_id = u.id and i.provider <> 'phone'));
$$;
revoke all on function private.is_unproven_sign_up(uuid)
  from public, anon, authenticated, service_role;

-- 2. Asking for a code (change-contact, server key) -----------------------------------------------
-- p_value: the new phone (digits) or email for step 'new'; null for 'current', whose destination is
-- read here and handed back. Outcomes: 'ok', 'too_soon' (retry_after seconds), 'hourly_limit',
-- 'proof_required', 'taken', 'unsupported_country', 'invalid', 'not_allowed'.
create function public.claim_contact_code(
  p_user_id uuid, p_session_id uuid, p_step text, p_channel text, p_value text, p_code_hash text)
returns table (outcome text, destination text, code_id uuid, retry_after int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current text;
  v_to text;
  v_gap int;
  v_per_hour int;
  v_last timestamptz;
  v_id uuid;
  v_texts int;
  v_alert_at int := private.phone_code_setting('sends_alert_per_hour', 100);
begin
  if p_user_id is null or p_session_id is null
     or coalesce(p_step, '') not in ('current', 'new')
     or coalesce(p_channel, '') not in ('phone', 'email')
     or coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('contact_code:' || p_user_id::text, 0));

  select case when p_channel = 'phone' then case when u.phone_confirmed_at is not null then u.phone end
              else case when u.email_confirmed_at is not null then u.email end end
    into v_current
    from auth.users u join public.members m on m.id = u.id
   where u.id = p_user_id and m.status in ('active', 'paused') and m.deleted_at is null;
  if not found then
    return query select 'not_allowed'::text, null::text, null::uuid, null::int;
    return;
  end if;

  if p_step = 'current' then
    v_to := nullif(v_current, '');
  else
    if not exists (select 1 from private.contact_codes c
                    where c.member_id = p_user_id and c.session_id = p_session_id
                      and c.step = 'current' and c.used_at > now() - interval '10 minutes') then
      return query select 'proof_required'::text, null::text, null::uuid, null::int;
      return;
    end if;
    if p_channel = 'phone' and not private.is_supported_phone(p_value) then
      return query select 'unsupported_country'::text, null::text, null::uuid, null::int;
      return;
    end if;
    v_to := case when p_channel = 'phone' then p_value else lower(btrim(p_value)) end;
    if p_channel = 'email' and (char_length(v_to) > 254 or v_to !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$')
       or v_to = v_current then
      v_to := null;
    end if;
  end if;
  if v_to is null then
    return query select 'invalid'::text, null::text, null::uuid, null::int;
    return;
  end if;

  select (value_json #>> '{}')::int into v_gap
    from public.app_config where key = 'phone_code_gap_seconds';
  select (value_json #>> '{}')::int into v_per_hour
    from public.app_config where key = 'phone_codes_per_hour';
  v_gap := coalesce(v_gap, 60);
  v_per_hour := coalesce(v_per_hour, 5);

  -- 60 seconds between codes to one place. A used code is not waited for.
  select max(c.sent_at) into v_last from private.contact_codes c
   where c.member_id = p_user_id and c.step = p_step and c.destination = v_to
     and c.code_hash is not null and c.used_at is null;
  if v_last > now() - make_interval(secs => v_gap) then
    return query select 'too_soon'::text, null::text, null::uuid,
      greatest(1, ceil(extract(epoch from v_last - now()) + v_gap)::int);
    return;
  end if;
  -- Five an hour for the member, and for the place the codes go, whoever asks for them.
  if (select count(*) from private.contact_codes c
       where c.member_id = p_user_id and c.step = p_step and c.channel = p_channel
         and c.sent_at > now() - interval '1 hour') >= v_per_hour
     or (select count(*) from private.contact_codes c
          where c.destination = v_to and c.code_hash is not null
            and c.sent_at > now() - interval '1 hour') >= v_per_hour then
    return query select 'hourly_limit'::text, null::text, null::uuid, null::int;
    return;
  end if;

  if p_step = 'new' and exists (
       select 1 from auth.users u
        where u.id <> p_user_id
          and case when p_channel = 'phone' then u.phone = v_to and not private.is_unproven_sign_up(u.id)
                   else lower(u.email) = v_to end) then
    insert into private.contact_codes (member_id, session_id, step, channel, destination, expires_at)
    values (p_user_id, p_session_id, p_step, p_channel, v_to, now());
    return query select 'taken'::text, null::text, null::uuid, null::int;
    return;
  end if;

  insert into private.contact_codes
    (member_id, session_id, step, channel, destination, code_hash, expires_at)
  values (p_user_id, p_session_id, p_step, p_channel, v_to, p_code_hash,
          now() + make_interval(secs => private.phone_code_setting('code_lifetime_seconds', 300)))
  returning id into v_id;

  -- These texts count toward the alert that sign-in texts raise (at most one an hour).
  if p_channel = 'phone' then
    select (select count(*) from private.phone_code_sends s
             where s.outcome = 'sent' and s.requested_at > now() - interval '1 hour')
         + (select count(*) from private.contact_codes c
             where c.channel = 'phone' and c.code_hash is not null
               and c.sent_at > now() - interval '1 hour')
      into v_texts;
    if v_texts >= v_alert_at then
      perform pg_advisory_xact_lock(hashtextextended('sms_spike_alert', 0));
      if not exists (select 1 from private.ops_alerts a
                      where a.kind = 'sms_spike' and a.created_at > now() - interval '1 hour') then
        insert into private.ops_alerts (kind, payload)
        values ('sms_spike', jsonb_build_object('sent_last_hour', v_texts, 'threshold', v_alert_at,
                                                'at', now()));
      end if;
    end if;
  end if;
  return query select 'ok'::text, v_to, v_id, null::int;
end;
$$;
revoke all on function public.claim_contact_code(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_contact_code(uuid, uuid, text, text, text, text) to service_role;

-- The code could not be sent, so it is dropped and doesn't count toward the limits.
create function public.drop_contact_code(p_code_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.contact_codes where id = p_code_id and used_at is null;
$$;
revoke all on function public.drop_contact_code(uuid) from public, anon, authenticated;
grant execute on function public.drop_contact_code(uuid) to service_role;

-- 3. Checking a code (change-contact, server key) --------------------------------------------------
-- A right code to the current contact is the proof (proven_until). A right code to the new one makes
-- the change, all of it or none, and returns the old phone or email. Outcomes: 'ok', 'wrong',
-- 'locked', 'expired', 'too_many' (from this network or install), 'taken', 'not_allowed'. A used
-- code is 'wrong'.
create function public.check_contact_code(
  p_user_id uuid, p_session_id uuid, p_step text, p_channel text, p_value text, p_code_hash text,
  p_network text, p_device text)
returns table (outcome text, old_contact text, proven_until timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_network bytea := case when private.is_public_address(p_network)
                          then extensions.digest(p_network, 'sha256') end;
  v_device bytea := case when p_device ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                         then extensions.digest(lower(p_device), 'sha256') end;
  v_max int := private.phone_code_setting('max_wrong_per_code', 5);
  v_current text;
  v_to text;
  v_row private.contact_codes;
begin
  if p_user_id is null or p_session_id is null
     or coalesce(p_step, '') not in ('current', 'new')
     or coalesce(p_channel, '') not in ('phone', 'email')
     or coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  select case when p_channel = 'phone' then u.phone else u.email end into v_current
    from auth.users u join public.members m on m.id = u.id
   where u.id = p_user_id and m.status in ('active', 'paused') and m.deleted_at is null;
  if not found then
    return query select 'not_allowed'::text, null::text, null::timestamptz;
    return;
  end if;

  if (v_network is not null and (select count(*) from private.phone_code_misses m
        where m.network_hash = v_network and m.created_at > now() - interval '1 hour')
        >= private.phone_code_setting('wrong_per_network_per_hour', 20))
     or (v_device is not null and (select count(*) from private.phone_code_misses m
        where m.device_hash = v_device and m.created_at > now() - interval '1 hour')
        >= private.phone_code_setting('wrong_per_device_per_hour', 10)) then
    return query select 'too_many'::text, null::text, null::timestamptz;
    return;
  end if;

  v_to := case when p_step = 'current' then v_current
               when p_channel = 'phone' then p_value else lower(btrim(p_value)) end;
  -- Only the newest code sent there from this session counts.
  select * into v_row from private.contact_codes c
   where c.member_id = p_user_id and c.session_id = p_session_id and c.step = p_step
     and c.channel = p_channel and c.destination = v_to and c.code_hash is not null
   order by c.sent_at desc, c.id limit 1
   for update;

  if v_row.id is null or v_row.used_at is not null then
    insert into private.phone_code_misses (network_hash, device_hash) values (v_network, v_device);
    return query select 'wrong'::text, null::text, null::timestamptz;
    return;
  elsif v_row.expires_at <= now() then
    return query select 'expired'::text, null::text, null::timestamptz;
    return;
  elsif v_row.wrong_tries >= v_max then
    return query select 'locked'::text, null::text, null::timestamptz;
    return;
  elsif v_row.code_hash <> p_code_hash then
    update private.contact_codes c set wrong_tries = c.wrong_tries + 1 where c.id = v_row.id;
    insert into private.phone_code_misses (network_hash, device_hash) values (v_network, v_device);
    return query select case when v_row.wrong_tries + 1 >= v_max then 'locked' else 'wrong' end,
                        null::text, null::timestamptz;
    return;
  end if;

  update private.contact_codes c set used_at = now() where c.id = v_row.id;
  if p_step = 'current' then
    return query select 'ok'::text, null::text, now() + interval '10 minutes';
    return;
  end if;

  begin
    perform set_config('serious_ish.changing_contact', p_user_id::text, true);
    if p_channel = 'phone' then
      delete from auth.users u
       where u.phone = v_to and u.id <> p_user_id and private.is_unproven_sign_up(u.id);
      update auth.users
         set phone = v_to, phone_confirmed_at = now(), phone_change = '', phone_change_token = '',
             updated_at = now()
       where id = p_user_id;
      -- A sign-in code waiting for the old number is no use now.
      delete from private.phone_codes c where c.user_id = p_user_id;
    else
      if exists (select 1 from auth.users u where lower(u.email) = v_to and u.id <> p_user_id) then
        raise unique_violation;
      end if;
      update auth.users
         set email = v_to, email_confirmed_at = now(), email_change = '',
             email_change_token_new = '', email_change_token_current = '', updated_at = now()
       where id = p_user_id;
    end if;
    perform set_config('serious_ish.changing_contact', '', true);
  exception when unique_violation then
    -- Someone else confirmed it first; everything in this block is undone.
    return query select 'taken'::text, null::text, null::timestamptz;
    return;
  end;

  -- Supabase Auth keeps a copy on the sign-in method. An account that took its email from Google has
  -- none for email yet.
  update auth.identities i
     set identity_data = i.identity_data
           || jsonb_build_object(p_channel, v_to, p_channel || '_verified', true),
         updated_at = now()
   where i.user_id = p_user_id and i.provider = p_channel;
  if not found then
    insert into auth.identities
      (user_id, provider, provider_id, identity_data, last_sign_in_at, created_at, updated_at)
    values (p_user_id, p_channel, p_user_id::text,
            jsonb_build_object('sub', p_user_id::text, p_channel, v_to, p_channel || '_verified', true),
            now(), now(), now());
  end if;

  -- Other phones sign in again, with the new number.
  delete from auth.sessions s where s.user_id = p_user_id and s.id <> p_session_id;
  -- For support, when someone says it wasn't them. The old and new values stay out of the log.
  perform private.write_service_audit('edge:change_contact', 'member.contact_changed', 'member', p_user_id,
    jsonb_build_object('channel', p_channel, 'session_id', p_session_id));
  return query select 'ok'::text, v_current, null::timestamptz;
end;
$$;
revoke all on function public.check_contact_code(uuid, uuid, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.check_contact_code(uuid, uuid, text, text, text, text, text, text)
  to service_role;

-- 4. No other way to change them ---------------------------------------------------------------------
-- Runs inside Supabase Auth's own transaction. Adding a first phone or email in sign-up, and erasing
-- a deleted account, are not changes to a confirmed one. Clearing one is refused too: it could then
-- be added again as if it were the first.
create function private.guard_contact_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('serious_ish.changing_contact', true), '') <> new.id::text
     and exists (select 1 from public.members m where m.id = new.id and m.deleted_at is null) then
    raise exception 'CONTACT_CHANGE_NOT_ALLOWED' using errcode = 'PT403';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_contact_change() from public, anon, authenticated, service_role;

create trigger guard_contact_change
  before update of phone, email on auth.users
  for each row
  when ((old.phone_confirmed_at is not null and coalesce(new.phone, '') <> coalesce(old.phone, ''))
     or (old.email_confirmed_at is not null and coalesce(new.email, '') <> coalesce(old.email, '')))
  execute function private.guard_contact_change();
