// Deleting files the retention worker has queued (FT-067; Security & Access 8.1, X05). Used by the
// purge-files Edge Function; runtime-neutral, so the tests run it under Node.
//
// The database decides what goes (private.run_retention_purge) and queues each file; Supabase
// blocks deleting a file from SQL, so this function deletes them through the Storage API. It
// proves the caller with RETENTION_PURGE_SECRET, takes the due files, removes them one bucket at a
// time and reports each one back. A file that is already gone counts as deleted. A failure is
// reported as a short code and retried later; the database turns repeated failures into a staff
// task and keeps the account 'purging' until the last file is gone.

import { timingSafeEqual } from './webhook.ts';

export type QueuedFile = { id: string; bucket: string; path: string; attempts: number };

export type FileQueue = {
  claim: () => Promise<QueuedFile[]>;
  complete: (id: string, errorCode: string | null) => Promise<void>;
};

// Removes the given paths from one bucket: ok, or a short failure code.
export type RemoveFiles = (
  bucket: string,
  paths: string[],
) => Promise<{ ok: true } | { ok: false; code: string }>;

export type LogEntry = {
  outcome: 'deleted' | 'failed' | 'bad_secret' | 'error';
  bucket?: string;
  count?: number;
  code?: string;
};

const BUCKETS = new Set(['photos-intake', 'photos', 'data-exports']);

export function databaseFileQueue(client: RpcClient, batch = 100): FileQueue {
  return {
    claim: async () => {
      const { data, error } = await client.rpc('claim_retention_files', { p_limit: batch });
      if (error || !Array.isArray(data)) throw new Error('claim_retention_files failed');
      return data as QueuedFile[];
    },
    complete: async (id, errorCode) => {
      const { error } = await client.rpc('complete_retention_file', {
        p_id: id,
        p_error: errorCode,
      });
      if (error) throw new Error('complete_retention_file failed');
    },
  };
}

export function storageRemover(client: StorageClient): RemoveFiles {
  return async (bucket, paths) => {
    const { error } = await client.storage.from(bucket).remove(paths);
    if (!error) return { ok: true };
    const status = (error as { statusCode?: string | number }).statusCode;
    return {
      ok: false,
      code: status ? `storage_${String(status).replace(/\D/g, '') || 'error'}` : 'storage_error',
    };
  };
}

// One pass over the due files. Returns how many were deleted and how many failed.
export async function purgeQueuedFiles(
  deps: { queue: FileQueue; remove: RemoveFiles },
  log: (entry: LogEntry) => void,
): Promise<{ deleted: number; failed: number }> {
  const files = await deps.queue.claim();
  const byBucket = new Map<string, QueuedFile[]>();
  let deleted = 0;
  let failed = 0;
  for (const file of files) {
    if (!BUCKETS.has(file.bucket)) {
      await deps.queue.complete(file.id, 'unknown_bucket');
      failed += 1;
      continue;
    }
    byBucket.set(file.bucket, [...(byBucket.get(file.bucket) ?? []), file]);
  }
  for (const [bucket, group] of byBucket) {
    let result: Awaited<ReturnType<RemoveFiles>>;
    try {
      result = await deps.remove(
        bucket,
        group.map((f) => f.path),
      );
    } catch {
      result = { ok: false, code: 'storage_unreachable' };
    }
    for (const file of group) {
      await deps.queue.complete(file.id, result.ok ? null : result.code);
    }
    if (result.ok) {
      deleted += group.length;
      log({ outcome: 'deleted', bucket, count: group.length });
    } else {
      failed += group.length;
      log({ outcome: 'failed', bucket, count: group.length, code: result.code });
    }
  }
  return { deleted, failed };
}

export function createPurgeFilesHandler(
  secret: string,
  deps: { queue: FileQueue; remove: RemoveFiles; log?: (entry: LogEntry) => void },
) {
  const log =
    deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify({ purge_files: entry })));
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    if (!timingSafeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
      log({ outcome: 'bad_secret' });
      return reply(401, { code: 'NOT_ALLOWED' });
    }
    try {
      return reply(200, { ok: true, ...(await purgeQueuedFiles(deps, log)) });
    } catch {
      log({ outcome: 'error' });
      return reply(500, { code: 'SERVER_ERROR' });
    }
  };
}

export type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

type StorageClient = {
  storage: {
    from: (bucket: string) => {
      remove: (paths: string[]) => PromiseLike<{ data: unknown; error: unknown }>;
    };
  };
};

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
