// check-event-links: opens event booking links the database has queued (FT-061). See
// _shared/event-links.ts for the steps.
//
// POST from the database's once-a-minute job (private.dispatch_event_link_checks), with
// "Authorization: Bearer <EVENT_LINKS_SECRET>". 200 { ok, checked, blocked } after a pass over the
// due links; 401 if the secret is wrong; 500 if the queue cannot be reached (the job tries again
// next minute). Supabase's sign-in check is off for this function (config.toml): the caller is the
// database, not a person.

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { requireSecret } from '../_shared/ops-alerts.ts';
import { createCheckEventLinksHandler, databaseLinkQueue } from '../_shared/event-links.ts';

const server = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(
  createCheckEventLinksHandler(
    requireSecret('EVENT_LINKS_SECRET', Deno.env.get('EVENT_LINKS_SECRET')),
    { queue: databaseLinkQueue(server) },
  ),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
