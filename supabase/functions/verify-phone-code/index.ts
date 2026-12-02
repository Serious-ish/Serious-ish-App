// verify-phone-code: checks a phone code and signs the member in (FT-016 part two; Security &
// Access 2.4). Five tries per code, wrong codes limited per network and app install, then
// Supabase Auth starts the session with its own code, which only the server ever sees.
//
// Called by the app with the publishable key (and, when adding a phone, the account's session).
// Supabase's sign-in check is off for this function (config.toml): a sign-in has no session yet.
// Needs PHONE_CODE_KEY (shared with send-sms) and a secret API key, which Supabase provides; the
// secret key lets Supabase Auth count the member's own address (Sb-Forwarded-For).

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { phoneCodeKeys } from '../_shared/phone-code.ts';
import {
  createVerifyPhoneCodeHandler,
  databaseCodeChecker,
  supabaseAuthApi,
} from '../_shared/verify-phone-code.ts';

const url = required('SUPABASE_URL');
const secretKey = secretApiKey();

const server = createClient(url, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Supabase's test numbers (digits, comma-separated) for local and staging only. Never set in
// production, where every number gets a real text.
const testNumbers = new Set(
  (Deno.env.get('PHONE_TEST_NUMBERS') ?? '')
    .split(',')
    .map((n) => n.trim().replace(/^\+/, ''))
    .filter((n) => /^1[0-9]{10}$/.test(n)),
);

Deno.serve(
  createVerifyPhoneCodeHandler({
    keys: await phoneCodeKeys(required('PHONE_CODE_KEY')),
    codes: databaseCodeChecker(server),
    auth: supabaseAuthApi({ url, secretKey }),
    testNumbers,
  }),
);

// Supabase gives Edge Functions their project's secret keys as JSON (SUPABASE_SECRET_KEYS). The
// legacy service-role key won't do: Supabase Auth reads Sb-Forwarded-For only with a secret key.
function secretApiKey(): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>;
    const key = keys.default ?? Object.values(keys)[0];
    if (typeof key === 'string' && key.startsWith('sb_secret_')) return key;
  } catch {
    // Falls through to the error below.
  }
  throw new Error('Missing a secret API key (SUPABASE_SECRET_KEYS)');
}

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
