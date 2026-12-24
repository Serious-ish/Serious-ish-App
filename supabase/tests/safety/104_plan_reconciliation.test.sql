-- Plan state checks (FT-058): who can work them, how long a failed one waits, and which members the
-- hourly renewal sweep picks. The full lifecycles, through the webhook and the worker, are in
-- supabase/tests/api/plan-reconciliation.test.ts.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(22);

-- Fixtures -------------------------------------------------------------------------------------
-- Paid access that ended an hour ago: a1 is set to renew and nothing was saved since; a2 cancelled
-- (not renewing); a3 was saved after it ended. a6 is in grace: its period ended two days ago and was
-- saved then as grace, and the grace ended an hour ago. a4 ended a week ago. a5 runs for 5 more days,
-- saved 2 hours ago; a7 runs for 10 more days and was last saved 2 days ago.
create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000580' || p)::uuid;
$$;
insert into auth.users (id, aud, role, email, created_at, updated_at)
select pg_temp.id(x), 'authenticated', 'authenticated', 'recon-' || x || '@example.test', now(), now()
from unnest(array['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']) x;
set local session_replication_role = replica;
insert into public.members (id, status)
select pg_temp.id(x), 'active' from unnest(array['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']) x;
set local session_replication_role = origin;
create temp table fx (x text, sub text, period_end timestamptz, renews boolean, ent text,
                      valid_until timestamptz, synced timestamptz) on commit drop;
insert into fx values
  ('a1', 'active', now() - interval '1 hour', true, 'active', now() - interval '1 hour', now() - interval '2 hours'),
  ('a2', 'canceled_but_active', now() - interval '1 hour', false, 'active', now() - interval '1 hour', now() - interval '2 hours'),
  ('a3', 'active', now() - interval '1 hour', true, 'active', now() - interval '1 hour', now() - interval '5 minutes'),
  ('a4', 'active', now() - interval '7 days', true, 'active', now() - interval '7 days', now() - interval '8 days'),
  ('a5', 'active', now() + interval '5 days', true, 'active', now() + interval '5 days', now() - interval '2 hours'),
  ('a6', 'grace', now() - interval '2 days', true, 'grace', now() - interval '1 hour', now() - interval '2 days' + interval '1 minute'),
  ('a7', 'active', now() + interval '10 days', true, 'active', now() + interval '10 days', now() - interval '2 days');
insert into public.subscriptions (member_id, product_id, tier, term, store, original_transaction_id,
  status, period_start, current_period_end, will_renew)
select pg_temp.id(x), 'spark_month', 'spark', 'month', 'apple', 'rc:' || pg_temp.id(x) || ':spark_month',
       sub::public.subscription_status, period_end - interval '30 days', period_end, renews
from fx;
insert into public.entitlements (member_id, tier, status, valid_until, last_synced_at)
select pg_temp.id(x), 'spark', ent, valid_until, synced from fx;

-- Who can do what ------------------------------------------------------------------------------
select ok(
  has_function_privilege('service_role', 'public.claim_store_checks(integer)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.fail_store_check(text, text)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.drop_store_check(text)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.request_store_check(text[], text)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.apply_store_state(uuid, jsonb, text, text)', 'EXECUTE'),
  'the server works the checks and saves plans');
select ok(
  not has_function_privilege('authenticated', 'public.claim_store_checks(integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.fail_store_check(text, text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.drop_store_check(text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.claim_store_checks(integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.apply_store_state(uuid, jsonb, text, text)', 'EXECUTE'),
  'members and signed-out requests can''t');
select ok(
  not has_function_privilege('service_role', 'private.queue_renewal_checks()', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.dispatch_store_checks()', 'EXECUTE')
    and not has_function_privilege('service_role', 'private.queue_daily_checks()', 'EXECUTE'),
  'only the scheduled jobs sweep and dispatch');
select is((select string_agg(jobname || ' ' || schedule, '; ' order by jobname) from cron.job
            where jobname in ('dispatch-store-checks', 'queue-daily-checks', 'queue-renewal-checks')),
  'dispatch-store-checks * * * * *; queue-daily-checks 23 9 * * *; queue-renewal-checks 41 * * * *',
  'all three jobs are scheduled');

-- The renewal sweep ------------------------------------------------------------------------------
delete from private.webhook_reconcile_requests where provider = 'revenuecat';
select ok(private.queue_renewal_checks() >= 2, 'the sweep finds renewals nobody has saved');
select is((select reason from private.webhook_reconcile_requests where subject = pg_temp.id('a1')::text),
  'renewal_due', 'a plan set to renew whose period ended with nothing saved since is checked');
select is((select reason from private.webhook_reconcile_requests where subject = pg_temp.id('a6')::text),
  'renewal_due', 'and one whose grace ended, though it was saved after its period ended');
select is((select count(*)::int from private.webhook_reconcile_requests
            where subject in (pg_temp.id('a2')::text, pg_temp.id('a3')::text, pg_temp.id('a4')::text,
                              pg_temp.id('a5')::text, pg_temp.id('a7')::text)), 0,
  'not a cancelled plan, one saved since, one ended a week ago, or one still in force');
update private.webhook_reconcile_requests set reason = 'transfer' where subject = pg_temp.id('a1')::text;
do $$ begin perform private.queue_renewal_checks(); end $$;
select is((select reason from private.webhook_reconcile_requests where subject = pg_temp.id('a1')::text),
  'transfer', 'a check already open is left as it is');

-- The daily check ------------------------------------------------------------------------------
delete from private.webhook_reconcile_requests where provider = 'revenuecat';
select is(private.queue_daily_checks(), 1, 'once a day, paid plans not saved for a day are checked');
select is((select subject || ' ' || reason from private.webhook_reconcile_requests
            where provider = 'revenuecat'),
  pg_temp.id('a7')::text || ' stale', 'only the one still in force and not saved for 2 days');

-- Claiming and failing -----------------------------------------------------------------------------
delete from private.webhook_reconcile_requests where provider = 'revenuecat';
insert into private.webhook_reconcile_requests (provider, subject, reason) values
  ('revenuecat', pg_temp.id('a1')::text, 'lookup_failed'),
  ('revenuecat', pg_temp.id('a2')::text, 'stale'),
  ('age_check', pg_temp.id('a3')::text, 'stale');
select is((select array_agg(subject order by subject) from public.claim_store_checks(10)),
  array[pg_temp.id('a1')::text, pg_temp.id('a2')::text], 'only RevenueCat''s checks are handed out');
select is((select count(*)::int from public.claim_store_checks(10)), 0,
  'a check handed out is held, so a second run doesn''t take it too');
select is((select attempts::int from private.webhook_reconcile_requests where subject = pg_temp.id('a1')::text), 1,
  'and counts as a try');

do $$ begin perform public.fail_store_check(pg_temp.id('a1')::text, 'store_status_503'); end $$;
select is((select (next_attempt_at - now())::text || ' ' || last_error
             from private.webhook_reconcile_requests where subject = pg_temp.id('a1')::text),
  '00:02:00 store_status_503', 'after the first failure it waits 2 minutes');
delete from private.ops_alerts where kind = 'store_check_stuck';
update private.webhook_reconcile_requests set attempts = 5 where subject = pg_temp.id('a1')::text;
do $$ begin perform public.fail_store_check(pg_temp.id('a1')::text, 'store_status_503'); end $$;
select is((select count(*)::int from private.ops_alerts where kind = 'store_check_stuck'), 0,
  'five failures send nothing');
update private.webhook_reconcile_requests set attempts = 30 where subject = pg_temp.id('a1')::text;
update private.webhook_reconcile_requests set attempts = 9 where subject = pg_temp.id('a2')::text;
do $$ begin perform public.fail_store_check(pg_temp.id('a1')::text, 'store_status_503'); end $$;
select is((select (next_attempt_at - now())::text from private.webhook_reconcile_requests
            where subject = pg_temp.id('a1')::text),
  '06:00:00', 'never more than 6 hours');
select is((select payload - 'at' from private.ops_alerts where kind = 'store_check_stuck'),
  '{"members": 2, "attempts": 30, "error": "store_status_503"}'::jsonb,
  'from 6, the owner is told how many members are waiting, with no member named');
do $$ begin perform public.fail_store_check(pg_temp.id('a2')::text, 'store_status_503'); end $$;
select is((select count(*)::int from private.ops_alerts where kind = 'store_check_stuck'), 1,
  'once a day in all, not once for each member');
select throws_ok($$ select public.fail_store_check('x', 'Connection refused: 10.0.0.1') $$,
  'PT422', 'INVALID_REQUEST', 'an error is a short code, never the provider''s text');

select lives_ok($$ select public.drop_store_check(pg_temp.id('a2')::text) $$, 'dropping is safe to call');
select is((select count(*)::int from private.webhook_reconcile_requests
            where subject = pg_temp.id('a2')::text and provider = 'revenuecat'), 1,
  'but a member''s check is never dropped: only a save closes it');

select * from finish();
rollback;
