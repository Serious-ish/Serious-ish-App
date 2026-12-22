// revenuecat-webhook: purchase and renewal events from RevenueCat (FT-010, FT-056; TRD 5;
// Security & Access 5.2, S02, S03).
//
// POST from RevenueCat with the Authorization header set in its dashboard.
// 200 { ok: true } once the event is recorded (new, repeated, old or out of order) and the
// member's current plan has been fetched from RevenueCat and saved; 401 if the header is wrong;
// 422 if the body is not an event; 500 so RevenueCat retries.
//
// Supabase's sign-in check is off for this function (config.toml): RevenueCat has no member
// token, and a member's token must never count as proof. The event itself never sets a plan:
// after recording it, the function asks RevenueCat for the current state of every member the
// event names (the buyer, and for a transfer the members it moved between) and saves that
// (_shared/store-plan.ts, public.apply_store_state).

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { createWebhookHandler, databaseRecorder } from '../_shared/webhook.ts';
import { revenueCat } from '../_shared/webhook-providers.ts';
import {
  databaseCheckRequester,
  databasePlanWriter,
  fetchStoreState,
  storeSync,
} from '../_shared/store-plan.ts';

const server = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const secretKey = required('REVENUECAT_SECRET_API_KEY');
const sync = storeSync({
  fetchState: (member) => fetchStoreState(member, secretKey),
  save: databasePlanWriter(server),
  requestCheck: databaseCheckRequester(server),
});

Deno.serve(
  createWebhookHandler(revenueCat(Deno.env.get('REVENUECAT_WEBHOOK_AUTH')), {
    record: databaseRecorder(server),
    afterRecord: (event) => sync([event.subject, ...(event.alsoAffects ?? [])], event.id),
  }),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
