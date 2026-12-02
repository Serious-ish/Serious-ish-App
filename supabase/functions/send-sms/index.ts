// send-sms: texts sign-in codes for Supabase Auth (FT-013; Security & Access 2.4).
//
// Called only by Supabase Auth's Send SMS hook, which signs each call with SEND_SMS_HOOK_SECRET
// (Standard Webhooks). Checks the per-phone limits in the database, then texts a code of our own
// through Twilio and keeps Supabase's sealed with PHONE_CODE_KEY (FT-016; _shared/phone-code.ts).
// Supabase's sign-in check is off for this function (config.toml): the caller is Auth.

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { phoneCodeKeys } from '../_shared/phone-code.ts';
import { createSendSmsHandler, databaseCodeStore, twilioTexter } from '../_shared/send-sms.ts';

const server = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(
  createSendSmsHandler(required('SEND_SMS_HOOK_SECRET'), {
    store: databaseCodeStore(server),
    keys: await phoneCodeKeys(required('PHONE_CODE_KEY')),
    text: twilioTexter({
      accountSid: required('TWILIO_ACCOUNT_SID'),
      authToken: required('TWILIO_AUTH_TOKEN'),
      messagingServiceSid: required('TWILIO_MESSAGING_SERVICE_SID'),
    }),
  }),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
