-- Pass, Like and SuperLike (FT-030; PRD C2, C8, C9, F4; TRD 4.6 and 5 record_swipe; Security &
-- Access 4.4 and edge cases N01 to N04).
--
-- record_swipe is the only way a swipe is written. In one transaction it:
--   1. locks the request (private.lock_request), so a double tap or a retry after a timeout
--      acts once, and a repeat returns the original result (N01, N04);
--   2. checks the target is someone the member may see right now (private.member_visible_to:
--      both active, no hold, no block, not unmatched); anyone else looks missing (G05);
--   3. locks the pair, so two phones on the same card (N02) and two people liking each other at
--      the same moment (N03) are handled one at a time;
--   4. keeps the first decision about a person: acting again on someone already decided returns
--      that decision and charges nothing;
--   5. charges the plan limit for a like or a SuperLike (private.charge_usage, FT-055); a pass is
--      free. When nothing is left it raises LIKE_LIMIT or SUPERLIKE_LIMIT and stores nothing;
--   6. stores the swipe and, if the other person already liked or SuperLiked, creates exactly
--      one match. Its window is the longer of the two plans (24, 48 or 168 hours), fixed now and
--      never moved by a later plan change (DEC-02).
--
-- Response: {swipe_id, action, match_id, allowance}. match_id is the match this swipe created, or
-- null; a repeat returns the same. allowance is my_usage()'s entry for the kind used (null for a
-- pass), for the Discover buttons.

create function public.record_swipe(target_id uuid, action text, client_request_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_target uuid := record_swipe.target_id;
  v_request uuid := record_swipe.client_request_id;
  v_action public.swipe_action;
  v_swipe public.swipes%rowtype;
  v_other public.swipe_action;
  v_match uuid;
  v_window smallint;
begin
  if v_member is null then
    raise exception 'NOT_ALLOWED' using errcode = 'PT401';
  end if;
  if record_swipe.action is null
     or record_swipe.action not in ('pass', 'like', 'superlike')
     or v_target is null or v_target = v_member then
    raise exception 'INVALID_REQUEST' using errcode = 'PT422';
  end if;
  v_action := record_swipe.action::public.swipe_action;

  -- 1. The same request again returns what it did the first time.
  perform private.lock_request(v_member, v_request);
  select * into v_swipe from public.swipes s
   where s.swiper_id = v_member and s.client_request_id = v_request;
  if found then
    if v_swipe.target_id <> v_target or v_swipe.action <> v_action then
      raise exception 'REQUEST_ID_REUSED' using errcode = 'PT409';
    end if;
    return private.swipe_result(v_swipe);
  end if;

  -- 2. Only someone the member may see.
  if not private.member_visible_to(v_target, v_member) then
    raise exception 'NOT_AVAILABLE' using errcode = 'PT404';
  end if;

  -- 3. One pair at a time.
  perform pg_advisory_xact_lock(hashtextextended(
    'swipe-pair:' || least(v_member, v_target)::text || ':' || greatest(v_member, v_target)::text, 0));

  -- 4. The first decision stands.
  select * into v_swipe from public.swipes s
   where s.swiper_id = v_member and s.target_id = v_target and s.rewound_at is null;
  if found then
    return private.swipe_result(v_swipe);
  end if;

  -- 5. Likes and SuperLikes use the plan's allowance; nothing is stored if none is left.
  if v_action in ('like', 'superlike') then
    perform private.charge_usage(v_member, v_action::text::public.usage_kind, v_request);
  end if;

  -- 6. Store it, and match if the like is mutual.
  insert into public.swipes (swiper_id, target_id, action, client_request_id)
  values (v_member, v_target, v_action, v_request)
  returning * into v_swipe;

  if v_action in ('like', 'superlike') then
    select s.action into v_other from public.swipes s
     where s.swiper_id = v_target and s.target_id = v_member and s.rewound_at is null
       and s.action in ('like', 'superlike');
    if found and not exists (
         select 1 from public.matches m
          where m.member_low_id = least(v_member, v_target)
            and m.member_high_id = greatest(v_member, v_target)
            and m.status in ('active', 'chat_open')) then
      select greatest(a.match_window_hours, b.match_window_hours) into v_window
        from public.plan_limits a, public.plan_limits b
       where a.tier = private.member_tier(v_member) and b.tier = private.member_tier(v_target);
      insert into public.matches (member_low_id, member_high_id, window_hours, expires_at, superlike_by)
      values (least(v_member, v_target), greatest(v_member, v_target), v_window,
              now() + make_interval(hours => v_window),
              case when v_action = 'superlike' then v_member
                   when v_other = 'superlike' then v_target end)
      returning id into v_match;
    end if;
  end if;

  return private.swipe_result(v_swipe);
end;
$$;

-- The reply for a stored swipe: the same however many times it is asked for. A match counts as
-- this swipe's when it was made in the same transaction (both rows carry that transaction's time).
create function private.swipe_result(p_swipe public.swipes)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'swipe_id', p_swipe.id,
    'action', p_swipe.action,
    'match_id', (select m.id from public.matches m
                  where m.member_low_id = least(p_swipe.swiper_id, p_swipe.target_id)
                    and m.member_high_id = greatest(p_swipe.swiper_id, p_swipe.target_id)
                    and m.created_at = p_swipe.created_at
                  order by m.created_at desc limit 1),
    'allowance', case when p_swipe.action = 'pass' then null
                      else public.my_usage() -> (p_swipe.action::text) end);
$$;

revoke all on function private.swipe_result(public.swipes) from public, anon, authenticated, service_role;
revoke all on function public.record_swipe(uuid, text, uuid) from public, anon;
grant execute on function public.record_swipe(uuid, text, uuid) to authenticated;
