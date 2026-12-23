-- Match window and expiry (FT-036; PRD C9, D1, D2; TRD "A match expires on time" and
-- "Chat opens only after both reply"; DEC-02).
--
-- record_swipe (FT-030) already fixes the window when the match is made: the longer of the two
-- plans, 24, 48 or 168 hours, counted from the server's clock. This adds what keeps it fixed and on
-- time:
--
--   1. A match's terms never change once it exists: not the window, the deadline or the two people,
--      so a later plan change can't move a deadline. Its status only moves forward.
--   2. A message is accepted only while the match is open, by the server's clock: before the
--      deadline, or at any time once both people have written. A message at the deadline is late.
--   3. Each person's first message is stored on the match. When both have written in time the chat
--      opens for good and the match stops expiring.
--   4. A job marks matches past their deadline as expired, every minute. It never touches an open
--      chat. Reads don't wait for it: status_now(match) is the status by the server's clock now.
--
-- send_message (FT-042) and the one-message-each rule (FT-043) build on 2 and 3. The expiry notice
-- is FT-044's.

-- 1. Fixed terms, forward-only status ------------------------------------------------------------
-- Only database functions write matches; this holds even for them.
create function private.guard_match_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.member_low_id <> old.member_low_id or new.member_high_id <> old.member_high_id
     or new.window_hours <> old.window_hours or new.expires_at <> old.expires_at
     or new.created_at <> old.created_at
     or new.superlike_by is distinct from old.superlike_by
     -- A first message, once stored, is the one that counts; so is the moment the chat opened.
     or (old.low_first_message_at is not null
         and new.low_first_message_at is distinct from old.low_first_message_at)
     or (old.high_first_message_at is not null
         and new.high_first_message_at is distinct from old.high_first_message_at)
     or (old.chat_opened_at is not null and new.chat_opened_at is distinct from old.chat_opened_at)
  then
    raise exception 'MATCH_TERMS_FIXED' using errcode = 'PT409';
  end if;

  if new.status <> old.status and not (
       -- Both wrote in time.
       (old.status = 'active' and new.status = 'chat_open'
        and new.chat_opened_at is not null and new.chat_opened_at < new.expires_at)
       -- The deadline passed first.
    or (old.status = 'active' and new.status = 'expired'
        and new.chat_opened_at is null and now() >= new.expires_at)
       -- Unmatching or blocking ends any match.
    or (new.status in ('unmatched', 'blocked') and old.status in ('active', 'chat_open', 'expired'))
    or (old.status = 'unmatched' and new.status = 'blocked'))
  then
    raise exception 'MATCH_TERMS_FIXED' using errcode = 'PT409';
  end if;
  -- An open chat is always marked open.
  if new.chat_opened_at is not null and new.status = 'active' then
    raise exception 'MATCH_TERMS_FIXED' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_match_change() from public, anon, authenticated, service_role;

create trigger matches_guard_change
  before update on public.matches
  for each row execute function private.guard_match_change();

-- 2. Messages only while the match is open -----------------------------------------------------
-- Is the match open for a message at this moment? Before the deadline, or once the chat has opened.
create function private.match_is_open(p_match public.matches, p_at timestamptz)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_match.status = 'chat_open' or (p_match.status = 'active' and p_at < p_match.expires_at);
$$;
revoke all on function private.match_is_open(public.matches, timestamptz)
  from public, anon, authenticated, service_role;

-- Runs after the sender check. The time on a message is the server's, whatever was sent. The match
-- row stays locked until the message is saved, so the expiry job can't close it in between.
create function private.guard_message_window()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_match public.matches;
begin
  select * into v_match from public.matches m where m.id = new.match_id for update;
  if v_match.status in ('unmatched', 'blocked') then
    raise exception 'MATCH_CLOSED' using errcode = 'PT403';
  end if;
  if not private.match_is_open(v_match, now()) then
    raise exception 'MATCH_EXPIRED' using errcode = 'PT410';
  end if;
  new.created_at := now();
  return new;
end;
$$;
revoke all on function private.guard_message_window() from public, anon, authenticated, service_role;

create trigger messages_window
  before insert on public.messages
  for each row execute function private.guard_message_window();

-- 3. First messages, and the chat opening ------------------------------------------------------
create function private.record_first_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_match public.matches;
begin
  update public.matches m
     set low_first_message_at = case when new.sender_id = m.member_low_id
                                     then coalesce(m.low_first_message_at, new.created_at)
                                     else m.low_first_message_at end,
         high_first_message_at = case when new.sender_id = m.member_high_id
                                      then coalesce(m.high_first_message_at, new.created_at)
                                      else m.high_first_message_at end
   where m.id = new.match_id
     and ((new.sender_id = m.member_low_id and m.low_first_message_at is null)
       or (new.sender_id = m.member_high_id and m.high_first_message_at is null))
  returning * into v_match;

  -- The second person's first message, before the deadline (guard_message_window made sure).
  if found and v_match.status = 'active'
     and v_match.low_first_message_at is not null and v_match.high_first_message_at is not null then
    update public.matches m set chat_opened_at = new.created_at, status = 'chat_open'
     where m.id = new.match_id;
  end if;
  return null;
end;
$$;
revoke all on function private.record_first_message() from public, anon, authenticated, service_role;

create trigger messages_record_first
  after insert on public.messages
  for each row execute function private.record_first_message();

-- 4. Expiry --------------------------------------------------------------------------------------
-- Marks matches past their deadline as expired, a batch at a time, and returns how many. A match
-- whose row is locked (a message being saved) is left for the next run.
create function private.expire_matches(p_limit int default 5000)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  update public.matches m set status = 'expired'
   where m.id in (select x.id from public.matches x
                   where x.status = 'active' and x.expires_at <= now() and x.chat_opened_at is null
                   order by x.expires_at
                   limit greatest(p_limit, 1)
                   for update skip locked);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.expire_matches(int) from public, anon, authenticated, service_role;
select cron.schedule('expire-matches', '* * * * *', 'select private.expire_matches()');

-- The status by the server's clock now, which the job may not have caught up with yet. The app
-- reads it alongside the row: /matches?select=*,status_now.
create function public.status_now(p_match public.matches)
returns public.match_status
language sql
stable
set search_path = ''
as $$
  select case when p_match.status = 'active' and now() >= p_match.expires_at
              then 'expired'::public.match_status
              else p_match.status end;
$$;
revoke all on function public.status_now(public.matches) from public, anon;
grant execute on function public.status_now(public.matches) to authenticated, service_role;
