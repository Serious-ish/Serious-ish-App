-- Plan state checks (FT-058): who can work them, how long a failed one waits, and which members the
-- hourly renewal sweep picks. The full lifecycles, through the webhook and the worker, are in
-- supabase/tests/api/plan-reconciliation.test.ts.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
select set_config('search_path', concat_ws(', ', 'public', 'extensions',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgtap')), true);

select plan(17);

-- Fixtures -------------------------------------------------------------------------------------
-- r1 renewed in the store but nothing was saved; r2 cancelled (not renewing); r3 was saved after its
-- period ended; r4's period ended a week ago; r5 is still in its period.
create function pg_temp.id(p text) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-0000000580' || p)::uuid;
$$;
insert into auth.users (id, aud, role, email, created_at, updated_at)
select pg_temp.id(x), 'authenticated', 'authenticated', 'recon-' || x || '@example.test', now(), now()
from unnest(array['a1', 'a2', 'a3', 'a4', 'a5']) x;
set local session_replication_role = replica;
insert into public.members (id, status)
select pg_temp.id(x), 'active' from unnest(array['a1', 'a2', 'a3', 'a4', 'a5']) x;
set local session_replication_role = origin;
insert into public.subscriptions (member_id, product_id, tier, term, store, original_transaction_id,
  status, period_start, current_period_end, will_renew)
select pg_temp.id(x), 'spark_month', 'spark', 'month', 'apple', 'rc:' || pg_temp.id(x) || ':spark_month',
       s::public.subscription_status, now() - interval '40 days', e, r
from (values ('a1', 'active', now() - interval '1 hour', true),
             ('a2', 'canceled_but_active', now() - interval '1 hour', false),
             ('a3', 'active', now() - interval '1 hour', true),
             ('a4', 'active', now() - interval '7 days', true),
             ('a5', 'active', now() + interval '5 days', true)) v(x, s, e, r);
insert into public.entitlements (member_id, tier, status, valid_until, last_synced_at)
select pg_temp.id(x), 'spark', 'active', now() - interval '1 hour',
       case when x = 'a3' then now() - interval '5 minutes' else now() - interval '2 hours' end
from unnest(array['a1', 'a2', 'a3', 'a4', 'a5']) x;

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
    and not has_function_privilege('service_role', 'private.dispatch_store_checks()', 'EXECUTE'),
  'only the scheduled jobs sweep and dispatch');
select is((select string_agg(jobname || ' ' || schedule, '; ' order by jobname) from cron.job
            where jobname in ('dispatch-store-checks', 'queue-renewal-checks')),
  'dispatch-store-checks * * * * *; queue-renewal-checks 41 * * * *', 'both jobs are scheduled');

-- The renewal sweep ------------------------------------------------------------------------------
select ok(private.queue_renewal_checks() >= 1, 'the sweep finds renewals nobody has saved');
select is((select reason from private.webhook_reconcile_requests where subject = pg_temp.id('a1')::text),
  'renewal_due', 'a plan set to renew whose period ended with nothing saved since is checked');
select is((select count(*)::int from private.webhook_reconcile_requests
            where subject in (pg_temp.id('a2')::text, pg_temp.id('a3')::text,
                              pg_temp.id('a4')::text, pg_temp.id('a5')::text)), 0,
  'not a cancelled plan, one saved since, one ended a week ago, or one still in its period');
update private.webhook_reconcile_requests set reason = 'transfer' where subject = pg_temp.id('a1')::text;
do $$ begin perform private.queue_renewal_checks(); end $$;
select is((select reason from private.webhook_reconcile_requests where subject = pg_temp.id('a1')::text),
  'transfer', 'a check already open is left as it is');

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
update private.webhook_reconcile_requests set attempts = 30 where subject = pg_temp.id('a1')::text;
do $$ begin perform public.fail_store_check(pg_temp.id('a1')::text, 'store_status_503'); end $$;
select is((select (next_attempt_at - now())::text from private.webhook_reconcile_requests
            where subject = pg_temp.id('a1')::text),
  '06:00:00', 'never more than 6 hours');
select is((select count(*)::int from private.ops_alerts
            where kind = 'store_check_stuck' and payload ->> 'subject' = pg_temp.id('a1')::text), 1,
  'and the owner is told');
select throws_ok($$ select public.fail_store_check('x', 'Connection refused: 10.0.0.1') $$,
  'PT422', 'INVALID_REQUEST', 'an error is a short code, never the provider''s text');

select lives_ok($$ select public.drop_store_check(pg_temp.id('a2')::text) $$, 'dropping is safe to call');
select is((select count(*)::int from private.webhook_reconcile_requests
            where subject = pg_temp.id('a2')::text and provider = 'revenuecat'), 1,
  'but a member''s check is never dropped: only a save closes it');

select * from finish();
rollback;
