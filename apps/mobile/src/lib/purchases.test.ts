import { Platform } from 'react-native';
import Purchases from 'react-native-purchases';

import { ApiError, edge } from './api';
import { buyPlan, loadPlanOptions, restorePlans, startPurchases, stopPurchases } from './purchases';
import { queryClient } from './queryClient';

// FT-056: the server decides the plan (supabase/tests/api/store-plans.test.ts). These check the
// app only reports what the server confirms, and how each store outcome reads.

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/config/env', () => ({
  env: { revenueCatIosKey: 'appl_public_test', revenueCatAndroidKey: 'goog_public_test' },
}));
jest.mock('./api', () => ({ ...jest.requireActual('./api'), edge: jest.fn() }));

const member = '00000000-0000-4000-8000-000000000001';
const pkg = (identifier: string, priceString: string) =>
  ({ identifier: `$rc_${identifier}`, product: { identifier, priceString } }) as never;
const elite = {
  tier: 'elite',
  term: 'month',
  price: '$15.99',
  pkg: pkg('elite_month', '$15.99'),
} as const;
const serverSays = (tier: string) =>
  jest
    .mocked(edge)
    .mockImplementation(async (_name, _body, options) => options.schema.parse({ tier }));

beforeEach(async () => {
  jest.clearAllMocks();
  await stopPurchases();
  await startPurchases(member);
});

describe('signing in to RevenueCat', () => {
  it("uses only the public key and the member's own ID", () => {
    expect(Purchases.configure).toHaveBeenCalledWith({
      apiKey: 'appl_public_test',
      appUserID: member,
    });
  });

  it('switches to the next member, and signs out with the member', async () => {
    const next = '00000000-0000-4000-8000-000000000002';
    await startPurchases(next);
    expect(Purchases.logIn).toHaveBeenCalledWith(next);
    await stopPurchases();
    expect(Purchases.logOut).toHaveBeenCalled();
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'unavailable' });
  });
});

describe('the plans on sale', () => {
  it('lists the six products with the store price, and leaves out anything else', async () => {
    jest.mocked(Purchases.getOfferings).mockResolvedValue({
      current: {
        availablePackages: [
          pkg('spark_week', '$14.99'),
          pkg('elite_quarter:three-months', '$32.97'),
          pkg('boost_pack', '$2.99'),
        ],
      },
    } as never);
    const options = await loadPlanOptions();
    expect(options.map(({ tier, term, price }) => ({ tier, term, price }))).toEqual([
      { tier: 'spark', term: 'week', price: '$14.99' },
      { tier: 'elite', term: 'quarter', price: '$32.97' },
    ]);
  });
});

describe('buying a plan', () => {
  it('unlocks only once the server confirms it', async () => {
    jest.mocked(Purchases.purchasePackage).mockResolvedValue({} as never);
    serverSays('elite');
    const refresh = jest.spyOn(queryClient, 'invalidateQueries');
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'confirmed', tier: 'elite' });
    expect(edge).toHaveBeenCalledWith('sync-plan', {}, expect.anything());
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['my-usage'] });
  });

  it('paid but not yet confirmed by the server is waiting, not unlocked', async () => {
    jest.mocked(Purchases.purchasePackage).mockResolvedValue({} as never);
    serverSays('free');
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'waiting' });
  });

  it('RevenueCat out of reach from the server is waiting too', async () => {
    jest.mocked(Purchases.purchasePackage).mockResolvedValue({} as never);
    jest.mocked(edge).mockRejectedValue(new ApiError('STORE_UNAVAILABLE', 503));
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'waiting' });
  });

  it('a pending store payment is waiting, and the server is not asked yet', async () => {
    jest.mocked(Purchases.purchasePackage).mockRejectedValue({ code: '20' });
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'waiting' });
    expect(edge).not.toHaveBeenCalled();
  });

  it('backing out of the store sheet changes nothing', async () => {
    jest.mocked(Purchases.purchasePackage).mockRejectedValue({ code: '1', userCancelled: true });
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'cancelled' });
    expect(edge).not.toHaveBeenCalled();
  });

  it('a store problem part-way is checked with the server, never reported as not charged', async () => {
    jest.mocked(Purchases.purchasePackage).mockRejectedValue({ code: '2' });
    serverSays('elite');
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'confirmed', tier: 'elite' });
    serverSays('free');
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'waiting' });
    jest.mocked(edge).mockRejectedValue(new ApiError('OFFLINE', null));
    await expect(buyPlan(elite)).resolves.toEqual({ kind: 'waiting' });
  });

  it('any other store error is a failure the screen can show', async () => {
    jest.mocked(Purchases.purchasePackage).mockRejectedValue({ code: '5' });
    await expect(buyPlan(elite)).resolves.toMatchObject({ kind: 'failed' });
    expect(edge).not.toHaveBeenCalled();
  });
});

describe('changing plan on Google Play', () => {
  const asAndroid = () => jest.replaceProperty(Platform, 'OS', 'android');
  const current = (productIdentifier: string, store = 'PLAY_STORE') =>
    jest.mocked(Purchases.getCustomerInfo).mockResolvedValue({
      entitlements: { active: { spark: { productIdentifier, store } } },
    } as never);

  beforeEach(() => {
    jest.mocked(Purchases.purchasePackage).mockResolvedValue({} as never);
    serverSays('elite');
  });
  afterEach(() => jest.restoreAllMocks());

  it('names the subscription it replaces, so the member is not charged for two', async () => {
    asAndroid();
    current('spark_month:monthly');
    await buyPlan(elite);
    expect(Purchases.purchasePackage).toHaveBeenCalledWith(elite.pkg, null, {
      oldProductIdentifier: 'spark_month',
    });
  });

  it('a first purchase, or the App Store, names nothing', async () => {
    jest
      .mocked(Purchases.getCustomerInfo)
      .mockResolvedValue({ entitlements: { active: {} } } as never);
    const android = asAndroid();
    await buyPlan(elite);
    expect(Purchases.purchasePackage).toHaveBeenLastCalledWith(elite.pkg, null, null);
    android.restore();
    jest.mocked(Purchases.getCustomerInfo).mockClear();
    current('spark_month');
    await buyPlan(elite);
    expect(Purchases.getCustomerInfo).not.toHaveBeenCalled();
    expect(Purchases.purchasePackage).toHaveBeenLastCalledWith(elite.pkg, null, null);
  });
});

describe('a RevenueCat log-in that failed', () => {
  it('is tried again before the next purchase call', async () => {
    const next = '00000000-0000-4000-8000-000000000003';
    jest.mocked(Purchases.logIn).mockRejectedValueOnce(new Error('offline'));
    await expect(startPurchases(next)).rejects.toThrow('offline');
    jest.mocked(Purchases.getOfferings).mockResolvedValue({ current: null } as never);
    await loadPlanOptions();
    expect(Purchases.logIn).toHaveBeenLastCalledWith(next);
    expect(Purchases.logIn).toHaveBeenCalledTimes(2);
  });
});

describe('restoring', () => {
  it('restores at the store, then shows what the server confirms', async () => {
    serverSays('spark');
    await expect(restorePlans()).resolves.toEqual({ kind: 'confirmed', tier: 'spark' });
    expect(Purchases.restorePurchases).toHaveBeenCalled();
  });
});
