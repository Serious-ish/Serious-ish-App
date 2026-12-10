-- The profile builder (FT-022; PRD 4.2 P01 to P11; Frontend Specification 7.5, 10.2b; TRD
-- profiles, member_locations, discovery_preferences).
--
-- Members can't write their profile tables directly. Every step saves through
-- public.save_my_profile_step, which checks each answer against the approved lists, keeps the
-- member's hide choices and moves onboarding_step on, so a member who quits resumes at the
-- first unfinished step. A step can't be saved before the one in front of it.
--
--   Step 1, The basics, creates the profile row (the date of birth was saved in FT-017 and is
--   checked again by profiles_adult_only). Its location is rounded here to about 1 km and labelled
--   with the nearest neighbourhood; the reading the phone sent is not kept. Without location
--   access the member is placed in the wider Toronto area (10.2b).
--   Steps 10 (photos) and 11 (prompts) are built in FT-024 and FT-025; until then they only move
--   onboarding_step on.
--
-- The answer lists, neighbourhoods and interests are draft copy for the founder's review (FE-04).

-- 1. Columns ------------------------------------------------------------------------------------
-- Gender is asked on step 2, after step 1 creates the row; going live requires it (below).
alter table public.profiles alter column gender drop not null;
alter table public.profiles add column hometown text
  check (hometown is null or char_length(hometown) between 1 and 50);

-- 2. Neighbourhoods ------------------------------------------------------------------------------
-- The map point becomes the nearest of these names. A point more than 25 km from all of them is
-- refused. Centres are approximate and only ever used to pick the name.
create table private.toronto_areas (
  name text primary key,
  centre extensions.geography (point, 4326) not null
);
insert into private.toronto_areas (name, centre)
select name, extensions.st_setsrid(extensions.st_makepoint(lng, lat), 4326)::extensions.geography
from (values
  ('Downtown Toronto', 43.6510, -79.3830), ('The Annex', 43.6703, -79.4040),
  ('The Beaches', 43.6710, -79.2960), ('Bloor West Village', 43.6500, -79.4840),
  ('Cabbagetown', 43.6670, -79.3640), ('Chinatown', 43.6530, -79.3980),
  ('Church-Wellesley', 43.6650, -79.3810), ('Corktown', 43.6550, -79.3600),
  ('The Danforth', 43.6790, -79.3470), ('Davisville', 43.6990, -79.3880),
  ('Don Mills', 43.7340, -79.3430), ('East York', 43.6910, -79.3280),
  ('Etobicoke', 43.6205, -79.5132), ('Forest Hill', 43.6940, -79.4140),
  ('Harbourfront', 43.6390, -79.3810), ('High Park', 43.6530, -79.4640),
  ('The Junction', 43.6650, -79.4650), ('Leaside', 43.7040, -79.3660),
  ('Leslieville', 43.6630, -79.3330), ('Liberty Village', 43.6380, -79.4200),
  ('Little Italy', 43.6550, -79.4140), ('Little Portugal', 43.6490, -79.4290),
  ('North York', 43.7615, -79.4111), ('Parkdale', 43.6400, -79.4370),
  ('Riverdale', 43.6680, -79.3500), ('Roncesvalles', 43.6480, -79.4490),
  ('Rosedale', 43.6800, -79.3780), ('Scarborough', 43.7731, -79.2578),
  ('St. Lawrence', 43.6490, -79.3710), ('Weston', 43.7000, -79.5160),
  ('Willowdale', 43.7700, -79.4140), ('Yonge and Eglinton', 43.7060, -79.3980),
  ('Yorkville', 43.6710, -79.3930), ('Brampton', 43.7315, -79.7624),
  ('Markham', 43.8561, -79.3370), ('Mississauga', 43.5890, -79.6441),
  ('Oakville', 43.4675, -79.6877), ('Pickering', 43.8384, -79.0868),
  ('Richmond Hill', 43.8828, -79.4403), ('Vaughan', 43.8361, -79.4983)
) as a (name, lat, lng);
alter table private.toronto_areas enable row level security;
revoke all on private.toronto_areas from public, anon, authenticated;

-- 3. Interests (P09, up to five) -------------------------------------------------------------------
insert into public.interests (name, category)
values
  ('Hiking', 'Outdoors'), ('Cycling', 'Outdoors'), ('Running', 'Outdoors'),
  ('Camping', 'Outdoors'), ('Skiing', 'Outdoors'), ('Climbing', 'Outdoors'),
  ('Cooking', 'Food and drink'), ('Baking', 'Food and drink'), ('Coffee', 'Food and drink'),
  ('Wine', 'Food and drink'), ('Craft beer', 'Food and drink'),
  ('Trying new restaurants', 'Food and drink'),
  ('Live music', 'Arts and culture'), ('Theatre', 'Arts and culture'),
  ('Museums', 'Arts and culture'), ('Art galleries', 'Arts and culture'),
  ('Photography', 'Arts and culture'), ('Reading', 'Arts and culture'),
  ('Writing', 'Arts and culture'), ('Film', 'Arts and culture'), ('Comedy', 'Arts and culture'),
  ('Dancing', 'Arts and culture'),
  ('Board games', 'Games'), ('Video games', 'Games'), ('Trivia', 'Games'),
  ('Basketball', 'Sports and fitness'), ('Hockey', 'Sports and fitness'),
  ('Soccer', 'Sports and fitness'), ('Tennis', 'Sports and fitness'),
  ('Pickleball', 'Sports and fitness'), ('Gym', 'Sports and fitness'), ('Yoga', 'Sports and fitness'),
  ('Swimming', 'Sports and fitness'),
  ('Travel', 'Life'), ('Dogs', 'Life'), ('Cats', 'Life'), ('Gardening', 'Life'),
  ('Volunteering', 'Life'), ('Podcasts', 'Life'), ('Fashion', 'Life'), ('Languages', 'Life'),
  ('Technology', 'Life')
on conflict do nothing;

-- 4. Helpers ------------------------------------------------------------------------------------
-- Optional free text: trimmed, blank becomes null; too long or control characters is refused.
create function private.clean_text(p_text text, p_max integer)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := nullif(btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g')), '');
begin
  if v is not null and (char_length(v) > p_max or v ~ '[[:cntrl:]]') then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;
  return v;
end;
$$;

-- A single choice from a fixed list, or null. Anything else is refused.
create function private.choice(p_answers jsonb, p_key text, p_allowed text[])
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := p_answers -> p_key;
begin
  if v is null or v = 'null'::jsonb then
    return null;
  end if;
  if jsonb_typeof(v) <> 'string' or not ((v #>> '{}') = any (p_allowed)) then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;
  return v #>> '{}';
end;
$$;

-- The member's hide choices for one step: the step's own hideable fields are replaced by those
-- in p_answers.hidden; other steps' choices are kept.
create function private.hidden_after(p_current text[], p_answers jsonb, p_hideable text[])
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_hidden text[];
begin
  if p_answers -> 'hidden' is null or p_answers -> 'hidden' = 'null'::jsonb then
    v_hidden := '{}';
  elsif jsonb_typeof(p_answers -> 'hidden') <> 'array' then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  else
    select coalesce(array_agg(x), '{}') into v_hidden
    from jsonb_array_elements_text(p_answers -> 'hidden') x;
  end if;
  if not (v_hidden <@ p_hideable) then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;
  return array(select distinct f from unnest(p_current || v_hidden) f
               where f = any (v_hidden) or not (f = any (p_hideable)) order by f);
end;
$$;

-- 5. Saving a step -----------------------------------------------------------------------------
create function public.save_my_profile_step(p_step integer, p_answers jsonb)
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

  -- P02 How you identify: gender required; pronouns and ethnicity optional and hideable.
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
      hidden_fields = private.hidden_after(hidden_fields, a, array['pronouns', 'ethnicity'])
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

  -- P08 Lifestyle: drinking, tobacco, cannabis. "Other drugs" is not asked (FE-20).
  when 8 then
    update public.profiles set
      drinking = private.choice(a, 'drinking', array['socially', 'often', 'rarely', 'never']),
      smoking = private.choice(a, 'smoking', array['never', 'socially', 'regularly']),
      other_habits = jsonb_strip_nulls(jsonb_build_object('cannabis',
        private.choice(a, 'cannabis', array['never', 'socially', 'regularly'])))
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

-- 6. Going live needs the required answers ---------------------------------------------------------
-- A finished profile with a gender (step 2) and someone to date (step 3). Photos and the age check
-- are checked by their own features.
create function private.complete_profile_goes_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'pending' and new.status = 'active' and not exists (
       select 1 from public.profiles p
         join public.discovery_preferences d on d.member_id = p.member_id
        where p.member_id = new.id and p.gender is not null and p.onboarding_step = 11) then
    raise exception 'PROFILE_INCOMPLETE' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
create trigger members_profile_complete_goes_live before update of status on public.members
  for each row execute function private.complete_profile_goes_live();

-- Grants ------------------------------------------------------------------------------------
revoke all on function private.clean_text(text, integer) from public, anon, authenticated, service_role;
revoke all on function private.choice(jsonb, text, text[]) from public, anon, authenticated, service_role;
revoke all on function private.hidden_after(text[], jsonb, text[])
  from public, anon, authenticated, service_role;
revoke all on function private.complete_profile_goes_live()
  from public, anon, authenticated, service_role;
revoke all on function public.save_my_profile_step(integer, jsonb) from public, anon;
grant execute on function public.save_my_profile_step(integer, jsonb) to authenticated;
