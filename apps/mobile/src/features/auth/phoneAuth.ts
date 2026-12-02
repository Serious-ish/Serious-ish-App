import type { AuthError } from '@supabase/supabase-js';
import { z } from 'zod';

import { en, type ErrorId } from '@/i18n/en';
import { ApiError, rpc } from '@/lib/api';
import { catalog, isKnownCode } from '@/lib/errorCatalog';
import { gateKeys } from '@/lib/gate';
import { queryClient } from '@/lib/queryClient';
import { signOut } from '@/lib/session';
import { supabase } from '@/lib/supabase';

import { setPendingLink } from './socialAuth';

// Phone sign-up and sign-in (FT-013; Security & Access 2.4 and 6.2 A01 to A08). Supabase Auth makes
// and checks the six-digit code; the server's send-sms function applies the per-phone limits and
// texts it. The app never holds a Twilio credential: it only calls Supabase Auth.

// Security & Access 2.4: codes last 5 minutes; a new one can be asked for after 60 seconds.
export const CODE_LIFETIME_MS = 5 * 60 * 1000;
export const RESEND_GAP_S = 60;

// A 10-digit North American number (the "+1" is fixed): the area code and the exchange cannot
// start with 0 or 1. Anything else is A01 and no text is sent.
export const isValidNumber = (digits: string) => /^[2-9][0-9]{2}[2-9][0-9]{6}$/.test(digits);

export const toE164 = (digits: string) => `+1${digits}`;

export type AuthProblem = {
  id: ErrorId;
  message: string;
  // inline: under the field, keeping what was typed. banner: above the form (offline, outage).
  show: 'inline' | 'banner';
  // Seconds until a new code can be asked for (A05), when the server says.
  retryAfter: number | null;
};

const problem = (id: ErrorId, show: AuthProblem['show'], retryAfter: number | null = null) => ({
  id,
  message: en.errors[id] ?? en.errors.G02!,
  show,
  retryAfter,
});

// Supabase Auth's replies, by what the person should see. Our own hooks
// (private.hook_before_user_created and the send-sms function) send a fixed code in capitals as the
// message, and the error catalogue decides what it shows (Security & Access 6.1: one map). Supabase's
// own errors have no fixed code, so their status decides.
export function describeAuthError(
  error: Pick<AuthError, 'status' | 'message'> & { code?: string },
  step: 'send' | 'verify',
  sentAt?: number,
  now = Date.now(),
): AuthProblem {
  const status = error.status ?? 0;
  const text = error.message ?? '';
  if (status === 0) return problem('G01', 'banner');

  const entry = isKnownCode(text) ? catalog[text] : null;
  if (entry && entry !== 'status') {
    const retryAfter = entry.id === 'A05' ? RESEND_GAP_S : null;
    return problem(entry.id, entry.show === 'inline' ? 'inline' : 'banner', retryAfter);
  }

  // Supabase's own 60-second limit says how long is left.
  const wait = /after (\d+) seconds?/.exec(text);
  if (wait) return problem('A05', 'inline', Number(wait[1]));
  if (status === 429) return problem('A06', 'inline');

  if (step === 'verify' && (status === 403 || status === 400 || status === 401)) {
    // Supabase answers a wrong code and an expired one alike; the time since sending tells them
    // apart (A04 after 5 minutes, otherwise A03).
    const expired = sentAt !== undefined && now - sentAt >= CODE_LIFETIME_MS;
    return problem(expired ? 'A04' : 'A03', 'inline');
  }
  if (step === 'send' && (status === 400 || status === 422)) return problem('A01', 'inline');
  if (step === 'send' && status >= 500) return problem('A08', 'banner');
  return problem('G02', 'banner');
}

type Result = { ok: true } | { ok: false; problem: AuthProblem };

// 'sign-in': a phone sign-up or sign-in from Welcome. 'add': a Google or Apple sign-up adding its
// phone (FT-015); the account becomes a member once the code is entered.
export type Mode = 'sign-in' | 'add';

type SendResult = { ok: true; mode: Mode } | { ok: false; problem: AuthProblem };

// Asks Supabase to text a code. Refused locally (no call) for a number that cannot be valid.
// The result's mode says which code screen to open: adding a number that already has an account
// switches to signing in to that account.
export async function requestCode(digits: string, mode: Mode = 'sign-in'): Promise<SendResult> {
  if (!isValidNumber(digits)) return { ok: false, problem: problem('A01', 'inline') };
  if (!supabase) return { ok: false, problem: problem('G02', 'banner') };
  try {
    const phone = toE164(digits);
    const { error } =
      mode === 'add'
        ? await supabase.auth.updateUser({ phone })
        : await supabase.auth.signInWithOtp({ phone });
    if (mode === 'add' && error?.code === 'phone_exists') return await signInInstead(digits);
    return error ? { ok: false, problem: describeAuthError(error, 'send') } : { ok: true, mode };
  } catch (error) {
    // The server refusing to drop the unfinished sign-up isn't being offline.
    const refused = error instanceof ApiError && error.status !== null;
    return { ok: false, problem: problem(refused ? 'G02' : 'G01', 'banner') };
  }
}

// The number a Google or Apple sign-up is adding already has an account (edge case A02). The two
// are never merged, and nothing here says the number is known (Security & Access 2.3): the
// unfinished sign-up is dropped, and a code goes to the number as for any sign-in. Once it is
// entered, the person is in the original account and is offered to add Google or Apple to it.
async function signInInstead(digits: string): Promise<SendResult> {
  const { data } = await supabase!.auth.getSession();
  const provider = data.session?.user.app_metadata.provider;
  await rpc('discard_my_unfinished_sign_in', {}, { schema: z.unknown(), kind: 'write' });
  await signOut();
  setPendingLink(provider === 'apple' || provider === 'google' ? provider : null);
  return requestCode(digits, 'sign-in');
}

// Checks the code. On success Supabase stores the session, and the status gate moves the person
// on: a new number to the next sign-up step, an existing one to where they left off. In 'add'
// mode the confirmed phone makes the Google or Apple account a member (20261130000100).
export async function verifyCode(
  digits: string,
  code: string,
  sentAt: number,
  mode: Mode = 'sign-in',
): Promise<Result> {
  if (!/^[0-9]{6}$/.test(code)) return { ok: false, problem: problem('A03', 'inline') };
  if (!supabase) return { ok: false, problem: problem('G02', 'banner') };
  try {
    const { error } = await supabase.auth.verifyOtp({
      phone: toE164(digits),
      token: code,
      type: mode === 'add' ? 'phone_change' : 'sms',
    });
    if (error) return { ok: false, problem: describeAuthError(error, 'verify', sentAt) };
    // Adding a phone keeps the same account, so the session doesn't change; the gate reads the
    // new member row again itself.
    if (mode === 'add') await queryClient.invalidateQueries({ queryKey: gateKeys.member });
    return { ok: true };
  } catch {
    return { ok: false, problem: problem('G01', 'banner') };
  }
}
