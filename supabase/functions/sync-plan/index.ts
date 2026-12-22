// sync-plan: fetch the caller's current plan from RevenueCat and save it (FT-056, FT-060;
// Security & Access 5.2). The app calls it after a purchase or a restore so the plan unlocks as
// soon as RevenueCat confirms it, without waiting for the webhook. See createSyncPlanHandler in
// _shared/store-plan.ts for the contract.
//
// Supabase's sign-in check is on (the default): only a signed-in member reaches this, and the
// member is taken from their own token, so nobody can check or change anyone else's plan.

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import {
  createSyncPlanHandler,
  databasePlanWriter,
  fetchStoreState,
} from '../_shared/store-plan.ts';

const url = required('SUPABASE_URL');
const server = createClient(url, required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const secretKey = required('REVENUECAT_SECRET_API_KEY');

Deno.serve(
  createSyncPlanHandler({
    memberFor: async (authorization) => {
      const { data, error } = await server.auth.getUser(authorization.slice('Bearer '.length));
      return error ? null : (data.user?.id ?? null);
    },
    fetchState: (member) => fetchStoreState(member, secretKey),
    save: databasePlanWriter(server),
  }),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
