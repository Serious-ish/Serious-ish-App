// Opening event booking links (FT-061; Security & Access E02, S19). Used by the check-event-links
// Edge Function; runtime-neutral, so the tests run it under Node.
//
// The database decides which links are due (a new or changed link, or the nightly recheck of
// published events) and whether a link is safe on paper: HTTPS, no password in it, on a site
// staff approved. This function opens each one, without following redirects, and reports what it
// got back. A redirect or a page that is gone blocks the link at once; a site that does not answer
// is tried again a few times first. Blocking hides the event and emails staff.

import { timingSafeEqual } from './webhook.ts';

export type QueuedLink = { event_id: string; url: string; attempts: number };

export type LinkResult = {
  outcome: 'ok' | 'redirect' | 'broken' | 'unreachable';
  httpStatus: number | null;
  error: string | null;
};

export type LinkQueue = {
  claim: () => Promise<QueuedLink[]>;
  complete: (link: QueuedLink, result: LinkResult) => Promise<string>;
};

export type LogEntry = {
  outcome: LinkResult['outcome'] | 'bad_secret' | 'error';
  ref?: string;
  status?: number | null;
};

export const OPEN_TIMEOUT_MS = 10_000;

// What an answer means for a booking link.
export function classify(status: number): LinkResult['outcome'] {
  if (status >= 200 && status < 300) return 'ok';
  if (status >= 300 && status < 400) return 'redirect';
  // Sign-in walls, bot checks, rate limits and server errors may clear up: try again later.
  if (status === 401 || status === 403 || status === 429 || status >= 500) return 'unreachable';
  return 'broken';
}

// Opens one link once, without following redirects or reading the page.
export async function openLink(
  url: string,
  doFetch: typeof fetch = fetch,
  timeoutMs = OPEN_TIMEOUT_MS,
): Promise<LinkResult> {
  // The database has checked the site; this only refuses anything that is not plain HTTPS.
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { outcome: 'broken', httpStatus: null, error: 'malformed' };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { outcome: 'broken', httpStatus: null, error: 'not_https' };
  }
  let res: Response;
  try {
    res = await doFetch(parsed.href, {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'text/html', 'User-Agent': 'Serious-ish link check' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = (error as { name?: string }).name;
    return {
      outcome: 'unreachable',
      httpStatus: null,
      error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
    };
  }
  await res.body?.cancel().catch(() => {});
  // Browsers hide a manual redirect's status; servers do not, but either way it is a redirect.
  if (res.type === 'opaqueredirect') return { outcome: 'redirect', httpStatus: null, error: null };
  return { outcome: classify(res.status), httpStatus: res.status, error: null };
}

export function databaseLinkQueue(client: RpcClient, batch = 20): LinkQueue {
  return {
    claim: async () => {
      const { data, error } = await client.rpc('claim_event_link_checks', { p_limit: batch });
      if (error || !Array.isArray(data)) throw new Error('claim_event_link_checks failed');
      return data as QueuedLink[];
    },
    complete: async (link, result) => {
      const { data, error } = await client.rpc('complete_event_link_check', {
        p_event: link.event_id,
        p_url: link.url,
        p_outcome: result.outcome,
        p_http_status: result.httpStatus,
        p_error: result.error,
      });
      if (error) throw new Error('complete_event_link_check failed');
      return String(data);
    },
  };
}

// One pass over the due links. Returns how many were opened and how many are now blocked.
export async function checkQueuedLinks(
  deps: { queue: LinkQueue; open?: (url: string) => Promise<LinkResult> },
  log: (entry: LogEntry) => void,
): Promise<{ checked: number; blocked: number }> {
  const open = deps.open ?? ((url: string) => openLink(url));
  const links = await deps.queue.claim();
  let blocked = 0;
  for (const link of links) {
    const result = await open(link.url);
    const status = await deps.queue.complete(link, result);
    if (status === 'blocked') blocked += 1;
    log({ outcome: result.outcome, ref: link.event_id.slice(0, 8), status: result.httpStatus });
  }
  return { checked: links.length, blocked };
}

export function createCheckEventLinksHandler(
  secret: string,
  deps: {
    queue: LinkQueue;
    open?: (url: string) => Promise<LinkResult>;
    log?: (entry: LogEntry) => void;
  },
) {
  const log =
    deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify({ check_event_links: entry })));
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    if (!timingSafeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
      log({ outcome: 'bad_secret' });
      return reply(401, { code: 'NOT_ALLOWED' });
    }
    try {
      return reply(200, { ok: true, ...(await checkQueuedLinks(deps, log)) });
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

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
