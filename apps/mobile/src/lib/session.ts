import { useSyncExternalStore } from 'react';

import { resetAnalytics } from './analytics';
import { clearPhotoCache } from './photo-cache';
import { startPurchases, stopPurchases } from './purchases';
import { queryClient } from './queryClient';
import { supabase } from './supabase';

export type SessionState = { ready: boolean; userId: string | null };

// The first session check (Frontend Specification 7.2): the stored session is read once at launch,
// then followed through every sign-in, refresh and sign-out. One shared copy for the whole app, so
// a screen that mounts later (the index redirect, say) sees the current session straight away. A
// copy per component started "not ready" on every mount, and the index redirect looped (FT-013).
let state: SessionState = { ready: supabase === null, userId: null };
const listeners = new Set<() => void>();

supabase?.auth.onAuthStateChange((_event, session) => {
  const userId = session?.user.id ?? null;
  if (state.ready && state.userId === userId) return;
  state = { ready: true, userId };
  listeners.forEach((listener) => listener());
  // Purchases belong to the signed-in member (FT-056). A failure here only means the plans screen
  // shows nothing to buy; it never blocks the app.
  void (userId ? startPurchases(userId) : stopPurchases()).catch(() => undefined);
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribe, () => state);
}

// FT-008: sign-out removes the session and its key, the cached cards and the cached photos. The
// appearance choice belongs to the phone and stays (2.8). The next person on this phone also gets
// a new analytics ID (FT-012).
export async function signOut(): Promise<void> {
  if (supabase) {
    // Ask the server to end the session, then remove it from the phone even if that call failed.
    await supabase.auth.signOut().catch(() => undefined);
    await supabase.auth.signOut({ scope: 'local' });
  }
  queryClient.clear();
  await stopPurchases().catch(() => undefined);
  resetAnalytics();
  await clearPhotoCache();
}
