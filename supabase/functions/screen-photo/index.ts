// screen-photo: screens uploaded photos with AWS Rekognition before anyone else can see them
// (FT-023). See _shared/screen-photo.ts for the steps.
//
// POST from the database's job (private.dispatch_photo_screening), with
// "Authorization: Bearer <PHOTO_SCREENING_SECRET>". 200 { ok, screened, failed } after a pass over
// the waiting photos; 401 if the secret is wrong; 500 if the database cannot be reached (the job
// tries again). Supabase's sign-in check is off for this function (config.toml): the caller is
// the database, not a person.
//
// Rekognition runs in Canada (Central) only. On the local stack, PHOTO_SCREENING_LOCAL=approve_all
// approves every readable photo without calling AWS; it is refused anywhere else.

import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

import { requireSecret } from '../_shared/ops-alerts.ts';
import {
  createScreenPhotoHandler,
  databasePhotoStore,
  localScreener,
  rekognitionScreener,
  storagePhotoFiles,
  type Screener,
} from '../_shared/screen-photo.ts';

const REGION = 'ca-central-1';
const supabaseUrl = required('SUPABASE_URL');
const server = createClient(supabaseUrl, required('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(
  createScreenPhotoHandler(
    requireSecret('PHOTO_SCREENING_SECRET', Deno.env.get('PHOTO_SCREENING_SECRET')),
    { store: databasePhotoStore(server), files: storagePhotoFiles(server), screen: screener() },
  ),
);

function screener(): Screener {
  if (Deno.env.get('PHOTO_SCREENING_LOCAL') === 'approve_all') {
    const host = new URL(supabaseUrl).hostname;
    if (!['kong', 'localhost', '127.0.0.1', 'host.docker.internal'].includes(host)) {
      throw new Error('PHOTO_SCREENING_LOCAL is only allowed on the local stack');
    }
    return localScreener;
  }
  if ((Deno.env.get('AWS_REGION') ?? REGION) !== REGION) {
    throw new Error(`AWS_REGION must be ${REGION}: photos are screened in Canada only`);
  }
  return rekognitionScreener({
    accessKeyId: required('AWS_ACCESS_KEY_ID'),
    secretAccessKey: required('AWS_SECRET_ACCESS_KEY'),
    region: REGION,
  });
}

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment value ${name}`);
  return value;
}
