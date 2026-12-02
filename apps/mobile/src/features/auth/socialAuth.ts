import * as AppleAuthentication from 'expo-apple-authentication';
import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes } from 'expo-crypto';
import { useSyncExternalStore } from 'react';
import { Platform, TurboModuleRegistry } from 'react-native';
import { z } from 'zod';

import { env } from '@/config/env';
import { en, type ErrorId } from '@/i18n/en';
import { rpc } from '@/lib/api';
import { supabase } from '@/lib/supabase';

import type { AuthProblem } from './phoneAuth';

// Google and Apple sign-in (FT-015; Frontend Specification 9.10). The phone's own sheet gives a
// signed token, and Supabase Auth checks it, so there is one account system. They are ways in, not
// ways around (DEC-01): a new account still adds a phone and an email before it can go live, and
// one whose email or phone already belongs to an account is never joined to it without that
// account's phone code (Security & Access 2.3; FT-016).

export type Provider = 'apple' | 'google';

// Apple's sheet exists on iPhone only; Android shows Google alone.
export const appleAvailable = (): Promise<boolean> =>
  Platform.OS === 'ios' ? AppleAuthentication.isAvailableAsync() : Promise.resolve(false);

// Google's sheet is a native module that Expo Go doesn't have, so there the button is hidden. A
// build without a Google client ID hides it too.
export const googleAvailable = (): boolean =>
  env.googleWebClientId !== '' && TurboModuleRegistry.get('RNGoogleSignin') !== null;

type IdToken = { token: string; nonce?: string };
type GoogleModule = typeof import('@react-native-google-signin/google-signin');

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// null: the person closed the sheet.
async function appleToken(): Promise<IdToken | null> {
  // Apple gets the nonce hashed; Supabase gets it as is and checks the two match.
  const nonce = hex(getRandomBytes(16));
  try {
    const credential = await AppleAuthentication.signInAsync({
      // The name only. A hidden-email relay address would pass as a confirmed email, so the member
      // gives and confirms a real one in the email step, as phone sign-ups do (edge case A03).
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME],
      nonce: await digestStringAsync(CryptoDigestAlgorithm.SHA256, nonce),
    });
    if (!credential.identityToken) throw new Error('Apple gave no token');
    return { token: credential.identityToken, nonce };
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_REQUEST_CANCELED') return null;
    throw error;
  }
}

async function googleToken(): Promise<IdToken | null> {
  // Loaded on first use: loading it needs Google's native module, which Expo Go doesn't have.
  const { GoogleSignin, isCancelledResponse }: GoogleModule =
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@react-native-google-signin/google-signin');
  GoogleSignin.configure({
    webClientId: env.googleWebClientId,
    iosClientId: env.googleIosClientId || undefined,
  });
  await GoogleSignin.hasPlayServices();
  const response = await GoogleSignin.signIn();
  if (isCancelledResponse(response)) return null;
  if (!response.data.idToken) throw new Error('Google gave no token');
  return { token: response.data.idToken };
}

const tokenFor = (provider: Provider) => (provider === 'apple' ? appleToken() : googleToken());

const problem = (id: ErrorId): AuthProblem => ({
  id,
  message: en.errors[id] ?? en.errors.G02!,
  show: 'banner',
  retryAfter: null,
});

// Signs in with Google or Apple from Welcome (A02). Returns what to show: nothing when it worked
// or the person closed the sheet (A12), otherwise A13 ("Try your phone instead"), or G01 offline.
// Where a signed-in person goes next is the status gate's choice: a returning member to where they
// left off, a new account to add its phone.
export async function signInWith(provider: Provider): Promise<AuthProblem | null> {
  if (!supabase) return problem('G02');
  let idToken: IdToken | null;
  try {
    idToken = await tokenFor(provider);
  } catch {
    return problem('A13');
  }
  if (!idToken) return null;
  try {
    const { error } = await supabase.auth.signInWithIdToken({ provider, ...idToken });
    if (!error) {
      setPendingLink(null);
      return null;
    }
    if (!error.status) return problem('G01');
  } catch {
    return problem('G01');
  }
  // Refused: usually the email belongs to an account, which is never joined without its phone
  // code, and the reply doesn't say so. Once the person signs in with their phone, they're
  // offered to add this sign-in (LinkOffer).
  setPendingLink(provider);
  return problem('A13');
}

// Adds Google or Apple to the signed-in member's account. Needs a phone code entered in the last
// 10 minutes (public.allow_sign_in_link), so it is offered straight after one. False when it
// didn't happen; the member can try again later from Settings (FT-066).
export async function addSignIn(provider: Provider): Promise<boolean> {
  if (!supabase) return false;
  try {
    await rpc('allow_sign_in_link', {}, { schema: z.unknown(), kind: 'write' });
    const idToken = await tokenFor(provider);
    if (!idToken) return false;
    const { error } = await supabase.auth.linkIdentity({ provider, ...idToken });
    return !error;
  } catch {
    return false;
  }
}

// The sign-in to offer once the person has signed in with their phone: the one refused on Welcome,
// or the one whose new account met a number that already had one. Kept in memory only.
let pendingLink: Provider | null = null;
const listeners = new Set<() => void>();

export function setPendingLink(next: Provider | null) {
  pendingLink = next;
  listeners.forEach((listener) => listener());
}

export function usePendingLink(): Provider | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pendingLink,
  );
}
