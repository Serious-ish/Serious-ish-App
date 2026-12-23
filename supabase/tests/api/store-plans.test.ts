// Spark and Elite through store billing (FT-056 acceptance criteria; Security & Access 5.2, S02,
// S03). RevenueCat is never called: each test gives the code a reply shaped like RevenueCat's
// GET /v1/subscribers answer, and everything after that runs for real against the local database.
//
// Run with `pnpm db:test:api` while the local stack is running (`pnpm db:start`).

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  createSyncPlanHandler,
  databaseCheckRequester,
  databasePlanWriter,
  fetchStoreState,
  productFor,
  storeStateFrom,
  storeSync,
  StoreUnavailableError,
  type FetchLike,
  type StoreState,
} from '../../functions/_shared/store-plan.ts';
import { revenueCat } from '../../functions/_shared/webhook-providers.ts';
import { createWebhookHandler, databaseRecorder } from '../../functions/_shared/webhook.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json', '--agent', 'no'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
) as Record<string, string>;
const SECRET_KEY = local.SECRET_KEY ?? local.SERVICE_ROLE_KEY!;
const PUBLISHABLE_KEY = local.PUBLISHABLE_KEY ?? local.ANON_KEY!;

const ENV_FILE = new URL('../../functions/.env', import.meta.url);
const envAuth = (existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '').match(
  /^REVENUECAT_WEBHOOK_AUTH=(.*)$/m,
)?.[1];
const RC_AUTH = envAuth ?? `Bearer test-${randomUUID()}${randomUUID()}`;

const db = postgres(local.DB_URL!, { max: 4, onnotice: () => {} });
const server = createClient(local.API_URL!, SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const save = databasePlanWriter(server);
const members: string[] = [];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(ms).toISOString();

// A RevenueCat subscriber reply. Each entry: product, store, start and end (ms), and extras.
type Sub = { product: string; store?: string; start: number; end: number; extra?: object };
function subscriber(subs: Sub[], entitlements: Record<string, object>, requestMs = Date.now()) {
  return {
    request_date: at(requestMs),
    request_date_ms: requestMs,
    subscriber: {
      original_app_user_id: 'ignored',
      entitlements,
      subscriptions: Object.fromEntries(
        subs.map((s) => [
          s.product,
          {
            store: s.store ?? 'app_store',
            purchase_date: at(s.start),
            original_purchase_date: at(s.start),
            expires_date: at(s.end),
            is_sandbox: true,
            period_type: 'normal',
            store_transaction_id: '2000000123456789',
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
const entitlement = (product: string, end: number, extra: object = {}) => ({
  product_identifier: product,
  purchase_date: at(end - 30 * DAY),
  expires_date: at(end),
  grace_period_expires_date: null,
  ...extra,
});

const now = Date.now();
const eliteMonth = subscriber([{ product: 'elite_month', start: now - DAY, end: now + 29 * DAY }], {
  elite: entitlement('elite_month', now + 29 * DAY),
});
const nothing = subscriber([], {});

async function addMember(): Promise<string> {
  const id = randomUUID();
  await db`insert into auth.users (id, aud, role, email, created_at, updated_at)
           values (${id}, 'authenticated', 'authenticated', ${`plan-test-${id}@example.test`}, now(), now())`;
  await db`insert into public.members (id, status) values (${id}, 'active')
           on conflict (id) do update set status = 'active'`;
  members.push(id);
  return id;
}

const plan = async (member: string) => {
  const [row] = await db`
    select private.member_tier(${member})::text as tier,
           (select e.status from public.entitlements e where e.member_id = ${member}) as status`;
  return row as { tier: string; status: string | null };
};
const history = async (member: string) =>
  Array.from(
    await db`select product_id, status, will_renew from public.subscriptions
              where member_id = ${member} order by product_id`,
  );

// RevenueCat stand-in: answers each member with whatever reply is set for them.
const replies = new Map<string, unknown>();
const fakeRevenueCat: FetchLike = async (url) => {
  const member = decodeURIComponent(url.split('/').pop() ?? '');
  const body = replies.get(member);
  return body === undefined
    ? new Response('{}', { status: 503 })
    : new Response(JSON.stringify(body), { status: 200 });
};
const fetchState = (member: string) =>
  fetchStoreState(member, 'sk_test', { fetch: fakeRevenueCat });

after(async () => {
  try {
    if (members.length) {
      await db`delete from public.subscriptions where member_id in ${db(members)}`;
      await db`delete from public.members where id in ${db(members)}`;
      await db`delete from auth.users where id in ${db(members)}`;
    }
  } finally {
    await db.end();
  }
});

describe("reading RevenueCat's answer", () => {
  it('maps the six products, Google base plans included, and nothing else', () => {
    assert.deepEqual(productFor('spark_week'), { id: 'spark_week', tier: 'spark', term: 'week' });
    assert.deepEqual(productFor('elite_quarter:three-months'), {
      id: 'elite_quarter',
      tier: 'elite',
      term: 'quarter',
    });
    assert.equal(productFor('elite_lifetime'), null);
  });

  it('an active Elite month is Elite until the period ends', () => {
    const state = storeStateFrom(eliteMonth, now)!;
    assert.deepEqual(state.entitlement, {
      tier: 'elite',
      status: 'active',
      valid_until: at(now + 29 * DAY),
      product_id: 'elite_month',
    });
    assert.equal(state.subscriptions[0]!.status, 'active');
    assert.equal(state.subscriptions[0]!.will_renew, true);
  });

  it('Elite outranks Spark when both are in force', () => {
    const both = subscriber(
      [
        { product: 'spark_week', start: now - DAY, end: now + 6 * DAY },
        { product: 'elite_month', start: now - DAY, end: now + 29 * DAY },
      ],
      {
        spark: entitlement('spark_week', now + 6 * DAY),
        elite: entitlement('elite_month', now + 29 * DAY),
      },
    );
    assert.equal(storeStateFrom(both, now)!.entitlement!.tier, 'elite');
  });

  it('a cancelled plan keeps its access to the end of the paid period and stops renewing', () => {
    const cancelled = subscriber(
      [
        {
          product: 'spark_month',
          start: now - DAY,
          end: now + 29 * DAY,
          extra: { unsubscribe_detected_at: at(now - HOUR) },
        },
      ],
      { spark: entitlement('spark_month', now + 29 * DAY) },
    );
    const state = storeStateFrom(cancelled, now)!;
    assert.equal(state.entitlement!.tier, 'spark');
    assert.deepEqual(
      [state.subscriptions[0]!.status, state.subscriptions[0]!.will_renew],
      ['canceled_but_active', false],
    );
  });

  it('a billing problem in the grace period keeps access as grace', () => {
    const grace = subscriber(
      [
        {
          product: 'spark_month',
          start: now - 31 * DAY,
          end: now - HOUR,
          extra: { grace_period_expires_date: at(now + 5 * DAY) },
        },
      ],
      {
        spark: entitlement('spark_month', now - HOUR, {
          grace_period_expires_date: at(now + 5 * DAY),
        }),
      },
    );
    const state = storeStateFrom(grace, now)!;
    assert.deepEqual(state.entitlement, {
      tier: 'spark',
      status: 'grace',
      valid_until: at(now + 5 * DAY),
      product_id: 'spark_month',
    });
    assert.equal(state.subscriptions[0]!.status, 'grace');
  });

  it("a refund follows the store's entitlement rather than revoking at once", () => {
    // Refunded, but the store still grants the entitlement to the end of the period.
    const refunded = subscriber(
      [
        {
          product: 'elite_week',
          start: now - DAY,
          end: now + 6 * DAY,
          extra: { refunded_at: at(now - HOUR) },
        },
      ],
      { elite: entitlement('elite_week', now + 6 * DAY) },
    );
    const state = storeStateFrom(refunded, now)!;
    assert.equal(state.subscriptions[0]!.status, 'refunded');
    assert.equal(state.entitlement!.tier, 'elite');
    // Once the store ends it, so does access.
    const ended = subscriber(
      [
        {
          product: 'elite_week',
          start: now - DAY,
          end: now - HOUR,
          extra: { refunded_at: at(now - HOUR) },
        },
      ],
      { elite: entitlement('elite_week', now - HOUR) },
    );
    assert.equal(storeStateFrom(ended, now)!.entitlement, null);
  });

  it('an expired plan is Free; other stores and unknown products are left out', () => {
    const mixed = subscriber(
      [
        { product: 'spark_week', start: now - 9 * DAY, end: now - 2 * DAY },
        { product: 'elite_month', store: 'promotional', start: now - DAY, end: now + 29 * DAY },
        { product: 'boost_pack', start: now - DAY, end: now + DAY },
      ],
      { spark: entitlement('spark_week', now - 2 * DAY) },
    );
    const state = storeStateFrom(mixed, now)!;
    assert.equal(state.entitlement, null);
    assert.deepEqual(
      state.subscriptions.map((s) => `${s.product_id}:${s.status}`),
      ['spark_week:expired'],
    );
  });

  it('a reply that is not a subscriber is refused, and RevenueCat being down is its own error', async () => {
    assert.equal(storeStateFrom({ subscriber: {} }, now), null);
    assert.equal(storeStateFrom(null, now), null);
    await assert.rejects(fetchState(randomUUID()), StoreUnavailableError);
  });

  it('asks RevenueCat with the secret key for exactly that member', async () => {
    const seen: { url: string; auth: string }[] = [];
    const member = randomUUID();
    await fetchStoreState(member, 'sk_example', {
      fetch: async (url, init) => {
        seen.push({ url, auth: new Headers(init.headers).get('authorization') ?? '' });
        assert.ok(init.signal instanceof AbortSignal, 'the lookup has a time limit');
        return new Response(JSON.stringify(nothing));
      },
    });
    assert.deepEqual(seen, [
      { url: `https://api.revenuecat.com/v1/subscribers/${member}`, auth: 'Bearer sk_example' },
    ]);
  });
});

describe('saving the plan', () => {
  it('only the server can save a plan; members and signed-out requests cannot', async () => {
    const [row] = await db`
      select has_function_privilege('authenticated', 'public.apply_store_state(uuid, jsonb, text, text)', 'EXECUTE') as member,
             has_function_privilege('anon', 'public.apply_store_state(uuid, jsonb, text, text)', 'EXECUTE') as anon,
             has_function_privilege('service_role', 'public.apply_store_state(uuid, jsonb, text, text)', 'EXECUTE') as server`;
    assert.deepEqual({ ...row }, { member: false, anon: false, server: true });
    const [check] = await db`
      select has_function_privilege('authenticated', 'public.request_store_check(text[], text)', 'EXECUTE') as member,
             has_function_privilege('service_role', 'public.request_store_check(text[], text)', 'EXECUTE') as server`;
    assert.deepEqual({ ...check }, { member: false, server: true });
    const asApp = createClient(local.API_URL!, PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await asApp.rpc('apply_store_state', {
      p_member: randomUUID(),
      p_state: storeStateFrom(eliteMonth, now),
    });
    assert.ok(error);
  });

  it('a purchase confirmed by RevenueCat unlocks the plan and the features that read it', async () => {
    const member = await addMember();
    assert.equal(await save(member, storeStateFrom(eliteMonth, now)!), 'elite');
    assert.deepEqual(await plan(member), { tier: 'elite', status: 'active' });
    assert.deepEqual(await history(member), [
      { product_id: 'elite_month', status: 'active', will_renew: true },
    ]);
    // FT-055's limits follow it: Elite has unlimited likes and 15 SuperLikes a week.
    const [limits] = await db`
      select private.usage_allowance(private.member_tier(${member}), 'like') as likes,
             private.usage_allowance(private.member_tier(${member}), 'superlike') as superlikes`;
    assert.deepEqual({ ...limits }, { likes: null, superlikes: 15 });
    const [audit] = await db`
      select count(*)::int as n from public.audit_log
       where subject_id = ${member} and action = 'plan.changed' and actor_service = 'store:revenuecat'`;
    assert.equal(audit!.n, 1);
  });

  it('an older answer that arrives late does not put the old plan back', async () => {
    const member = await addMember();
    await save(member, storeStateFrom(eliteMonth, now)!);
    const older = storeStateFrom(subscriber([], {}, now - 10 * 60_000), now)!;
    assert.equal(await save(member, older), 'elite');
    assert.equal((await plan(member)).tier, 'elite');
  });

  it('an expiry ends access and the purchase is marked expired', async () => {
    const member = await addMember();
    await save(member, storeStateFrom(eliteMonth, now)!);
    assert.equal(await save(member, storeStateFrom(subscriber([], {}, now + 1000), now)!), 'free');
    assert.equal((await plan(member)).tier, 'free');
    assert.deepEqual(await history(member), [
      { product_id: 'elite_month', status: 'expired', will_renew: false },
    ]);
  });

  it('a plan past its end is denied even if nobody has synced since', async () => {
    const member = await addMember();
    await save(member, storeStateFrom(eliteMonth, now)!);
    await db`update public.entitlements set valid_until = now() - interval '1 minute' where member_id = ${member}`;
    assert.equal((await plan(member)).tier, 'free');
  });

  it('a state check left by an old or failed event is closed once the current state is saved', async () => {
    const member = await addMember();
    await db`insert into private.webhook_reconcile_requests (provider, subject, reason)
             values ('revenuecat', ${member}, 'out_of_order')`;
    await save(member, storeStateFrom(eliteMonth, now)!);
    const [row] = await db`select count(*)::int as n from private.webhook_reconcile_requests
                            where provider = 'revenuecat' and subject = ${member}`;
    assert.equal(row!.n, 0);
  });

  it('someone who is not a member gets nothing, and a malformed state is refused', async () => {
    assert.equal(await save(randomUUID(), storeStateFrom(eliteMonth, now)!), null);
    const member = await addMember();
    const bad = {
      ...storeStateFrom(eliteMonth, now)!,
      entitlement: { tier: 'platinum', status: 'active' },
    };
    await assert.rejects(save(member, bad as unknown as StoreState));
    assert.equal((await plan(member)).tier, 'free');
  });
});

describe('the RevenueCat webhook', () => {
  const sync = storeSync({ fetchState, save, requestCheck: databaseCheckRequester(server) });
  const handler = createWebhookHandler(revenueCat(RC_AUTH), {
    record: databaseRecorder(server),
    afterRecord: (event) => sync([event.subject, ...(event.alsoAffects ?? [])], event.id),
    log: () => {},
  });
  const deliver = (body: unknown, auth = RC_AUTH) =>
    handler(
      new Request('http://localhost/revenuecat-webhook', {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const purchase = (member: string, id = randomUUID(), atMs = Date.now()) => ({
    api_version: '1.0',
    event: {
      id,
      type: 'INITIAL_PURCHASE',
      app_user_id: member,
      original_app_user_id: member,
      event_timestamp_ms: atMs,
      product_id: 'elite_month',
      store: 'APP_STORE',
      environment: 'SANDBOX',
    },
  });

  it("a verified purchase event sets the plan RevenueCat reports, not the event's own fields", async () => {
    const member = await addMember();
    // The event says Elite; RevenueCat says only Spark is in force. RevenueCat wins.
    replies.set(
      member,
      subscriber([{ product: 'spark_week', start: now - DAY, end: now + 6 * DAY }], {
        spark: entitlement('spark_week', now + 6 * DAY),
      }),
    );
    assert.equal((await deliver(purchase(member))).status, 200);
    assert.equal((await plan(member)).tier, 'spark');
  });

  it('each plan change can be traced to the event that caused it', async () => {
    const member = await addMember();
    const id = randomUUID();
    replies.set(member, eliteMonth);
    assert.equal((await deliver(purchase(member, id))).status, 200);
    const [row] = await db`
      select w.id as event,
             (select s.last_webhook_event_id from public.subscriptions s where s.member_id = ${member}) as purchase,
             (select a.metadata from public.audit_log a
               where a.subject_id = ${member} and a.action = 'plan.changed') as audit
        from public.webhook_events w
       where w.provider = 'revenuecat' and w.provider_event_id = ${id}`;
    assert.equal(row!.purchase, row!.event);
    assert.equal(row!.audit.webhook_event_id, row!.event);
    assert.equal(row!.audit.source, 'webhook');
  });

  it('a wrong secret is refused before RevenueCat is even asked', async () => {
    const member = await addMember();
    replies.set(member, eliteMonth);
    assert.equal((await deliver(purchase(member), 'Bearer wrong')).status, 401);
    assert.equal((await plan(member)).tier, 'free');
  });

  it('if RevenueCat cannot be reached the event is retried, and the retry finishes the job', async () => {
    const member = await addMember();
    const id = randomUUID();
    replies.delete(member);
    assert.equal((await deliver(purchase(member, id))).status, 500);
    assert.equal((await plan(member)).tier, 'free');
    // In case RevenueCat gives up resending first, FT-058's job gets a state check.
    const [check] = await db`select reason from private.webhook_reconcile_requests
                              where provider = 'revenuecat' and subject = ${member}`;
    assert.equal(check?.reason, 'lookup_failed');
    replies.set(member, eliteMonth);
    // The same delivery again: a duplicate to the database, but the plan is fetched and saved.
    assert.equal((await deliver(purchase(member, id))).status, 200);
    assert.equal((await plan(member)).tier, 'elite');
    // Saving the current state closes that check.
    const [left] = await db`select count(*)::int as n from private.webhook_reconcile_requests
                             where provider = 'revenuecat' and subject = ${member}`;
    assert.equal(left!.n, 0);
    const [row] = await db`select count(*)::int as n from public.webhook_events
                            where provider = 'revenuecat' and subject = ${member}`;
    assert.equal(row!.n, 1);
  });

  it('an out-of-order event still ends in the current state', async () => {
    const member = await addMember();
    replies.set(member, eliteMonth);
    assert.equal((await deliver(purchase(member, randomUUID(), Date.now()))).status, 200);
    // An older cancellation arrives late. It is not applied, and the plan stays what RevenueCat says.
    const late = purchase(member, randomUUID(), Date.now() - 60_000);
    late.event.type = 'CANCELLATION';
    assert.equal((await deliver(late)).status, 200);
    assert.equal((await plan(member)).tier, 'elite');
  });

  it('a transfer updates both members: the receiver gains the plan, the other loses it', async () => {
    const [from, to] = [await addMember(), await addMember()];
    replies.set(from, eliteMonth);
    await sync([from]);
    assert.equal((await plan(from)).tier, 'elite');
    replies.set(from, nothing);
    replies.set(to, eliteMonth);
    const transfer = {
      api_version: '1.0',
      event: {
        id: randomUUID(),
        type: 'TRANSFER',
        event_timestamp_ms: Date.now(),
        transferred_from: [from],
        transferred_to: [to],
      },
    };
    assert.equal((await deliver(transfer)).status, 200);
    assert.deepEqual([(await plan(from)).tier, (await plan(to)).tier], ['free', 'elite']);
  });

  it('anonymous RevenueCat users are skipped: they are not members', async () => {
    const anonymous = `$RCAnonymousID:${randomUUID().replaceAll('-', '')}`;
    assert.equal((await deliver(purchase(anonymous))).status, 200);
  });
});

describe('sync-plan, called by the app after a purchase or restore', () => {
  const tokens = new Map<string, string>();
  const handler = createSyncPlanHandler({
    memberFor: async (authorization) => tokens.get(authorization) ?? null,
    fetchState,
    save,
  });
  const call = (authorization?: string, method = 'POST') =>
    handler(
      new Request('http://localhost/sync-plan', {
        method,
        headers: authorization ? { Authorization: authorization } : {},
      }),
    );

  it("saves the caller's own current plan and says what it is", async () => {
    const member = await addMember();
    tokens.set('Bearer member-token', member);
    replies.set(member, eliteMonth);
    const res = await call('Bearer member-token');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { tier: 'elite' });
    assert.equal((await plan(member)).tier, 'elite');
    const [audit] = await db`select metadata from public.audit_log
                              where subject_id = ${member} and action = 'plan.changed'`;
    assert.equal(audit!.metadata.source, 'app');
  });

  it('refuses a missing or unknown token, and anything but POST', async () => {
    assert.equal((await call()).status, 401);
    assert.equal((await call('Bearer not-a-member')).status, 401);
    assert.equal((await call('Bearer member-token', 'GET')).status, 405);
  });

  it('says RevenueCat is unavailable so the app keeps waiting, and changes nothing', async () => {
    const member = await addMember();
    tokens.set('Bearer waiting', member);
    replies.delete(member);
    const res = await call('Bearer waiting');
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { code: 'STORE_UNAVAILABLE' });
    assert.equal((await plan(member)).tier, 'free');
  });
});
