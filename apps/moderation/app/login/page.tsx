import { cookies } from 'next/headers';

import { Problem } from '@/components/ui';
import { accessOf, safeNext, SEEN_COOKIE } from '@/lib/access/session';
import { staffClient } from '@/lib/supabase/server';

import { CodeForm, PassphraseForm, SetupForm, StartOver } from './forms';

const STEPS = {
  passphrase: {
    title: 'Log in',
    intro: 'Staff only. You need your passphrase and your authenticator app.',
  },
  setup: {
    title: 'Set up your second step',
    intro: 'Scan a QR code with an authenticator app, then type the code it shows.',
  },
  code: { title: 'Enter your code', intro: 'Open your authenticator app for the six-digit code.' },
  again: { title: 'Confirm it’s you', intro: 'Confirm your sign-in to continue.' },
};

export default async function Login({ searchParams }: PageProps<'/login'>) {
  const params = await searchParams;
  const next = safeNext(params.next);
  const supabase = await staffClient();
  const { data } = await supabase.auth.getClaims();
  const access = accessOf(data?.claims, (await cookies()).has(SEEN_COOKIE));

  let step: keyof typeof STEPS = 'passphrase';
  let failed = false;
  if (access === 'open') step = 'again';
  if (access === 'second-step') {
    const { data: factors, error } = await supabase.auth.mfa.listFactors();
    failed = error !== null;
    step = factors?.totp.length === 0 ? 'setup' : 'code';
  }
  const { title, intro } = STEPS[step];

  return (
    <main
      className="flex grow flex-col items-center justify-center p-8"
      style={{ backgroundImage: 'var(--glow)' }}
    >
      <div className="flex w-full max-w-[360px] flex-col">
        <div className="ball">
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M12 3 4.6 5.8v5.4c0 4.6 3.1 8.2 7.4 9.8 4.3-1.6 7.4-5.2 7.4-9.8V5.8ZM9.2 12l2.1 2.1 4-4.2" />
          </svg>
        </div>
        <h1 className="mt-[18px] text-center font-head text-[28px]/[31.92px] font-medium tracking-[-0.98px]">
          <span className="block font-normal text-muted">Serious-ish moderation</span>
          {title}
        </h1>
        <p className="mt-2.5 mb-8 text-center text-[13.5px]/[20.925px] text-muted">{intro}</p>
        <div className="flex flex-col gap-5">
          {step === 'passphrase' && params.ended === '1' && (
            <Problem>You were signed out to keep case material safe. Log in again.</Problem>
          )}
          {failed && <Problem>We can’t sign you in right now. Please try again later.</Problem>}
          {step === 'passphrase' && <PassphraseForm next={next} />}
          {step === 'setup' && <SetupForm next={next} />}
          {(step === 'code' || step === 'again') && (
            <CodeForm next={next} again={step === 'again'} />
          )}
          {step !== 'passphrase' && <StartOver />}
        </div>
      </div>
    </main>
  );
}
