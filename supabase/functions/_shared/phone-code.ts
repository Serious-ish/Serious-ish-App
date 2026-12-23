// Our own phone codes in front of Supabase's (FT-016 part two; Security & Access 2.4 "Wrong
// attempts": five per code). Used by the send-sms and verify-phone-code Edge Functions;
// runtime-neutral, so the tests run it under Node.
//
// Supabase Auth checks its codes with no per-code limit, and anyone can call its verify endpoint.
// So send-sms texts a second, random code instead and keeps Supabase's sealed in the database
// (20261206000100_phone_code_tries.sql). verify-phone-code counts the tries on ours and, only for
// a right one, unseals Supabase's and hands it to Supabase Auth to start the session. Nobody ever
// sees Supabase's code, so calling Supabase directly can't be used to guess around the limit.
//
// Both functions share PHONE_CODE_KEY (32 random bytes, base64). Two keys are derived from it:
// one for the hash of our code, one for sealing Supabase's. The database holds neither.

export type Purpose = 'sms' | 'phone_change';

export type PhoneCodeKeys = { hash: CryptoKey; seal: CryptoKey };

const encoder = new TextEncoder();

export async function phoneCodeKeys(secret: string): Promise<PhoneCodeKeys> {
  let raw: Uint8Array;
  try {
    raw = Uint8Array.from(atob(secret.trim()), (ch) => ch.charCodeAt(0));
  } catch {
    throw new Error('PHONE_CODE_KEY must be base64');
  }
  if (raw.length < 32) throw new Error('PHONE_CODE_KEY must be at least 32 random bytes');
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  const derive = (info: string, algorithm: HmacImportParams | AesKeyGenParams, uses: KeyUsage[]) =>
    crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode(info) },
      base,
      algorithm,
      false,
      uses,
    );
  return {
    hash: await derive('serious-ish phone code hash v1', { name: 'HMAC', hash: 'SHA-256' }, [
      'sign',
    ]),
    seal: await derive('serious-ish phone code seal v1', { name: 'AES-GCM', length: 256 }, [
      'encrypt',
      'decrypt',
    ]),
  };
}

// Six random digits, every value equally likely.
export function newCode(): string {
  const limit = 4_294_000_000; // the largest multiple of 1,000,000 below 2^32
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return String(buf[0]! % 1_000_000).padStart(6, '0');
  }
}

// What the database compares: a keyed hash of the code, bound to the number and the purpose, so a
// hash from one number is no use for another. Changing a contact (FT-066) binds it to the account and
// the step instead.
export async function hashCode(
  keys: PhoneCodeKeys,
  purpose: Purpose | 'contact',
  phone: string,
  code: string,
): Promise<string> {
  const mac = await crypto.subtle.sign(
    'HMAC',
    keys.hash,
    encoder.encode(`${purpose}:${phone}:${code}`),
  );
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Supabase's code, sealed with AES-GCM and bound to the number and purpose.
export async function sealCode(
  keys: PhoneCodeKeys,
  purpose: Purpose,
  phone: string,
  supabaseCode: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(`${purpose}:${phone}`) },
    keys.seal,
    encoder.encode(supabaseCode),
  );
  return toBase64Url(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

export async function unsealCode(
  keys: PhoneCodeKeys,
  purpose: Purpose,
  phone: string,
  sealed: string,
): Promise<string> {
  const bytes = fromBase64Url(sealed);
  const opened = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes.slice(0, 12),
      additionalData: encoder.encode(`${purpose}:${phone}`),
    },
    keys.seal,
    bytes.slice(12),
  );
  return new TextDecoder().decode(opened);
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (ch) =>
    ch.charCodeAt(0),
  );
}
