-- Edit profile (FT-028; PRD B5 and C06; TRD 4.4 profiles, photos).
--
-- 1. A live member saves every change on the screen at once, with save_my_profile: all of it or none.
--    The answers go through the same checks as in sign-up, so those move out of the two sign-up
--    functions into private ones that both use. The date of birth is not among them (it changes
--    through support), and neither are the hide choices, which have their own screen (FT-026).
-- 2. A photo can be replaced. An approved one stays on the profile until the new one is approved:
--    the new one waits beside it, in the same position, and takes its place then.

-- 1. Saving answers ---------------------------------------------------------------------------------
-- As save_my_profile_step was (20261226000100), without the rule on who may call it, and with "Prefer
-- not to say" for sexuality, which Edit profile offers.
create function private.apply_profile_step(p_step integer, p_answers jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_done integer;
  v_profile public.profiles;
  a jsonb := coalesce(p_answers, '{}'::jsonb);
  v_lat numeric;
  v_lng numeric;
  v_point extensions.geography;
  v_source public.location_source;
  v_accuracy numeric;
  v_area text;
  v_height integer;
  v_pronouns text;
  v_seeking text[];
  v_interests uuid[];
begin
  if jsonb_typeof(a) <> 'object' then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;

  select * into v_profile from public.profiles p where p.member_id = v_member for update;
  v_done := coalesce(v_profile.onboarding_step, 0);
  -- Any finished step can be saved again; the next one only once those before it are done.
  if p_step is null or p_step < 1 or p_step > 11 or p_step > v_done + 1 then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;

  case p_step
  -- P01 The basics: location, hometown, height. The date of birth was saved in FT-017.
  when 1 then
    if not (a ? 'location') then
      -- Saved again without touching the map: keep the point and its name. The first save must
      -- say either way.
      if v_profile.member_id is null then
        raise exception 'PROFILE_REQUIRED' using errcode = 'PT422';
      end if;
      v_area := v_profile.area_label;
    elsif a -> 'location' = 'null'::jsonb then
      -- No location access: the wider Toronto area (10.2b), at City Hall, 20 km wide.
      v_point := extensions.st_setsrid(extensions.st_makepoint(-79.3839, 43.6534), 4326)::extensions.geography;
      v_source := 'selected_area';
      v_accuracy := 20;
      v_area := 'Toronto';
    else
      begin
        v_lat := (a #>> '{location,lat}')::numeric;
        v_lng := (a #>> '{location,lng}')::numeric;
      exception when others then
        raise exception 'PROFILE_INVALID' using errcode = 'PT422';
      end;
      if v_lat is null or v_lng is null or abs(v_lat) > 90 or abs(v_lng) > 180 then
        raise exception 'PROFILE_INVALID' using errcode = 'PT422';
      end if;
      -- About 1 km: two decimal places. The reading as sent is not stored anywhere.
      v_point := extensions.st_setsrid(
        extensions.st_makepoint(round(v_lng, 2), round(v_lat, 2)), 4326)::extensions.geography;
      v_source := 'device';
      v_accuracy := 1;
      select t.name into v_area from private.toronto_areas t
       where extensions.st_dwithin(t.centre, v_point, 25000)
       order by extensions.st_distance(t.centre, v_point) limit 1;
      if v_area is null then
        raise exception 'LOCATION_OUTSIDE_AREA' using errcode = 'PT422';
      end if;
    end if;

    if a -> 'height_cm' is null or a -> 'height_cm' = 'null'::jsonb then
      v_height := null;
    elsif jsonb_typeof(a -> 'height_cm') <> 'number'
       or (a ->> 'height_cm')::numeric not between 120 and 230
       or (a ->> 'height_cm')::numeric <> trunc((a ->> 'height_cm')::numeric) then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    else
      v_height := (a ->> 'height_cm')::integer;
    end if;

    insert into public.profiles (member_id, display_name, area_label, hometown, height_cm, onboarding_step)
    select v_member, i.first_name, v_area, private.clean_text(a ->> 'hometown', 50), v_height, 1
    from public.member_identity i where i.member_id = v_member
    on conflict (member_id) do update
      set area_label = excluded.area_label, hometown = excluded.hometown,
          height_cm = excluded.height_cm;
    if not found then
      raise exception 'NOT_ALLOWED' using errcode = 'PT403';
    end if;
    insert into public.member_locations (member_id, approx_point, source, accuracy_km)
    select v_member, v_point, v_source, v_accuracy where v_point is not null
    on conflict (member_id) do update
      set approx_point = excluded.approx_point, source = excluded.source,
          accuracy_km = excluded.accuracy_km;

  -- P02 How you identify: gender required; the rest optional and hideable.
  when 2 then
    if private.choice(a, 'gender', array['woman', 'man', 'non_binary', 'trans_woman', 'trans_man',
         'genderqueer', 'genderfluid', 'agender', 'two_spirit']) is null then
      raise exception 'PROFILE_REQUIRED' using errcode = 'PT422';
    end if;
    -- A listed set, or the member's own: letters, up to three parts split by slashes.
    v_pronouns := private.clean_text(a ->> 'pronouns', 20);
    if v_pronouns is not null and v_pronouns !~ '^[A-Za-z]{1,8}(/[A-Za-z]{1,8}){0,2}$' then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    end if;
    update public.profiles set
      gender = private.choice(a, 'gender', array['woman', 'man', 'non_binary', 'trans_woman',
        'trans_man', 'genderqueer', 'genderfluid', 'agender', 'two_spirit']),
      pronouns = v_pronouns,
      sexual_orientation = private.choice(a, 'sexuality', array['straight', 'gay', 'lesbian', 'prefer_not_to_say',
        'bisexual', 'queer', 'pansexual', 'asexual']),
      ethnicity = private.choice(a, 'ethnicity', array['black', 'east_asian', 'south_asian',
        'southeast_asian', 'middle_eastern', 'latin_american', 'indigenous', 'white', 'mixed',
        'other', 'prefer_not_to_say']),
      hidden_fields = private.hidden_after(hidden_fields, a,
        array['pronouns', 'sexual_orientation', 'ethnicity'])
    where member_id = v_member;

  -- P03 What you're looking for: who to date is required; a skipped intent is Still figuring out.
  when 3 then
    if a -> 'seeking' is null or jsonb_typeof(a -> 'seeking') <> 'array' then
      raise exception 'PROFILE_REQUIRED' using errcode = 'PT422';
    end if;
    select coalesce(array_agg(distinct x order by x), '{}') into v_seeking
    from jsonb_array_elements_text(a -> 'seeking') x;
    if cardinality(v_seeking) = 0 then
      raise exception 'PROFILE_REQUIRED' using errcode = 'PT422';
    end if;
    -- Everyone, or one or more specific groups.
    if not (v_seeking <@ array['everyone', 'women', 'men', 'non_binary_people', 'trans_women',
         'trans_men'])
       or ('everyone' = any (v_seeking) and cardinality(v_seeking) > 1) then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    end if;
    update public.profiles set relationship_intent = coalesce(
      private.choice(a, 'intent', array['Serious', 'Serious-ish', 'Casual', 'Still figuring out']),
      'Still figuring out')
    where member_id = v_member;
    insert into public.discovery_preferences (member_id, seeking_genders, age_max)
    values (v_member, v_seeking, 99)
    on conflict (member_id) do update set seeking_genders = excluded.seeking_genders;

  -- P04 Education and work: all optional; skipping leaves them empty.
  when 4 then
    if a ? 'studying' and a -> 'studying' <> 'null'::jsonb and jsonb_typeof(a -> 'studying') <> 'boolean' then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    end if;
    update public.profiles set
      education_level = private.choice(a, 'education', array['high_school', 'trade_or_college',
        'undergraduate', 'postgraduate', 'doctorate']),
      school = private.clean_text(a ->> 'school', 100),
      currently_studying = (a ->> 'studying')::boolean,
      employer = private.clean_text(a ->> 'employer', 100),
      job_title = private.clean_text(a ->> 'job_title', 100)
    where member_id = v_member;

  -- P05 Children: optional and hideable.
  when 5 then
    update public.profiles set
      has_children = private.choice(a, 'has_children', array['no', 'yes_live_with_me',
        'yes_live_away', 'prefer_not_to_say']),
      wants_children = private.choice(a, 'wants_children', array['yes', 'open', 'no', 'not_sure']),
      hidden_fields = private.hidden_after(hidden_fields, a, array['has_children', 'wants_children'])
    where member_id = v_member;

  -- P06 Religion and P07 Politics: optional; a hidden answer never reaches the public card.
  when 6 then
    update public.profiles set
      religion = private.choice(a, 'religion', array['christian', 'catholic', 'muslim', 'jewish',
        'hindu', 'sikh', 'buddhist', 'spiritual', 'agnostic', 'atheist', 'other']),
      hidden_fields = private.hidden_after(hidden_fields, a, array['religion'])
    where member_id = v_member;
  when 7 then
    update public.profiles set
      politics = private.choice(a, 'politics', array['liberal', 'moderate', 'conservative',
        'left_of_centre', 'not_political', 'prefer_not_to_say']),
      hidden_fields = private.hidden_after(hidden_fields, a, array['politics'])
    where member_id = v_member;

  -- P08 Lifestyle: drinking, tobacco, cannabis, all hideable. "Other drugs" is not asked (FE-20).
  when 8 then
    update public.profiles set
      drinking = private.choice(a, 'drinking', array['socially', 'often', 'rarely', 'never']),
      smoking = private.choice(a, 'smoking', array['never', 'socially', 'regularly']),
      other_habits = jsonb_strip_nulls(jsonb_build_object('cannabis',
        private.choice(a, 'cannabis', array['never', 'socially', 'regularly']))),
      hidden_fields = private.hidden_after(hidden_fields, a, array['drinking', 'smoking', 'cannabis'])
    where member_id = v_member;

  -- P09 Interests: up to five from the active list.
  when 9 then
    if a -> 'interests' is null or a -> 'interests' = 'null'::jsonb then
      v_interests := '{}';
    elsif jsonb_typeof(a -> 'interests') <> 'array' then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    else
      begin
        select coalesce(array_agg(distinct x::uuid), '{}') into v_interests
        from jsonb_array_elements_text(a -> 'interests') x;
      exception when others then
        raise exception 'PROFILE_INVALID' using errcode = 'PT422';
      end;
    end if;
    if cardinality(v_interests) > 5
       or (select count(*) from public.interests i
            where i.id = any (v_interests) and i.is_active) <> cardinality(v_interests) then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    end if;
    delete from public.member_interests where member_id = v_member and not (interest_id = any (v_interests));
    insert into public.member_interests (member_id, interest_id)
    select v_member, unnest(v_interests)
    on conflict do nothing;

  -- P10 Photos and P11 Prompts: built in FT-024 and FT-025.
  else
    null;
  end case;

  update public.profiles set onboarding_step = greatest(onboarding_step, p_step)
   where member_id = v_member;
end;
$$;
revoke all on function private.apply_profile_step(integer, jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.save_my_profile_step(p_step integer, p_answers jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- During sign-up only: a live member uses save_my_profile.
  if not exists (select 1 from public.members m where m.id = (select auth.uid()) and m.status = 'pending') then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  perform private.apply_profile_step(p_step, p_answers);
end;
$$;

-- As save_my_prompts was (20261224000100), without the rule on who may call it.
create function private.apply_prompts(p_answers jsonb, p_bio text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_old jsonb;
  v_answer jsonb;
  v_prompt uuid;
  v_text text;
  v_position integer := 0;
begin
  perform 1 from public.profiles p
    where p.member_id = v_member and p.onboarding_step >= 10 for update;
  if not found then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;

  if p_answers is null or jsonb_typeof(p_answers) <> 'array' then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;
  if jsonb_array_length(p_answers) > 3 then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;

  select coalesce(jsonb_object_agg(a.prompt_id, to_jsonb(a)), '{}'::jsonb) into v_old
    from public.prompt_answers a where a.member_id = v_member;
  delete from public.prompt_answers where member_id = v_member;

  for v_answer in select value from jsonb_array_elements(p_answers) loop
    v_position := v_position + 1;
    begin
      v_prompt := (v_answer ->> 'prompt_id')::uuid;
    exception when invalid_text_representation then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    end;
    v_text := private.public_text(v_answer ->> 'answer', 150);
    -- From the library, or one this member had already answered; each question once.
    if v_text is null or v_prompt is null
       or not (v_old ? v_prompt::text
               or exists (select 1 from public.prompts q where q.id = v_prompt and q.is_active))
       or exists (select 1 from public.prompt_answers a
                   where a.member_id = v_member and a.prompt_id = v_prompt) then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    end if;
    insert into public.prompt_answers (member_id, prompt_id, answer, position, moderation_status, created_at)
    values (v_member, v_prompt, v_text, v_position,
      case when v_old #>> array[v_prompt::text, 'answer'] = v_text
           then v_old #>> array[v_prompt::text, 'moderation_status'] else 'approved' end,
      coalesce((v_old #>> array[v_prompt::text, 'created_at'])::timestamptz, now()));
  end loop;

  update public.profiles set bio = private.public_text(p_bio, 300) where member_id = v_member;
end;
$$;
revoke all on function private.apply_prompts(jsonb, text) from public, anon, authenticated, service_role;

create or replace function public.save_my_prompts(p_answers jsonb, p_bio text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- During sign-up only: a live member uses save_my_profile.
  if not exists (select 1 from public.members m where m.id = (select auth.uid()) and m.status = 'pending') then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  perform private.apply_prompts(p_answers, p_bio);
end;
$$;

-- p_changes holds only what changed:
--   display_name  the public first name. The name given at sign-up stays in member_identity.
--   steps         {"1": {...}, "8": {...}}: whole sign-up steps 1 to 9, as save_my_profile_step takes them
--   prompts, bio  as save_my_prompts takes them; one left out stays as it is
create function public.save_my_profile(p_changes jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_profile public.profiles;
  v_name text;
  v_step record;
begin
  if not exists (select 1 from public.members m
                  where m.id = v_member and m.status in ('active', 'paused') and m.deleted_at is null) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  select * into v_profile from public.profiles p where p.member_id = v_member for update;
  if not found then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object'
     or jsonb_typeof(coalesce(p_changes -> 'steps', '{}')) <> 'object' then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;

  if p_changes ? 'display_name' then
    v_name := private.public_text(private.clean_name(p_changes ->> 'display_name'), 50);
    -- The surname is never public (TRD profiles).
    if exists (select 1 from public.member_identity i
                where i.member_id = v_member and lower(v_name) <> lower(i.first_name)
                  and position(' ' || lower(i.last_name) || ' ' in ' ' || lower(v_name) || ' ') > 0) then
      raise exception 'NAME_INVALID' using errcode = 'PT422';
    end if;
    update public.profiles set display_name = v_name where member_id = v_member;
  end if;

  for v_step in select key, value from jsonb_each(coalesce(p_changes -> 'steps', '{}')) order by key loop
    if v_step.key !~ '^[1-9]$' then
      raise exception 'PROFILE_INVALID' using errcode = 'PT422';
    end if;
    perform private.apply_profile_step(v_step.key::integer, v_step.value);
  end loop;
  -- A step's own hide choices are not sent from here, and saving one without them clears them.
  update public.profiles set hidden_fields = v_profile.hidden_fields
   where member_id = v_member and hidden_fields is distinct from v_profile.hidden_fields;

  -- Words that can't be shown are refused by name, so the app can say which ones.
  if p_changes ? 'bio' then
    begin
      update public.profiles set bio = private.public_text(p_changes ->> 'bio', 300) where member_id = v_member;
    exception when sqlstate 'PT422' then
      raise exception 'BIO_INVALID' using errcode = 'PT422';
    end;
  end if;
  if p_changes ? 'prompts' then
    begin
      perform private.apply_prompts(p_changes -> 'prompts',
                                    (select p.bio from public.profiles p where p.member_id = v_member));
    exception when sqlstate 'PT422' then
      raise exception 'PROMPT_INVALID' using errcode = 'PT422';
    end;
  end if;
end;
$$;
revoke all on function public.save_my_profile(jsonb) from public, anon;
grant execute on function public.save_my_profile(jsonb) to authenticated;

-- 2. Replacing a photo ------------------------------------------------------------------------------
-- The photo this one will take the place of, while that one is still shown. Its position follows
-- that photo's, so screening applies the card rule when it is the card that is being replaced.
alter table public.photos add column replaces uuid references public.photos (id) on delete cascade;
grant select (replaces) on public.photos to authenticated;
create unique index photos_replaces_current_key on public.photos (replaces)
  where replaces is not null and moderation_status <> 'removed';

alter table public.photos drop constraint photos_member_position_current_key;
alter table public.photos add constraint photos_member_position_current_key
  exclude using btree (member_id with =, position with =)
  where (moderation_status <> 'removed' and replaces is null)
  deferrable initially immediate;

-- Reserves the upload for a photo that replaces p_photo_id. A photo nobody else can see (refused, or
-- still being checked) goes at once; an approved one stays until the new one is approved.
create function public.replace_photo(p_photo_id uuid)
returns table (photo_id uuid, storage_path text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_old public.photos%rowtype;
  v_id uuid := gen_random_uuid();
  v_path text := v_member::text || '/' || v_id::text || '.jpg';
  v_per_day int;
begin
  if not exists (
    select 1 from public.members m
    where m.id = v_member and m.status in ('pending', 'active') and m.deleted_at is null
  ) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_member::text, 0));

  -- The same daily cap as create_photo_slot.
  select (value_json #>> '{}')::int into v_per_day
    from public.app_config where key = 'photo_slots_per_day';
  if (select count(*) from public.photos p
       where p.member_id = v_member and p.created_at > now() - interval '24 hours')
     >= coalesce(v_per_day, 30) then
    raise exception 'PHOTO_SLOT_LIMIT' using errcode = 'PT429';
  end if;

  select * into v_old from public.photos p
   where p.id = p_photo_id and p.member_id = v_member and p.moderation_status <> 'removed'
     and p.replaces is null
   for update;
  if not found then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  -- Only the newest replacement counts.
  update public.photos p set moderation_status = 'removed'
   where p.moderation_status <> 'removed'
     and (p.replaces = v_old.id or (p.id = v_old.id and v_old.moderation_status <> 'approved'));

  insert into public.photos (id, member_id, storage_path, position, replaces)
  values (v_id, v_member, v_path, v_old.position,
          case when v_old.moderation_status = 'approved' then v_old.id end);
  return query select v_id, v_path;
end;
$$;
revoke all on function public.replace_photo(uuid) from public, anon;
grant execute on function public.replace_photo(uuid) to authenticated;

-- Approved, by screening or by a person: the new photo takes the old one's place in the same step.
create function private.photo_takes_its_place()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.photos set moderation_status = 'removed' where id = new.replaces;
  new.replaces := null;
  return new;
end;
$$;
revoke all on function private.photo_takes_its_place() from public, anon, authenticated, service_role;
create trigger photos_take_place before update of moderation_status on public.photos
  for each row when (new.moderation_status = 'approved' and new.replaces is not null)
  execute function private.photo_takes_its_place();

-- Replacements go where their photos go.
create function private.move_replacements(p_member uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.photos r set position = o.position
    from public.photos o
   where r.member_id = p_member and r.replaces = o.id and r.moderation_status <> 'removed'
     and r.position <> o.position;
$$;
revoke all on function private.move_replacements(uuid) from public, anon, authenticated, service_role;

-- As in 20261223000200, for the photos themselves; a waiting replacement is not one of them.
create or replace function public.reorder_photos(p_photo_ids uuid[])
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
       where member_id = v_member and moderation_status <> 'removed' and replaces is null) then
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
  perform private.move_replacements(v_member);
end;
$$;

-- As in 20261223000200. Removing a photo also gives up on its replacement.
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

  -- Giving up on a replacement: the photo it was for stays as it is.
  if v_photo.replaces is not null then
    update public.photos set moderation_status = 'removed' where id = p_photo_id;
    return;
  end if;

  v_live := exists (select 1 from public.members m where m.id = v_member and m.status = 'active');
  if v_photo.moderation_status = 'approved' and v_live
     and (select count(*) from public.photos
           where member_id = v_member and moderation_status = 'approved') <= 2 then
    raise exception 'MIN_PHOTOS' using errcode = 'PT409';
  end if;

  update public.photos set moderation_status = 'removed'
   where (id = p_photo_id or replaces = p_photo_id) and moderation_status <> 'removed';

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
             where member_id = v_member and moderation_status <> 'removed' and replaces is null) o
     where p.id = o.id;
    perform private.move_replacements(v_member);
  elsif v_live and v_photo.moderation_status = 'approved' then
    raise exception 'CARD_PHOTO_FACE' using errcode = 'PT422';
  end if;
end;
$$;
