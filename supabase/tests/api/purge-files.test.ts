// Retention file deletion (FT-067): the purge-files function against the real local database and
// storage, and with storage replaced by a stand-in for the failures. What gets queued, and when,
// is tested in SQL (supabase/tests/safety/95_retention_worker.test.sql).
//
// Run with `pnpm db:test:api` while the local stack is running.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  createPurgeFilesHandler,
  databaseFileQueue,
  purgeQueuedFiles,
  storageRemover,
  type FileQueue,
  type LogEntry,
  type QueuedFile,
} from '../../functions/_shared/purge-files.ts';
import { renderAlert, type OpsAlert } from '../../functions/_shared/ops-alerts.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/^[^{]*/, ''),
) as Record<string, string>;
const API_URL = local.API_URL!;
const SECRET_KEY = local.SECRET_KEY ?? local.SERVICE_ROLE_KEY!;

const ENV_FILE = new URL('../../functions/.env', import.meta.url);
const secrets = Object.fromEntries(
  existsSync(ENV_FILE)
    ? readFileSync(ENV_FILE, 'utf8')
        .split('\n')
        .filter((line) => /^[A-Z_]+=/.test(line))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
    : [],
);

const db = postgres(local.DB_URL!, { max: 2, onnotice: () => {} });
const server = createClient(API_URL, SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const folder = randomUUID();
const queued: string[] = [];

async function queue(bucket: string, path: string): Promise<string> {
  const [row] = await db<{ id: string }[]>`
    insert into private.retention_file_deletions (bucket, path) values (${bucket}, ${path})
    returning id`;
  queued.push(row!.id);
  return row!.id;
}

function fakeQueue(files: QueuedFile[]) {
  const completed: Array<[string, string | null]> = [];
  const store: FileQueue = {
    claim: async () => files,
    complete: async (id, code) => {
      completed.push([id, code]);
    },
  };
  return { store, completed };
}

after(async () => {
  await db`delete from private.ops_alerts
           where kind = 'retention_failed'
             and payload ->> 'failure_id' in (select f.id::text from private.retention_failures f
                                              where f.subject_id = any(${queued}::uuid[]))`;
  await db`delete from private.retention_failures where subject_id = any(${queued}::uuid[])`;
  await db`delete from private.retention_file_deletions where id = any(${queued}::uuid[])`;
  await server.storage.from('photos').remove([`${folder}/kept.jpg`]);
  await db.end();
});

describe('deleting queued files', () => {
  describe('a pass', () => {
    it('removes each bucket once and reports every file back', async () => {
      const files = [
        { id: 'a', bucket: 'photos', path: `${folder}/1.jpg`, attempts: 1 },
        { id: 'b', bucket: 'photos-intake', path: `${folder}/1.jpg`, attempts: 1 },
        { id: 'c', bucket: 'photos', path: `${folder}/2.jpg`, attempts: 1 },
      ];
      const { store, completed } = fakeQueue(files);
      const calls: Array<[string, string[]]> = [];
      const result = await purgeQueuedFiles(
        {
          queue: store,
          remove: async (bucket, paths) => {
            calls.push([bucket, paths]);
            return { ok: true };
          },
        },
        () => {},
      );
      assert.deepEqual(result, { deleted: 3, failed: 0 });
      assert.deepEqual(calls, [
        ['photos', [`${folder}/1.jpg`, `${folder}/2.jpg`]],
        ['photos-intake', [`${folder}/1.jpg`]],
      ]);
      assert.deepEqual(
        completed.map(([, code]) => code),
        [null, null, null],
      );
    });

    it('reports a failure as a short code and never touches an unknown bucket', async () => {
      const { store, completed } = fakeQueue([
        { id: 'a', bucket: 'photos', path: `${folder}/1.jpg`, attempts: 1 },
        { id: 'b', bucket: 'avatars', path: `${folder}/1.jpg`, attempts: 1 },
      ]);
      const logged: LogEntry[] = [];
      const touched: string[] = [];
      const result = await purgeQueuedFiles(
        {
          queue: store,
          remove: async (bucket) => {
            touched.push(bucket);
            throw new Error('socket hang up for sam@example.test');
          },
        },
        (entry) => logged.push(entry),
      );
      assert.deepEqual(result, { deleted: 0, failed: 2 });
      assert.deepEqual(touched, ['photos']);
      assert.deepEqual(completed, [
        ['b', 'unknown_bucket'],
        ['a', 'storage_unreachable'],
      ]);
      assert.doesNotMatch(JSON.stringify(logged), /example\.test|socket/);
    });

    it("turns storage's error into a status code, not its text", async () => {
      const remove = storageRemover({
        storage: {
          from: () => ({
            remove: async () => ({
              data: null,
              error: { statusCode: '500', message: 'secret detail' },
            }),
          }),
        },
      });
      assert.deepEqual(await remove('photos', ['x']), { ok: false, code: 'storage_500' });
    });
  });

  describe('against local storage', () => {
    before(async () => {
      const { error } = await server.storage
        .from('photos')
        .upload(`${folder}/kept.jpg`, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
          contentType: 'image/jpeg',
          upsert: true,
        });
      assert.equal(error, null);
    });

    it('deletes a queued file and its queue entry; a file already gone counts as deleted', async () => {
      const kept = await queue('photos', `${folder}/kept.jpg`);
      const missing = await queue('photos-intake', `${folder}/never-uploaded.jpg`);
      await purgeQueuedFiles(
        { queue: databaseFileQueue(server, 200), remove: storageRemover(server) },
        () => {},
      );
      const { error } = await server.storage.from('photos').download(`${folder}/kept.jpg`);
      assert.notEqual(error, null, 'the file is gone');
      const left = await db`select id from private.retention_file_deletions
                            where id in (${kept}, ${missing})`;
      assert.equal(left.length, 0);
    });

    it('a failed file stays queued, opens one staff task and emails the owner once', async () => {
      const id = await queue('photos', `${folder}/will-fail.jpg`);
      const failing = {
        queue: databaseFileQueue(server, 200),
        remove: async () => ({ ok: false as const, code: 'storage_503' }),
      };
      await purgeQueuedFiles(failing, () => {});
      await db`update private.retention_file_deletions set next_attempt_at = now() where id = ${id}`;
      await purgeQueuedFiles(failing, () => {});

      const [row] =
        await db`select attempts, last_error from private.retention_file_deletions where id = ${id}`;
      assert.deepEqual({ ...row }, { attempts: 2, last_error: 'storage_503' });
      const tasks = await db`select id, attempts, last_error from private.retention_failures
                             where step = 'file' and subject_id = ${id} and resolved_at is null`;
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]!.attempts, 2);
      const alerts = await db`select payload from private.ops_alerts
                              where kind = 'retention_failed' and payload ->> 'failure_id' = ${tasks[0]!.id}`;
      assert.equal(alerts.length, 1);
    });
  });

  describe('the owner email', () => {
    const alert = (payload: Record<string, unknown>): OpsAlert => ({
      id: randomUUID(),
      kind: 'retention_failed',
      attempts: 1,
      payload,
    });
    const at = new Date().toISOString();

    it('names the step, the code and the task, and how to retry it', () => {
      const failure = randomUUID();
      const email = renderAlert(
        alert({ failure_id: failure, step: 'account', code: 'sqlstate_p0001', at }),
        'https://m',
      )!;
      assert.equal(email.subject, 'Retention purge failed: erasing a deleted account');
      assert.match(email.text, /Code: sqlstate_p0001/);
      assert.match(email.text, new RegExp(`retry_retention_failure\\('${failure}'\\)`));
    });

    it('refuses a payload that is not what the database writes', () => {
      const ok = { failure_id: randomUUID(), step: 'file', code: 'storage_500', at };
      assert.equal(renderAlert(alert({ ...ok, step: 'everything' }), 'https://m'), null);
      assert.equal(
        renderAlert(alert({ ...ok, code: 'Storage said\nBcc: a@b.c' }), 'https://m'),
        null,
      );
      assert.equal(
        renderAlert(alert({ ...ok, failure_id: 'sam@example.test' }), 'https://m'),
        null,
      );
    });
  });

  describe('the handler', () => {
    const secret = 'b'.repeat(40);
    const handler = createPurgeFilesHandler(secret, {
      queue: { claim: async () => [], complete: async () => {} },
      remove: async () => ({ ok: true }),
      log: () => {},
    });
    const call = (auth?: string, method = 'POST') =>
      handler(
        new Request('http://local/purge-files', {
          method,
          headers: auth ? { Authorization: auth } : {},
        }),
      );

    it('refuses a caller without the secret, the server key included', async () => {
      assert.equal((await call()).status, 401);
      assert.equal((await call(`Bearer ${secret}x`)).status, 401);
      assert.equal((await call(`Bearer ${SECRET_KEY}`)).status, 401);
      assert.equal((await call(`Bearer ${secret}`, 'GET')).status, 405);
    });

    it('answers the database job with counts', async () => {
      const res = await call(`Bearer ${secret}`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, deleted: 0, failed: 0 });
    });
  });

  describe('the served function', () => {
    let served = false;
    before(async () => {
      const probe = await fetch(`${API_URL}/functions/v1/purge-files`, { method: 'POST' }).catch(
        () => null,
      );
      served = probe?.status === 401 && 'RETENTION_PURGE_SECRET' in secrets;
    });

    it('purge-files refuses a caller without the secret and serves one with it', async (t) => {
      if (!served) {
        const message = 'purge-files is not being served with supabase/functions/.env';
        if (process.env.CI) assert.fail(message);
        return t.skip(message);
      }
      const call = (auth: string) =>
        fetch(`${API_URL}/functions/v1/purge-files`, {
          method: 'POST',
          headers: { Authorization: auth },
        });
      assert.equal((await call(`Bearer ${SECRET_KEY}`)).status, 401);
      const res = await call(`Bearer ${secrets.RETENTION_PURGE_SECRET}`);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).ok, true);
    });
  });
});
