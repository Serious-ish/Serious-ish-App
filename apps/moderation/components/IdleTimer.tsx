'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

import { IDLE_MINUTES } from '@/lib/access/session';

// Clears a page left open on a shared laptop (P15). By then proxy.ts has let the session lapse too,
// so going back asks for the passphrase again.
// ponytail: counts page loads, not mouse moves; count those too once there is a draft to lose (FT-053).
export function IdleTimer() {
  const path = usePathname();
  const search = useSearchParams();
  useEffect(() => {
    const timer = setTimeout(
      () => window.location.replace('/login?ended=1'),
      IDLE_MINUTES * 60_000 + 1000,
    );
    return () => clearTimeout(timer);
  }, [path, search]);
  return null;
}
