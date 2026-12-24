import type { ReactNode } from 'react';

import { signOut } from '@/app/login/actions';

import { IdleTimer } from './IdleTimer';
import { Button } from './ui';

// The frame of every page behind sign-in.
export function StaffPage({ children }: { children: ReactNode }) {
  return (
    <>
      <IdleTimer />
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-[1120px] items-center gap-3 px-8 py-4">
          <p className="font-display text-[24px]/[32px] text-brandink">Serious-ish</p>
          <p className="grow pt-1 text-muted">Moderation</p>
          <form action={signOut}>
            <Button look="quiet">Log out</Button>
          </form>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1120px] grow px-8 py-10">{children}</main>
    </>
  );
}
