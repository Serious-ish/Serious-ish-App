// Checking a phone code (FT-016 part two; Security & Access 2.4, edge cases A03, A04, A06). Used by
// the verify-phone-code Edge Function; runtime-neutral, so the tests run it under Node.
//
// The app sends the number, the code it was texted and what the code is for. The database counts
// the tries (public.check_phone_code: five per code, and wrong codes per network and app install).
// Only a right code unseals Supabase's own, which this function hands to Supabase Auth's verify
// endpoint to start the session, and the session goes back to the app as Supabase sent it.
//
// Request: POST {"phone": "+1XXXXXXXXXX", "code": "123456", "type": "sms" | "phone_change"}.
// "phone_change" (a Google or Apple account adding its phone) also needs the account's session as
// the bearer token. An "x-device-id" header with the app's install ID is counted when present.
//
// Refusals carry a fixed code: PHONE_CODE_WRONG (400, A03), PHONE_CODE_EXPIRED (400, A04),
// PHONE_CODE_LOCKED (429, A06: five wrong tries, a new code is needed), PHONE_CODE_TRIES (429,
// A06: too many wrong codes from this network or install). A wrong code and a number with no
// account get the same reply. Logs hold an outcome and an 8-character account reference only.

import { hashCode, unsealCode, type PhoneCodeKeys, type Purpose } from './phone-code.ts';

export type CheckOutcome = 'ok' | 'wrong' | 'locked' | 'expired' | 'no_code' | 'too_many';

export type CheckResult = {
  outcome: CheckOutcome;
  userId: string | null;
  sealed: string | null;
  triesLeft: number | null;
};

export type CodeChecker = {
  check: (args: {
    phone: string;
    userId: string | null;
    codeHash: string;
    network: string | null;
    device: string | null;
  }) => Promise<CheckResult>;
  // Takes back the miss a check just logged, for a test number whose code Supabase then accepted.
  forgiveMiss: (args: { network: string | null; device: string | null }) => Promise<void>;
};

// Supabase Auth, as this function needs it.
export type AuthApi = {
  // The account behind a session token, or null if the token isn't a live session.
  userId: (token: string) => Promise<string | null>;
  verify: (args: {
    type: Purpose;
    phone: string;
    token: string;
    session: string | null;
    network: string | null;
  }) => Promise<{ status: number; body: unknown }>;
};

export type LogEntry = {
  outcome: CheckOutcome | 'test_number' | 'auth_refused' | 'bad_request' | 'not_allowed' | 'error';
  ref?: string;
  code?: string;
};

const MAX_BODY_BYTES = 4 * 1024;
const PHONE = /^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/;
const CODE = /^[0-9]{6}$/;
const DEVICE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function databaseCodeChecker(client: {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
}): CodeChecker {
  return {
    check: async ({ phone, userId, codeHash, network, device }) => {
      const { data, error } = await client.rpc('check_phone_code', {
        p_phone: phone,
        p_user_id: userId,
        p_code_hash: codeHash,
        p_network: network,
        p_device: device,
      });
      const row = Array.isArray(data) ? data[0] : null;
      if (error || !row || typeof row.outcome !== 'string')
        throw new Error('check_phone_code failed');
      return {
        outcome: row.outcome as CheckOutcome,
        userId: row.user_id ?? null,
        sealed: row.sealed_code ?? null,
        triesLeft: row.tries_left ?? null,
      };
    },
    forgiveMiss: async ({ network, device }) => {
      const { error } = await client.rpc('forgive_phone_code_miss', {
        p_network: network,
        p_device: device,
      });
      if (error) throw new Error('forgive_phone_code_miss failed');
    },
  };
}

// Calls Supabase Auth with a secret API key, passing the member's own address in Sb-Forwarded-For
// so Supabase's per-address limits count the member, not this function.
export function supabaseAuthApi(
  settings: { url: string; secretKey: string },
  fetchImpl: typeof fetch = fetch,
): AuthApi {
  const base = `${settings.url.replace(/\/+$/, '')}/auth/v1`;
  return {
    userId: async (token) => {
      const res = await fetchImpl(`${base}/user`, {
        headers: { apikey: settings.secretKey, Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const user = (await res.json()) as { id?: unknown };
      return typeof user.id === 'string' ? user.id : null;
    },
    verify: async ({ type, phone, token, session, network }) => {
      const headers: Record<string, string> = {
        apikey: settings.secretKey,
        'Content-Type': 'application/json',
      };
      if (session) headers.Authorization = `Bearer ${session}`;
      if (network) headers['Sb-Forwarded-For'] = network;
      const res = await fetchImpl(`${base}/verify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ type, phone, token }),
      });
      const text = await res.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // Left null; only the status is read on a failure.
      }
      return { status: res.status, body };
    },
  };
}

// The caller's address as Supabase's gateway reports it (the first entry is the client).
export function clientAddress(headers: Headers): string | null {
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first && first.length <= 64 && /^[0-9a-fA-F.:]+$/.test(first) ? first : null;
}

export function createVerifyPhoneCodeHandler(deps: {
  keys: PhoneCodeKeys;
  codes: CodeChecker;
  auth: AuthApi;
  // Supabase's own test numbers (digits) for local and staging, which never get a text. Empty in
  // production.
  testNumbers?: ReadonlySet<string>;
  log?: (entry: LogEntry) => void;
}) {
  const log =
    deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify({ verify_phone_code: entry })));
  const testNumbers = deps.testNumbers ?? new Set<string>();

  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return reply(413, { code: 'INVALID_REQUEST' });

    let phone: unknown, code: unknown, type: unknown;
    try {
      ({ phone, code, type } = JSON.parse(raw) ?? {});
    } catch {
      // Falls through to the shape check.
    }
    if (
      typeof phone !== 'string' ||
      !PHONE.test(phone) ||
      typeof code !== 'string' ||
      !CODE.test(code) ||
      (type !== 'sms' && type !== 'phone_change')
    ) {
      log({ outcome: 'bad_request' });
      return reply(400, { code: 'INVALID_REQUEST' });
    }
    const digits = phone.slice(1);
    const network = clientAddress(req.headers);
    const deviceHeader = req.headers.get('x-device-id');
    const device = deviceHeader && DEVICE.test(deviceHeader) ? deviceHeader.toLowerCase() : null;

    try {
      // Adding a phone is done by a signed-in account, and only for itself.
      let session: string | null = null;
      let userId: string | null = null;
      if (type === 'phone_change') {
        session = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? null;
        userId = session ? await deps.auth.userId(session) : null;
        if (!userId) {
          log({ outcome: 'not_allowed' });
          return reply(401, { code: 'NOT_ALLOWED' });
        }
      }

      const result = await deps.codes.check({
        phone: digits,
        userId,
        codeHash: await hashCode(deps.keys, type, digits, code),
        network,
        device,
      });
      const ref = (result.userId ?? userId ?? '').slice(0, 8) || undefined;

      let supabaseCode: string;
      const testNumber = result.outcome === 'no_code' && testNumbers.has(digits);
      if (result.outcome === 'ok' && result.sealed) {
        supabaseCode = await unsealCode(deps.keys, type, digits, result.sealed);
      } else if (testNumber) {
        // Supabase's test numbers never get a text, so there is no code of ours: the typed code
        // goes to Supabase as it is. The check counted it as a miss; that is taken back below if
        // Supabase accepts it, so only wrong ones count per network and install.
        log({ outcome: 'test_number' });
        supabaseCode = code;
      } else {
        log({ outcome: result.outcome, ref });
        return refusal(result.outcome);
      }

      const verified = await deps.auth.verify({
        type,
        phone,
        token: supabaseCode,
        session,
        network,
      });
      if (verified.status >= 200 && verified.status < 300) {
        if (testNumber) {
          // The session is already made; a failure here only leaves one extra miss counted.
          await deps.codes.forgiveMiss({ network, device }).catch(() => {});
        }
        log({ outcome: 'ok', ref });
        return reply(200, verified.body);
      }
      log({ outcome: 'auth_refused', ref, code: `http_${verified.status}` });
      if (verified.status === 429) return refusal('too_many');
      if (verified.status === 400 || verified.status === 403) {
        // Supabase's code outlived ours only by moments, or (a test number) the code was wrong.
        return refusal(result.outcome === 'ok' ? 'expired' : 'wrong');
      }
      return reply(503, { code: 'SERVER_ERROR' });
    } catch {
      log({ outcome: 'error' });
      return reply(503, { code: 'SERVER_ERROR' });
    }
  };
}

function refusal(outcome: Exclude<CheckOutcome, 'ok'>): Response {
  switch (outcome) {
    case 'expired':
      return reply(400, { code: 'PHONE_CODE_EXPIRED' });
    case 'locked':
      return reply(429, { code: 'PHONE_CODE_LOCKED' });
    case 'too_many':
      return reply(429, { code: 'PHONE_CODE_TRIES' });
    default:
      // 'wrong' and 'no_code' alike, so the reply never says whether a number has an account.
      return reply(400, { code: 'PHONE_CODE_WRONG' });
  }
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
