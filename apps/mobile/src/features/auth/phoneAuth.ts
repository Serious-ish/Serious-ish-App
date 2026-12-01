import type { AuthError } from '@supabase/supabase-js';

import { en, type ErrorId } from '@/i18n/en';
import { catalog, isKnownCode } from '@/lib/errorCatalog';
import { supabase } from '@/lib/supabase';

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

// Asks Supabase to text a code. Refused locally (no call) for a number that cannot be valid.
export async function requestCode(digits: string): Promise<Result> {
  if (!isValidNumber(digits)) return { ok: false, problem: problem('A01', 'inline') };
  if (!supabase) return { ok: false, problem: problem('G02', 'banner') };
  try {
    const { error } = await supabase.auth.signInWithOtp({ phone: toE164(digits) });
    return error ? { ok: false, problem: describeAuthError(error, 'send') } : { ok: true };
  } catch {
    return { ok: false, problem: problem('G01', 'banner') };
  }
}

// Checks the code. On success Supabase stores the session, and the status gate moves the person
// on: a new number to the next sign-up step, an existing one to where they left off.
export async function verifyCode(digits: string, code: string, sentAt: number): Promise<Result> {
  if (!/^[0-9]{6}$/.test(code)) return { ok: false, problem: problem('A03', 'inline') };
  if (!supabase) return { ok: false, problem: problem('G02', 'banner') };
  try {
    const { error } = await supabase.auth.verifyOtp({
      phone: toE164(digits),
      token: code,
      type: 'sms',
    });
    return error
      ? { ok: false, problem: describeAuthError(error, 'verify', sentAt) }
      : { ok: true };
  } catch {
    return { ok: false, problem: problem('G01', 'banner') };
  }
}
