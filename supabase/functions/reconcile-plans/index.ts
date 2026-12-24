// reconcile-plans: works through the members whose plan needs checking against RevenueCat (FT-058).
// See runStoreChecks in _shared/store-plan.ts for the steps.
//
// POST from the database's once-a-minute job (private.dispatch_store_checks), with
// "Authorization: Bearer <STORE_CHECKS_SECRET>". 200 { ok, checked, saved, failed } after a pass over
// the due checks; 401 if the secret is wrong; 500 if the queue cannot be reached (the job tries again
// next minute). Supabase's sign-in check is off for this function (config.toml): the caller is the
// database, not a person.

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { requireSecret } from '../_shared/ops-alerts.ts';
import {
  createReconcilePlansHandler,
  databaseCheckQueue,
  databasePlanWriter,
  fetchStoreState,
} from '../_shared/store-plan.ts';

const server = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const secretKey = required('REVENUECAT_SECRET_API_KEY');

Deno.serve(
  createReconcilePlansHandler(
    requireSecret('STORE_CHECKS_SECRET', Deno.env.get('STORE_CHECKS_SECRET')),
    {
      queue: databaseCheckQueue(server),
      fetchState: (member) => fetchStoreState(member, secretKey),
      save: databasePlanWriter(server),
    },
  ),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
