-- Photo order and the two-photo minimum (FT-024; PRD B2 and P10; TRD 4.4 photos).
--
-- Reserving a slot, uploading, screening and removing exist already (FT-007, FT-023). This adds:
--   1. reorder_photos: the member's photos in a new order; the first is the card photo.
--   2. remove_photo closes the gap it leaves, and moves another photo up when the card photo goes.
--   3. Profile step 10 and going live both need two approved photos, one of them the card photo.
-- The card photo needs one clear face (FT-023). Screening checks that when it decides; here it is
-- checked again, from the faces screening kept, when an approved photo moves into position 1.

-- 1. One photo per position, checked at the end of a statement --------------------------------------
-- A unique index is checked row by row, so swapping two photos in one update would fail. The same
-- rule as a deferrable constraint is checked once every row has moved.
drop index public.photos_member_position_current_key;
alter table public.photos add constraint photos_member_position_current_key
  exclude using btree (member_id with =, position with =)
  where (moderation_status <> 'removed')
  deferrable initially immediate;

-- 2. Can this photo be the card? -----------------------------------------------------------------------
create function private.can_be_card_photo(p_photo public.photos)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_photo.moderation_status = 'approved'
     and private.photo_face_problem(p_photo.screening_labels -> 'faces',
                                    private.photo_screening_settings()) is null;
$$;
revoke all on function private.can_be_card_photo(public.photos)
  from public, anon, authenticated, service_role;

-- 3. Reordering ------------------------------------------------------------------------------------------
-- p_photo_ids: every current photo of the caller, once each, in the new order. Anything else means
-- the photos changed elsewhere (P09). A photo still being screened may go first: screening applies
-- the card rule to the position the photo has when it decides.
create function public.reorder_photos(p_photo_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_first public.photos%rowtype;
begin
  if not exists (
    select 1 from public.members m
    where m.id = v_member and m.status in ('pending', 'active') and m.deleted_at is null
  ) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_member::text, 0));
  -- Screening decides by position, so it must not decide halfway through a move.
  perform 1 from public.photos
   where member_id = v_member and moderation_status <> 'removed' for update;

  if (select coalesce(array_agg(x order by x), '{}') from unnest(p_photo_ids) x)
     is distinct from
     (select coalesce(array_agg(id order by id), '{}') from public.photos
       where member_id = v_member and moderation_status <> 'removed') then
    raise exception 'POSITION_TAKEN' using errcode = 'PT409';
  end if;

  select * into v_first from public.photos where id = p_photo_ids[1];
  if v_first.position <> 1
     and v_first.moderation_status in ('approved', 'rejected')
     and not private.can_be_card_photo(v_first) then
    raise exception 'CARD_PHOTO_FACE' using errcode = 'PT422';
  end if;

  update public.photos p set position = o.n
    from unnest(p_photo_ids) with ordinality as o(id, n)
   where p.id = o.id and p.position <> o.n;
end;
$$;
revoke all on function public.reorder_photos(uuid[]) from public, anon;
grant execute on function public.reorder_photos(uuid[]) to authenticated;

-- 4. Removing closes the gap ---------------------------------------------------------------------------
-- Same as in 20261123000100_photo_storage.sql, then the photos after it move up one. When the card
-- photo goes, the next approved photo with one clear face takes its place. With none, position 1
-- stays empty for a new photo, so a photo that cannot be the card never becomes it; a live member
-- must always have a card photo, so for them that removal is refused.
create or replace function public.remove_photo(p_photo_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_photo public.photos%rowtype;
  v_live boolean;
  v_card uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_member::text, 0));
  perform 1 from public.photos
   where member_id = v_member and moderation_status <> 'removed' for update;

  select * into v_photo from public.photos
   where id = p_photo_id and member_id = v_member and moderation_status <> 'removed';
  if not found then
    -- Another member's photo looks the same as a missing one (error G05).
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  v_live := exists (select 1 from public.members m where m.id = v_member and m.status = 'active');
  if v_photo.moderation_status = 'approved' and v_live
     and (select count(*) from public.photos
           where member_id = v_member and moderation_status = 'approved') <= 2 then
    raise exception 'MIN_PHOTOS' using errcode = 'PT409';
  end if;

  update public.photos set moderation_status = 'removed' where id = p_photo_id;

  if v_photo.position > 1 then
    update public.photos set position = position - 1
     where member_id = v_member and moderation_status <> 'removed' and position > v_photo.position;
    return;
  end if;

  select p.id into v_card from public.photos p
   where p.member_id = v_member and private.can_be_card_photo(p)
   order by p.position limit 1;
  if v_card is not null then
    update public.photos p set position = o.n
      from (select id, row_number() over (order by (id = v_card) desc, position) as n
              from public.photos
             where member_id = v_member and moderation_status <> 'removed') o
     where p.id = o.id;
  elsif v_live and v_photo.moderation_status = 'approved' then
    raise exception 'CARD_PHOTO_FACE' using errcode = 'PT422';
  end if;
end;
$$;
revoke all on function public.remove_photo(uuid) from public, anon;
grant execute on function public.remove_photo(uuid) to authenticated;

-- 5. Two approved photos, one of them the card ---------------------------------------------------------
create function private.require_photos(p_member uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.photos
       where member_id = p_member and moderation_status = 'approved') < 2 then
    raise exception 'MIN_PHOTOS' using errcode = 'PT409';
  end if;
  if not exists (select 1 from public.photos
                  where member_id = p_member and moderation_status = 'approved' and position = 1) then
    raise exception 'CARD_PHOTO_FACE' using errcode = 'PT422';
  end if;
end;
$$;
revoke all on function private.require_photos(uuid) from public, anon, authenticated, service_role;

-- Step 10 (save_my_profile_step moves onboarding_step on) cannot be passed without them.
create function private.photos_step_needs_photos()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_photos(new.member_id);
  return new;
end;
$$;
revoke all on function private.photos_step_needs_photos() from public, anon, authenticated, service_role;
create trigger profiles_photos_step before update of onboarding_step on public.profiles
  for each row when (old.onboarding_step < 10 and new.onboarding_step >= 10)
  execute function private.photos_step_needs_photos();

-- Going live: same as in 20261209000100_profile_builder.sql, plus the photos, which may have been
-- removed since step 10.
create or replace function private.complete_profile_goes_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'pending' and new.status = 'active' then
    if not exists (
         select 1 from public.profiles p
           join public.discovery_preferences d on d.member_id = p.member_id
          where p.member_id = new.id and p.gender is not null and p.onboarding_step = 11) then
      raise exception 'PROFILE_INCOMPLETE' using errcode = 'PT409';
    end if;
    perform private.require_photos(new.id);
  end if;
  return new;
end;
$$;
revoke all on function private.complete_profile_goes_live()
  from public, anon, authenticated, service_role;
