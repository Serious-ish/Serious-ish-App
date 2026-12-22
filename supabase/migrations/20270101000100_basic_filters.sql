-- The six basic filters, free on every plan (FT-032; PRD C5, B03, DEC-03; TRD discovery_preferences).
--
-- Who to date, age range and distance were already applied to both people (FT-029). This saves all six
-- from one screen and applies the other three to the caller's own cards.

-- 1. Saving them -----------------------------------------------------------------------------------
-- All six together. Read back from discovery_preferences, where each member can read their own row.
create function public.save_my_filters(p_seeking text[], p_age_min integer, p_age_max integer,
  p_max_distance_km integer, p_go_further boolean, p_active_this_week boolean, p_complete_profiles boolean)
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
                  where m.id = v_member and m.status in ('active', 'paused') and m.deleted_at is null) then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  -- Who to date follows step 3: everyone, or one or more groups. coalesce, because a null compares
  -- as neither right nor wrong.
  if not coalesce(
       cardinality(p_seeking) >= 1
       and p_seeking <@ array['everyone', 'women', 'men', 'non_binary_people', 'trans_women', 'trans_men']
       and ('everyone' <> all (p_seeking) or cardinality(p_seeking) = 1)
       and p_age_min >= 18 and p_age_max between p_age_min and 99
       and p_max_distance_km between 1 and 150
       and p_go_further is not null and p_active_this_week is not null and p_complete_profiles is not null,
       false) then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  update public.discovery_preferences set
    seeking_genders = array(select distinct x from unnest(p_seeking) x order by x),
    age_min = p_age_min,
    age_max = p_age_max,
    max_distance_km = p_max_distance_km,
    go_further = p_go_further,
    active_this_week = p_active_this_week,
    complete_profiles_only = p_complete_profiles
  where member_id = v_member;
  if not found then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
end;
$$;
revoke all on function public.save_my_filters(text[], integer, integer, integer, boolean, boolean, boolean)
  from public, anon;
grant execute on function public.save_my_filters(text[], integer, integer, integer, boolean, boolean, boolean)
  to authenticated;

-- 2. The feed --------------------------------------------------------------------------------------
-- As in 20261229000100, with go further, active this week and complete profiles. Those three are the
-- caller's own: nobody is told who is left out, or why.
create or replace function public.get_discovery_feed(p_except uuid[] default '{}')
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_cards jsonb;
begin
  if not exists (select 1 from public.members m
                  where m.id = v_member and m.status = 'active' and m.deleted_at is null)
     or exists (select 1 from public.member_holds h
                 where h.member_id = v_member and h.status = 'active') then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
  if cardinality(p_except) > 500 then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;

  -- Looking at Discover is using the app; the order below reads it.
  update public.members set last_active_at = now()
   where id = v_member and (last_active_at is null or last_active_at < now() - interval '5 minutes');

  select coalesce(jsonb_agg(
           private.safe_card(c.id, v_member) || jsonb_build_object('new_here', c.new_here)
           order by c.place), '[]'::jsonb)
    into v_cards
    from (
      select them.id,
             coalesce(them.went_live_at > now() - interval '7 days', false) as new_here,
             row_number() over (order by not reach.near, them.last_active_at desc nulls last,
                                         them.went_live_at desc nulls last, them.id) as place
        from public.profiles my
        join public.discovery_preferences mine on mine.member_id = my.member_id
        join public.member_identity my_birth on my_birth.member_id = my.member_id
        join public.member_locations here on here.member_id = my.member_id
        cross join public.members them
        join public.profiles their on their.member_id = them.id
        join public.discovery_preferences theirs on theirs.member_id = them.id
        join public.member_identity their_birth on their_birth.member_id = them.id
        join public.member_locations there on there.member_id = them.id
        -- Without a location a member sits at City Hall, so there is no real distance to go by.
        cross join lateral (
          select here.source <> 'device' or there.source <> 'device'
                 or extensions.st_dwithin(here.approx_point, there.approx_point,
                      1000.0 * least(mine.max_distance_km, theirs.max_distance_km)) as near) reach
       where my.member_id = v_member
         and them.id <> v_member
         and them.status = 'active'
         and not (them.id = any (coalesce(p_except, '{}')))
         -- Each fits the other.
         and private.seeks(mine.seeking_genders, their.gender)
         and private.seeks(theirs.seeking_genders, my.gender)
         and private.age_on_today(their_birth.date_of_birth) between mine.age_min and mine.age_max
         and private.age_on_today(my_birth.date_of_birth) between theirs.age_min and theirs.age_max
         -- Go further: up to twice the member's distance, and twice the other's if they turned it on
         -- too. These come after everyone nearer (the order above), so only once those run out.
         and (reach.near
              or (mine.go_further
                  and extensions.st_dwithin(here.approx_point, there.approx_point,
                        1000.0 * least(2 * mine.max_distance_km,
                          theirs.max_distance_km * case when theirs.go_further then 2 else 1 end))))
         and (not mine.active_this_week or them.last_active_at > now() - interval '7 days')
         -- A bio and at least three photos. Both are always on the card, so neither can be hidden.
         and (not mine.complete_profiles_only
              or (their.bio is not null
                  and (select count(*) from public.photos f
                        where f.member_id = them.id and f.moderation_status = 'approved') >= 3))
         -- Already decided on, or matched. A rewound pass comes back.
         and not exists (select 1 from public.swipes s
                          where s.swiper_id = v_member and s.target_id = them.id and s.rewound_at is null)
         and not exists (select 1 from public.matches x
                          where x.member_low_id = least(them.id, v_member)
                            and x.member_high_id = greatest(them.id, v_member))
         -- A card needs a photo to show.
         and exists (select 1 from public.photos f
                      where f.member_id = them.id and f.moderation_status = 'approved')
         -- Not blocked either way, on hold, or gone.
         and private.member_visible_to(them.id, v_member)
       order by place
       limit 10
    ) c;
  return jsonb_build_object('cards', v_cards);
end;
$$;
