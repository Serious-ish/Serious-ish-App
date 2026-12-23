// Plan state across the App Store and Google Play (FT-058 acceptance criteria; Security & Access
// 5.2, S02, S03). Each plan's life is played out the way RevenueCat reports it: refunds,
// cancellations, billing retry, pending purchases, restores, plan changes, and duplicate, late or
// lost events. Every step goes through the real code (the webhook, sync-plan, the reconcile-plans
// worker) and the local database; only RevenueCat is a stand-in, answering with the subscriber
// replies it gives for each case, for both stores.
//
// The real sandbox run (store sandbox accounts, RevenueCat sandbox) is README "Testing plans in the
// store sandboxes"; it checks these same cases against the stores themselves.
//
// Run with `pnpm db:test:api` while the local stack is running (`pnpm db:start`).

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  createReconcilePlansHandler,
  createSyncPlanHandler,
  databaseCheckQueue,
  databaseCheckRequester,
  databasePlanWriter,
  fetchStoreState,
  runStoreChecks,
  storeSync,
  type CheckLog,
  type FetchLike,
} from '../../functions/_shared/store-plan.ts';
import { renderAlert } from '../../functions/_shared/ops-alerts.ts';
import { revenueCat } from '../../functions/_shared/webhook-providers.ts';
import { createWebhookHandler, databaseRecorder } from '../../functions/_shared/webhook.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json', '--agent', 'no'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
) as Record<string, string>;
const SECRET_KEY = local.SECRET_KEY ?? local.SERVICE_ROLE_KEY!;
const RC_AUTH = `Bearer test-${randomUUID()}${randomUUID()}`;

const db = postgres(local.DB_URL!, { max: 4, onnotice: () => {} });
const server = createClient(local.API_URL!, SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const save = databasePlanWriter(server);
const queue = databaseCheckQueue(server);
const members: string[] = [];

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(ms).toISOString();

// RevenueCat's subscriber reply ----------------------------------------------------------------------
type Store = 'app_store' | 'play_store';
type Sub = { product: string; start: number; end: number; extra?: Record<string, unknown> };
type Ent = { product: string; end: number; grace?: number };

function reply(store: Store, subs: Sub[], entitlements: Record<string, Ent>) {
  // Asked now: RevenueCat's time for the answer is when it was given.
  const requestMs = Date.now();
  // Google products set up after February 2023 carry their base plan.
  const id = (product: string) => (store === 'play_store' ? `${product}:monthly` : product);
  return {
    request_date: at(requestMs),
    request_date_ms: requestMs,
    subscriber: {
      original_app_user_id: 'ignored',
      entitlements: Object.fromEntries(
        Object.entries(entitlements).map(([name, e]) => [
          name,
          {
            product_identifier: id(e.product),
            purchase_date: at(e.end - 30 * DAY),
            expires_date: at(e.end),
            grace_period_expires_date: e.grace === undefined ? null : at(e.grace),
          },
        ]),
      ),
      subscriptions: Object.fromEntries(
        subs.map((s) => [
          id(s.product),
          {
            store,
            purchase_date: at(s.start),
            original_purchase_date: at(s.start),
            expires_date: at(s.end),
            is_sandbox: true,
            period_type: 'normal',
            store_transaction_id:
              store === 'play_store' ? 'GPA.3300-0000-0000-00000' : '2000000123456789',
            unsubscribe_detected_at: null,
            billing_issues_detected_at: null,
            grace_period_expires_date: null,
            refunded_at: null,
            ...s.extra,
          },
        ]),
      ),
    },
  };
}

// RevenueCat stand-in: answers each member with the reply set for them now, or is down.
const answers = new Map<string, () => unknown>();
const fakeRevenueCat: FetchLike = async (url) => {
  const member = decodeURIComponent(url.split('/').pop() ?? '');
  const answer = answers.get(member);
  return answer
    ? new Response(JSON.stringify(answer()), { status: 200 })
    : new Response('{}', { status: 503 });
};
const fetchState = (member: string) =>
  fetchStoreState(member, 'sk_test', { fetch: fakeRevenueCat });
const revenueCatSays = (member: string, answer: () => unknown) => answers.set(member, answer);
const revenueCatIsDown = (member: string) => answers.delete(member);

// The three ways a state is fetched and saved -------------------------------------------------------
const sync = storeSync({ fetchState, save, requestCheck: databaseCheckRequester(server) });
const webhook = createWebhookHandler(revenueCat(RC_AUTH), {
  record: databaseRecorder(server),
  afterRecord: (event) => sync([event.subject, ...(event.alsoAffects ?? [])], event.id),
  log: () => {},
});
const STORE_EVENT: Record<Store, string> = { app_store: 'APP_STORE', play_store: 'PLAY_STORE' };
async function event(
  member: string,
  type: string,
  store: Store,
  opts: { id?: string; atMs?: number } = {},
) {
  const res = await webhook(
    new Request('http://localhost/revenuecat-webhook', {
      method: 'POST',
      headers: { Authorization: RC_AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_version: '1.0',
        event: {
          id: opts.id ?? randomUUID(),
          type,
          app_user_id: member,
          original_app_user_id: member,
          event_timestamp_ms: opts.atMs ?? Date.now(),
          product_id: 'elite_month',
          store: STORE_EVENT[store],
          environment: 'SANDBOX',
        },
      }),
    }),
  );
  return res.status;
}
const syncPlan = createSyncPlanHandler({
  memberFor: async (authorization) => authorization.replace(/^Bearer /, ''),
  fetchState,
  save,
});
const appAsks = async (member: string) =>
  (
    await syncPlan(
      new Request('http://localhost/sync-plan', {
        method: 'POST',
        headers: { Authorization: `Bearer ${member}` },
      }),
    )
  ).status;
const logs: CheckLog[] = [];
// Passes until nothing due is left, as the once-a-minute job would over a few minutes. A check that
// fails is rescheduled, so this ends.
const runChecks = async () => {
  for (let pass = 0; pass < 50; pass++) {
    const { checked } = await runStoreChecks({ queue, fetchState, save, log: (e) => logs.push(e) });
    if (checked === 0) return;
  }
};

// The database -----------------------------------------------------------------------------------
async function addMember(): Promise<string> {
  const id = randomUUID();
  await db`insert into auth.users (id, aud, role, email, created_at, updated_at)
           values (${id}, 'authenticated', 'authenticated', ${`recon-test-${id}@example.test`}, now(), now())`;
  await db`insert into public.members (id, status) values (${id}, 'active')
           on conflict (id) do update set status = 'active'`;
  members.push(id);
  return id;
}
const tier = async (member: string) =>
  (await db`select private.member_tier(${member})::text as t`)[0]!.t as string;
const purchases = async (member: string) =>
  Object.fromEntries(
    (
      await db`select product_id, status, will_renew from public.subscriptions where member_id = ${member}`
    ).map((r) => [r.product_id, `${r.status}${r.will_renew ? '' : ', not renewing'}`]),
  );
const changes = async (member: string) =>
  Array.from(
    await db`select a.metadata from public.audit_log a
              where a.subject_id = ${member} and a.action = 'plan.changed' order by a.created_at`,
  ).map((r) => r.metadata as Record<string, unknown>);
const check = async (member: string) =>
  (
    await db`select reason, attempts, last_error, next_attempt_at > now() as waiting
               from private.webhook_reconcile_requests
              where provider = 'revenuecat' and subject = ${member}`
  )[0];
// Makes a check due now, as if its wait had passed.
const due = (member: string) =>
  db`update private.webhook_reconcile_requests set next_attempt_at = now()
      where provider = 'revenuecat' and subject = ${member}`;

after(async () => {
  try {
    if (members.length) {
      await db`delete from private.webhook_reconcile_requests where subject in ${db(members)}`;
      await db`delete from public.subscriptions where member_id in ${db(members)}`;
      await db`delete from public.members where id in ${db(members)}`;
      await db`delete from auth.users where id in ${db(members)}`;
    }
  } finally {
    await db.end();
  }
});

// The cases, once for each store ---------------------------------------------------------------------
for (const store of ['app_store', 'play_store'] as const) {
  const elite = (end: number, extra?: Record<string, unknown>, grace?: number) =>
    reply(
      store,
      [{ product: 'elite_month', start: end - 30 * DAY, end, extra }],
      end > Date.now() || (grace ?? 0) > Date.now()
        ? { elite: { product: 'elite_month', end, grace } }
        : {},
    );

  describe(`${store === 'app_store' ? 'App Store' : 'Google Play'}`, () => {
    it('a purchase unlocks only once the server has confirmed it, and a restore keeps it', async () => {
      const member = await addMember();
      // The store has taken payment, but RevenueCat hasn't heard yet: nothing unlocks.
      revenueCatSays(member, () => reply(store, [], {}));
      assert.equal(await appAsks(member), 200);
      assert.equal(await tier(member), 'free');
      // Now it has.
      const end = Date.now() + 30 * DAY;
      revenueCatSays(member, () => elite(end));
      assert.equal(await event(member, 'INITIAL_PURCHASE', store), 200);
      assert.equal(await tier(member), 'elite');
      // A restore on a new phone asks again and gets the same answer.
      assert.equal(await appAsks(member), 200);
      assert.equal(await tier(member), 'elite');
      assert.deepEqual(
        (await changes(member)).map((c) => `${c.from}>${c.to} ${c.source}`),
        ['free>elite webhook'],
      );
    });

    it('a pending purchase (a slow card, Ask to Buy) unlocks nothing until it is paid', async () => {
      const member = await addMember();
      // RevenueCat lists no purchase while the store holds it as pending.
      revenueCatSays(member, () => reply(store, [], {}));
      assert.equal(await appAsks(member), 200);
      assert.equal(await tier(member), 'free');
      assert.deepEqual(await purchases(member), {});
      revenueCatSays(member, () => elite(Date.now() + 30 * DAY));
      assert.equal(await event(member, 'INITIAL_PURCHASE', store), 200);
      assert.equal(await tier(member), 'elite');
    });

    it('a cancellation keeps the plan to the end of the paid period, then it ends', async () => {
      const member = await addMember();
      const end = Date.now() + 10 * DAY;
      revenueCatSays(member, () => elite(end, { unsubscribe_detected_at: at(Date.now()) }));
      assert.equal(await event(member, 'CANCELLATION', store), 200);
      assert.equal(await tier(member), 'elite');
      assert.deepEqual(await purchases(member), {
        elite_month: 'canceled_but_active, not renewing',
      });
      // The period ends. Access ends with it, before anyone hears about it.
      await db`update public.entitlements set valid_until = now() - interval '1 second' where member_id = ${member}`;
      assert.equal(await tier(member), 'free');
      revenueCatSays(member, () =>
        elite(Date.now() - MIN, { unsubscribe_detected_at: at(Date.now() - DAY) }),
      );
      assert.equal(await event(member, 'EXPIRATION', store), 200);
      assert.deepEqual(await purchases(member), { elite_month: 'expired, not renewing' });
    });

    it('billing retry: the grace period keeps the plan, losing it ends it, paying brings it back', async () => {
      const member = await addMember();
      const ended = Date.now() - HOUR;
      const graceEnds = Date.now() + 6 * DAY;
      const issue = {
        billing_issues_detected_at: at(ended),
        grace_period_expires_date: at(graceEnds),
      };
      revenueCatSays(member, () => elite(ended, issue, graceEnds));
      assert.equal(await event(member, 'BILLING_ISSUE', store), 200);
      assert.equal(await tier(member), 'elite');
      assert.deepEqual(await purchases(member), { elite_month: 'grace' });
      // Grace over and still unpaid (Google calls it account hold; Apple keeps retrying): Free.
      revenueCatSays(member, () =>
        elite(ended, {
          billing_issues_detected_at: at(ended),
          grace_period_expires_date: at(Date.now() - MIN),
        }),
      );
      assert.equal(await event(member, 'EXPIRATION', store), 200);
      assert.equal(await tier(member), 'free');
      // The card is fixed and the store renews.
      revenueCatSays(member, () => elite(Date.now() + 30 * DAY));
      assert.equal(await event(member, 'RENEWAL', store), 200);
      assert.equal(await tier(member), 'elite');
      assert.deepEqual(
        (await changes(member)).map((c) => `${c.from}>${c.to}`),
        ['free>elite', 'elite>free', 'free>elite'],
      );
    });

    it("a refund follows the store's entitlement: revoked, it ends; still in force, it stays", async () => {
      const member = await addMember();
      const end = Date.now() + 20 * DAY;
      revenueCatSays(member, () => elite(end));
      await event(member, 'INITIAL_PURCHASE', store);
      // A refund the store hasn't revoked (Google can refund without revoking): the plan stays.
      revenueCatSays(member, () => elite(end, { refunded_at: at(Date.now()) }));
      assert.equal(await event(member, 'CANCELLATION', store), 200);
      assert.equal(await tier(member), 'elite');
      assert.deepEqual(await purchases(member), { elite_month: 'refunded, not renewing' });
      // The store revokes it (Apple always does): the entitlement goes, and so does the plan.
      revenueCatSays(member, () => elite(Date.now() - MIN, { refunded_at: at(Date.now()) }));
      assert.equal(await event(member, 'EXPIRATION', store), 200);
      assert.equal(await tier(member), 'free');
    });

    it('a change of plan: an upgrade is at once, a downgrade waits for the paid period to end', async () => {
      const member = await addMember();
      const sparkEnds = Date.now() + 25 * DAY;
      revenueCatSays(member, () =>
        reply(store, [{ product: 'spark_month', start: sparkEnds - 30 * DAY, end: sparkEnds }], {
          spark: { product: 'spark_month', end: sparkEnds },
        }),
      );
      await event(member, 'INITIAL_PURCHASE', store);
      assert.equal(await tier(member), 'spark');
      // Upgrade: Spark stops now and Elite starts.
      const eliteEnds = Date.now() + 30 * DAY;
      revenueCatSays(member, () =>
        reply(
          store,
          [
            { product: 'spark_month', start: sparkEnds - 30 * DAY, end: Date.now() - MIN },
            { product: 'elite_month', start: Date.now() - MIN, end: eliteEnds },
          ],
          { elite: { product: 'elite_month', end: eliteEnds } },
        ),
      );
      assert.equal(await event(member, 'PRODUCT_CHANGE', store), 200);
      assert.equal(await tier(member), 'elite');
      assert.deepEqual(await purchases(member), {
        elite_month: 'active',
        spark_month: 'expired, not renewing',
      });
      // Downgrade back to Spark: Elite runs to the end of its period, which RevenueCat still reports.
      revenueCatSays(member, () =>
        reply(
          store,
          [
            {
              product: 'elite_month',
              start: eliteEnds - 30 * DAY,
              end: eliteEnds,
              extra: { unsubscribe_detected_at: at(Date.now()) },
            },
          ],
          { elite: { product: 'elite_month', end: eliteEnds } },
        ),
      );
      assert.equal(await event(member, 'PRODUCT_CHANGE', store), 200);
      assert.equal(await tier(member), 'elite');
      // The period ends and the store starts Spark in its place.
      const nextEnds = Date.now() + 30 * DAY;
      revenueCatSays(member, () =>
        reply(
          store,
          [
            {
              product: 'elite_month',
              start: Date.now() - 30 * DAY,
              end: Date.now() - MIN,
              extra: { unsubscribe_detected_at: at(Date.now() - DAY) },
            },
            { product: 'spark_month', start: Date.now() - MIN, end: nextEnds },
          ],
          { spark: { product: 'spark_month', end: nextEnds } },
        ),
      );
      assert.equal(await event(member, 'RENEWAL', store), 200);
      assert.equal(await tier(member), 'spark');
      assert.deepEqual(await purchases(member), {
        elite_month: 'expired, not renewing',
        spark_month: 'active',
      });
      assert.deepEqual(
        (await changes(member)).map((c) => `${c.from}>${c.to}`),
        ['free>spark', 'spark>elite', 'elite>spark'],
      );
    });

    it('the same event twice, and an old one late, both end in the current state', async () => {
      const member = await addMember();
      const id = randomUUID();
      revenueCatSays(member, () => elite(Date.now() + 30 * DAY));
      assert.equal(await event(member, 'RENEWAL', store, { id }), 200);
      assert.equal(await event(member, 'RENEWAL', store, { id }), 200);
      const [row] = await db`select count(*)::int as n from public.webhook_events
                              where provider = 'revenuecat' and provider_event_id = ${id}`;
      assert.equal(row!.n, 1);
      // An expiry from yesterday arrives now. RevenueCat says the plan is in force, so it is.
      assert.equal(await event(member, 'EXPIRATION', store, { atMs: Date.now() - DAY }), 200);
      assert.equal(await tier(member), 'elite');
      assert.equal((await changes(member)).length, 1);
    });
  });
}

// Access with stale data ---------------------------------------------------------------------------
describe('an expired plan, however recently the app looked', () => {
  it('is Free to every paid-only check the moment its period ends', async () => {
    const member = await addMember();
    revenueCatSays(member, () =>
      reply(
        'app_store',
        [{ product: 'elite_month', start: Date.now() - DAY, end: Date.now() + 29 * DAY }],
        {
          elite: { product: 'elite_month', end: Date.now() + 29 * DAY },
        },
      ),
    );
    await sync([member]);
    // Elite: rewinds are unlimited.
    for (let i = 0; i < 3; i++)
      await db`select private.charge_usage(${member}, 'rewind', ${randomUUID()})`;
    // The period ends with no event and no sync: the app still says Elite, the server doesn't.
    await db`update public.entitlements set valid_until = now() - interval '1 second' where member_id = ${member}`;
    await db`delete from public.usage_counters where member_id = ${member}`;
    assert.equal(await tier(member), 'free');
    await db`select private.charge_usage(${member}, 'rewind', ${randomUUID()})`;
    await assert.rejects(
      db`select private.charge_usage(${member}, 'rewind', ${randomUUID()})`,
      /REWIND_LIMIT/,
      'Free has one rewind a day',
    );
    await db`select private.charge_usage(${member}, 'superlike', ${randomUUID()})`;
    await assert.rejects(
      db`select private.charge_usage(${member}, 'superlike', ${randomUUID()})`,
      /SUPERLIKE_LIMIT/,
      'and one SuperLike a week',
    );
  });
});

// The reconcile-plans worker ------------------------------------------------------------------------
describe('state checks', () => {
  it('a webhook whose lookup failed is finished by the worker, traced to its event', async () => {
    const member = await addMember();
    const id = randomUUID();
    revenueCatIsDown(member);
    assert.equal(await event(member, 'INITIAL_PURCHASE', 'play_store', { id }), 500);
    assert.equal((await check(member))?.reason, 'lookup_failed');
    revenueCatSays(member, () =>
      reply(
        'play_store',
        [{ product: 'elite_month', start: Date.now() - MIN, end: Date.now() + 30 * DAY }],
        {
          elite: { product: 'elite_month', end: Date.now() + 30 * DAY },
        },
      ),
    );
    await runChecks();
    assert.equal(await tier(member), 'elite');
    assert.equal(await check(member), undefined, 'the check is closed');
    const [change] = await changes(member);
    const [webhookEvent] = await db`select id from public.webhook_events
                                     where provider = 'revenuecat' and provider_event_id = ${id}`;
    assert.equal(change!.source, 'reconcile');
    assert.equal(change!.webhook_event_id, webhookEvent!.id);
    // Only the plan, where it came from and the event: no product, price, store ID or email.
    assert.deepEqual(Object.keys(change!).sort(), ['from', 'source', 'to', 'webhook_event_id']);
  });

  it('a change the app saved first is confirmed by the webhook event that follows it', async () => {
    const member = await addMember();
    const id = randomUUID();
    const end = Date.now() + 30 * DAY;
    revenueCatSays(member, () =>
      reply('app_store', [{ product: 'elite_month', start: Date.now() - MIN, end }], {
        elite: { product: 'elite_month', end },
      }),
    );
    // The app asks first, as it usually does, so the change has no event yet.
    assert.equal(await appAsks(member), 200);
    assert.equal(await event(member, 'INITIAL_PURCHASE', 'app_store', { id }), 200);
    // A second event for the same state adds nothing.
    assert.equal(await event(member, 'RENEWAL', 'app_store'), 200);
    const entries = await db`select action, metadata from public.audit_log
                              where subject_id = ${member}
                                and action in ('plan.changed', 'plan.confirmed')
                              order by created_at`;
    const [webhookEvent] = await db`select id from public.webhook_events
                                     where provider = 'revenuecat' and provider_event_id = ${id}`;
    assert.deepEqual(
      entries.map((e) => ({ action: e.action, ...e.metadata })),
      [
        {
          action: 'plan.changed',
          from: 'free',
          to: 'elite',
          source: 'app',
          webhook_event_id: null,
        },
        {
          action: 'plan.confirmed',
          tier: 'elite',
          source: 'webhook',
          webhook_event_id: webhookEvent!.id,
        },
      ],
    );
  });

  it('checks that keep failing wait longer each time, and the owner hears once a day in all', async () => {
    const [one, two] = [await addMember(), await addMember()];
    const stuck = () =>
      db<{ id: string; payload: Record<string, unknown> }[]>`
        select id, payload from private.ops_alerts
         where kind = 'store_check_stuck' and created_at > now() - interval '1 day'`;
    // Earlier runs may have left one: this needs a clear day.
    await db`delete from private.ops_alerts where kind = 'store_check_stuck'`;
    revenueCatIsDown(one);
    revenueCatIsDown(two);
    await db`select public.request_store_check(${[one, two]})`;
    await runChecks();
    let row = await check(one);
    assert.deepEqual(
      { ...row },
      { reason: 'lookup_failed', attempts: 1, last_error: 'store_status_503', waiting: true },
    );
    // Not due yet: the next pass leaves it.
    await runChecks();
    assert.equal((await check(one))!.attempts, 1);
    for (let i = 2; i <= 5; i++) {
      await due(one);
      await due(two);
      await runChecks();
    }
    assert.equal((await stuck()).length, 0, 'five failures, about half an hour: no email yet');
    // The sixth, about an hour in: one email for both, naming neither.
    await due(one);
    await due(two);
    await runChecks();
    row = await check(one);
    assert.equal(row!.attempts, 6);
    const alerts = await stuck();
    assert.equal(alerts.length, 1);
    assert.ok((alerts[0]!.payload.members as number) >= 2);
    const email = renderAlert(
      { id: alerts[0]!.id, kind: 'store_check_stuck', payload: alerts[0]!.payload, attempts: 0 },
      'https://moderation.example',
    );
    assert.match(email!.subject, /^Plan checks failing for \d+ members$/);
    assert.match(email!.text, /store_status_503/);
    // A count and a code: no member, plan, product, store account or email address.
    assert.ok(!email!.text.includes(one) && !email!.text.includes(two));
    assert.ok(!/elite|spark|@|GPA\.|2000000/i.test(email!.text));
    // More failures the same day don't email again.
    await due(one);
    await due(two);
    await runChecks();
    assert.equal((await stuck()).length, 1);
    // RevenueCat comes back: the next try works and closes it.
    revenueCatSays(one, () => reply('app_store', [], {}));
    revenueCatSays(two, () => reply('app_store', [], {}));
    await due(one);
    await due(two);
    await runChecks();
    assert.equal(await check(one), undefined);
    assert.equal(await check(two), undefined);
    await db`delete from private.ops_alerts where kind = 'store_check_stuck'`;
  });

  it('a renewal whose webhook never came is found within the hour and saved', async () => {
    const member = await addMember();
    const end = Date.now() + 30 * DAY;
    revenueCatSays(member, () =>
      reply('app_store', [{ product: 'spark_month', start: end - 30 * DAY, end }], {
        spark: { product: 'spark_month', end },
      }),
    );
    await sync([member]);
    // The period ends and the store renews, but the webhook is lost.
    await db`update public.subscriptions set period_start = now() - interval '30 days',
                                             current_period_end = now() - interval '10 minutes'
              where member_id = ${member}`;
    await db`update public.entitlements set valid_until = now() - interval '10 minutes',
                                            last_synced_at = now() - interval '1 hour'
              where member_id = ${member}`;
    assert.equal(await tier(member), 'free');
    const renewedEnd = Date.now() + 30 * DAY;
    revenueCatSays(member, () =>
      reply(
        'app_store',
        [{ product: 'spark_month', start: Date.now() - 10 * MIN, end: renewedEnd }],
        {
          spark: { product: 'spark_month', end: renewedEnd },
        },
      ),
    );
    await db`select private.queue_renewal_checks()`;
    assert.equal((await check(member))?.reason, 'renewal_due');
    await runChecks();
    assert.equal(await tier(member), 'spark');
    assert.equal(await check(member), undefined);
  });

  it('someone who is not a member is dropped, and a run reports what it did', async () => {
    const stranger = randomUUID();
    await db`select public.request_store_check(${[stranger, '$RCAnonymousID:abc']})`;
    const handler = createReconcilePlansHandler('s'.repeat(40), {
      queue,
      fetchState,
      save,
      log: () => {},
    });
    const call = (auth: string, method = 'POST') =>
      handler(
        new Request('http://localhost/reconcile-plans', {
          method,
          headers: { Authorization: auth },
        }),
      );
    assert.equal((await call('Bearer wrong')).status, 401);
    assert.equal((await call(`Bearer ${'s'.repeat(40)}`, 'GET')).status, 405);
    revenueCatSays(stranger, () => reply('app_store', [], {}));
    const res = await call(`Bearer ${'s'.repeat(40)}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; checked: number };
    assert.ok(body.ok && body.checked >= 2);
    const [left] = await db`select count(*)::int as n from private.webhook_reconcile_requests
                             where subject in (${stranger}, '$RCAnonymousID:abc')`;
    assert.equal(left!.n, 0);
  });
});
