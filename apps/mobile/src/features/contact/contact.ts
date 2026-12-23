import { z } from 'zod';

import { RESEND_GAP_S } from '@/features/auth/phoneAuth';
import { en } from '@/i18n/en';
import { ApiError, edge } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { installId } from '@/lib/installId';
import { queryClient } from '@/lib/queryClient';
import { supabase } from '@/lib/supabase';

// Changing the phone or email (FT-066; PRD C07 and H2). The change-contact Edge Function sends and
// checks every code, and decides everything: the app only asks. A code to the current phone or email
// is the proof; a code to the new one makes the change.

export type Channel = 'phone' | 'email';
// The phone as its ten digits, without the +1.
export type Contact = { phone: string | null; email: string | null };

export const contactKeys = { mine: ['contact'], proven: ['contact-proven'] } as const;

export async function readContact(): Promise<Contact> {
  const { data, error } = (await supabase?.auth.getUser()) ?? { data: { user: null }, error: null };
  if (error || !data.user) throw new ApiError('', error?.status ?? null);
  return { phone: data.user.phone?.replace(/^\+?1/, '') || null, email: data.user.email || null };
}

// The proof lasts 10 minutes on the server, which checks it before sending a code to the new contact;
// that code then has its own 5 minutes. This only keeps the form closed to anyone who arrives without
// a proof, and goes at sign-out with everything else the app has read.
export const isProven = () =>
  (queryClient.getQueryData<number>(contactKeys.proven) ?? 0) > Date.now();

// The new phone or email a code is for; null when it goes to the one on the account.
type Target = { channel: Channel; value: string | null };

const request = ({ channel, value }: Target) => ({
  step: value === null ? 'current' : 'new',
  channel,
  ...(value !== null && { value: channel === 'phone' ? `+1${value}` : value }),
});

export type ContactProblem = {
  message: string;
  // Under the field, or above everything for what no typing can fix (offline, an outage).
  inline: boolean;
  // A code went there moments ago: the seconds until another can.
  wait: number | null;
  // The 10 minutes are over (A17).
  proof: boolean;
};
type Result = { ok: true } | { ok: false; problem: ContactProblem };

const taken: Record<string, string> = {
  PHONE_TAKEN: en.contact.phoneTaken,
  EMAIL_TAKEN: en.contact.emailTaken,
};

function describe(thrown: unknown): ContactProblem {
  const error = thrown instanceof ApiError ? thrown : new ApiError('', null);
  const view = describeError(error);
  return {
    message: taken[error.code] ?? view.message ?? en.errors.G02!,
    inline: view.show === 'inline',
    wait: error.code === 'PHONE_CODE_TOO_SOON' ? (error.retryAfter ?? RESEND_GAP_S) : null,
    proof: error.code === 'CONTACT_PROOF_REQUIRED',
  };
}

export async function sendContactCode(target: Target): Promise<Result> {
  try {
    await edge(
      'change-contact',
      { action: 'send', ...request(target) },
      { schema: z.unknown(), kind: 'write' },
    );
    return { ok: true };
  } catch (error) {
    return { ok: false, problem: describe(error) };
  }
}

const PROOF_MS = 10 * 60 * 1000;

export async function checkContactCode(target: Target, code: string): Promise<Result> {
  try {
    const device = await installId();
    await edge(
      'change-contact',
      { action: 'check', ...request(target), code },
      {
        schema: z.unknown(),
        kind: 'write',
        ...(device && { headers: { 'x-device-id': device } }),
      },
    );
  } catch (error) {
    return { ok: false, problem: describe(error) };
  }
  if (target.value === null) {
    queryClient.setQueryData(contactKeys.proven, Date.now() + PROOF_MS);
  } else {
    queryClient.setQueryData<Contact>(
      contactKeys.mine,
      (now) => now && { ...now, [target.channel]: target.value },
    );
  }
  return { ok: true };
}
