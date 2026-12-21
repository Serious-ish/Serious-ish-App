import * as AgeRange from 'expo-age-range';
import * as SecureStore from 'expo-secure-store';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { z } from 'zod';

import { rpc } from './api';
import { gateKeys, type Place } from './gate';
import { queryClient } from './queryClient';

// The app-store age signal (FT-018; PRD A6; TRD-08: an extra layer only). Where the phone provides
// one (Apple's Declared Age Range on iOS 26 and later, Google Play Age Signals on Android), the app
// reads it once, at the date-of-birth step, and reports it to the server, which decides: under 18
// blocks sign-up (A09); 18 or over passes nothing; a missing or withheld signal changes nothing.
//
// Nothing here throws: a phone without the signal, a declined prompt or a failed request simply
// leaves the other age checks to decide. No signal value is ever sent to analytics.

export type AgeSignalSource =
  'self_declared' | 'guardian_declared' | 'confirmed' | 'tier_a' | 'tier_b' | 'tier_c' | 'tier_d';

export type AgeSignal = {
  platform: 'ios' | 'android';
  lowerBound: number | null;
  upperBound: number | null;
  source: AgeSignalSource | null;
};

export type AgeSignalOutcome = 'under_18' | 'adult' | 'none';

// One age gate, at 18: the phone says only whether the person is under 18 or 18 and over, the
// least it can say about a possible minor.
const GATES = { threshold1: 18 };

const APPLE: Record<string, AgeSignalSource> = {
  selfDeclared: 'self_declared',
  guardianDeclared: 'guardian_declared',
  confirmed: 'confirmed',
};
const GOOGLE: Record<string, AgeSignalSource> = {
  TIER_A: 'tier_a',
  TIER_B: 'tier_b',
  TIER_C: 'tier_c',
  TIER_D: 'tier_d',
};

const bound = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 150 ? value : null;

// Before iOS 26 there is no signal, and the library answers "18 or over" instead of "unknown", so
// the call is skipped rather than trusted.
function iosMajor(): number {
  return Number.parseInt(String(Platform.Version), 10) || 0;
}

// What the phone says, or null when it says nothing (unsupported, declined, not signed in to the
// store, or an error). The first call shows the platform's own consent prompt.
export async function readAgeSignal(): Promise<AgeSignal | null> {
  try {
    if (Platform.OS === 'ios') {
      if (iosMajor() < 26) return null;
      const range = await AgeRange.requestAgeRangeAsync(GATES);
      return signal('ios', range, APPLE[range.ageRangeDeclaration ?? ''] ?? null);
    }
    if (Platform.OS === 'android') {
      // Google's consent screen first; anything but shared leaves every field empty.
      if ((await AgeRange.requestAgeSignalsAccessAsync()) !== 'SHARED') return null;
      const range = await AgeRange.requestAgeRangeAsync(GATES);
      return signal('android', range, GOOGLE[range.ageRangeSource ?? ''] ?? null);
    }
    return null;
  } catch {
    return null;
  }
}

function signal(
  platform: AgeSignal['platform'],
  range: AgeRange.AgeRangeResponse,
  source: AgeSignalSource | null,
): AgeSignal | null {
  const lowerBound = bound(range.lowerBound);
  const upperBound = bound(range.upperBound);
  if (lowerBound === null && upperBound === null) return null;
  return { platform, lowerBound, upperBound, source };
}

// Asked once per member on this phone. Kept in the secure store only after the answer reached the
// server (or there was nothing to send), so a failed report is tried again on the next launch.
const doneKey = (memberId: string) => `age-signal-${memberId}`;
const inFlight = new Map<string, Promise<AgeSignalOutcome | null>>();

// Reads the signal and reports it. Returns the server's answer, or null when it couldn't be sent.
// An under-18 answer refreshes the gate, which then opens the block screen (A09).
export function checkAgeSignal(memberId: string): Promise<AgeSignalOutcome | null> {
  const running = inFlight.get(memberId);
  if (running) return running;
  const run = (async () => {
    try {
      if (await SecureStore.getItemAsync(doneKey(memberId))) return null;
      const read = await readAgeSignal();
      const outcome: AgeSignalOutcome = read
        ? await rpc(
            'report_store_age_signal',
            {
              p_platform: read.platform,
              p_lower_bound: read.lowerBound,
              p_upper_bound: read.upperBound,
              p_source: read.source,
            },
            { schema: z.enum(['under_18', 'adult', 'none']), kind: 'write' },
          )
        : 'none';
      await SecureStore.setItemAsync(doneKey(memberId), outcome, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
      if (outcome === 'under_18') {
        await queryClient.invalidateQueries({ queryKey: gateKeys.member });
      }
      return outcome;
    } catch {
      return null;
    } finally {
      inFlight.delete(memberId);
    }
  })();
  inFlight.set(memberId, run);
  return run;
}

// Places a member reaches only after an adult date of birth was saved (the profile row exists),
// while still signing up.
const AFTER_DATE_OF_BIRTH = new Set<Place['to']>([
  'profile-step',
  'age-check',
  'review',
  'go-live',
]);

// On launch: if the report at the date-of-birth step never reached the server (the app closed, or
// there was no connection), it is tried again. Once done, nothing more is asked.
export function useAgeSignalRetry(place: Place, memberId: string | null) {
  const due = memberId !== null && AFTER_DATE_OF_BIRTH.has(place.to);
  useEffect(() => {
    if (due && memberId) void checkAgeSignal(memberId);
  }, [due, memberId]);
}
