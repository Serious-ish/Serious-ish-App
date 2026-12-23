// Event booking link checks (FT-061): the check-event-links function's steps, and a pass against
// the real local database with the network replaced by a stand-in. What the database accepts and
// when an event shows is tested in SQL (supabase/tests/safety/99_host_vetting.test.sql).
//
// Run with `pnpm db:test:api` while the local stack is running.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  classify,
  createCheckEventLinksHandler,
  databaseLinkQueue,
  openLink,
  type LinkResult,
} from '../../functions/_shared/event-links.ts';
import { renderAlert } from '../../functions/_shared/ops-alerts.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/^[^{]*/, ''),
) as Record<string, string>;
const db = postgres(local.DB_URL!, { max: 2, onnotice: () => {} });
const server = createClient(local.API_URL!, local.SECRET_KEY ?? local.SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const SECRET = 'x'.repeat(40);
const DOMAIN = `links-${randomUUID().slice(0, 8)}.test-events.ca`;
let host: string;
const events: string[] = [];

const respond = (status: number, init: ResponseInit = {}) =>
  (async () => new Response(status === 204 ? null : 'page', { status, ...init })) as typeof fetch;

describe('opening a link', () => {
  it('classifies what a site answers', () => {
    assert.equal(classify(200), 'ok');
    assert.equal(classify(301), 'redirect');
    assert.equal(classify(308), 'redirect');
    assert.equal(classify(404), 'broken');
    assert.equal(classify(410), 'broken');
    for (const s of [401, 403, 429, 500, 503]) assert.equal(classify(s), 'unreachable');
  });

  it('does not follow redirects, and has a time limit', async () => {
    let seen: RequestInit | undefined;
    const doFetch = (async (_url: string, init: RequestInit) => {
      seen = init;
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://elsewhere.example' },
      });
    }) as typeof fetch;
    assert.deepEqual(await openLink('https://www.eventbrite.ca/e/1', doFetch), {
      outcome: 'redirect',
      httpStatus: 302,
      error: null,
    });
    assert.equal(seen?.redirect, 'manual');
    assert.ok(seen?.signal instanceof AbortSignal);
  });

  it('a site that does not answer in time is unreachable, not broken', async () => {
    const slow = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) =>
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
      )) as typeof fetch;
    assert.deepEqual(await openLink('https://www.eventbrite.ca/e/1', slow, 20), {
      outcome: 'unreachable',
      httpStatus: null,
      error: 'timeout',
    });
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    assert.equal((await openLink('https://www.eventbrite.ca/e/1', down)).error, 'network');
  });

  it('never opens anything but plain HTTPS', async () => {
    let called = false;
    const doFetch = (async () => {
      called = true;
      return new Response('page');
    }) as typeof fetch;
    assert.equal((await openLink('http://www.eventbrite.ca/e/1', doFetch)).outcome, 'broken');
    assert.equal((await openLink('https://a:b@www.eventbrite.ca/e/1', doFetch)).outcome, 'broken');
    assert.equal(called, false);
    assert.equal((await openLink('https://www.eventbrite.ca/e/1', respond(200))).outcome, 'ok');
  });
});

describe('check-event-links against the database', () => {
  before(async () => {
    await db`insert into private.link_sites (domain) values (${DOMAIN})`;
    const [row] = await db<{ id: string }[]>`
      insert into public.hosts (public_name) values ('Link test host') returning id`;
    host = row!.id;
  });
  after(async () => {
    await db`delete from private.ops_alerts where payload ->> 'event_id' = any(${events})`;
    await db`delete from public.events where id = any(${events})`;
    await db`delete from public.hosts where id = ${host}`;
    await db`delete from private.link_sites where domain = ${DOMAIN}`;
    await db.end();
  });

  async function addEvent(path: string): Promise<string> {
    const [row] = await db<{ id: string }[]>`
      insert into public.events (host_id, title, description, category, starts_at, ends_at,
                                 venue_name, area_label, organizer_url)
      values (${host}, 'Trivia', 'Teams of four.', 'social', now() + interval '2 days',
              now() + interval '2 days 2 hours', 'The Pub', 'Leslieville',
              ${`https://www.${DOMAIN}${path}`})
      returning id`;
    events.push(row!.id);
    return row!.id;
  }
  const status = async (id: string) =>
    (
      await db<{ link_status: string }[]>`select link_status from public.events where id = ${id}`
    )[0]!.link_status;

  function handler(answers: Record<string, LinkResult>) {
    return createCheckEventLinksHandler(SECRET, {
      queue: databaseLinkQueue(server, 50),
      // Only this test's links are answered; any other queued link is left as it was.
      open: async (url) =>
        answers[new URL(url).pathname] ?? { outcome: 'unreachable', httpStatus: null, error: 'x' },
      log: () => {},
    });
  }
  const call = (h: (req: Request) => Promise<Response>, auth = `Bearer ${SECRET}`) =>
    h(
      new Request('http://local/check-event-links', {
        method: 'POST',
        headers: { authorization: auth },
      }),
    );

  it('refuses a wrong secret and anything but POST', async () => {
    const h = handler({});
    assert.equal((await call(h, 'Bearer nope')).status, 401);
    assert.equal((await h(new Request('http://local/', { method: 'GET' }))).status, 405);
  });

  it('marks a good link ok and blocks a redirect, warning staff once', async () => {
    const good = await addEvent('/good');
    const moved = await addEvent('/moved');
    const res = await call(
      handler({
        '/good': { outcome: 'ok', httpStatus: 200, error: null },
        '/moved': { outcome: 'redirect', httpStatus: 301, error: null },
      }),
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; blocked: number };
    assert.equal(body.ok, true);
    assert.ok(body.blocked >= 1);
    assert.equal(await status(good), 'ok');
    assert.equal(await status(moved), 'blocked');

    const alerts = await db<{ id: string; payload: Record<string, unknown> }[]>`
      select id, payload from private.ops_alerts
       where kind = 'event_link_blocked' and payload ->> 'event_id' = ${moved}`;
    assert.equal(alerts.length, 1);
    const email = renderAlert(
      { id: alerts[0]!.id, kind: 'event_link_blocked', payload: alerts[0]!.payload, attempts: 0 },
      'https://moderation.example',
    );
    assert.match(email!.subject, /booking link blocked/);
    assert.match(email!.text, /different page/);
    assert.ok(!email!.text.includes(DOMAIN), 'the email never carries the link');
  });

  it('a site that does not answer stays pending and is tried again', async () => {
    const flaky = await addEvent('/flaky');
    await call(handler({ '/flaky': { outcome: 'unreachable', httpStatus: 503, error: null } }));
    assert.equal(await status(flaky), 'pending');
    const [check] = await db<{ attempts: number; last_error: string; due_later: boolean }[]>`
      select attempts, last_error, next_attempt_at > now() as due_later
        from private.event_link_checks where event_id = ${flaky}`;
    assert.deepEqual({ ...check }, { attempts: 1, last_error: 'http_503', due_later: true });
  });
});
