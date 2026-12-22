import { z } from 'zod';

import { en, type ErrorId } from '@/i18n/en';
import { rpc } from '@/lib/api';
import { gateKeys } from '@/lib/gate';
import { queryClient } from '@/lib/queryClient';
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
    // Worked out on the server; the date itself never comes back (FT-017).
    age: z.number().int().nullable(),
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

// Date of birth (FT-017; PRD A08): Month, Day and a four-digit Year. The app refuses only a date
// that can't be one (31 February, a future year, before 1900; edge case F06, error V02). The server
// repeats that, works out the age and locks the date.
export const isoDate = (month: string, day: string, year: string) =>
  `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;

export function dateOfBirthProblem(
  month: string,
  day: string,
  year: string,
  today = new Date(),
): 'V02' | null {
  if (!/^\d{1,2}$/.test(month) || !/^\d{1,2}$/.test(day) || !/^\d{4}$/.test(year)) return 'V02';
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const iso = isoDate(month, day, year);
  // A date that rolls over (31 February becomes 3 March) isn't the date typed.
  if (date.toISOString().slice(0, 10) !== iso) return 'V02';
  const local = isoDate(
    String(today.getMonth() + 1),
    String(today.getDate()),
    String(today.getFullYear()),
  );
  return iso <= '1900-01-01' || iso > local ? 'V02' : null;
}

// The age on a day, for the pill beside the date as it is typed. The server's own answer decides.
export const ageOn = (iso: string, today = new Date()) => {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
  const had =
    today.getMonth() + 1 > month || (today.getMonth() + 1 === month && today.getDate() >= day);
  return today.getFullYear() - year - (had ? 0 : 1);
};

// 'under_18' locks the date and blocks the member: the gate then opens the block screen (A09).
export async function saveDateOfBirth(month: string, day: string, year: string) {
  const result = await rpc(
    'save_my_date_of_birth',
    { p_date: isoDate(month, day, year) },
    { schema: z.enum(['adult', 'under_18']), kind: 'write' },
  );
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: signUpKeys.details }),
    queryClient.invalidateQueries({ queryKey: gateKeys.member }),
  ]);
  return result;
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
