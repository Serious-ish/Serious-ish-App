-- A Supabase test number's right code no longer counts as a wrong one (FT-016 part two follow-up).
--
-- Test numbers (local and staging only, never production) get no text and so no code of ours.
-- public.check_phone_code can't tell them apart: it answers 'no_code' and logs a miss for the
-- caller's network and app install, before verify-phone-code hands the typed code to Supabase.
-- So every test sign-in counted against the per-network (20) and per-install (10) hourly limits.
--
-- verify-phone-code now calls this once Supabase has accepted a test number's code: it takes back
-- the miss that check just logged. A wrong test code is still counted. Only the server key can
-- call it, and in production, with no test numbers, it is never called.

create function public.forgive_phone_code_miss(p_network text, p_device text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Hashed exactly as check_phone_code hashes them.
  v_network bytea := case when private.is_public_address(p_network)
                          then extensions.digest(p_network, 'sha256') end;
  v_device bytea := case when p_device ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                         then extensions.digest(lower(p_device), 'sha256') end;
begin
  -- The most recent miss from this network and install, logged in the last 5 minutes.
  delete from private.phone_code_misses m
   where m.id = (select x.id from private.phone_code_misses x
                  where x.network_hash is not distinct from v_network
                    and x.device_hash is not distinct from v_device
                    and x.created_at > now() - interval '5 minutes'
                  order by x.created_at desc, x.id desc
                  limit 1);
end;
$$;
revoke all on function public.forgive_phone_code_miss(text, text) from public, anon, authenticated;
grant execute on function public.forgive_phone_code_miss(text, text) to service_role;
