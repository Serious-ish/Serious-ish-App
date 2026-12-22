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

// The six version-1 products, by the ID shared by both stores and RevenueCat. A Google product
// arrives as "<product>:<base plan>". Kept in step with PRODUCTS in
// supabase/functions/_shared/store-plan.ts.
const PRODUCTS: Readonly<Record<string, { tier: Exclude<Tier, 'free'>; term: Term }>> = {
  spark_week: { tier: 'spark', term: 'week' },
  spark_month: { tier: 'spark', term: 'month' },
  spark_quarter: { tier: 'spark', term: 'quarter' },
  elite_week: { tier: 'elite', term: 'week' },
  elite_month: { tier: 'elite', term: 'month' },
  elite_quarter: { tier: 'elite', term: 'quarter' },
};

export type PlanOption = {
  tier: Exclude<Tier, 'free'>;
  term: Term;
  // The store's own price text, in the member's currency and format (PRD F5: the price shown is
  // the store's).
  price: string;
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

let configuredFor: string | null = null;

// Logs in to RevenueCat as the member, so every purchase is tied to their member ID and the
// server can look it up. Call when a member signs in; safe to call again.
export async function startPurchases(memberId: string): Promise<boolean> {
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

// On sign-out, so the next person on this phone cannot use or see the last member's purchases.
export async function stopPurchases(): Promise<void> {
  if (configuredFor === null) return;
  configuredFor = null;
  if (!(await Purchases.isAnonymous().catch(() => true))) {
    await Purchases.logOut().catch(() => undefined);
  }
}

// What is on sale now, from the store, for the plans screen (FT-059).
export async function loadPlanOptions(): Promise<PlanOption[]> {
  if (configuredFor === null) return [];
  const offerings = await Purchases.getOfferings();
  return (offerings.current?.availablePackages ?? []).flatMap((pkg) => {
    const product = PRODUCTS[pkg.product.identifier.split(':')[0] ?? ''];
    return product ? [{ ...product, price: pkg.product.priceString, pkg }] : [];
  });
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
  if (configuredFor === null) return { kind: 'unavailable' };
  try {
    await Purchases.purchasePackage(option.pkg);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return { kind: 'cancelled' };
    if (code === PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR) return { kind: 'waiting' };
    return { kind: 'failed', error };
  }
  return settle(option.tier);
}

// Restores the store account's purchases to this member, then asks the server for the result.
// The restore screen and its messages are FT-060.
export async function restorePlans(): Promise<PurchaseOutcome> {
  if (configuredFor === null) return { kind: 'unavailable' };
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
