// When a staff session still counts (SEC-01, SEC-02). The database checks the role and the second
// step again on every staff call; this decides which page may load at all.

export const SESSION_HOURS = 8;
export const IDLE_MINUTES = 30;
// Set on every page a signed-in reviewer loads, for IDLE_MINUTES. Once it is gone, they were idle.
export const SEEN_COOKIE = 'staff-seen';

export type Access =
  | 'signed-out'
  // The session is too old or was left idle: end it.
  | 'ended'
  // Signed in with the passphrase only.
  | 'second-step'
  | 'open';

type Claims = { aal?: unknown; amr?: unknown } | null | undefined;

// When the passphrase was given, in seconds. Refreshing the session does not change it.
function signedInAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  const times = amr
    .filter((m) => m?.method === 'password' && typeof m.timestamp === 'number')
    .map((m) => m.timestamp as number);
  return times.length > 0 ? Math.max(...times) : null;
}

export function accessOf(claims: Claims, seen: boolean, now = Date.now()): Access {
  if (!claims) return 'signed-out';
  const at = signedInAt(claims.amr);
  // No passphrase in the session means it came from the app, not from this page.
  if (at === null || now / 1000 - at >= SESSION_HOURS * 3600) return 'ended';
  if (claims.aal !== 'aal2') return 'second-step';
  return seen ? 'open' : 'ended';
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isId = (value: string) => UUID.test(value);

// Where to go after signing in: only the queue or one case, never an address from outside.
export function safeNext(next: unknown): string {
  if (typeof next !== 'string') return '/queue';
  const id = next.match(/^\/cases\/([^/?#]+)$/)?.[1];
  return id && isId(id) ? `/cases/${id}` : '/queue';
}
