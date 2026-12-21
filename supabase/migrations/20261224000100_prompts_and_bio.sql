-- Prompts and bio (FT-025; PRD B3 and P11; TRD 4.3 prompts, prompt_answers and profiles.bio;
-- Security & Access: "capped, screened save").
--
-- public.save_my_prompts saves up to three answers and the optional bio together. Skipping both is
-- fine: save_my_profile_step still moves step 11 on, and nothing here is needed to go live.
--
-- Screening is automatic and happens before anything is stored: text with an email address, a link,
-- a phone number or a blocked term is refused, so nothing unsafe is kept and nothing waits in a
-- queue. An answer that passes is approved. One that staff reject later stays rejected until its
-- words change.
--
-- The questions, the limits (150 and 300 characters) and the blocked terms are drafts for the
-- founder's review (FE-04).

-- 1. The library ------------------------------------------------------------------------------------
insert into public.prompts (question)
values
  ('A shared cause I care about'), ('The way to win me over'), ('My simple pleasures'),
  ('Together we could'), ('A perfect Sunday is'), ('I’m happiest when'),
  ('A small thing that makes my day'), ('My favourite corner of Toronto'),
  ('Something I’m learning right now'), ('The best meal I’ve ever had'), ('I could talk for hours about'),
  ('A tradition I’d love to share'), ('What I value most in a partner'),
  ('My friends would describe me as'), ('On a first date, I’d suggest')
on conflict do nothing;

-- A question retired from the library stays readable by the members who answered it.
drop policy prompts_select_active on public.prompts;
create policy prompts_select_active_or_answered on public.prompts
  for select to authenticated
  using (is_active or exists (
    select 1 from public.prompt_answers a
     where a.prompt_id = prompts.id and a.member_id = (select auth.uid())));

-- 2. Screening --------------------------------------------------------------------------------------
-- Whole words or phrases, in lower case. Staff add to it in the database; no one else can read it.
create table private.blocked_terms (
  term text primary key check (term = lower(btrim(term)) and term ~ '^[a-z0-9'' -]+$')
);
alter table private.blocked_terms enable row level security;
revoke all on private.blocked_terms from public, anon, authenticated;
insert into private.blocked_terms (term)
values
  ('kill yourself'), ('kys'), ('heil hitler'), ('sieg heil'), ('white power'),
  ('nigger'), ('niggers'), ('kike'), ('kikes'), ('paki'), ('pakis'), ('raghead'), ('ragheads'),
  ('towelhead'), ('towelheads'), ('wetback'), ('wetbacks'), ('gook'), ('gooks');

-- Public text as it will be stored: spaces tidied, within its limit, and safe to show. Refused with
-- PROFILE_INVALID otherwise; null when empty.
create function private.public_text(p_text text, p_max integer)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v text := private.clean_text(p_text, p_max);
begin
  if v is not null and (
       v ~* '[^\s@]+@[^\s@]+\.[a-z]{2,}'
       or v ~* '(https?://|\mwww\.|\m[a-z0-9-]+\.(com|ca|net|org|io|me|co|app|link|ly|gg)\M)'
       -- Ten or more digits, however they are spaced.
       or v ~ '(\d[\s().+-]*){10,}'
       or exists (select 1 from private.blocked_terms b where v ~* ('\m' || b.term || '\M'))) then
    raise exception 'PROFILE_INVALID' using errcode = 'PT422';
  end if;
  return v;
end;
$$;
revoke all on function private.public_text(text, integer) from public, anon, authenticated, service_role;

-- 3. Saving -----------------------------------------------------------------------------------------
-- p_answers: [{"prompt_id": "...", "answer": "..."}], at most three, in the order they are shown.
-- It replaces the saved answers, so leaving one out removes it. p_bio: empty or null clears it.
create function public.save_my_prompts(p_answers jsonb, p_bio text)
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
  -- During sign-up only, once the photos are done: a live member edits on C06 (FT-028).
  if not exists (select 1 from public.members m where m.id = v_member and m.status = 'pending') then
    raise exception 'NOT_ALLOWED' using errcode = 'PT403';
  end if;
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
revoke all on function public.save_my_prompts(jsonb, text) from public, anon;
grant execute on function public.save_my_prompts(jsonb, text) to authenticated;
