// Photo screening (FT-023): request signing, the Rekognition calls and the screen-photo function
// against the real local database and storage, with Rekognition replaced by a stand-in. The
// rules, the queue and review by a person are tested in SQL (supabase/tests/storage).
//
// Run with `pnpm db:test:api` while the local stack is running.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  createScreenPhotoHandler,
  databasePhotoStore,
  rekognitionScreener,
  signAwsRequest,
  storagePhotoFiles,
  summarise,
  type ClaimedPhoto,
  type LogEntry,
  type Screener,
} from '../../functions/_shared/screen-photo.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json', '--agent', 'no'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
) as Record<string, string>;
const server = createClient(local.API_URL!, local.SECRET_KEY ?? local.SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const db = postgres(local.DB_URL!, { max: 2, onnotice: () => {} });

const credentials = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
};

describe('signing AWS requests', () => {
  // Both expected signatures come from AWS's own signer (botocore 1.39); the first is also
  // AWS's published example.
  it('matches AWS for its published example', async () => {
    const authorization = await signAwsRequest({
      method: 'GET',
      path: '/',
      query: 'Action=ListUsers&Version=2010-05-08',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        Host: 'iam.amazonaws.com',
        'X-Amz-Date': '20150830T123600Z',
      },
      body: '',
      region: 'us-east-1',
      service: 'iam',
      credentials,
    });
    assert.equal(
      authorization,
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, ' +
        'SignedHeaders=content-type;host;x-amz-date, ' +
        'Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7',
    );
  });

  it('matches AWS for a Rekognition call', async () => {
    const authorization = await signAwsRequest({
      method: 'POST',
      path: '/',
      query: '',
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        host: 'rekognition.ca-central-1.amazonaws.com',
        'x-amz-date': '20261202T100000Z',
        'x-amz-target': 'RekognitionService.DetectFaces',
      },
      body: '{"Image":{"Bytes":"AAEC"},"Attributes":["DEFAULT"]}',
      region: 'ca-central-1',
      service: 'rekognition',
      credentials,
    });
    assert.match(
      authorization,
      /Signature=a1fd564617fd6f0866da30917f665f7109af0cb1f8c6f94ca8e951d6ba663975$/,
    );
  });
});

describe('Rekognition', () => {
  type Sent = { url: string; target: string; body: Record<string, unknown> };
  const fakeAws = (reply: (target: string) => Response | Promise<Response>) => {
    const sent: Sent[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      const target = headers['x-amz-target']!;
      assert.match(
        headers.authorization!,
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/ca-central-1\/rekognition\//,
      );
      sent.push({ url, target, body: JSON.parse(String(init.body)) });
      return reply(target);
    }) as unknown as typeof fetch;
    return {
      sent,
      screen: rekognitionScreener({ ...credentials, region: 'ca-central-1' }, fetchImpl),
    };
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('calls only the two allowed actions, in Canada, and keeps only what the rules use', async () => {
    const { sent, screen } = fakeAws((target) =>
      target.endsWith('DetectModerationLabels')
        ? json(200, {
            ModerationLabels: [
              { Name: 'Swimwear or Underwear', ParentName: '', Confidence: 91.2, TaxonomyLevel: 1 },
            ],
          })
        : json(200, {
            FaceDetails: [
              {
                Confidence: 99.9,
                BoundingBox: { Width: 0.41, Height: 0.5, Left: 0.3, Top: 0.2 },
                Quality: { Sharpness: 86, Brightness: 74 },
                Landmarks: [{ Type: 'eyeLeft', X: 0.4, Y: 0.3 }],
                Pose: { Roll: 1, Yaw: 2, Pitch: 3 },
              },
            ],
          }),
    );
    const result = await screen(Uint8Array.of(0, 1, 2), 50);
    assert.deepEqual(sent.map((s) => [s.url, s.target]).sort(), [
      ['https://rekognition.ca-central-1.amazonaws.com/', 'RekognitionService.DetectFaces'],
      [
        'https://rekognition.ca-central-1.amazonaws.com/',
        'RekognitionService.DetectModerationLabels',
      ],
    ]);
    const moderation = sent.find((s) => s.target.endsWith('DetectModerationLabels'))!;
    assert.deepEqual(moderation.body, { Image: { Bytes: 'AAEC' }, MinConfidence: 50 });
    assert.deepEqual(result, {
      ok: true,
      screening: {
        labels: [{ name: 'Swimwear or Underwear', parent: '', confidence: 91.2 }],
        faces: [{ confidence: 99.9, width: 0.41, sharpness: 86, brightness: 74 }],
      },
    });
  });

  it('turns each kind of failure into a short code', async () => {
    const cases: [Response | 'network', string][] = [
      [json(400, { __type: 'InvalidImageFormatException', Message: 'bad' }), 'unreadable'],
      [json(400, { __type: 'com.amazon#ThrottlingException' }), 'rekognition_throttled'],
      [json(400, { __type: 'AccessDeniedException' }), 'rekognition_denied'],
      [json(500, { __type: 'InternalServerError' }), 'rekognition_unavailable'],
      ['network', 'rekognition_unavailable'],
    ];
    for (const [reply, code] of cases) {
      const { screen } = fakeAws(() => {
        if (reply === 'network') throw new TypeError('fetch failed');
        return reply.clone();
      });
      assert.deepEqual(await screen(Uint8Array.of(1), 50), { ok: false, code });
    }
  });

  it('copes with a reply missing what it expects', () => {
    assert.deepEqual(summarise({}, { FaceDetails: [{}] }), {
      labels: [],
      faces: [{ confidence: 0, width: 0, sharpness: 0, brightness: 0 }],
    });
  });
});

describe('the screen-photo function', () => {
  const SECRET = 's'.repeat(40);
  const memberId = randomUUID();
  const photos = { card: randomUUID(), down: randomUUID(), notJpeg: randomUUID() };
  const pathOf = (id: string) => `${memberId}/${id}.jpg`;
  const text = (value: string) => new TextEncoder().encode(value);
  const exif = text('Exif\0\0GPSLatitude 43.6532');
  const photoWithLocation = Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe1,
    0,
    exif.length + 2,
    ...exif,
    0xff,
    0xda,
    0x00,
    0x08,
    1,
    1,
    0,
    0,
    0x3f,
    0,
    0x12,
    0x34,
    0xff,
    0xd9,
  ]);

  before(async () => {
    await db`insert into auth.users (id, aud, role, email, created_at, updated_at)
             values (${memberId}, 'authenticated', 'authenticated', ${`${memberId}@example.test`}, now(), now())`;
    await db`insert into public.members (id, status) values (${memberId}, 'pending')`;
    let position = 1;
    for (const id of Object.values(photos)) {
      await db`insert into public.photos (id, member_id, storage_path, position)
               values (${id}, ${memberId}, ${pathOf(id)}, ${position++})`;
    }
    for (const [id, body] of [
      [photos.card, photoWithLocation],
      [photos.down, photoWithLocation],
      [photos.notJpeg, text('not a photo at all')],
    ] as const) {
      const { error } = await server.storage
        .from('photos-intake')
        .upload(pathOf(id), body, { contentType: 'image/jpeg' });
      if (error) throw error;
    }
    // As claim_photos_for_screening leaves them (the claim itself is tested in SQL).
    await db`update public.photos set moderation_status = 'scanning' where member_id = ${memberId}`;
    await db`insert into private.photo_screening_jobs (photo_id, attempts)
             select id, 1 from public.photos where member_id = ${memberId}`;
  });

  after(async () => {
    try {
      const paths = Object.values(photos).map(pathOf);
      await server.storage.from('photos-intake').remove(paths);
      await server.storage.from('photos').remove(paths);
      await db`delete from public.members where id = ${memberId}`;
      await db`delete from auth.users where id = ${memberId}`;
    } finally {
      await db.end();
    }
  });

  const claimOurs = (): ClaimedPhoto[] =>
    Object.values(photos).map((id, i) => ({
      photo_id: id,
      storage_path: pathOf(id),
      position: i + 1,
      min_label_confidence: 50,
    }));

  it('refuses a wrong secret and anything but POST', async () => {
    const log: LogEntry[] = [];
    const handler = createScreenPhotoHandler(SECRET, {
      store: {
        claim: async () => assert.fail('nothing is claimed'),
        record: async () => {},
        fail: async () => {},
      },
      files: storagePhotoFiles(server),
      screen: async () => assert.fail('nothing is screened'),
      log: (e) => log.push(e),
    });
    const wrong = await handler(
      new Request('http://local', { method: 'POST', headers: { authorization: 'Bearer nope' } }),
    );
    assert.equal(wrong.status, 401);
    assert.equal((await handler(new Request('http://local'))).status, 405);
    assert.deepEqual(log, [{ outcome: 'bad_secret' }]);
  });

  it('screens, cleans and decides; a Rekognition outage leaves the photo hidden for later', async () => {
    const seen: Uint8Array[] = [];
    const screen: Screener = async (image) => {
      seen.push(image);
      // The second photo meets an outage.
      if (seen.length === 2) return { ok: false, code: 'rekognition_unavailable' };
      return {
        ok: true,
        screening: {
          labels: [],
          faces: [{ confidence: 99.8, width: 0.4, sharpness: 80, brightness: 70 }],
        },
      };
    };
    const log: LogEntry[] = [];
    const handler = createScreenPhotoHandler(SECRET, {
      store: { ...databasePhotoStore(server), claim: async () => claimOurs() },
      files: storagePhotoFiles(server),
      screen,
      log: (e) => log.push(e),
    });

    const res = await handler(
      new Request('http://local', {
        method: 'POST',
        headers: { authorization: `Bearer ${SECRET}` },
      }),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, screened: 2, failed: 1 });

    const rows = await db`select id, moderation_status::text as status, rejection_reason
                          from public.photos where member_id = ${memberId}`;
    const byId = Object.fromEntries(
      rows.map((r) => [r.id, `${r.status}:${r.rejection_reason ?? ''}`]),
    );
    assert.equal(byId[photos.card], 'approved:', 'a clean card photo is approved');
    assert.equal(byId[photos.down], 'scanning:', 'during an outage the photo stays hidden');
    assert.equal(
      byId[photos.notJpeg],
      'rejected:unreadable',
      'a file that is not a photo is rejected',
    );
    const [job] =
      await db`select last_error from private.photo_screening_jobs where photo_id = ${photos.down}`;
    assert.equal(job?.last_error, 'rekognition_unavailable', 'and is tried again later');

    // Rekognition and the approved bucket only ever get the photo without its metadata.
    const decoded = new TextDecoder('latin1');
    assert.ok(seen.every((image) => !decoded.decode(image).includes('GPSLatitude')));
    const { data: copy, error } = await server.storage.from('photos').download(pathOf(photos.card));
    assert.equal(error, null);
    assert.ok(!decoded.decode(new Uint8Array(await copy!.arrayBuffer())).includes('GPSLatitude'));

    // Logs say what happened to which photo, and nothing about the member or the image.
    assert.deepEqual(log.map((e) => e.outcome).sort(), ['failed', 'screened', 'unreadable']);
    assert.ok(log.every((e) => !JSON.stringify(e).includes(memberId)));
  });
});
