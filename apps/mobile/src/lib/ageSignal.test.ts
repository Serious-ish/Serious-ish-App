import * as AgeRange from 'expo-age-range';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { checkAgeSignal, readAgeSignal } from './ageSignal';
import { rpc } from './api';
import { queryClient } from './queryClient';

// FT-018: the app-store age signal. The server decides what a signal means
// (supabase/tests/safety/91_store_age_signal.test.sql); these check what the app reads and sends.

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('./api', () => ({ ...jest.requireActual('./api'), rpc: jest.fn() }));
jest.mock('expo-age-range', () => ({
  requestAgeRangeAsync: jest.fn(),
  requestAgeSignalsAccessAsync: jest.fn(),
}));
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after-first-unlock-this-device-only',
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => void store.set(key, value)),
    __store: store,
  };
});

const store = (SecureStore as unknown as { __store: Map<string, string> }).__store;
const range = jest.mocked(AgeRange.requestAgeRangeAsync);
const access = jest.mocked(AgeRange.requestAgeSignalsAccessAsync);

function onPhone(os: 'ios' | 'android' | 'web', version: string | number = 26) {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  Object.defineProperty(Platform, 'Version', { value: version, configurable: true });
}

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  onPhone('ios', '26.2');
});

describe('readAgeSignal', () => {
  it('asks iOS with one age gate, at 18, and maps how the age was declared', async () => {
    range.mockResolvedValue({ lowerBound: null, upperBound: 17, ageRangeDeclaration: 'confirmed' });
    await expect(readAgeSignal()).resolves.toEqual({
      platform: 'ios',
      lowerBound: null,
      upperBound: 17,
      source: 'confirmed',
    });
    expect(range).toHaveBeenCalledWith({ threshold1: 18 });
  });

  it('skips iOS before 26, where the library would answer "18 or over" for every phone', async () => {
    onPhone('ios', '18.5');
    await expect(readAgeSignal()).resolves.toBeNull();
    expect(range).not.toHaveBeenCalled();
  });

  it('treats a declined prompt, or no Apple account, as no signal', async () => {
    range.mockRejectedValue(
      Object.assign(new Error('declined'), { code: 'ERR_AGE_RANGE_USER_DECLINED' }),
    );
    await expect(readAgeSignal()).resolves.toBeNull();
  });

  it('asks Google for consent first and reads the range only when shared', async () => {
    onPhone('android', 35);
    access.mockResolvedValue('SHARED');
    range.mockResolvedValue({ lowerBound: 16, upperBound: 17, ageRangeSource: 'TIER_A' });
    await expect(readAgeSignal()).resolves.toEqual({
      platform: 'android',
      lowerBound: 16,
      upperBound: 17,
      source: 'tier_a',
    });
  });

  it.each(['NOT_SHARED', 'VERIFICATION_REQUIRED', null] as const)(
    'reads nothing on Android when Google says %s',
    async (answer) => {
      onPhone('android', 35);
      access.mockResolvedValue(answer);
      await expect(readAgeSignal()).resolves.toBeNull();
      expect(range).not.toHaveBeenCalled();
    },
  );

  it('says nothing for a range with no bounds, and drops a bound that cannot be an age', async () => {
    range.mockResolvedValueOnce({ lowerBound: null, upperBound: null });
    await expect(readAgeSignal()).resolves.toBeNull();
    range.mockResolvedValueOnce({ lowerBound: 18, upperBound: 999, ageRangeDeclaration: null });
    await expect(readAgeSignal()).resolves.toEqual({
      platform: 'ios',
      lowerBound: 18,
      upperBound: null,
      source: null,
    });
  });

  it('skips the web without an error', async () => {
    onPhone('web');
    await expect(readAgeSignal()).resolves.toBeNull();
  });
});

describe('checkAgeSignal', () => {
  it('reports the signal and opens the block screen when the server says under 18', async () => {
    range.mockResolvedValue({
      lowerBound: 13,
      upperBound: 17,
      ageRangeDeclaration: 'selfDeclared',
    });
    jest.mocked(rpc).mockResolvedValue('under_18');
    const refresh = jest.spyOn(queryClient, 'invalidateQueries');

    await expect(checkAgeSignal('m1')).resolves.toBe('under_18');
    expect(rpc).toHaveBeenCalledWith(
      'report_store_age_signal',
      { p_platform: 'ios', p_lower_bound: 13, p_upper_bound: 17, p_source: 'self_declared' },
      expect.objectContaining({ kind: 'write' }),
    );
    expect(refresh).toHaveBeenCalledWith({ queryKey: ['gate'] });
  });

  it('asks once per member, and sends nothing when the phone has no signal', async () => {
    onPhone('ios', '17.0');
    await expect(checkAgeSignal('m2')).resolves.toBe('none');
    await expect(checkAgeSignal('m2')).resolves.toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('tries again next time when the report did not reach the server', async () => {
    range.mockResolvedValue({ lowerBound: 18, upperBound: null, ageRangeDeclaration: 'confirmed' });
    jest.mocked(rpc).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('adult');

    await expect(checkAgeSignal('m3')).resolves.toBeNull();
    await expect(checkAgeSignal('m3')).resolves.toBe('adult');
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('shares one request when asked twice at once', async () => {
    range.mockResolvedValue({ lowerBound: 18, upperBound: null });
    jest.mocked(rpc).mockResolvedValue('adult');
    await Promise.all([checkAgeSignal('m4'), checkAgeSignal('m4')]);
    expect(range).toHaveBeenCalledTimes(1);
  });
});
