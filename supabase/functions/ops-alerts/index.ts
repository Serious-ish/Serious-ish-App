// ops-alerts: emails queued operational alerts to the owner (FT-011; Security & Access 5.5).
//
// POST from the database's once-a-minute job (private.dispatch_ops_alerts), with
// "Authorization: Bearer <OPS_ALERTS_SECRET>". 200 { ok, sent, failed } after a pass over the
// due alerts; 401 if the secret is wrong; 500 if the queue cannot be reached (the job tries
// again next minute). A failed email stays queued and is retried with growing gaps.
//
// Supabase's sign-in check is off for this function (config.toml): the caller is the database,
// not a person, and proves itself with OPS_ALERTS_SECRET.

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import {
  createOpsAlertsHandler,
  databaseStore,
  parseRecipients,
  requireSecret,
  resendSender,
} from '../_shared/ops-alerts.ts';

const server = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(
  createOpsAlertsHandler(requireSecret('OPS_ALERTS_SECRET', Deno.env.get('OPS_ALERTS_SECRET')), {
    store: databaseStore(server),
    send: resendSender({
      apiKey: required('RESEND_API_KEY'),
      from: required('EMAIL_FROM'),
      to: parseRecipients(Deno.env.get('OPS_ALERT_EMAILS')),
    }),
    moderationUrl: required('MODERATION_BASE_URL'),
  }),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
