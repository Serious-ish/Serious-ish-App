-- Photo screening (FT-023; PRD B7; TRD 4.4 photos and 7.4; Security & Access 5.3 and the
-- Rekognition row of the vendor table).
--
-- Every uploaded photo is screened with AWS Rekognition before anyone else can see it:
--   1. A member uploads into photos-intake (FT-007). The photo row is 'uploaded'.
--   2. Every 10 seconds, if a file has landed, the database wakes the screen-photo Edge
--      Function (private.dispatch_photo_screening). claim_photos_for_screening marks those
--      photos 'scanning' and hands them out.
--   3. The function removes the photo's metadata, asks Rekognition for moderation labels and
--      faces (the only two actions its AWS key allows), and copies the cleaned file into the
--      photos bucket.
--   4. record_photo_screening applies the limits in app_config ('photo_screening') and
--      approves or rejects the photo, with a reason the member can read. Every decision, by the
--      service or by staff, is kept in private.photo_screening_decisions.
-- Only an approved photo is ever visible (private.photo_visible_to, unchanged). If Rekognition
-- is down, the photo stays 'scanning' and is retried with growing gaps; after the last try it
-- waits for a person (private.photo_reviews). A member can also ask for a rejected photo to be
-- looked at again, once.

-- Settings ---------------------------------------------------------------------------------------
-- Tuned in the beta; these start cautious. Label names are Rekognition's moderation categories
-- (any level: a detected label is blocked when it or one of its parents is listed). Face sizes
-- are fractions of the photo's width.
insert into public.app_config (key, value_json) values ('photo_screening', '{
  "min_label_confidence": 50,
  "blocked_labels": ["Explicit", "Non-Explicit Nudity of Intimate parts and Kissing", "Violence",
                     "Visually Disturbing", "Hate Symbols", "Rude Gestures"],
  "min_face_confidence": 95,
  "min_face_width": 0.10,
  "other_face_min_width": 0.05,
  "min_face_sharpness": 20,
  "min_face_brightness": 20,
  "max_attempts": 8
}');

-- Work and history -------------------------------------------------------------------------------
-- One row per photo being screened. Each try pushes the next one back (1, 2, 4 ... minutes, at
-- most an hour), so a crashed try is picked up again.
create table private.photo_screening_jobs (
  photo_id uuid primary key references public.photos (id) on delete cascade,
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or last_error ~ '^[a-z0-9_]{1,40}$'),
  created_at timestamptz not null default now()
);
create index photo_screening_jobs_due_idx on private.photo_screening_jobs (next_attempt_at);
alter table private.photo_screening_jobs enable row level security;
revoke all on private.photo_screening_jobs from public, anon, authenticated, service_role;

-- Every decision on a photo: who made it (null: the screening service), what and why, and the
-- settings it was made with. Never changed afterwards; removed with the photo.
create table private.photo_screening_decisions (
  id uuid primary key default gen_random_uuid(),
  photo_id uuid not null references public.photos (id) on delete cascade,
  decided_by uuid references public.staff (auth_user_id) on delete restrict,
  decision public.photo_status not null check (decision in ('approved', 'rejected')),
  reason text,
  settings jsonb,
  created_at timestamptz not null default now()
);
create index photo_screening_decisions_photo_idx on private.photo_screening_decisions (photo_id);
create trigger photo_screening_decisions_no_update before update on private.photo_screening_decisions
  for each row execute function private.reject_change();
alter table private.photo_screening_decisions enable row level security;
revoke all on private.photo_screening_decisions from public, anon, authenticated, service_role;

-- Photos waiting for a person: a member asked (once per photo), or screening gave up.
create table private.photo_reviews (
  photo_id uuid primary key references public.photos (id) on delete cascade,
  reason text not null check (reason in ('member_request', 'screening_unavailable')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.staff (auth_user_id) on delete restrict,
  decision text check (decision in ('approve', 'reject', 'retry')),
  check ((decided_at is null) = (decision is null) and (decided_at is null) = (decided_by is null))
);
create index photo_reviews_open_idx on private.photo_reviews (requested_at) where decided_at is null;
alter table private.photo_reviews enable row level security;
revoke all on private.photo_reviews from public, anon, authenticated, service_role;

-- The rules ---------------------------------------------------------------------------------------
-- Why a photo fails, or null if it passes. p_labels: Rekognition's moderation labels as
-- [{name, parent, confidence}]. p_faces: [{confidence, width, sharpness, brightness}]. The face
-- rule applies to the card photo (position 1) only; the faces of every photo are kept, so moving
-- a photo into position 1 later (FT-024) can check it with private.photo_face_problem.
create function private.photo_face_problem(p_faces jsonb, p_settings jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  with f as (
    select x.confidence, x.width, x.sharpness, x.brightness
    from jsonb_to_recordset(coalesce(p_faces, '[]')) as x(
      confidence numeric, width numeric, sharpness numeric, brightness numeric)
    where x.confidence >= (p_settings ->> 'min_face_confidence')::numeric
  )
  select case
    when (select count(*) from f where f.width >= (p_settings ->> 'other_face_min_width')::numeric) > 1
      then 'more_than_one_face'
    when not exists (
      select 1 from f
      where f.width >= (p_settings ->> 'min_face_width')::numeric
        and f.sharpness >= (p_settings ->> 'min_face_sharpness')::numeric
        and f.brightness >= (p_settings ->> 'min_face_brightness')::numeric)
      then 'no_clear_face'
  end;
$$;
revoke all on function private.photo_face_problem(jsonb, jsonb) from public, anon, authenticated, service_role;

create function private.photo_screening_problem(
  p_position smallint, p_labels jsonb, p_faces jsonb, p_settings jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  with recursive l as (
    select lower(x.name) as name, lower(coalesce(x.parent, '')) as parent, x.confidence
    from jsonb_to_recordset(coalesce(p_labels, '[]')) as x(name text, parent text, confidence numeric)
  ),
  -- Each detected label with itself and every parent Rekognition named.
  up (label, ancestor, depth) as (
    select l.name, l.name, 0 from l
    where l.confidence >= (p_settings ->> 'min_label_confidence')::numeric
    union
    select up.label, l.parent, up.depth + 1
    from up join l on l.name = up.ancestor
    where l.parent <> '' and up.depth < 5
  )
  select case
    when exists (
      select 1 from up
      where up.ancestor in (select lower(b) from jsonb_array_elements_text(p_settings -> 'blocked_labels') b))
      then 'explicit_content'
    when p_position = 1 then private.photo_face_problem(p_faces, p_settings)
  end;
$$;
revoke all on function private.photo_screening_problem(smallint, jsonb, jsonb, jsonb)
  from public, anon, authenticated, service_role;

create function private.photo_screening_settings()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select c.value_json from public.app_config c where c.key = 'photo_screening';
$$;
revoke all on function private.photo_screening_settings() from public, anon, authenticated, service_role;

-- The screen-photo Edge Function's calls (server key only) ------------------------------------------
-- Takes up to p_limit photos to screen: newly uploaded ones whose file has landed, and ones whose
-- earlier try is due again. Photos that ran out of tries are sent to a person instead.
create function public.claim_photos_for_screening(p_limit int default 5)
returns table (photo_id uuid, storage_path text, "position" smallint, min_label_confidence numeric)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings jsonb := private.photo_screening_settings();
  v_max int := coalesce((v_settings ->> 'max_attempts')::int, 8);
begin
  with landed as (
    update public.photos p
       set moderation_status = 'scanning'
     where p.moderation_status = 'uploaded'
       and exists (select 1 from storage.objects o
                    where o.bucket_id = 'photos-intake' and o.name = p.storage_path)
    returning p.id
  )
  insert into private.photo_screening_jobs (photo_id)
  select landed.id from landed
  on conflict on constraint photo_screening_jobs_pkey do nothing;

  -- A photo removed while it waited needs no more work.
  delete from private.photo_screening_jobs j
   using public.photos p
   where p.id = j.photo_id and p.moderation_status <> 'scanning';

  insert into private.photo_reviews (photo_id, reason)
  select j.photo_id, 'screening_unavailable' from private.photo_screening_jobs j
   where j.attempts >= v_max and j.next_attempt_at <= now()
  on conflict on constraint photo_reviews_pkey do update
    set reason = excluded.reason, requested_at = now(),
        decided_at = null, decided_by = null, decision = null
    where private.photo_reviews.decided_at is not null;
  -- Parked until a moderator decides (decide_photo_review 'retry' starts it again).
  update private.photo_screening_jobs j
     set next_attempt_at = 'infinity'
   where j.attempts >= v_max and j.next_attempt_at <= now();

  return query
    update private.photo_screening_jobs j
       set attempts = j.attempts + 1,
           next_attempt_at = now() + least(interval '60 minutes',
                                           make_interval(mins => power(2, j.attempts)::int))
      from public.photos p
     where p.id = j.photo_id
       and j.photo_id in (
         select q.photo_id from private.photo_screening_jobs q
          where q.next_attempt_at <= now() and q.attempts < v_max
          order by q.created_at
          limit greatest(1, least(coalesce(p_limit, 5), 20))
          for update skip locked)
    returning j.photo_id, p.storage_path, p.position,
              coalesce((v_settings ->> 'min_label_confidence')::numeric, 50);
end;
$$;

-- Records the screening result and decides. p_unreadable: the file is not a usable JPEG.
-- Returns the decision and reason, or nothing if the photo is no longer waiting (removed or
-- replaced meanwhile).
create function public.record_photo_screening(
  p_photo_id uuid,
  p_labels jsonb,
  p_faces jsonb,
  p_unreadable boolean default false
)
returns table (decision public.photo_status, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings jsonb := private.photo_screening_settings();
  v_photo public.photos%rowtype;
  v_reason text;
  v_decision public.photo_status;
begin
  if jsonb_typeof(coalesce(p_labels, '[]')) <> 'array' or jsonb_typeof(coalesce(p_faces, '[]')) <> 'array' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  select * into v_photo from public.photos where id = p_photo_id for update;
  if not found or v_photo.moderation_status <> 'scanning' then
    delete from private.photo_screening_jobs where photo_id = p_photo_id;
    return;
  end if;

  v_reason := case when coalesce(p_unreadable, false) then 'unreadable'
                   else private.photo_screening_problem(v_photo.position, p_labels, p_faces, v_settings) end;
  v_decision := case when v_reason is null then 'approved'::public.photo_status
                     else 'rejected'::public.photo_status end;

  update public.photos
     set moderation_status = v_decision,
         rejection_reason = v_reason,
         screening_provider = 'aws_rekognition',
         screening_labels = jsonb_build_object('labels', coalesce(p_labels, '[]'),
                                               'faces', coalesce(p_faces, '[]'))
   where id = p_photo_id;
  insert into private.photo_screening_decisions (photo_id, decision, reason, settings)
  values (p_photo_id, v_decision, v_reason, v_settings);
  delete from private.photo_screening_jobs where photo_id = p_photo_id;

  return query select v_decision, v_reason;
end;
$$;

-- Notes why a try failed (a short code, never the provider's own text). The photo stays hidden
-- and is tried again when its gap has passed.
create function public.fail_photo_screening(p_photo_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_error is null or p_error !~ '^[a-z0-9_]{1,40}$' then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  update private.photo_screening_jobs set last_error = p_error where photo_id = p_photo_id;
end;
$$;

revoke all on function public.claim_photos_for_screening(int) from public, anon, authenticated;
revoke all on function public.record_photo_screening(uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.fail_photo_screening(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_photos_for_screening(int) to service_role;
grant execute on function public.record_photo_screening(uuid, jsonb, jsonb, boolean) to service_role;
grant execute on function public.fail_photo_screening(uuid, text) to service_role;

-- Review by a person ----------------------------------------------------------------------------
-- A member asks for their rejected photo to be looked at again. Once per photo; asking again
-- changes nothing. Another member's photo looks the same as a missing one (G05).
create function public.request_photo_review(p_photo_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.photos p
    join public.members m on m.id = p.member_id
    where p.id = p_photo_id and p.member_id = (select auth.uid())
      and p.moderation_status = 'rejected' and m.deleted_at is null
  ) then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;
  insert into private.photo_reviews (photo_id, reason) values (p_photo_id, 'member_request')
  on conflict on constraint photo_reviews_pkey do nothing;
end;
$$;
revoke all on function public.request_photo_review(uuid) from public, anon;
grant execute on function public.request_photo_review(uuid) to authenticated;

-- A moderator decides a waiting review (the moderation page, FT-048):
--   approve: a screened, rejected photo becomes visible (its cleaned copy already exists);
--   reject:  the photo stays or becomes rejected ('not_approved' if screening never finished);
--   retry:   a photo screening gave up on is screened again from the start.
-- Audited first; nothing changes if the audit entry cannot be written.
create function public.decide_photo_review(p_photo_id uuid, p_decision text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_staff uuid := (select auth.uid());
  v_photo public.photos%rowtype;
  v_review private.photo_reviews%rowtype;
begin
  perform private.require_staff(array['moderator']::public.staff_role[]);

  select * into v_review from private.photo_reviews
   where photo_id = p_photo_id and decided_at is null for update;
  select * into v_photo from public.photos where id = p_photo_id for update;
  if v_review.photo_id is null or v_photo.id is null then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;
  if not (
       (p_decision = 'approve' and v_photo.moderation_status = 'rejected'
          and v_photo.screening_provider is not null and v_photo.rejection_reason <> 'unreadable')
    or (p_decision = 'reject' and v_photo.moderation_status in ('rejected', 'scanning'))
    or (p_decision = 'retry' and v_photo.moderation_status = 'scanning')
  ) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  perform private.audit_first('photo.review', 'photo', p_photo_id, null,
    jsonb_build_object('decision', p_decision, 'review_reason', v_review.reason));

  update private.photo_reviews
     set decided_at = now(), decided_by = v_staff, decision = p_decision
   where photo_id = p_photo_id;

  if p_decision = 'retry' then
    update private.photo_screening_jobs
       set attempts = 0, next_attempt_at = now(), last_error = null
     where photo_id = p_photo_id;
    return;
  end if;

  delete from private.photo_screening_jobs where photo_id = p_photo_id;
  update public.photos
     set moderation_status = case when p_decision = 'approve' then 'approved'::public.photo_status
                                  else 'rejected'::public.photo_status end,
         rejection_reason = case when p_decision = 'approve' then null
                                 else coalesce(v_photo.rejection_reason, 'not_approved') end
   where id = p_photo_id
  returning moderation_status, rejection_reason into v_photo.moderation_status, v_photo.rejection_reason;
  insert into private.photo_screening_decisions (photo_id, decided_by, decision, reason)
  values (p_photo_id, v_staff, v_photo.moderation_status, v_photo.rejection_reason);
end;
$$;
revoke all on function public.decide_photo_review(uuid, text) from public, anon;
grant execute on function public.decide_photo_review(uuid, text) to authenticated;

-- Waking the function -------------------------------------------------------------------------------
-- Every 10 seconds, if a photo is waiting, call screen-photo. Its address and secret live in Vault
-- ('project_url', 'photo_screening_secret'), set once per environment; until they are, photos
-- wait hidden.
create function private.dispatch_photo_screening()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (
       select 1 from public.photos p
       where p.moderation_status = 'uploaded'
         and exists (select 1 from storage.objects o
                      where o.bucket_id = 'photos-intake' and o.name = p.storage_path))
     and not exists (
       select 1 from private.photo_screening_jobs j where j.next_attempt_at <= now()) then
    return;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'project_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s
   where s.name = 'photo_screening_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/screen-photo',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
end;
$$;
revoke all on function private.dispatch_photo_screening() from public, anon, authenticated, service_role;

select cron.schedule('dispatch-photo-screening', '10 seconds', 'select private.dispatch_photo_screening()');
