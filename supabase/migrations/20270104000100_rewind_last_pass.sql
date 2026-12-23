-- Rewind (FT-033; PRD C3, F4; TRD 4.13 and 5 rewind_last_pass; Security & Access 5.1, D04).
--
-- rewind_last_pass undoes the member's most recent pass and returns that person's card, so it can go
-- back on top of the stack. In one transaction it:
--   1. locks the request, so a retry after a timeout returns the same card and charges once;
--   2. handles one rewind per member at a time, so two phones never undo the same pass;
--   3. finds the latest pass not yet rewound. If that person can no longer be shown there is nothing
--      to rewind: no earlier pass is undone in its place, and nothing is charged. Likes and
--      SuperLikes are never touched, and neither is anyone they matched with;
--   4. charges the plan's allowance (private.charge_usage, FT-055: Free 1 a day, Spark and Elite
--      unlimited, reset at midnight Toronto time). When none is left it raises REWIND_LIMIT and the
--      pass stays;
--   5. marks the pass rewound. The row is kept, and record_swipe and get_discovery_feed already
--      treat a rewound pass as no decision.
--
-- Response: {card, allowance}. card is as get_discovery_feed sends it; null only on a repeat, if the
-- person can no longer be seen. allowance is my_usage()'s entry for rewinds.

-- The request that rewound a pass, so a repeat of it finds the same one.
alter table public.swipes add column rewind_request_id uuid;
create unique index swipes_rewind_request_key on public.swipes (swiper_id, rewind_request_id)
  where rewind_request_id is not null;
create index swipes_last_pass_idx on public.swipes (swiper_id, created_at desc)
  where action = 'pass' and rewound_at is null;

create function public.rewind_last_pass(client_request_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid := (select auth.uid());
  v_request uuid := rewind_last_pass.client_request_id;
  v_swipe uuid;
  v_target uuid;
begin
  if v_member is null then
    raise exception 'NOT_ALLOWED' using errcode = 'PT401';
  end if;

  -- 1. The same request again returns what it did the first time.
  perform private.lock_request(v_member, v_request);
  select s.target_id into v_target from public.swipes s
   where s.swiper_id = v_member and s.rewind_request_id = v_request;

  if not found then
    if not exists (select 1 from public.members m
                    where m.id = v_member and m.status = 'active' and m.deleted_at is null)
       or exists (select 1 from public.member_holds h
                   where h.member_id = v_member and h.status = 'active') then
      raise exception 'NOT_ALLOWED' using errcode = 'PT403';
    end if;

    -- 2. One rewind at a time.
    perform pg_advisory_xact_lock(hashtextextended('rewind:' || v_member::text, 0));

    -- 3. The latest pass, if that person can come back: a card needs a photo to show.
    select s.id, s.target_id into v_swipe, v_target
      from public.swipes s
     where s.swiper_id = v_member and s.action = 'pass' and s.rewound_at is null
     order by s.created_at desc, s.id
     limit 1;
    if not found
       or not private.member_visible_to(v_target, v_member)
       or not exists (select 1 from public.photos f
                       where f.member_id = v_target and f.moderation_status = 'approved')
       or exists (select 1 from public.matches x
                   where x.member_low_id = least(v_target, v_member)
                     and x.member_high_id = greatest(v_target, v_member)) then
      raise exception 'NOTHING_TO_REWIND' using errcode = 'PT409';
    end if;

    -- 4 and 5. Charged and undone together, or not at all.
    perform private.charge_usage(v_member, 'rewind', v_request);
    update public.swipes set rewound_at = now(), rewind_request_id = v_request where id = v_swipe;
  end if;

  return jsonb_build_object(
    'card', private.safe_card(v_target, v_member) || jsonb_build_object('new_here',
      (select coalesce(m.went_live_at > now() - interval '7 days', false)
         from public.members m where m.id = v_target)),
    'allowance', public.my_usage() -> 'rewind');
end;
$$;
revoke all on function public.rewind_last_pass(uuid) from public, anon;
grant execute on function public.rewind_last_pass(uuid) to authenticated;
