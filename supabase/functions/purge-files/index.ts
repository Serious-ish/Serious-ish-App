// purge-files: deletes photo and export files the retention worker has queued (FT-067). See
// _shared/purge-files.ts for the steps.
//
// POST from the database's once-a-minute job (private.dispatch_retention_files), with
// "Authorization: Bearer <RETENTION_PURGE_SECRET>". 200 { ok, deleted, failed } after a pass over
// the due files; 401 if the secret is wrong; 500 if the queue cannot be reached (the job tries
// again next minute). Supabase's sign-in check is off for this function (config.toml): the
// caller is the database, not a person.

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { requireSecret } from '../_shared/ops-alerts.ts';
import {
  createPurgeFilesHandler,
  databaseFileQueue,
  storageRemover,
} from '../_shared/purge-files.ts';

const server = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(
  createPurgeFilesHandler(
    requireSecret('RETENTION_PURGE_SECRET', Deno.env.get('RETENTION_PURGE_SECRET')),
    { queue: databaseFileQueue(server), remove: storageRemover(server) },
  ),
);

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
