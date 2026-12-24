// A member's plan as RevenueCat reports it now (FT-056; TRD 4.8 subscriptions and entitlements,
// 5 revenuecat-webhook; Security & Access 5.2).
//
// The server never takes a plan from an event's own fields or from the app. After any verified
// webhook, and when the member's app asks after a purchase or restore, it fetches the member's
// current state from RevenueCat (GET /v1/subscribers/{app_user_id}, with the secret key) and saves
// that (public.apply_store_state). RevenueCat recommends this, and it means a duplicate, late or
// out-of-order event, a refund or a transfer all end in RevenueCat's current answer.
//
// Access comes from RevenueCat's entitlements (spark, elite), which follow the store: a refund in
// a paid period ends access only when the store ends the entitlement. The subscriptions are the
// purchase history shown on the plans screen.
//
// Runtime-neutral (fetch, no Deno globals), so the API tests run it under Node.

import { timingSafeEqual, type RpcClient } from './webhook.ts';

export type Tier = 'spark' | 'elite';
export type Term = 'week' | 'month' | 'quarter';
export type Store = 'apple' | 'google';
export type SubscriptionStatus =
  'active' | 'grace' | 'canceled_but_active' | 'expired' | 'refunded';

// The six version-1 products (PRD F2), with the same IDs in App Store Connect, Google Play and
// RevenueCat. A Google product set up after February 2023 arrives as "<product>:<base plan>".
export const PRODUCTS: Readonly<Record<string, { tier: Tier; term: Term }>> = {
  spark_week: { tier: 'spark', term: 'week' },
  spark_month: { tier: 'spark', term: 'month' },
  spark_quarter: { tier: 'spark', term: 'quarter' },
  elite_week: { tier: 'elite', term: 'week' },
  elite_month: { tier: 'elite', term: 'month' },
  elite_quarter: { tier: 'elite', term: 'quarter' },
};

const STORES: Readonly<Record<string, Store>> = { app_store: 'apple', play_store: 'google' };

// The app logs in to RevenueCat with the member's ID, so only a UUID can be a member.
export const MEMBER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StoreSubscription = {
  product_id: string;
  tier: Tier;
  term: Term;
  store: Store;
  status: SubscriptionStatus;
  period_start: string;
  current_period_end: string;
  will_renew: boolean;
};

export type StoreState = {
  // RevenueCat's own time for this answer. An answer older than the last one saved is ignored,
  // so two checks finishing out of order cannot put an older plan back.
  checked_at: string;
  // The best entitlement in force now, or null for Free.
  entitlement: {
    tier: Tier;
    status: 'active' | 'grace';
    valid_until: string | null;
    product_id: string | null;
  } | null;
  subscriptions: StoreSubscription[];
};

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null;
const time = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};
const iso = (ms: number) => new Date(ms).toISOString();

// The product a store ID names, or null for anything outside the six.
export function productFor(storeProductId: string): { id: string; tier: Tier; term: Term } | null {
  const id = storeProductId.split(':')[0] ?? '';
  const product = PRODUCTS[id];
  return product ? { id, ...product } : null;
}

// RevenueCat's subscriber reply as a StoreState, or null if it is not one. Products and stores
// outside version 1 (promotional grants, the web, other stores) are left out.
export function storeStateFrom(body: unknown, nowMs: number): StoreState | null {
  const root = record(body);
  const subscriber = record(root?.subscriber);
  const checkedMs = typeof root?.request_date_ms === 'number' ? root.request_date_ms : null;
  if (!subscriber || checkedMs === null || !Number.isFinite(checkedMs)) return null;

  const subscriptions: StoreSubscription[] = [];
  for (const [storeProductId, value] of Object.entries(record(subscriber.subscriptions) ?? {})) {
    const sub = record(value);
    const product = productFor(storeProductId);
    const store = STORES[String(sub?.store)];
    const start = time(sub?.purchase_date);
    const end = time(sub?.expires_date);
    if (!sub || !product || !store || start === null || end === null || end <= start) continue;
    const grace = time(sub.grace_period_expires_date);
    const status: SubscriptionStatus =
      time(sub.refunded_at) !== null
        ? 'refunded'
        : end > nowMs
          ? time(sub.unsubscribe_detected_at) !== null
            ? 'canceled_but_active'
            : 'active'
          : grace !== null && grace > nowMs
            ? 'grace'
            : 'expired';
    subscriptions.push({
      product_id: product.id,
      tier: product.tier,
      term: product.term,
      store,
      status,
      period_start: iso(start),
      current_period_end: iso(end),
      will_renew: status === 'active' || status === 'grace',
    });
  }

  // Elite outranks Spark; within a tier, the one that lasts longest.
  let entitlement: StoreState['entitlement'] = null;
  for (const tier of ['spark', 'elite'] as const) {
    const ent = record(record(subscriber.entitlements)?.[tier]);
    if (!ent) continue;
    const expires = time(ent.expires_date);
    const grace = time(ent.grace_period_expires_date);
    // No expiry date means a lifetime grant, which version 1 does not sell.
    if (expires === null) continue;
    const status = expires > nowMs ? 'active' : grace !== null && grace > nowMs ? 'grace' : null;
    if (!status) continue;
    const product =
      typeof ent.product_identifier === 'string' ? productFor(ent.product_identifier) : null;
    entitlement = {
      tier,
      status,
      valid_until: iso(status === 'grace' ? grace! : expires),
      product_id: product?.id ?? null,
    };
  }

  return { checked_at: iso(checkedMs), entitlement, subscriptions };
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class StoreUnavailableError extends Error {}

export const LOOKUP_TIMEOUT_MS = 10_000;

// Fetches one member's current state from RevenueCat. Throws StoreUnavailableError if RevenueCat
// cannot be reached or does not answer with a subscriber, so the caller can try again.
export async function fetchStoreState(
  memberId: string,
  secretKey: string,
  deps: { fetch?: FetchLike; now?: () => number } = {},
): Promise<StoreState> {
  const doFetch = deps.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(
      `https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(memberId)}`,
      {
        headers: { Authorization: `Bearer ${secretKey}`, Accept: 'application/json' },
        // RevenueCat gives up on a webhook after 60 seconds, and a transfer looks up several
        // members in a row, so one slow answer must not use it all.
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      },
    );
  } catch {
    throw new StoreUnavailableError('unreachable');
  }
  if (!res.ok) throw new StoreUnavailableError(`status_${res.status}`);
  const state = storeStateFrom(await res.json().catch(() => null), (deps.now ?? Date.now)());
  if (!state) throw new StoreUnavailableError('bad_reply');
  return state;
}

// Saves a state with the server key. Returns the plan now in force, or null if the member does
// not exist (an app user RevenueCat knows that is not, or no longer, a member).
// eventId is RevenueCat's ID for the webhook event that led to this check, so every plan change can
// be traced to it (FT-058); null when the member's app asked (sync-plan). source says who asked:
// left out, it is 'webhook' with an event and 'app' without; a state check passes 'reconcile'.
export type PlanSource = 'app' | 'webhook' | 'reconcile';
export type PlanWriter = (
  memberId: string,
  state: StoreState,
  eventId?: string | null,
  source?: PlanSource,
) => Promise<Tier | 'free' | null>;
export function databasePlanWriter(client: RpcClient): PlanWriter {
  return async (memberId, state, eventId = null, source) => {
    const { data, error } = await client.rpc('apply_store_state', {
      p_member: memberId,
      p_state: state,
      p_event: eventId,
      ...(source && { p_source: source }),
    });
    if (error) throw new Error('apply_store_state failed');
    return data as Tier | 'free' | null;
  };
}

// Fetch and save, for each member named. Anonymous RevenueCat users are skipped: they are not
// members and have no plan here.
//
// If a lookup fails, every member not yet saved gets a state check (FT-058) before the error goes
// back to the webhook, which answers 500 so RevenueCat delivers it again. RevenueCat stops after
// about 80 minutes; the state check means a renewal is not lost if it is still failing then.
export function storeSync(deps: {
  fetchState: (memberId: string) => Promise<StoreState>;
  save: PlanWriter;
  requestCheck?: (memberIds: string[], eventId: string | null) => Promise<void>;
}) {
  return async (memberIds: string[], eventId: string | null = null): Promise<void> => {
    const members = [...new Set(memberIds)].filter((m) => MEMBER_ID.test(m));
    for (const [i, id] of members.entries()) {
      try {
        await deps.save(id.toLowerCase(), await deps.fetchState(id), eventId);
      } catch (error) {
        await deps
          .requestCheck?.(
            members.slice(i).map((m) => m.toLowerCase()),
            eventId,
          )
          .catch(() => {});
        throw error;
      }
    }
  };
}

// Queues a state check for members whose plan could not be fetched, naming the event if there was one.
export function databaseCheckRequester(client: RpcClient) {
  return async (memberIds: string[], eventId: string | null = null): Promise<void> => {
    const { error } = await client.rpc('request_store_check', {
      p_members: memberIds,
      p_event: eventId,
    });
    if (error) throw new Error('request_store_check failed');
  };
}

// sync-plan: the member's app asks after a purchase or restore, so the plan unlocks without
// waiting for the webhook. It can only ever check the caller's own state, and what it saves is
// still RevenueCat's answer, never anything the app says. POST with the member's access token.
// 200 { tier } with the plan now in force; 401 without a valid member; 503 if RevenueCat cannot
// be reached (the app shows the waiting state and tries again).
export function createSyncPlanHandler(deps: {
  // The signed-in member the token belongs to, or null.
  memberFor: (authorization: string) => Promise<string | null>;
  fetchState: (memberId: string) => Promise<StoreState>;
  save: (memberId: string, state: StoreState) => Promise<Tier | 'free' | null>;
}) {
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    const authorization = req.headers.get('Authorization') ?? '';
    if (!authorization.startsWith('Bearer ')) return reply(401, { code: 'NOT_ALLOWED' });
    const member = await deps.memberFor(authorization).catch(() => null);
    if (!member || !MEMBER_ID.test(member)) return reply(401, { code: 'NOT_ALLOWED' });
    let state: StoreState;
    try {
      state = await deps.fetchState(member);
    } catch (error) {
      if (error instanceof StoreUnavailableError) return reply(503, { code: 'STORE_UNAVAILABLE' });
      return reply(500, { code: 'SERVER_ERROR' });
    }
    try {
      const tier = await deps.save(member, state);
      if (tier === null) return reply(401, { code: 'NOT_ALLOWED' });
      return reply(200, { tier });
    } catch {
      return reply(500, { code: 'SERVER_ERROR' });
    }
  };
}

// The state checks (FT-058; 20270106000100_plan_reconciliation.sql) --------------------------------
// reconcile-plans works through them: for each, RevenueCat's current answer is fetched and saved, as
// after a webhook. The database decides which are due and how long a failed one waits.

export type StoreCheck = {
  subject: string;
  eventId: string | null;
  reason: string;
  attempts: number;
};

export type CheckQueue = {
  claim: (limit: number) => Promise<StoreCheck[]>;
  fail: (subject: string, error: string) => Promise<void>;
  // For a subject that is not a member: nothing to save, so the check is closed.
  drop: (subject: string) => Promise<void>;
};

export function databaseCheckQueue(client: RpcClient): CheckQueue {
  const call = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await client.rpc(name, args);
    if (error) throw new Error(`${name} failed`);
    return data;
  };
  return {
    claim: async (limit) => {
      const rows = (await call('claim_store_checks', { p_limit: limit })) as
        { subject: string; event_id: string | null; reason: string; attempts: number }[] | null;
      return (rows ?? []).map((r) => ({
        subject: r.subject,
        eventId: r.event_id,
        reason: r.reason,
        attempts: r.attempts,
      }));
    },
    fail: async (subject, code) =>
      void (await call('fail_store_check', { p_subject: subject, p_error: code })),
    drop: async (subject) => void (await call('drop_store_check', { p_subject: subject })),
  };
}

export type CheckLog = {
  outcome: 'saved' | 'dropped' | 'failed' | 'bad_secret' | 'error';
  ref?: string;
  code?: string;
};

// One pass over the due checks. A failure on one member never stops the others.
export async function runStoreChecks(deps: {
  queue: CheckQueue;
  fetchState: (memberId: string) => Promise<StoreState>;
  save: PlanWriter;
  batch?: number;
  log?: (entry: CheckLog) => void;
}): Promise<{ checked: number; saved: number; failed: number }> {
  const log = deps.log ?? (() => {});
  const checks = await deps.queue.claim(deps.batch ?? 20);
  let saved = 0;
  let failed = 0;
  for (const check of checks) {
    const ref = check.subject.slice(0, 8);
    if (!MEMBER_ID.test(check.subject)) {
      // Not a member ID, so there is nothing to save. If dropping it fails, it is tried next time.
      try {
        await deps.queue.drop(check.subject);
        log({ outcome: 'dropped', ref });
      } catch {
        failed++;
        log({ outcome: 'failed', ref, code: 'drop_failed' });
      }
      continue;
    }
    const member = check.subject.toLowerCase();
    let code: string;
    try {
      const tier = await deps.save(
        member,
        await deps.fetchState(member),
        check.eventId,
        'reconcile',
      );
      if (tier === null) {
        await deps.queue.drop(check.subject);
        log({ outcome: 'dropped', ref });
      } else {
        saved++;
        log({ outcome: 'saved', ref });
      }
      continue;
    } catch (error) {
      code =
        error instanceof StoreUnavailableError
          ? `store_${error.message}`.replace(/[^a-z0-9_]/g, '_').slice(0, 40)
          : 'save_failed';
    }
    failed++;
    await deps.queue.fail(check.subject, code).catch(() => {});
    log({ outcome: 'failed', ref, code });
  }
  return { checked: checks.length, saved, failed };
}

// reconcile-plans: POST from the database's once-a-minute job (private.dispatch_store_checks) with
// "Authorization: Bearer <STORE_CHECKS_SECRET>". 200 { ok, checked, saved, failed } after a pass;
// 401 if the secret is wrong; 500 if the queue can't be reached (the job tries again next minute).
export function createReconcilePlansHandler(
  secret: string,
  deps: Omit<Parameters<typeof runStoreChecks>[0], 'log'> & { log?: (entry: CheckLog) => void },
) {
  const log =
    deps.log ?? ((entry: CheckLog) => console.log(JSON.stringify({ reconcile_plans: entry })));
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    if (!timingSafeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
      log({ outcome: 'bad_secret' });
      return reply(401, { code: 'NOT_ALLOWED' });
    }
    try {
      const result = await runStoreChecks({ ...deps, log });
      return reply(200, { ok: true, ...result });
    } catch {
      log({ outcome: 'error' });
      return reply(500, { code: 'SERVER_ERROR' });
    }
  };
}
