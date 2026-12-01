import { z } from 'zod';

import { en, type ErrorId } from '@/i18n/en';
import { rpc } from '@/lib/api';
import { supabase } from '@/lib/supabase';

import { RESEND_GAP_S } from './phoneAuth';

// Name, email and email code (FT-014; PRD A05 to A07). The name goes to the server through
// save_my_name, into a table no other member can read. The email lives in the member's own sign-in
// record: Supabase Auth emails a six-digit code (through Resend) and checks it. The app never holds
// the Resend key.

export const NAME_MAX = 50; // the server refuses longer

const details = z
  .object({
    first_name: z.string(),
    last_name: z.string(),
    has_date_of_birth: z.boolean(),
  })
  .nullable();
export type SignUpDetails = z.infer<typeof details>;

export const signUpKeys = { details: ['sign-up-details'] } as const;

export const readSignUpDetails = () =>
  rpc('my_sign_up_details', {}, { schema: details, kind: 'read' });

export const saveName = (firstName: string, lastName: string) =>
  rpc(
    'save_my_name',
    { p_first_name: firstName, p_last_name: lastName },
    { schema: z.unknown(), kind: 'write' },
  );

// The same rules as the server's private.clean_name, so a problem shows under the field it belongs
// to: P01 for a blank name (edge case F02), P03 for one that can't be used (emoji, control
// characters or over 50 characters once spaces are collapsed; F03). The server repeats every check.
const EMOJI = /[\u{1F000}-\u{1FAFF}☀-➿️‍]/u;
const CONTROL = /\p{Cc}/u;
export function nameProblem(name: string): 'P01' | 'P03' | null {
  const clean = name.replace(/\s+/g, ' ').trim();
  if (clean === '') return 'P01';
  if (clean.length > NAME_MAX || EMOJI.test(clean) || CONTROL.test(clean)) return 'P03';
  return null;
}

// Trimmed and lower-cased before sending (Frontend Specification 5.4).
export const cleanEmail = (email: string) => email.trim().toLowerCase();
export const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);

export type EmailState = { email: string | null; confirmed: boolean; pending: string | null };

// The member's own sign-in record: the confirmed email, if any, and one waiting for its code.
export async function readEmailState(): Promise<EmailState> {
  const { data } = (await supabase?.auth.getUser()) ?? { data: { user: null } };
  const user = data.user;
  return {
    email: user?.email || null,
    confirmed: Boolean(user?.email && user.email_confirmed_at),
    pending: user?.new_email || null,
  };
}

export type EmailProblem = {
  id: ErrorId;
  message: string;
  show: 'inline' | 'banner';
  retryAfter: number | null;
};

const problem = (id: ErrorId, show: EmailProblem['show'], retryAfter: number | null = null) => ({
  id,
  message: en.errors[id] ?? en.errors.G02!,
  show,
  retryAfter,
});

export function describeEmailError(
  error: { status?: number; message?: string; code?: string },
  step: 'send' | 'verify',
): EmailProblem {
  const status = error.status ?? 0;
  if (status === 0) return problem('G01', 'banner');
  const wait = /after (\d+) seconds?/.exec(error.message ?? '');
  if (status === 429 || wait) {
    return step === 'send'
      ? problem('A05', 'inline', wait ? Number(wait[1]) : RESEND_GAP_S)
      : problem('A06', 'inline');
  }
  if (step === 'verify' && status >= 400 && status < 500) return problem('A10', 'inline');
  if (step === 'send' && (status === 422 || error.code === 'email_exists')) {
    // Already used by another account (PRD A06: "already-used email shows a clear error").
    return problem(error.code === 'email_address_invalid' ? 'A09' : 'A11', 'inline');
  }
  if (step === 'send' && status === 400) return problem('A09', 'inline');
  return problem('G02', 'banner');
}

type Result = { ok: true } | { ok: false; problem: EmailProblem };

export async function requestEmailCode(email: string): Promise<Result> {
  if (!isValidEmail(email)) return { ok: false, problem: problem('A09', 'inline') };
  if (!supabase) return { ok: false, problem: problem('G02', 'banner') };
  try {
    const { error } = await supabase.auth.updateUser({ email });
    return error ? { ok: false, problem: describeEmailError(error, 'send') } : { ok: true };
  } catch {
    return { ok: false, problem: problem('G01', 'banner') };
  }
}

export async function verifyEmailCode(email: string, code: string): Promise<Result> {
  if (!/^[0-9]{6}$/.test(code)) return { ok: false, problem: problem('A10', 'inline') };
  if (!supabase) return { ok: false, problem: problem('G02', 'banner') };
  try {
    const { error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email_change' });
    return error ? { ok: false, problem: describeEmailError(error, 'verify') } : { ok: true };
  } catch {
    return { ok: false, problem: problem('G01', 'banner') };
  }
}
