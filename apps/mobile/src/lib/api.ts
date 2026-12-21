import Constants from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import type { File } from 'expo-file-system';
import { z } from 'zod';

import { env } from '@/config/env';

import { isKnownCode } from './errorCatalog';
import { reportUnknownCode } from './sentry';
import { markClockStale, noteDateHeader, noteServerTime } from './serverClock';

// The one door to the server (Frontend Specification 8.3, 8.4 and 9.2). Screens never call the
// network; each feature's api/ folder calls rpc() or edge() with a Zod schema for the reply and
// gets typed data back, or an ApiError. The error carries a fixed code and the status only,
// never the server's own text, so raw messages, stack traces and secrets cannot reach a screen.
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null,
    readonly retryAfter: number | null = null,
    readonly ref: string | null = null,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

// Sign-in (FT-013) plugs the member's session in here. Until then calls go out without one.
type Session = { accessToken: () => string | null; refresh: () => Promise<boolean> };
let session: Session = { accessToken: () => null, refresh: async () => false };
export const setSession = (next: Session) => {
  session = next;
};

export const appVersion = Constants.expoConfig?.version ?? '0';

const TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 30_000; // photo uploads (9.2)
const RETRY_DELAYS_MS = [1_000, 3_000, 8_000];
// A longer wait than this is shown to the person (G03) rather than waited out.
const MAX_WAIT_S = 10;

type CallOptions<T> = {
  schema: z.ZodType<T>;
  // Reads retry after server and network failures. A write retries only when it carries the
  // client_request_id the person's action created, so a repeat can never act twice (9.2).
  kind: 'read' | 'write';
  requestId?: string;
  timeoutMs?: number;
  // Extra request headers, e.g. the install ID the code check counts (FT-016).
  headers?: Record<string, string>;
};

// A database function through Supabase REST (PostgREST).
export const rpc = <T>(name: string, args: object, options: CallOptions<T>) =>
  call(`/rest/v1/rpc/${name}`, args, options);

// An Edge Function.
export const edge = <T>(name: string, body: object, options: CallOptions<T>) =>
  call(`/functions/v1/${name}`, body, options);

// One ID per tap or message, made when the person acts and passed as requestId on every retry
// of that action, so the server acts on it once (FT-006; TRD 5 "Matching and chat").
export const newRequestId = (): string => randomUUID();

// Sets the server clock to the millisecond (FT-006). Every reply already keeps it right to
// about a second; screens that count down to a deadline call this when they open.
export async function syncServerClock(): Promise<void> {
  const sentAt = performance.now();
  const time = await rpc('server_time', {}, { schema: z.string(), kind: 'read' });
  // Postgres gives microseconds; keep milliseconds, which every JavaScript engine parses.
  noteServerTime(Date.parse(time.replace(/(\.\d{3})\d+/, '$1')), 1, sentAt, performance.now());
}

// A read straight from a table, protected by row-level security (9.4), e.g.
// read('members', 'select=status', schema).
export const read = <T>(table: string, query: string, schema: z.ZodType<T>) =>
  call(`/rest/v1/${table}?${query}`, null, { schema, kind: 'read' });

async function call<T>(path: string, args: object | null, options: CallOptions<T>): Promise<T> {
  const body = args && options.requestId ? { ...args, client_request_id: options.requestId } : args;
  return withRetries(
    () => send(path, body, options),
    options.kind === 'read' || options.requestId !== undefined,
  );
}

// A photo's bytes to the place create_photo_slot reserved for it (9.5). Each photo has its own
// path and is never overwritten, so repeating an upload cannot store it twice.
export const uploadPhoto = (
  storagePath: string,
  file: File,
  onProgress: (share: number) => void,
): Promise<void> => withRetries(() => sendPhoto(storagePath, file, onProgress), true);

async function withRetries<T>(attemptOnce: () => Promise<T>, repeatable: boolean): Promise<T> {
  const retries = repeatable ? RETRY_DELAYS_MS : [];
  let refreshed = false;
  let waited = false;
  let attempt = 0;

  for (;;) {
    try {
      return await attemptOnce();
    } catch (thrown) {
      const error = thrown as ApiError;
      // 401: refresh the session once, then ask the person to sign in again (A15).
      if (error.status === 401 && !refreshed) {
        refreshed = true;
        if (await session.refresh()) continue;
      } else if (error.status === 429 && !waited && (error.retryAfter ?? Infinity) <= MAX_WAIT_S) {
        waited = true;
        await sleep((error.retryAfter ?? 0) * 1_000);
        continue;
      } else if (transient(error) && attempt < retries.length) {
        await sleep(retries[attempt++] ?? 0);
        continue;
      }
      if (error.code && !isKnownCode(error.code)) reportUnknownCode(error);
      throw error;
    }
  }
}

export const transient = (error: ApiError) =>
  error.code === 'OFFLINE' || error.code === 'TIMEOUT' || (error.status ?? 0) >= 500;

function sessionHeaders(): Record<string, string> {
  const token = session.accessToken();
  return {
    apikey: env.supabasePublishableKey,
    'x-app-version': appVersion,
    ...(token && { Authorization: `Bearer ${token}` }),
  };
}

async function send<T>(path: string, body: object | null, options: CallOptions<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);
  const sentAt = performance.now();
  try {
    const res = await fetch(env.supabaseUrl + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
        ...sessionHeaders(),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    noteDateHeader(res.headers.get('date'), sentAt, performance.now());
    const ref = res.headers.get('sb-request-id') ?? res.headers.get('x-request-id');
    const reply: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(fixedCode(reply), res.status, retryAfter(res), ref);
    const parsed = options.schema.safeParse(reply);
    if (!parsed.success) throw new ApiError('BAD_REPLY', res.status, null, ref);
    return parsed.data;
  } catch (thrown) {
    if (thrown instanceof ApiError) throw thrown;
    // No reply: the connection may have dropped, so the next reply resets the server clock.
    markClockStale();
    throw new ApiError(controller.signal.aborted ? 'TIMEOUT' : 'OFFLINE', null);
  } finally {
    clearTimeout(timer);
  }
}

async function sendPhoto(
  storagePath: string,
  file: File,
  onProgress: (share: number) => void,
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const res = await file.upload(
      `${env.supabaseUrl}/storage/v1/object/photos-intake/${storagePath}`,
      {
        headers: { ...sessionHeaders(), 'Content-Type': 'image/jpeg', 'x-upsert': 'false' },
        mimeType: 'image/jpeg',
        sessionType: 'foreground',
        signal: controller.signal,
        onProgress: ({ bytesSent, totalBytes }) => onProgress(bytesSent / Math.max(1, totalBytes)),
      },
    );
    if (res.status >= 200 && res.status < 300) return;
    throw storageError(res.status, res.body);
  } catch (thrown) {
    if (thrown instanceof ApiError) {
      // An earlier try got through and only its reply was lost.
      if (thrown.status === 409) return;
      throw thrown;
    }
    throw new ApiError(controller.signal.aborted ? 'TIMEOUT' : 'OFFLINE', null);
  } finally {
    clearTimeout(timer);
  }
}

// Storage often replies 400 with the real status in the body ({ statusCode: '413', message }).
function storageError(httpStatus: number, body: string): ApiError {
  let reply: { statusCode?: unknown; message?: unknown } = {};
  try {
    reply = Object(JSON.parse(body));
  } catch {
    // Not JSON: go by the HTTP status.
  }
  const status = Number(reply.statusCode) || httpStatus;
  if (status === 413 || status === 415) return new ApiError('PHOTO_FILE', status);
  // An expired session arrives as 403, like a real refusal; only the first is worth a refresh.
  const expired = status === 403 && /jwt|"exp"/i.test(String(reply.message));
  return new ApiError('', expired ? 401 : status);
}

// Edge Functions reply { code: 'NOT_ALLOWED' }. Database functions raise the code as the message
// ({ code: 'PT409', message: 'POSITION_TAKEN' }). Anything else (Postgres or PostgREST text,
// numbered codes such as 23505 or PGRST116) is not one of ours and is dropped.
const FIXED = /^[A-Z]+(?:_[A-Z]+)*$/;
function fixedCode(reply: unknown): string {
  if (typeof reply !== 'object' || reply === null) return '';
  const { code, message } = reply as { code?: unknown; message?: unknown };
  for (const candidate of [code, message]) {
    if (typeof candidate === 'string' && FIXED.test(candidate)) return candidate;
  }
  return '';
}

function retryAfter(res: Response): number | null {
  const seconds = Number(res.headers.get('retry-after'));
  return res.headers.has('retry-after') && Number.isFinite(seconds) ? seconds : null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
