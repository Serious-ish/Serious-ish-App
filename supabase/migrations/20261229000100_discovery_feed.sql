-- Discover's cards (FT-029; PRD C1; TRD 4.13 get_discovery_feed; Security & Access 3.5, 5.1).
--
-- The next members the caller may see, each as private.safe_card returns it: the same card as the
-- preview (FT-027), so nothing hidden, and no last name, contact detail or location, can be on it.
-- Both people must fit what the other looks for. The other filters saved in discovery_preferences
-- arrive with their screens (FT-032 basic, FT-037 Elite).

-- 1. Who counts as what ----------------------------------------------------------------------------
-- The groups a member can look for (step 3), from the gender the other gave (step 2). A trans woman is
-- in Women and in Trans women; a trans man likewise.
create function private.seeks(p_seeking text[], p_gender text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_seeking && case
    when p_gender = 'woman' then array['everyone', 'women']
    when p_gender = 'trans_woman' then array['everyone', 'women', 'trans_women']
    when p_gender = 'man' then array['everyone', 'men']
    when p_gender = 'trans_man' then array['everyone', 'men', 'trans_men']
    when p_gender in ('non_binary', 'genderqueer', 'genderfluid', 'agender', 'two_spirit')
      then array['everyone', 'non_binary_people']
  end, false);
$$;
revoke all on function private.seeks(text[], text) from public, anon, authenticated, service_role;

-- 2. The feed --------------------------------------------------------------------------------------
-- p_except: the cards the phone already has, so none is sent twice. Ids rather than a cursor,
-- because a cursor in this order would tell when somebody was last active. An empty list is a
-- valid answer (D02), and fewer than ten cards means there are no more.
create function public.get_discovery_feed(p_except uuid[] default '{}')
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
             row_number() over (order by them.last_active_at desc nulls last,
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
       where my.member_id = v_member
         and them.id <> v_member
         and them.status = 'active'
         and not (them.id = any (coalesce(p_except, '{}')))
         -- Each fits the other.
         and private.seeks(mine.seeking_genders, their.gender)
         and private.seeks(theirs.seeking_genders, my.gender)
         and private.age_on_today(their_birth.date_of_birth) between mine.age_min and mine.age_max
         and private.age_on_today(my_birth.date_of_birth) between theirs.age_min and theirs.age_max
         -- Without a location a member sits at City Hall, so there is no real distance to go by.
         and (here.source <> 'device' or there.source <> 'device'
              or extensions.st_dwithin(here.approx_point, there.approx_point,
                   1000.0 * least(mine.max_distance_km, theirs.max_distance_km)))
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
revoke all on function public.get_discovery_feed(uuid[]) from public, anon;
grant execute on function public.get_discovery_feed(uuid[]) to authenticated;
