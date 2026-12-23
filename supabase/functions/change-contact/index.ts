// change-contact: a member changes the phone or email on their account (FT-066; Security & Access
// 2.4 and 2.5). See _shared/change-contact.ts for the four calls.
//
// Supabase's sign-in check is on, and the account and session come from the caller's own token.
// Needs PHONE_CODE_KEY, the Twilio values (as send-sms) and Resend's (as ops-alerts).

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { createChangeContactHandler, databaseContactStore } from '../_shared/change-contact.ts';
import { resendSender } from '../_shared/ops-alerts.ts';
import { phoneCodeKeys } from '../_shared/phone-code.ts';
import { twilioTexter } from '../_shared/send-sms.ts';

const server = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const resend = { apiKey: required('RESEND_API_KEY'), from: required('EMAIL_FROM') };

Deno.serve(
  createChangeContactHandler({
    keys: await phoneCodeKeys(required('PHONE_CODE_KEY')),
    store: databaseContactStore(server),
    userFor: async (token) => {
      const { data, error } = await server.auth.getUser(token);
      return error || !data.user ? null : { id: data.user.id, phone: data.user.phone || null };
    },
    text: twilioTexter({
      accountSid: required('TWILIO_ACCOUNT_SID'),
      authToken: required('TWILIO_AUTH_TOKEN'),
      messagingServiceSid: required('TWILIO_MESSAGING_SERVICE_SID'),
    }),
    email: (to, email) => resendSender({ ...resend, to: [to] })(email),
    // Local and staging only, as for verify-phone-code. Never set in production.
    testNumbers: new Set(
      (Deno.env.get('PHONE_TEST_NUMBERS') ?? '')
        .split(',')
        .map((n) => n.trim().replace(/^\+/, ''))
        .filter((n) => /^1[0-9]{10}$/.test(n)),
    ),
  }),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
