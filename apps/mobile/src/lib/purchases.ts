import { Platform } from 'react-native';
import Purchases, { PURCHASES_ERROR_CODE, type PurchasesPackage } from 'react-native-purchases';
import { z } from 'zod';

import { env } from '@/config/env';

import { ApiError, edge } from './api';
import { queryClient } from './queryClient';
import { usageKeys } from './usage';

// Spark and Elite through the App Store and Google Play (FT-056; PRD F1, F2, F5; TRD 5).
//
// The store takes the payment and RevenueCat reports it, but the app never decides the plan.
// After a purchase or restore it asks the server (sync-plan), which fetches the member's current
// state from RevenueCat with its own secret key and saves it. The plan unlocks only when the
// server says so; until then the purchase is "waiting", and RevenueCat's webhook finishes the job
// if the app closes. Only RevenueCat's public SDK keys are in the app.

export type Tier = 'free' | 'spark' | 'elite';
export type Term = 'week' | 'month' | 'quarter';

type Product = {
  tier: Exclude<Tier, 'free'>;
  term: Term;
  // The founder's prices in Canadian dollars, approved 2 November 2026 (PRD "Plan prices"): the
  // weekly price members see, and the total the store's own price must be close to. The total is
  // only compared with, never shown.
  weekly: number;
  total: number;
};

// The six version-1 products, by the ID shared by both stores and RevenueCat. A Google product
// arrives as "<product>:<base plan>". IDs, plans and terms are kept in step with PRODUCTS in
// supabase/functions/_shared/store-plan.ts.
const PRODUCTS: Readonly<Record<string, Product>> = {
  spark_week: { tier: 'spark', term: 'week', weekly: 14.99, total: 14.99 },
  spark_month: { tier: 'spark', term: 'month', weekly: 8.99, total: 38.93 },
  spark_quarter: { tier: 'spark', term: 'quarter', weekly: 6.99, total: 90.87 },
  elite_week: { tier: 'elite', term: 'week', weekly: 35.99, total: 35.99 },
  elite_month: { tier: 'elite', term: 'month', weekly: 15.99, total: 69.24 },
  elite_quarter: { tier: 'elite', term: 'quarter', weekly: 10.99, total: 142.87 },
};

// The billing period the store must report for each term.
const PERIODS: Readonly<Record<Term, readonly string[]>> = {
  week: ['P1W', 'P7D'],
  month: ['P1M'],
  quarter: ['P3M'],
};

// Weeks in each period, as in the founder's prices (PRD "Plan prices"). RevenueCat's own price per
// week counts a month as 4 weeks, so it isn't used.
const WEEKS: Readonly<Record<Term, number>> = { week: 1, month: 4.33, quarter: 13 };

// Stores only sell at set price points, so a month or three months may differ from the approved
// total by up to a dollar. A week is a price point of its own and must match.
const PRICE_POINT_GAP = 1;

export type PlanOption = {
  tier: Exclude<Tier, 'free'>;
  term: Term;
  // What the store charges each period: its own text, in the member's currency and format.
  price: string;
  // The price per week, as text and as a number (for the "Save" tags).
  weekly: string;
  weeklyAmount: number;
  pkg: PurchasesPackage;
};

export type PurchaseOutcome =
  // The server confirmed the plan: features unlock now.
  | { kind: 'confirmed'; tier: Tier }
  // Paid or pending at the store, not confirmed yet (a parent's approval, a slow bank, or the
  // server not reached). Nothing unlocks; the plan appears when RevenueCat confirms it.
  | { kind: 'waiting' }
  // The member backed out of the store's sheet. Nothing changed.
  | { kind: 'cancelled' }
  // Purchases are not set up in this build (no RevenueCat key).
  | { kind: 'unavailable' }
  | { kind: 'failed'; error: unknown };

const publicKey = () => (Platform.OS === 'ios' ? env.revenueCatIosKey : env.revenueCatAndroidKey);

// Who RevenueCat is logged in as, and who it should be. They differ when a log-in failed (say the
// phone was offline while switching members); every purchase call tries again first.
let configuredFor: string | null = null;
let wanted: string | null = null;

// Logs in to RevenueCat as the member, so every purchase is tied to their member ID and the
// server can look it up. Call when a member signs in; safe to call again.
export async function startPurchases(memberId: string): Promise<boolean> {
  wanted = memberId;
  const apiKey = publicKey();
  if (!apiKey) return false;
  if (configuredFor === memberId) return true;
  if (configuredFor === null && !(await Purchases.isConfigured())) {
    Purchases.configure({ apiKey, appUserID: memberId });
  } else {
    await Purchases.logIn(memberId);
  }
  configuredFor = memberId;
  return true;
}

// Logged in as the signed-in member, retrying a log-in that failed earlier.
async function ready(): Promise<boolean> {
  if (wanted === null) return false;
  if (configuredFor === wanted) return true;
  return startPurchases(wanted).catch(() => false);
}

// On sign-out, so the next person on this phone cannot use or see the last member's purchases.
export async function stopPurchases(): Promise<void> {
  wanted = null;
  if (configuredFor === null) return;
  configuredFor = null;
  if (!(await Purchases.isAnonymous().catch(() => true))) {
    await Purchases.logOut().catch(() => undefined);
  }
}

// What is on sale now, from the store, for the plans screen (FT-059). A plan missing here can't be
// bought: the store doesn't have it, or has it other than as approved. Its row is disabled.
export async function loadPlanOptions(): Promise<PlanOption[]> {
  if (!(await ready())) return [];
  const offerings = await Purchases.getOfferings();
  return (offerings.current?.availablePackages ?? []).flatMap((pkg) => optionFor(pkg) ?? []);
}

function optionFor(pkg: PurchasesPackage): PlanOption | null {
  const store = pkg.product;
  const product = PRODUCTS[baseId(store.identifier)];
  if (!product) return null;
  const { tier, term, weekly, total } = product;
  // A wrong length would show a wrong renewal, and no trial or starter price is approved.
  if (!PERIODS[term].includes(store.subscriptionPeriod ?? '') || store.introPrice) return null;
  const option = { tier, term, price: store.priceString, pkg };

  // The founder's list is in Canadian dollars. A store account from elsewhere (App Review's, say)
  // is charged in its own currency, so its weekly price is worked out from the store's price.
  if (store.currencyCode !== 'CAD') {
    if (term === 'week') return { ...option, weekly: store.priceString, weeklyAmount: store.price };
    const weeklyAmount = store.price / WEEKS[term];
    const money = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: store.currencyCode,
    });
    return { ...option, weekly: money.format(weeklyAmount), weeklyAmount };
  }

  // PRD F3: a price that doesn't match what was approved can't be bought.
  const allowed = term === 'week' ? 0.001 : PRICE_POINT_GAP;
  if (Math.abs(store.price - total) > allowed) return null;
  return { ...option, weekly: `$${weekly.toFixed(2)}`, weeklyAmount: weekly };
}

const synced = z.object({ tier: z.enum(['free', 'spark', 'elite']) });

// Asks the server to check RevenueCat now. A repeat is harmless, so it is retried like a read.
async function confirmWithServer(): Promise<Tier | null> {
  try {
    const { tier } = await edge('sync-plan', {}, { schema: synced, kind: 'read' });
    void queryClient.invalidateQueries({ queryKey: usageKeys.mine });
    void queryClient.invalidateQueries({ queryKey: planKeys.mine });
    return tier;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'STORE_UNAVAILABLE') return null;
    throw error;
  }
}

export const planKeys = { mine: ['my-plan'] } as const;

export async function buyPlan(option: PlanOption): Promise<PurchaseOutcome> {
  if (!(await ready())) return { kind: 'unavailable' };
  try {
    // Google Play treats a new product as a second subscription unless told which one it
    // replaces, so a change of plan or term names the member's current one. On the App Store all
    // six products are one subscription group, so the store replaces it itself.
    const replaces = Platform.OS === 'android' ? await currentGoogleProduct() : null;
    await Purchases.purchasePackage(
      option.pkg,
      null,
      replaces && replaces !== baseId(option.pkg.product.identifier)
        ? { oldProductIdentifier: replaces }
        : null,
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return { kind: 'cancelled' };
    if (code === PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR) return { kind: 'waiting' };
    // The store had a problem part-way: the member may or may not have been charged. Ask the
    // server before saying it failed.
    if (code === PURCHASES_ERROR_CODE.STORE_PROBLEM_ERROR) {
      const outcome = await settle(option.tier);
      return outcome.kind === 'confirmed' ? outcome : { kind: 'waiting' };
    }
    return { kind: 'failed', error };
  }
  return settle(option.tier);
}

const baseId = (storeProductId: string) => storeProductId.split(':')[0] ?? storeProductId;

// The member's current Google Play subscription among the six, as Google names it (without the
// base plan), or null for none.
async function currentGoogleProduct(): Promise<string | null> {
  const info = await Purchases.getCustomerInfo();
  const active = Object.values(info.entitlements.active).find(
    (e) => e.store === 'PLAY_STORE' && baseId(e.productIdentifier) in PRODUCTS,
  );
  return active ? baseId(active.productIdentifier) : null;
}

// Restores the store account's purchases to this member, then asks the server for the result.
// The restore screen and its messages are FT-060.
export async function restorePlans(): Promise<PurchaseOutcome> {
  if (!(await ready())) return { kind: 'unavailable' };
  try {
    await Purchases.restorePurchases();
  } catch (error) {
    return { kind: 'failed', error };
  }
  return settle(null);
}

// The store has taken the payment: unlock only what the server confirms.
async function settle(wanted: Exclude<Tier, 'free'> | null): Promise<PurchaseOutcome> {
  let tier: Tier | null;
  try {
    tier = await confirmWithServer();
  } catch {
    return { kind: 'waiting' };
  }
  if (tier === null) return { kind: 'waiting' };
  // Bought Elite but the server still says Free or Spark: RevenueCat has not caught up.
  if (wanted && tier !== wanted && !(wanted === 'spark' && tier === 'elite')) {
    return { kind: 'waiting' };
  }
  return { kind: 'confirmed', tier };
}
