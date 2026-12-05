// Texting sign-in codes (FT-013; Security & Access 2.4 and 6.2). Used by the send-sms Edge
// Function; runtime-neutral, so the tests run it under Node.
//
// Supabase Auth makes each six-digit code and, through its Send SMS hook, posts it here instead
// of texting it. The call is signed with the hook secret (Standard Webhooks). This function asks
// the database whether the phone may get a code now (public.claim_phone_code_send: +1 only, 60
// seconds apart, five an hour, every request logged) and only then texts a code through Twilio.
//
// The code texted is not Supabase's (FT-016 part two, phone-code.ts): a second random code is
// texted, and a hash of it is stored with Supabase's code sealed, so the verify-phone-code
// function can allow five tries per code. A Google or Apple account adding its phone gets its
// code for the new number ("phone_change"); Supabase sends that number as sms.phone and
// user.new_phone, with user.phone empty.
//
// A refusal goes back to Supabase as a hook error, which Supabase returns to the app as that
// HTTP status with the message below as a fixed code:
//   PHONE_CODE_TOO_SOON (429, A05), PHONE_CODE_LIMIT (429, A06),
//   UNSUPPORTED_COUNTRY (422, A02), SMS_UNAVAILABLE (503, A08).
// Logs hold an outcome and a short account reference only: never the phone number or the code.

import {
  hashCode,
  newCode as randomCode,
  sealCode,
  type PhoneCodeKeys,
  type Purpose,
} from './phone-code.ts';
import { timingSafeEqual } from './webhook.ts';

export type Claim = 'ok' | 'too_soon' | 'hourly_limit' | 'unsupported_country';

export type CodeStore = {
  claim: (userId: string, phone: string) => Promise<Claim>;
  markFailed: (userId: string) => Promise<void>;
  storeCode: (userId: string, purpose: Purpose, codeHash: string, sealed: string) => Promise<void>;
  dropCode: (userId: string, purpose: Purpose) => Promise<void>;
};

export type SendResult = { ok: true } | { ok: false; code: string };
export type Texter = (to: string, body: string) => Promise<SendResult>;

export type LogEntry = {
  outcome: 'sent' | 'refused' | 'send_failed' | 'bad_signature' | 'bad_request' | 'error';
  ref?: string;
  code?: string;
};

const TOLERANCE_SECONDS = 5 * 60;
const MAX_BODY_BYTES = 16 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE = /^1[2-9][0-9]{2}[2-9][0-9]{6}$/;
const OTP = /^[0-9]{6}$/;

// The text itself. The code comes first so the phone's autofill finds it.
export const smsBody = (otp: string) =>
  `${otp} is your Serious-ish code. It expires in 5 minutes. Never share it.`;

const REFUSALS: Record<Exclude<Claim, 'ok'>, { http: number; message: string }> = {
  too_soon: { http: 429, message: 'PHONE_CODE_TOO_SOON' },
  hourly_limit: { http: 429, message: 'PHONE_CODE_LIMIT' },
  unsupported_country: { http: 422, message: 'UNSUPPORTED_COUNTRY' },
};

// Standard Webhooks, as Supabase signs its HTTP hooks: HMAC-SHA256 over "id.timestamp.body"
// with the base64 part of the "v1,whsec_..." secret. The header may list several signatures.
export async function verifyHookSignature(
  secret: string,
  headers: Headers,
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const id = headers.get('webhook-id');
  const timestamp = headers.get('webhook-timestamp');
  const signatures = headers.get('webhook-signature');
  if (!id || !timestamp || !signatures || !/^[0-9]{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    base64Decode(secret.replace(/^v1,/, '').replace(/^whsec_/, '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signed = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  const expected = base64Encode(new Uint8Array(signed));
  return signatures
    .split(' ')
    .some((entry) => entry.startsWith('v1,') && timingSafeEqual(entry.slice(3), expected));
}

// Sends through Twilio's Messages API with a Messaging Service, which picks the sender number.
export function twilioTexter(
  settings: { accountSid: string; authToken: string; messagingServiceSid: string },
  fetchImpl: typeof fetch = fetch,
): Texter {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${settings.accountSid}/Messages.json`;
  const auth = `Basic ${base64Encode(
    new TextEncoder().encode(`${settings.accountSid}:${settings.authToken}`),
  )}`;
  return async (to, body) => {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          To: to,
          MessagingServiceSid: settings.messagingServiceSid,
          Body: body,
        }).toString(),
      });
      // The reply repeats the message (and so the code); it is read for nothing else.
      await res.body?.cancel();
      return res.ok ? { ok: true } : { ok: false, code: `http_${res.status}` };
    } catch {
      return { ok: false, code: 'network' };
    }
  };
}

export type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

export function databaseCodeStore(client: RpcClient): CodeStore {
  return {
    claim: async (userId, phone) => {
      const { data, error } = await client.rpc('claim_phone_code_send', {
        p_user_id: userId,
        p_phone: phone,
      });
      if (error || typeof data !== 'string') throw new Error('claim_phone_code_send failed');
      return data as Claim;
    },
    markFailed: async (userId) => {
      const { error } = await client.rpc('mark_phone_code_failed', { p_user_id: userId });
      if (error) throw new Error('mark_phone_code_failed failed');
    },
    storeCode: async (userId, purpose, codeHash, sealed) => {
      const { error } = await client.rpc('store_phone_code', {
        p_user_id: userId,
        p_purpose: purpose,
        p_code_hash: codeHash,
        p_sealed_code: sealed,
      });
      if (error) throw new Error('store_phone_code failed');
    },
    dropCode: async (userId, purpose) => {
      const { error } = await client.rpc('drop_phone_code', {
        p_user_id: userId,
        p_purpose: purpose,
      });
      if (error) throw new Error('drop_phone_code failed');
    },
  };
}

export function createSendSmsHandler(
  hookSecret: string,
  deps: {
    store: CodeStore;
    text: Texter;
    keys: PhoneCodeKeys;
    newCode?: () => string;
    log?: (entry: LogEntry) => void;
    now?: () => number;
  },
) {
  const makeCode = deps.newCode ?? randomCode;
  const log = deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify({ send_sms: entry })));
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return reply(413, { code: 'INVALID_REQUEST' });
    const now = deps.now?.() ?? Math.floor(Date.now() / 1000);
    if (!(await verifyHookSignature(hookSecret, req.headers, raw, now))) {
      log({ outcome: 'bad_signature' });
      return reply(401, { code: 'NOT_ALLOWED' });
    }

    let userId: unknown, phone: unknown, newPhone: unknown, otp: unknown;
    try {
      const payload = JSON.parse(raw);
      userId = payload?.user?.id;
      // The number the code goes to. Adding a phone sends the new one here and as user.new_phone.
      phone = payload?.sms?.phone || payload?.user?.phone;
      newPhone = payload?.user?.new_phone;
      otp = payload?.sms?.otp;
    } catch {
      // Falls through to the shape check.
    }
    if (
      typeof userId !== 'string' ||
      !UUID.test(userId) ||
      typeof phone !== 'string' ||
      typeof otp !== 'string' ||
      !OTP.test(otp)
    ) {
      log({ outcome: 'bad_request' });
      return hookError(400, 'INVALID_REQUEST');
    }
    const ref = userId.slice(0, 8);
    const digits = phone.replace(/^\+/, '');
    const purpose: Purpose =
      typeof newPhone === 'string' && newPhone.replace(/^\+/, '') === digits
        ? 'phone_change'
        : 'sms';

    try {
      const claim = await deps.store.claim(userId, digits);
      if (claim !== 'ok') {
        const refusal = REFUSALS[claim];
        log({ outcome: 'refused', ref, code: claim });
        return hookError(refusal.http, refusal.message);
      }
      // The database refuses anything else first; this is a second lock on the same door.
      if (!PHONE.test(digits)) return hookError(422, 'UNSUPPORTED_COUNTRY');

      // Supabase's code stays sealed in the database; the member gets ours.
      const code = makeCode();
      await deps.store.storeCode(
        userId,
        purpose,
        await hashCode(deps.keys, purpose, digits, code),
        await sealCode(deps.keys, purpose, digits, otp),
      );
      const sent = await deps.text(`+${digits}`, smsBody(code));
      if (!sent.ok) {
        await deps.store.dropCode(userId, purpose);
        await deps.store.markFailed(userId);
        log({ outcome: 'send_failed', ref, code: sent.code });
        return hookError(503, 'SMS_UNAVAILABLE');
      }
      log({ outcome: 'sent', ref });
      return reply(200, {});
    } catch {
      log({ outcome: 'error', ref });
      return hookError(503, 'SMS_UNAVAILABLE');
    }
  };
}

// Supabase reads a hook refusal from a 200 reply's body and returns it to the app.
function hookError(httpCode: number, message: string): Response {
  return reply(200, { error: { http_code: httpCode, message } });
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function base64Decode(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
}

function base64Encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}
