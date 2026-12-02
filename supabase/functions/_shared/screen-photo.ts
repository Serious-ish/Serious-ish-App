// Screening uploaded photos with AWS Rekognition (FT-023; TRD 7.4; Security & Access 5.3). Used by
// the screen-photo Edge Function; runtime-neutral (Web Crypto and fetch only), so the tests run it
// under Node.
//
// The database wakes the function while photos are waiting (private.dispatch_photo_screening). For
// each photo the function:
//   1. downloads the upload from the private photos-intake bucket;
//   2. removes its metadata, location included (jpeg-metadata.ts);
//   3. asks Rekognition for moderation labels and faces, the only two actions its AWS key allows;
//   4. puts the cleaned file into the private photos bucket, under the same name;
//   5. hands the results to the database, which applies the limits in app_config and decides.
// The decision is never made here, so the limits stay settings and every decision is recorded in
// one place. Anything that goes wrong leaves the photo hidden; the database tries again later.
// Logs carry the first part of the photo ID and a short code, never the image or a member ID.

import { NotAJpegError, stripJpegMetadata } from './jpeg-metadata.ts';
import { timingSafeEqual } from './webhook.ts';

export type ClaimedPhoto = {
  photo_id: string;
  storage_path: string;
  position: number;
  min_label_confidence: number;
};

// What the database is given: Rekognition's answer, cut down to what the rules use.
export type Label = { name: string; parent: string; confidence: number };
export type Face = { confidence: number; width: number; sharpness: number; brightness: number };
export type Screening = { labels: Label[]; faces: Face[] };

// A short failure code (never the provider's own text). 'unreadable' rejects the photo; anything
// else is retried.
export type ScreenResult = { ok: true; screening: Screening } | { ok: false; code: string };

export type Screener = (image: Uint8Array, minLabelConfidence: number) => Promise<ScreenResult>;

export type PhotoStore = {
  claim: () => Promise<ClaimedPhoto[]>;
  record: (photoId: string, screening: Screening | null) => Promise<void>;
  fail: (photoId: string, code: string) => Promise<void>;
};

export type PhotoFiles = {
  // The upload, or null if it is not there.
  download: (path: string) => Promise<Uint8Array | null>;
  // Writes the cleaned copy into the photos bucket; false if that failed.
  putApproved: (path: string, bytes: Uint8Array) => Promise<boolean>;
};

export type LogEntry = {
  outcome: 'screened' | 'unreadable' | 'failed' | 'bad_secret' | 'error';
  ref?: string;
  code?: string;
};

// Signing AWS requests (Signature Version 4) ---------------------------------------------------------
const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data: Uint8Array | string) =>
  hex(
    await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : data),
  );
async function hmac(key: Uint8Array | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return crypto.subtle.sign('HMAC', k, encoder.encode(data));
}

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string };

// Returns the Authorization header for a request. headers must include host and x-amz-date;
// query is the already-encoded, sorted query string ('' for none).
export async function signAwsRequest(request: {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: Uint8Array | string;
  region: string;
  service: string;
  credentials: AwsCredentials;
}): Promise<string> {
  const headers = Object.entries(request.headers)
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = headers.map(([k]) => k).join(';');
  const amzDate = headers.find(([k]) => k === 'x-amz-date')?.[1];
  if (!amzDate || !/^\d{8}T\d{6}Z$/.test(amzDate)) throw new Error('x-amz-date is required');
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${request.region}/${request.service}/aws4_request`;

  const canonical = [
    request.method,
    request.path,
    request.query,
    ...headers.map(([k, v]) => `${k}:${v}`),
    '',
    signedHeaders,
    await sha256(request.body),
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256(canonical)].join('\n');

  let key: ArrayBuffer = await hmac(
    encoder.encode(`AWS4${request.credentials.secretAccessKey}`),
    date,
  );
  for (const part of [request.region, request.service, 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));

  return `AWS4-HMAC-SHA256 Credential=${request.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

export const amzDate = (now: Date) =>
  now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

// Rekognition ---------------------------------------------------------------------------------------
function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

// Rekognition's error types, by what they mean here.
const UNREADABLE = new Set(['InvalidImageFormatException', 'ImageTooLargeException']);
const THROTTLED = new Set(['ThrottlingException', 'ProvisionedThroughputExceededException']);
const DENIED = new Set([
  'AccessDeniedException',
  'UnrecognizedClientException',
  'InvalidSignatureException',
  'ExpiredTokenException',
]);

export function rekognitionScreener(
  settings: AwsCredentials & { region: string },
  fetchImpl: typeof fetch = fetch,
  now: () => Date = () => new Date(),
): Screener {
  const host = `rekognition.${settings.region}.amazonaws.com`;

  async function call(
    action: string,
    payload: unknown,
  ): Promise<{ ok: true; body: any } | { ok: false; code: string }> {
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'content-type': 'application/x-amz-json-1.1',
      host,
      'x-amz-date': amzDate(now()),
      'x-amz-target': `RekognitionService.${action}`,
    };
    const authorization = await signAwsRequest({
      method: 'POST',
      path: '/',
      query: '',
      headers,
      body,
      region: settings.region,
      service: 'rekognition',
      credentials: settings,
    });
    let res: Response;
    try {
      res = await fetchImpl(`https://${host}/`, {
        method: 'POST',
        headers: { ...headers, authorization },
        body,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      return { ok: false, code: 'rekognition_unavailable' };
    }
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && json) return { ok: true, body: json };
    const type =
      String(json?.__type ?? '')
        .split('#')
        .pop() ?? '';
    if (UNREADABLE.has(type)) return { ok: false, code: 'unreadable' };
    if (THROTTLED.has(type) || res.status === 429)
      return { ok: false, code: 'rekognition_throttled' };
    if (DENIED.has(type) || res.status === 403) return { ok: false, code: 'rekognition_denied' };
    return {
      ok: false,
      code: res.status >= 500 ? 'rekognition_unavailable' : `rekognition_${res.status}`,
    };
  }

  return async (image, minLabelConfidence) => {
    const Image = { Bytes: base64(image) };
    const [moderation, faces] = await Promise.all([
      call('DetectModerationLabels', { Image, MinConfidence: minLabelConfidence }),
      call('DetectFaces', { Image, Attributes: ['DEFAULT'] }),
    ]);
    if (!moderation.ok) return moderation;
    if (!faces.ok) return faces;
    return { ok: true, screening: summarise(moderation.body, faces.body) };
  };
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

// Keeps only what the rules use: label names and confidence, and each face's confidence, width
// and image quality. No landmarks or anything else about the face.
export function summarise(moderation: any, faces: any): Screening {
  const labels = (Array.isArray(moderation?.ModerationLabels) ? moderation.ModerationLabels : [])
    .filter((l: any) => typeof l?.Name === 'string' && l.Name)
    .map((l: any) => ({
      name: String(l.Name).slice(0, 100),
      parent: typeof l.ParentName === 'string' ? l.ParentName.slice(0, 100) : '',
      confidence: num(l.Confidence),
    }));
  const found = (Array.isArray(faces?.FaceDetails) ? faces.FaceDetails : []).map((f: any) => ({
    confidence: num(f?.Confidence),
    width: num(f?.BoundingBox?.Width),
    sharpness: num(f?.Quality?.Sharpness),
    brightness: num(f?.Quality?.Brightness),
  }));
  return { labels, faces: found };
}

// For local development only: approves every readable photo as one clear face, without calling
// AWS. index.ts refuses to use it anywhere but the local stack.
export const localScreener: Screener = async () => ({
  ok: true,
  screening: {
    labels: [],
    faces: [{ confidence: 99.9, width: 0.4, sharpness: 90, brightness: 80 }],
  },
});

// One pass over the waiting photos --------------------------------------------------------------------
export async function screenWaitingPhotos(
  deps: { store: PhotoStore; files: PhotoFiles; screen: Screener },
  log: (entry: LogEntry) => void,
): Promise<{ screened: number; failed: number }> {
  let screened = 0;
  let failed = 0;
  for (const photo of await deps.store.claim()) {
    const ref = photo.photo_id.slice(0, 8);
    const fail = async (code: string) => {
      await deps.store.fail(photo.photo_id, code);
      failed++;
      log({ outcome: 'failed', ref, code });
    };
    const unreadable = async () => {
      await deps.store.record(photo.photo_id, null);
      screened++;
      log({ outcome: 'unreadable', ref });
    };

    const upload = await deps.files.download(photo.storage_path).catch(() => null);
    if (!upload) {
      await fail('missing_file');
      continue;
    }
    let clean: Uint8Array;
    try {
      clean = stripJpegMetadata(upload);
    } catch (error) {
      if (error instanceof NotAJpegError) await unreadable();
      else await fail('strip_failed');
      continue;
    }

    const result = await deps.screen(clean, photo.min_label_confidence);
    if (!result.ok) {
      if (result.code === 'unreadable') await unreadable();
      else await fail(result.code);
      continue;
    }
    // The cleaned copy goes in before the decision, so an approved photo always has a file to
    // show. Only approved photos are ever given a link, so a rejected one's copy is never seen.
    if (!(await deps.files.putApproved(photo.storage_path, clean).catch(() => false))) {
      await fail('storage_failed');
      continue;
    }
    await deps.store.record(photo.photo_id, result.screening);
    screened++;
    log({ outcome: 'screened', ref });
  }
  return { screened, failed };
}

// Connecting to the database and storage --------------------------------------------------------------
export type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

export function databasePhotoStore(client: RpcClient, batch = 5): PhotoStore {
  return {
    claim: async () => {
      const { data, error } = await client.rpc('claim_photos_for_screening', { p_limit: batch });
      if (error || !Array.isArray(data)) throw new Error('claim_photos_for_screening failed');
      return data as ClaimedPhoto[];
    },
    record: async (photoId, screening) => {
      const { error } = await client.rpc('record_photo_screening', {
        p_photo_id: photoId,
        p_labels: screening?.labels ?? [],
        p_faces: screening?.faces ?? [],
        p_unreadable: screening === null,
      });
      if (error) throw new Error('record_photo_screening failed');
    },
    fail: async (photoId, code) => {
      const { error } = await client.rpc('fail_photo_screening', {
        p_photo_id: photoId,
        p_error: code,
      });
      if (error) throw new Error('fail_photo_screening failed');
    },
  };
}

type StorageClient = {
  storage: {
    from: (bucket: string) => {
      download: (path: string) => PromiseLike<{ data: Blob | null; error: unknown }>;
      upload: (
        path: string,
        body: Uint8Array,
        options: { contentType: string; upsert: boolean },
      ) => PromiseLike<{ error: unknown }>;
    };
  };
};

export function storagePhotoFiles(client: StorageClient): PhotoFiles {
  return {
    download: async (path) => {
      const { data, error } = await client.storage.from('photos-intake').download(path);
      if (error || !data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
    putApproved: async (path, bytes) => {
      const { error } = await client.storage
        .from('photos')
        .upload(path, bytes, { contentType: 'image/jpeg', upsert: true });
      return !error;
    },
  };
}

// The handler ------------------------------------------------------------------------------------------
export function createScreenPhotoHandler(
  secret: string,
  deps: { store: PhotoStore; files: PhotoFiles; screen: Screener; log?: (entry: LogEntry) => void },
) {
  const log =
    deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify({ screen_photo: entry })));
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    if (!timingSafeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
      log({ outcome: 'bad_secret' });
      return reply(401, { code: 'NOT_ALLOWED' });
    }
    try {
      return reply(200, { ok: true, ...(await screenWaitingPhotos(deps, log)) });
    } catch {
      log({ outcome: 'error' });
      return reply(500, { code: 'SERVER_ERROR' });
    }
  };
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
