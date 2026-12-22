-- Retention and deletion worker (FT-067; TRD 4.4 deletion_requests and data_exports, TRD-07 and
-- the daily purge job; Security & Access 5.2, 8.1, X03 to X05, A05 and A18).
--
-- Starting values from Security & Access 8.1 (approved 2 November 2026), kept in app_config so
-- they can change without a release:
--   deleted account     hidden at once, erased within 30 days (the purge starts 2 days before the
--                       deadline, so files have time to go); backups roll off about 35 days after
--   rejected photos     30 days from when it was rejected or removed
--   chat after unmatch  30 days, unless an open case points at one of its messages; a message a
--                       report points at keeps its row (reports need it) with the text erased
--   private export file 7 days after it is provided
-- Report evidence keeps its own schedule and legal holds (FT-047); text-code logs, sign-up
-- networks and usage charges already have their own prune jobs.
--
-- How an account goes:
--   1. private.begin_account_deletion hides it at once: status 'deleted', sessions and push
--      tokens gone, live matches ended, and a deletion request due in 30 days.
--   2. The daily purge erases it once it is due. If the member is reported in a case that is not
--      resolved yet (by name or through a message they sent), the request waits ('pending_hold', reason 'open_case') and goes as soon as
--      the case is resolved. Erasing removes the profile, photos, chats, likes, identity and
--      contact details; what stays is the bare account ID (so case and billing records still
--      join), the deletion request, case records under FT-047's schedule and billing records.
--   3. Photo and export files cannot be deleted from SQL (Supabase blocks it), so they go into a
--      file queue that the purge-files Edge Function empties through the Storage API. The request
--      says 'purging' until every file is gone, and only then 'completed' with purged_at. It never
--      claims the account is erased early.
--   4. A step that fails is retried (accounts daily, files with growing gaps) and opens a
--      retention failure: a staff task an admin can list and retry, with one email to the owner.
--      File failures share one task, so an outage sends one email, not one per file. A daily
--      check also opens that task when a file gives up or waits more than a day (a crashed
--      function or a missing secret), so an account never sits in 'purging' unnoticed.
--      Failures and run records hold IDs, counts and short codes only, never content.

-- Values ----------------------------------------------------------------------------------------------
insert into public.app_config (key, value_json) values
  ('retention_days', '{"account_erase": 30, "rejected_photos": 30, "unmatched_chat": 30, "export_link": 7}')
on conflict (key) do nothing;

create function private.retention_days(p_kind text)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select (c.value_json ->> p_kind)::int from public.app_config c where c.key = 'retention_days'),
    case p_kind when 'export_link' then 7 else 30 end);
$$;
revoke all on function private.retention_days(text) from public, anon, authenticated, service_role;

-- A private bucket for export files (FT-071 writes them; this worker removes them).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('data-exports', 'data-exports', false, 52428800, array['application/zip', 'application/json'])
on conflict (id) do update set public = false;

-- When a photo was last rejected, removed or approved. Moving a photo does not reset it, so the
-- 30 days for a rejected photo count from the decision.
alter table public.photos add column moderation_changed_at timestamptz;
update public.photos set moderation_changed_at = updated_at;
alter table public.photos alter column moderation_changed_at set default now(),
  alter column moderation_changed_at set not null;

create function private.stamp_photo_moderation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.moderation_status is distinct from old.moderation_status then
    new.moderation_changed_at := now();
  end if;
  return new;
end;
$$;
revoke all on function private.stamp_photo_moderation() from public, anon, authenticated, service_role;
create trigger photos_stamp_moderation before update of moderation_status on public.photos
  for each row execute function private.stamp_photo_moderation();

-- Queues and records --------------------------------------------------------------------------------
-- Files waiting to be deleted through the Storage API. A row is removed once its file is gone.
create table private.retention_file_deletions (
  id uuid primary key default gen_random_uuid(),
  bucket text not null check (bucket in ('photos-intake', 'photos', 'data-exports')),
  path text not null check (path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._/-]{1,200}$'),
  deletion_request_id uuid references public.deletion_requests (id) on delete cascade,
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or last_error ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now(),
  unique (bucket, path)
);
create index retention_file_deletions_due_idx on private.retention_file_deletions (next_attempt_at);
create index retention_file_deletions_request_idx on private.retention_file_deletions (deletion_request_id);
alter table private.retention_file_deletions enable row level security;
revoke all on private.retention_file_deletions from public, anon, authenticated, service_role;

-- Staff tasks for a step that failed. One open task per step and subject.
create table private.retention_failures (
  id uuid primary key default gen_random_uuid(),
  step text not null check (step in ('account', 'file', 'rejected_photos', 'unmatched_chats', 'export_links')),
  subject_id uuid,
  attempts int not null default 1 check (attempts >= 1),
  last_error text not null check (last_error ~ '^[a-z0-9_]{1,40}$'),
  first_failed_at timestamptz not null default now(),
  last_failed_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index retention_failures_open_idx
  on private.retention_failures (step, coalesce(subject_id, '00000000-0000-0000-0000-000000000000'))
  where resolved_at is null;
alter table private.retention_failures enable row level security;
revoke all on private.retention_failures from public, anon, authenticated, service_role;

-- One row per daily run: counts only.
create table private.retention_purge_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  counts jsonb not null default '{}'
);
alter table private.retention_purge_runs enable row level security;
revoke all on private.retention_purge_runs from public, anon, authenticated, service_role;

alter table private.ops_alerts drop constraint ops_alerts_kind_check;
alter table private.ops_alerts add constraint ops_alerts_kind_check
  check (kind in ('break_glass', 'sms_spike', 'retention_failed'));

-- Opens (or adds a try to) the staff task for a failed step. The owner is emailed once per task.
create function private.record_retention_failure(p_step text, p_subject uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_code text := coalesce(nullif(regexp_replace(lower(coalesce(p_error, '')), '[^a-z0-9_]', '_', 'g'), ''), 'unknown');
begin
  v_code := left(v_code, 40);
  update private.retention_failures f
     set attempts = f.attempts + 1, last_error = v_code, last_failed_at = now()
   where f.step = p_step and f.subject_id is not distinct from p_subject and f.resolved_at is null
  returning f.id into v_id;
  if v_id is null then
    insert into private.retention_failures (step, subject_id, last_error)
    values (p_step, p_subject, v_code)
    returning id into v_id;
    insert into private.ops_alerts (kind, payload)
    values ('retention_failed', jsonb_build_object('failure_id', v_id, 'step', p_step, 'code', v_code,
                                                   'at', to_jsonb(now())));
  end if;
end;
$$;
revoke all on function private.record_retention_failure(text, uuid, text)
  from public, anon, authenticated, service_role;

create function private.resolve_retention_failure(p_step text, p_subject uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.retention_failures f set resolved_at = now()
   where f.step = p_step and f.subject_id is not distinct from p_subject and f.resolved_at is null;
$$;
revoke all on function private.resolve_retention_failure(text, uuid)
  from public, anon, authenticated, service_role;

-- 1. Hiding an account at once ------------------------------------------------------------------------
-- The step FT-070's Delete account calls after fresh proof. Safe to call twice: a second call
-- returns the open request. Returns the deletion request ID.
create function private.begin_account_deletion(p_member uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request uuid;
begin
  perform 1 from public.members m where m.id = p_member for update;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  select d.id into v_request from public.deletion_requests d
   where d.member_id = p_member and d.status <> 'completed'
   order by d.requested_at desc limit 1;
  if v_request is null then
    insert into public.deletion_requests (member_id, purge_after)
    values (p_member, now() + make_interval(days => private.retention_days('account_erase')))
    returning id into v_request;
  end if;

  update public.members
     set status = 'deleted', deleted_at = coalesce(deleted_at, now())
   where id = p_member;
  update public.matches
     set status = 'unmatched'
   where (member_low_id = p_member or member_high_id = p_member)
     and status in ('active', 'chat_open');
  delete from public.push_tokens where member_id = p_member;
  delete from auth.sessions where user_id = p_member;
  return v_request;
end;
$$;
revoke all on function private.begin_account_deletion(uuid) from public, anon, authenticated, service_role;

-- Erases one match's chat. A message a report points at keeps its row, because the report needs
-- it, but its text is erased (the case's sealed evidence is kept separately, FT-047). If an open
-- case points at a message in the chat, nothing is touched and -1 is returned; otherwise the
-- number of messages deleted.
create function private.erase_match_chat(p_match uuid)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n int;
begin
  if exists (select 1 from public.reports r
             join public.messages x on x.id = r.reported_message_id
             where x.match_id = p_match and r.status <> 'resolved') then
    return -1;
  end if;
  update public.messages x
     set body = 'Message erased', deleted_at = coalesce(x.deleted_at, now())
   where x.match_id = p_match and x.body <> 'Message erased'
     and exists (select 1 from public.reports r where r.reported_message_id = x.id);
  delete from public.messages x
   where x.match_id = p_match
     and not exists (select 1 from public.reports r where r.reported_message_id = x.id);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function private.erase_match_chat(uuid) from public, anon, authenticated, service_role;

-- 2. Erasing a due account ----------------------------------------------------------------------------
-- A member's phone and email sign-in methods can't be removed (FT-015), except by the purge
-- erasing that member, which says so for its own transaction only.
create or replace function private.keep_contact_sign_in()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.provider in ('phone', 'email')
     and coalesce(current_setting('serious_ish.purging_member', true), '') <> old.user_id::text
     and (exists (select 1 from public.members m where m.id = old.user_id)
          or exists (select 1 from public.staff s where s.auth_user_id = old.user_id)) then
    raise exception 'SIGN_IN_METHOD_REQUIRED' using errcode = 'PT409';
  end if;
  return old;
end;
$$;

-- Returns the request's status afterwards. Runs in the caller's transaction: if any step fails,
-- nothing in it is kept and the request stays as it was.
create function private.purge_account(p_request uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.deletion_requests%rowtype;
  v_member uuid;
begin
  select * into v_request from public.deletion_requests d where d.id = p_request for update;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;
  if v_request.status in ('purging', 'completed')
     or v_request.purge_after - interval '2 days' > now() then
    return v_request.status;
  end if;
  v_member := v_request.member_id;

  -- A case about this member that is still open keeps the account until it is resolved.
  if exists (select 1 from public.reports r
             left join public.messages x on x.id = r.reported_message_id
             where r.status <> 'resolved'
               and (r.reported_member_id = v_member or x.sender_id = v_member)) then
    update public.deletion_requests
       set status = 'pending_hold', exception_reason = 'open_case'
     where id = p_request;
    return 'pending_hold';
  end if;

  -- Files first, into the queue; the rows that point at them go next.
  insert into private.retention_file_deletions (bucket, path, deletion_request_id)
  select b.bucket, p.storage_path, p_request
    from public.photos p
    cross join (values ('photos-intake'), ('photos')) b(bucket)
   where p.member_id = v_member
  union all
  select 'data-exports', e.storage_path, p_request
    from public.data_exports e
   where e.member_id = v_member and e.storage_path is not null
  on conflict (bucket, path) do update set deletion_request_id = excluded.deletion_request_id;

  delete from public.photos where member_id = v_member;
  delete from public.prompt_answers where member_id = v_member;
  delete from public.member_interests where member_id = v_member;
  delete from public.profiles where member_id = v_member;
  delete from public.member_identity where member_id = v_member;
  delete from public.member_locations where member_id = v_member;
  delete from public.discovery_preferences where member_id = v_member;
  delete from public.notification_preferences where member_id = v_member;
  delete from public.push_tokens where member_id = v_member;
  delete from public.swipes where swiper_id = v_member or target_id = v_member;
  -- Chats: an open case keeps its chat (the daily sweep erases it later); otherwise the chat is
  -- erased and the match goes once no reported message is left in it.
  perform private.erase_match_chat(m.id)
     from public.matches m
    where m.member_low_id = v_member or m.member_high_id = v_member;
  delete from public.matches m
   where (m.member_low_id = v_member or m.member_high_id = v_member)
     and not exists (select 1 from public.messages x where x.match_id = m.id);
  delete from public.blocks where blocker_id = v_member or blocked_id = v_member;
  delete from public.entitlements where member_id = v_member;
  delete from public.usage_counters where member_id = v_member;
  delete from private.usage_charges where member_id = v_member;
  delete from public.verifications where member_id = v_member;
  delete from public.consents where member_id = v_member;
  delete from public.waitlist_entries where member_id = v_member;
  delete from public.support_requests where member_id = v_member;
  delete from public.appeals where member_id = v_member;
  delete from public.data_exports where member_id = v_member;

  -- The sign-in record stays as a bare ID (case and billing rows point at it), with no phone,
  -- email, password, name or way to sign in.
  perform set_config('serious_ish.purging_member', v_member::text, true);
  delete from auth.identities where user_id = v_member;
  perform set_config('serious_ish.purging_member', '', true);
  delete from auth.sessions where user_id = v_member;
  delete from auth.mfa_factors where user_id = v_member;
  delete from auth.one_time_tokens where user_id = v_member;
  update auth.users
     set phone = null, phone_confirmed_at = null, phone_change = '', phone_change_token = '',
         email = null, email_confirmed_at = null, email_change = '', email_change_token_new = '',
         email_change_token_current = '', encrypted_password = null,
         raw_user_meta_data = '{}', raw_app_meta_data = '{"provider": "deleted", "providers": []}',
         banned_until = 'infinity', deleted_at = coalesce(deleted_at, now())
   where id = v_member;
  update public.members
     set status = 'deleted', deleted_at = coalesce(deleted_at, now()),
         went_live_at = null, last_active_at = null
   where id = v_member;

  update public.deletion_requests
     set status = 'purging', exception_reason = null
   where id = p_request;
  perform private.finish_account_purges();
  select d.status into v_request.status from public.deletion_requests d where d.id = p_request;
  return v_request.status;
end;
$$;

-- A request is completed only once its last file is gone.
create function private.finish_account_purges()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_done int;
begin
  update public.deletion_requests d
     set status = 'completed', purged_at = now()
   where d.status = 'purging'
     and not exists (select 1 from private.retention_file_deletions f where f.deletion_request_id = d.id);
  get diagnostics v_done = row_count;
  return v_done;
end;
$$;
revoke all on function private.finish_account_purges() from public, anon, authenticated, service_role;
revoke all on function private.purge_account(uuid) from public, anon, authenticated, service_role;

-- 3. The daily purge --------------------------------------------------------------------------------
-- Each step runs on its own: one that fails is rolled back, recorded as a staff task and tried
-- again the next day; the others still run. Returns the run's counts.
create function private.run_retention_purge()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run uuid;
  v_request uuid;
  v_status text;
  v_n int;
  v_counts jsonb := jsonb_build_object('accounts_erased', 0, 'accounts_waiting', 0,
                                       'accounts_failed', 0);
begin
  insert into private.retention_purge_runs default values returning id into v_run;

  -- Accounts that are due.
  for v_request in
    select d.id from public.deletion_requests d
     where d.status in ('requested', 'pending_hold') and d.purge_after - interval '2 days' <= now()
     order by d.purge_after
  loop
    begin
      v_status := private.purge_account(v_request);
      if v_status = 'pending_hold' then
        v_counts := jsonb_set(v_counts, '{accounts_waiting}', to_jsonb((v_counts ->> 'accounts_waiting')::int + 1));
      else
        v_counts := jsonb_set(v_counts, '{accounts_erased}', to_jsonb((v_counts ->> 'accounts_erased')::int + 1));
      end if;
      perform private.resolve_retention_failure('account', v_request);
    exception when others then
      v_counts := jsonb_set(v_counts, '{accounts_failed}', to_jsonb((v_counts ->> 'accounts_failed')::int + 1));
      perform private.record_retention_failure('account', v_request, 'sqlstate_' || sqlstate);
    end;
  end loop;

  -- Rejected or removed photos after 30 days, unless a person is still reviewing one.
  begin
    with gone as (
      delete from public.photos p
       where p.moderation_status in ('rejected', 'removed')
         and p.moderation_changed_at <= now() - make_interval(days => private.retention_days('rejected_photos'))
         and not exists (select 1 from private.photo_reviews r
                          where r.photo_id = p.id and r.decided_at is null)
      returning p.storage_path
    ), queued as (
      insert into private.retention_file_deletions (bucket, path)
      select b.bucket, g.storage_path from gone g
       cross join (values ('photos-intake'), ('photos')) b(bucket)
      on conflict (bucket, path) do nothing
    )
    select count(*) into v_n from gone;
    v_counts := v_counts || jsonb_build_object('rejected_photos', v_n);
    perform private.resolve_retention_failure('rejected_photos', null);
  exception when others then
    perform private.record_retention_failure('rejected_photos', null, 'sqlstate_' || sqlstate);
  end;

  -- Chats 30 days after an unmatch or block, unless an open case points at one of their messages.
  begin
    select coalesce(sum(greatest(private.erase_match_chat(m.id), 0)), 0)::int into v_n
      from public.matches m
     where m.status in ('unmatched', 'blocked')
       and m.updated_at <= now() - make_interval(days => private.retention_days('unmatched_chat'))
       and exists (select 1 from public.messages x where x.match_id = m.id);
    v_counts := v_counts || jsonb_build_object('chat_messages', v_n);
    perform private.resolve_retention_failure('unmatched_chats', null);
  exception when others then
    perform private.record_retention_failure('unmatched_chats', null, 'sqlstate_' || sqlstate);
  end;

  -- Export links past their expiry: the file goes and the link no longer works.
  begin
    with expired as (
      update public.data_exports e
         set status = 'expired', resolved_at = coalesce(e.resolved_at, now()), storage_path = null
        from public.data_exports old
       where old.id = e.id
         and e.status in ('ready', 'delivered') and e.expires_at <= now()
      returning old.storage_path
    ), queued as (
      insert into private.retention_file_deletions (bucket, path)
      select 'data-exports', x.storage_path from expired x where x.storage_path is not null
      on conflict (bucket, path) do nothing
    )
    select count(*) into v_n from expired;
    v_counts := v_counts || jsonb_build_object('export_links', v_n);
    perform private.resolve_retention_failure('export_links', null);
  exception when others then
    perform private.record_retention_failure('export_links', null, 'sqlstate_' || sqlstate);
  end;

  -- Files that gave up or have waited over a day (a crashed function, a missing secret): one task.
  if exists (select 1 from private.retention_file_deletions f where f.attempts >= 8) then
    perform private.record_retention_failure('file', null, 'files_gave_up');
  elsif exists (select 1 from private.retention_file_deletions f
                 where f.created_at <= now() - interval '1 day') then
    perform private.record_retention_failure('file', null, 'files_stuck');
  end if;

  v_counts := v_counts || jsonb_build_object('accounts_completed', private.finish_account_purges());
  update private.retention_purge_runs set finished_at = now(), counts = v_counts where id = v_run;
  return v_counts;
end;
$$;
revoke all on function private.run_retention_purge() from public, anon, authenticated, service_role;

-- 4. The file queue (purge-files Edge Function) ---------------------------------------------------------
-- Hands out due files and pushes each one's next try back, so a crashed pass is retried later.
-- A file is handed out at most 8 times; after that the daily check opens the file task and it
-- waits for an admin's retry.
create function public.claim_retention_files(p_limit int default 50)
returns table (id uuid, bucket text, path text, attempts int)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    update private.retention_file_deletions f
       set attempts = f.attempts + 1,
           next_attempt_at = now() + least(interval '24 hours', make_interval(mins => power(4, f.attempts)::int))
     where f.id in (
       select q.id from private.retention_file_deletions q
        where q.next_attempt_at <= now() and q.attempts < 8
        order by q.created_at
        limit greatest(1, least(coalesce(p_limit, 50), 200))
        for update skip locked)
    returning f.id, f.bucket, f.path, f.attempts;
end;
$$;

-- The file is gone (p_error null), or why it is not (a short code, never storage's own text).
create function public.complete_retention_file(p_id uuid, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request uuid;
begin
  if p_error is null then
    delete from private.retention_file_deletions f where f.id = p_id
    returning f.deletion_request_id into v_request;
    if found then
      if v_request is not null then
        perform private.finish_account_purges();
      end if;
    end if;
    -- The shared file task closes once no file is failing or stuck.
    if not exists (select 1 from private.retention_file_deletions f
                    where f.last_error is not null or f.attempts >= 8
                       or f.created_at <= now() - interval '1 day') then
      perform private.resolve_retention_failure('file', null);
    end if;
    return;
  end if;
  if p_error !~ '^[a-z0-9_]{1,40}$' then
    p_error := 'invalid_code';
  end if;
  update private.retention_file_deletions f set last_error = p_error where f.id = p_id;
  if found then
    perform private.record_retention_failure('file', null, p_error);
  end if;
end;
$$;
revoke all on function public.claim_retention_files(int) from public, anon, authenticated;
revoke all on function public.complete_retention_file(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_retention_files(int) to service_role;
grant execute on function public.complete_retention_file(uuid, text) to service_role;

-- Every minute, if a file is due, wake purge-files. Its address and secret live in Vault
-- ('project_url', 'retention_purge_secret'), set once per environment; until they are, files
-- wait in the queue and their accounts stay 'purging'.
create function private.dispatch_retention_files()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (select 1 from private.retention_file_deletions f
                  where f.next_attempt_at <= now() and f.attempts < 8) then
    return;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'project_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s
   where s.name = 'retention_purge_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/purge-files',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;
revoke all on function private.dispatch_retention_files() from public, anon, authenticated, service_role;

-- 5. Staff tasks ------------------------------------------------------------------------------------
-- An admin sees the open failures (IDs, counts and codes) and can retry one now.
create function public.retention_failures()
returns table (id uuid, step text, subject_id uuid, attempts int, last_error text,
               first_failed_at timestamptz, last_failed_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  return query
    select f.id, f.step, f.subject_id, f.attempts, f.last_error, f.first_failed_at, f.last_failed_at
      from private.retention_failures f
     where f.resolved_at is null
     order by f.first_failed_at;
end;
$$;

-- Retrying the file task puts every failing or stuck file back in the queue now; an account is
-- purged now; a sweep runs the whole daily purge. Audited first. Returns whether the failure is resolved afterwards.
create function public.retry_retention_failure(p_failure uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_failure private.retention_failures%rowtype;
begin
  perform private.require_staff(array['admin']::public.staff_role[]);
  select * into v_failure from private.retention_failures f
   where f.id = p_failure and f.resolved_at is null;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;
  perform private.audit_first('retention.retry', 'retention_failure', p_failure, null,
    jsonb_build_object('step', v_failure.step));

  if v_failure.step = 'file' then
    -- Every failing or stuck file goes back in the queue now; the task closes once they are gone.
    update private.retention_file_deletions f
       set attempts = 0, next_attempt_at = now()
     where f.last_error is not null or f.attempts >= 8
        or f.created_at <= now() - interval '1 day';
    if not found then
      perform private.resolve_retention_failure('file', null);
    end if;
  elsif v_failure.step = 'account' then
    begin
      perform private.purge_account(v_failure.subject_id);
      perform private.resolve_retention_failure('account', v_failure.subject_id);
    exception when others then
      perform private.record_retention_failure('account', v_failure.subject_id, 'sqlstate_' || sqlstate);
    end;
  else
    perform private.run_retention_purge();
  end if;
  return exists (select 1 from private.retention_failures f
                 where f.id = p_failure and f.resolved_at is not null);
end;
$$;
revoke all on function public.retention_failures() from public, anon;
revoke all on function public.retry_retention_failure(uuid) from public, anon;
grant execute on function public.retention_failures() to authenticated;
grant execute on function public.retry_retention_failure(uuid) to authenticated;

-- Schedules -----------------------------------------------------------------------------------------
select cron.schedule('run-retention-purge', '37 4 * * *', 'select private.run_retention_purge()');
select cron.schedule('dispatch-retention-files', '* * * * *', 'select private.dispatch_retention_files()');
