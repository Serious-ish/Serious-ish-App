'use client';

import { useActionState, useEffect } from 'react';

import { Button, Field, Problem } from '@/components/ui';

import { confirmCode, signIn, signOut, startSetup } from './actions';

export function PassphraseForm({ next }: { next: string }) {
  const [state, action, busy] = useActionState(signIn, null);
  return (
    <form action={action} className="flex flex-col gap-5">
      {state && <Problem>{state.problem}</Problem>}
      <input type="hidden" name="next" value={next} />
      <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus />
      <Field
        label="Passphrase"
        name="passphrase"
        type="password"
        autoComplete="current-password"
        required
      />
      <Button disabled={busy}>Log in</Button>
    </form>
  );
}

export function CodeForm({
  next,
  factorId,
  again = false,
}: {
  next: string;
  factorId?: string;
  again?: boolean;
}) {
  const [state, action, busy] = useActionState(confirmCode, null);
  const go = state && 'go' in state ? state.go : null;
  useEffect(() => {
    if (go) window.location.replace(go);
  }, [go]);
  return (
    <form action={action} className="flex flex-col gap-5">
      {state && 'problem' in state && <Problem>{state.problem}</Problem>}
      <input type="hidden" name="next" value={next} />
      {again && <input type="hidden" name="again" value="1" />}
      {factorId && <input type="hidden" name="factorId" value={factorId} />}
      <Field
        label="Six-digit code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        required
        autoFocus
      />
      <Button disabled={busy || go !== null}>Continue</Button>
    </form>
  );
}

export function SetupForm({ next }: { next: string }) {
  const [state, action, busy] = useActionState(startSetup, null);
  if (state && 'factorId' in state) {
    return (
      <div className="flex flex-col gap-5">
        {/* A data address from Supabase, so there is nothing for next/image to optimise. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={state.qr} alt="QR code for your authenticator app" className="qr" />
        <p className="text-center text-[13px]/[19.5px] text-muted">
          Can’t scan it? Type this key into the app:
          <br />
          <span className="font-medium break-all text-ink">{state.secret}</span>
        </p>
        <CodeForm next={next} factorId={state.factorId} />
      </div>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-5">
      {state && <Problem>{state.problem}</Problem>}
      <Button disabled={busy}>Show the QR code</Button>
    </form>
  );
}

export function StartOver() {
  return (
    <form action={signOut} className="text-center">
      <button className="cursor-pointer px-2 py-3 text-[14.5px]/[18px] font-medium text-muted hover:text-ink">
        Use a different account
      </button>
    </form>
  );
}
