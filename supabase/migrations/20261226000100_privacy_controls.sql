-- Privacy controls on the profile (FT-026; PRD B6; TRD profiles; Security & Access 3.5, 4.10).
--
-- What another member can see comes from one place, private.safe_card: first name, age, broad area,
-- a distance band, what the member wrote or chose for the card, and the answers they have not
-- hidden. The preview (FT-027), Discover (FT-029) and the full profile (FT-031) all return it, so
-- they cannot differ, and a hidden answer is left out rather than returned empty.
--
-- Filters and ranking read a member's answers only through private.shown_answers, so a hidden one
-- is never read. supabase/tests/safety/95_privacy_controls.test.sql fails when any other function
-- reads those columns.

-- 1. What can be hidden --------------------------------------------------------------------------
-- Every optional answer. Gender is not here because it is never on the card: it decides who sees
-- whom, so it could not be hidden from matching.
alter table public.profiles add constraint profiles_hidden_fields_known check (hidden_fields <@ array[
  'hometown', 'height_cm', 'pronouns', 'sexual_orientation', 'ethnicity', 'education_level', 'school',
  'employer', 'job_title', 'has_children', 'wants_children', 'religion', 'politics', 'drinking',
  'smoking', 'cannabis']);

-- Hides or shows one answer. One at a time, so two quick changes cannot undo each other.
create function public.set_my_field_hidden(p_field text, p_hidden boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
begin
  if not exists (select 1 from public.members m
                  where m.id = v_member and m.status in ('pending', 'active', 'paused')
                    and m.deleted_at is null) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  if p_field is null or p_hidden is null then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;
  update public.profiles
     set hidden_fields = array_remove(hidden_fields, p_field)
                         || case when p_hidden then array[p_field] else '{}'::text[] end
   where member_id = v_member;
  if not found then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
exception when check_violation then
  raise exception 'PROFILE_INVALID' using errcode = 'PT422';
end;
$$;
revoke all on function public.set_my_field_hidden(text, boolean) from public, anon;
grant execute on function public.set_my_field_hidden(text, boolean) to authenticated;

-- 2. Hide choices on two more sign-up steps ----------------------------------------------------------
-- As before (20261209000100), except that sexuality (step 2) and the lifestyle answers (step 8) can
-- be hidden too.
create or replace function public.save_my_profile_step(p_step integer, p_answers jsonb)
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
  -- During sign-up only: a live member edits their profile on C06.
  if not exists (select 1 from public.members m where m.id = v_member and m.status = 'pending') then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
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
      sexual_orientation = private.choice(a, 'sexuality', array['straight', 'gay', 'lesbian',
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

-- 3. The answers a member shows ------------------------------------------------------------------
-- Hidden and empty answers are absent. "Prefer not to say" is not an answer, so it is absent too.
-- "Studying here" goes with the school's name.
create function private.shown_answers(p public.profiles)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(a.key, a.value), '{}'::jsonb)
    from jsonb_each(jsonb_build_object(
      'hometown', p.hometown, 'height_cm', p.height_cm, 'pronouns', p.pronouns,
      'sexual_orientation', p.sexual_orientation, 'ethnicity', p.ethnicity,
      'education_level', p.education_level, 'school', p.school,
      'currently_studying', case when p.currently_studying and p.school is not null
                                  and not ('school' = any (p.hidden_fields)) then true end,
      'employer', p.employer, 'job_title', p.job_title, 'has_children', p.has_children,
      'wants_children', p.wants_children, 'religion', p.religion, 'politics', p.politics,
      'drinking', p.drinking, 'smoking', p.smoking,
      'cannabis', p.other_habits ->> 'cannabis') - p.hidden_fields) a
   where a.value not in ('null'::jsonb, '"prefer_not_to_say"'::jsonb);
$$;
revoke all on function private.shown_answers(public.profiles)
  from public, anon, authenticated, service_role;

-- 4. Distance ------------------------------------------------------------------------------------
-- A band, never a number. Null when either member gave no location: they sit at City Hall, so a
-- band would be made up.
create function private.distance_band(p_a uuid, p_b uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
      when d.metres < 5000 then 'under_5_km'
      when d.metres < 10000 then '5_to_10_km'
      when d.metres < 25000 then '10_to_25_km'
      when d.metres < 50000 then '25_to_50_km'
      else 'over_50_km'
    end
    from (select extensions.st_distance(a.approx_point, b.approx_point) as metres
            from public.member_locations a, public.member_locations b
           where a.member_id = p_a and b.member_id = p_b and p_a <> p_b
             and a.source = 'device' and b.source = 'device') d;
$$;
revoke all on function private.distance_band(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 5. Who may see whom ----------------------------------------------------------------------------
-- The rule photos already had (20261123000100), now shared with the card.
create function private.member_visible_to(p_owner uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.members owner
    join public.members viewer on viewer.id = p_viewer
    where owner.id = p_owner
      and owner.deleted_at is null
      and viewer.deleted_at is null
      and not exists (
        select 1 from public.member_holds h
        where h.member_id in (owner.id, viewer.id) and h.status = 'active'
      )
      and (
        (viewer.id = owner.id and owner.status in ('pending', 'active'))
        or (
          viewer.id <> owner.id
          and owner.status = 'active'
          and viewer.status = 'active'
          and not exists (
            select 1 from public.blocks b
            where (b.blocker_id = owner.id and b.blocked_id = viewer.id)
               or (b.blocker_id = viewer.id and b.blocked_id = owner.id)
          )
          and not exists (
            select 1 from public.matches m
            where m.member_low_id = least(owner.id, viewer.id)
              and m.member_high_id = greatest(owner.id, viewer.id)
              and m.status in ('unmatched', 'blocked')
          )
        )
      )
  );
$$;
revoke all on function private.member_visible_to(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.photo_visible_to(p_photo_id uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.photos p
     where p.id = p_photo_id and p.moderation_status = 'approved'
       and private.member_visible_to(p.member_id, p_viewer)
  );
$$;

-- 6. The card ------------------------------------------------------------------------------------
-- Null when the viewer may not see this member: blocked, missing and hidden look the same (G05).
-- Photos are ids; photo-links turns them into short-lived links. There is no Verified field yet: the
-- badge is its own step after going live (FE-11), not the age check everyone passes.
create function private.safe_card(p_member uuid, p_viewer uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
      'member_id', p.member_id,
      'display_name', p.display_name,
      'age', private.age_on_today(i.date_of_birth),
      'area_label', p.area_label,
      'distance_band', private.distance_band(p.member_id, p_viewer),
      'relationship_intent', p.relationship_intent,
      'bio', p.bio,
      'photos', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'photo_id', f.id, 'width', f.width_px, 'height', f.height_px) order by f.position), '[]'::jsonb)
          from public.photos f where f.member_id = p.member_id and f.moderation_status = 'approved'),
      'prompts', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'question', q.question, 'answer', a.answer) order by a.position), '[]'::jsonb)
          from public.prompt_answers a join public.prompts q on q.id = a.prompt_id
         where a.member_id = p.member_id and a.moderation_status = 'approved'),
      'interests', (
        select coalesce(jsonb_agg(n.name order by n.name), '[]'::jsonb)
          from public.member_interests c join public.interests n on n.id = c.interest_id
         where c.member_id = p.member_id),
      'answers', private.shown_answers(p)))
    from public.profiles p
    join public.member_identity i on i.member_id = p.member_id
   where p.member_id = p_member and private.member_visible_to(p_member, p_viewer);
$$;
revoke all on function private.safe_card(uuid, uuid) from public, anon, authenticated, service_role;

-- One member's card as the caller sees it. The caller's own id gives their preview.
create function public.member_card(p_member_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.safe_card(p_member_id, (select auth.uid()));
$$;
revoke all on function public.member_card(uuid) from public, anon;
grant execute on function public.member_card(uuid) to authenticated;
