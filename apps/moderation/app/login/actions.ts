'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { IDLE_MINUTES, safeNext, SEEN_COOKIE } from '@/lib/access/session';
import { cookieOptions } from '@/lib/supabase/cookies';
import { staffClient } from '@/lib/supabase/server';

export type FormState = { problem: string } | null;
// go: where the form loads next, once the code is right.
export type CodeState = { problem: string } | { go: string } | null;
export type SetupState =
  { problem: string } | { factorId: string; qr: string; secret: string } | null;

const LATER = 'We can’t sign you in right now. Please try again later.';
// One message for every refusal, so it never says which addresses belong to staff.
const NO_MATCH = 'That email and passphrase didn’t match. Try again.';

export async function signIn(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get('email') ?? '').trim();
  const password = String(form.get('passphrase') ?? '');
  if (!email || !password) return { problem: 'Enter your email and passphrase.' };

  const supabase = await staffClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    if (error.status === 429) return { problem: 'Too many tries. Please wait and try again.' };
    return { problem: error.status === 400 ? NO_MATCH : LATER };
  }
  // A member who has a password is still not staff.
  const { data: staff, error: failed } = await supabase
    .from('staff')
    .select('active')
    .eq('auth_user_id', data.user.id)
    .maybeSingle();
  if (failed || !staff?.active) {
    await supabase.auth.signOut({ scope: 'local' });
    return { problem: failed ? LATER : NO_MATCH };
  }
  const next = safeNext(form.get('next'));
  redirect(next === '/queue' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
}

// First sign-in: a new authenticator app. Supabase refuses this once one is confirmed, unless the
// session has passed it.
export async function startSetup(): Promise<SetupState> {
  const supabase = await staffClient();
  const { data: factors, error: failed } = await supabase.auth.mfa.listFactors();
  if (failed) return { problem: LATER };
  if (factors.totp.length > 0) redirect('/login');
  // One left over from a set-up that was never finished.
  for (const factor of factors.all) await supabase.auth.mfa.unenroll({ factorId: factor.id });

  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    issuer: 'Serious-ish Moderation',
  });
  if (error) return { problem: LATER };
  // Supabase hands the drawing over unescaped, where a "#" in it would cut the address short.
  const svg = data.totp.qr_code.replace(/^data:[^,]*,/, '');
  return {
    factorId: data.id,
    qr: `data:image/svg+xml;utf-8,${encodeURIComponent(svg)}`,
    secret: data.totp.secret,
  };
}

export async function confirmCode(_: CodeState, form: FormData): Promise<CodeState> {
  const code = String(form.get('code') ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code))
    return { problem: 'Enter the six digits from your authenticator app.' };

  const supabase = await staffClient();
  const { data: factors, error: failed } = await supabase.auth.mfa.listFactors();
  if (failed) return { problem: LATER };
  // A confirmed app always wins over one being set up.
  const factorId = factors.totp[0]?.id ?? String(form.get('factorId') ?? '');
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) {
    if (error.status === 429) return { problem: 'Too many tries. Please wait and try again.' };
    return {
      problem: error.status && error.status < 500 ? 'That code didn’t match. Try again.' : LATER,
    };
  }
  // Marks a new reviewer as set up; does nothing for anyone else.
  const { error: unfinished } = await supabase.rpc('finish_staff_enrolment');
  if (unfinished) return { problem: LATER };

  (await cookies()).set(SEEN_COOKIE, '1', { ...cookieOptions(), maxAge: IDLE_MINUTES * 60 });
  const next = safeNext(form.get('next'));
  // Asked again part-way: the browser's router may remember that this case led to /login, so the
  // form loads it afresh instead.
  if (form.get('again')) return { go: next };
  redirect(next);
}

export async function signOut() {
  const supabase = await staffClient();
  await supabase.auth.signOut({ scope: 'local' });
  (await cookies()).delete(SEEN_COOKIE);
  redirect('/login');
}
