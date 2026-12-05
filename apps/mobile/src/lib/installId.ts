import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

// A random ID for this install of the app (FT-016; Security & Access 2.4 "per phone, device and
// network"). The server counts wrong sign-in codes by a hash of it. It is made on first use, kept
// in the phone's secure store, and says nothing about the person or the phone. Deleting the app
// makes a new one, so it slows abuse rather than stopping it; the per-code and per-network limits
// are the ones that hold.
const KEY = 'install-id';
let cached: string | null = null;

export async function installId(): Promise<string | null> {
  if (cached) return cached;
  try {
    const stored = await SecureStore.getItemAsync(KEY);
    if (stored) return (cached = stored);
    const made = randomUUID();
    await SecureStore.setItemAsync(KEY, made, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
    return (cached = made);
  } catch {
    // Without the secure store the check still runs; it just isn't counted per install.
    return null;
  }
}
