// Alerts to the owner (FT-011: "break-glass ... alerts the owner"; Security & Access 5.5).
// The sender runs against the real local database queue with a fake email provider; when the
// ops-alerts function is being served, its secret check is called end to end as well.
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
  createOpsAlertsHandler,
  databaseStore,
  deliverAlerts,
  MAX_ATTEMPTS,
  parseRecipients,
  renderAlert,
  requireSecret,
  resendSender,
  type Email,
  type LogEntry,
  type OpsAlert,
} from '../../functions/_shared/ops-alerts.ts';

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

const REASON = 'Moderator B cannot load the case of jane.doe@example.test';

function breakGlassAlert(overrides: Record<string, unknown> = {}): OpsAlert {
  return {
    id: randomUUID(),
    kind: 'break_glass',
    attempts: 1,
    payload: {
      grant_id: randomUUID(),
      report_id: randomUUID(),
      staff_id: randomUUID(),
      incident_id: 'INC-2026-11-26',
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      ...overrides,
    },
  };
}

describe('alerts to the owner', () => {
  after(async () => {
    await db.end();
  });

  describe('the email', () => {
    it('says which case, incident, staff account and end time, and links to the audit log', () => {
      const alert = breakGlassAlert();
      const email = renderAlert(alert, 'https://moderation.example.test/')!;
      assert.match(email.subject, /^Break-glass access started on case [0-9a-f]{8}$/);
      for (const value of ['report_id', 'staff_id', 'incident_id'] as const) {
        assert.ok(email.text.includes(String(alert.payload[value])), value);
      }
      assert.ok(email.text.includes('https://moderation.example.test/audit'));
      assert.equal(email.idempotencyKey, `ops-alert-${alert.id}`);
    });

    it('never carries the reason or anything not in the alert', () => {
      const email = renderAlert(breakGlassAlert({ reason: REASON }), 'https://m.example.test')!;
      assert.ok(!email.text.includes('jane.doe') && !email.subject.includes('jane.doe'));
    });

    it('refuses a payload that is not what the database writes', () => {
      assert.equal(
        renderAlert(breakGlassAlert({ incident_id: 'x\nBcc: a@b.c' }), 'https://m'),
        null,
      );
      assert.equal(renderAlert(breakGlassAlert({ report_id: 'not-a-case' }), 'https://m'), null);
    });

    it('warns when sign-in texts spike, with counts only (FT-016)', () => {
      const spike = (payload: Record<string, unknown>): OpsAlert => ({
        id: randomUUID(),
        kind: 'sms_spike',
        attempts: 1,
        payload,
      });
      const at = new Date().toISOString();
      const email = renderAlert(spike({ sent_last_hour: 140, threshold: 100, at }), 'https://m')!;
      assert.equal(email.subject, 'Sign-in texts reached 140 in an hour');
      assert.match(email.text, /Threshold: 100/);
      assert.doesNotMatch(email.text, /\+?1?416/);
      assert.equal(
        renderAlert(spike({ sent_last_hour: '140\nBcc: a@b.c', threshold: 100, at }), 'https://m'),
        null,
      );
    });
  });

  describe('sending', () => {
    it('posts to Resend with the key, the recipients and an idempotency key', async () => {
      const calls: [string, RequestInit][] = [];
      const send = resendSender(
        { apiKey: 're_test', from: 'alerts@example.test', to: ['owner@example.test'] },
        async (url, init) => {
          calls.push([String(url), init!]);
          return new Response('{}', { status: 200 });
        },
      );
      const email = renderAlert(breakGlassAlert(), 'https://m.example.test')!;
      assert.deepEqual(await send(email), { ok: true });
      const [url, init] = calls[0]!;
      const headers = init.headers as Record<string, string>;
      assert.equal(url, 'https://api.resend.com/emails');
      assert.equal(headers.Authorization, 'Bearer re_test');
      assert.equal(headers['Idempotency-Key'], email.idempotencyKey);
      assert.deepEqual(JSON.parse(String(init.body)).to, ['owner@example.test']);
    });

    it("reports a failure as a short code, never the provider's text", async () => {
      const refused = resendSender(
        { apiKey: 'k', from: 'f@x.y', to: ['o@x.y'] },
        async () => new Response('{"message":"The from address is not verified"}', { status: 403 }),
      );
      const offline = resendSender({ apiKey: 'k', from: 'f@x.y', to: ['o@x.y'] }, async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      });
      const email = renderAlert(breakGlassAlert(), 'https://m')!;
      assert.deepEqual(await refused(email), { ok: false, code: 'http_403' });
      assert.deepEqual(await offline(email), { ok: false, code: 'network' });
    });

    it('logs a failed try as failed, and only the last one as gave_up (R06)', async () => {
      const alerts = [
        { ...breakGlassAlert(), attempts: 1 },
        { ...breakGlassAlert(), attempts: MAX_ATTEMPTS },
      ];
      const logs: LogEntry[] = [];
      const store = { claim: async () => alerts, complete: async () => {} };
      await deliverAlerts(
        store,
        async () => ({ ok: false, code: 'network' }),
        'https://m',
        (e) => logs.push(e),
      );
      assert.deepEqual(
        logs.map((e) => e.outcome),
        ['failed', 'gave_up'],
      );
    });

    it('needs a long secret and at least one recipient to start', () => {
      assert.throws(() => requireSecret('OPS_ALERTS_SECRET', 'short'));
      assert.throws(() => parseRecipients(''));
      assert.throws(() => parseRecipients('owner@example.test, not-an-address'));
      assert.deepEqual(parseRecipients('a@x.test, b@x.test'), ['a@x.test', 'b@x.test']);
    });
  });

  describe('the queue in the database', () => {
    async function queue(payload: OpsAlert['payload']) {
      const [row] = await db`
        insert into private.ops_alerts (kind, payload) values ('break_glass', ${db.json(payload as never)})
        returning id`;
      return row!.id as string;
    }
    async function state(id: string) {
      const [row] = await db`
        select attempts, sent_at is not null as sent, last_error from private.ops_alerts where id = ${id}`;
      return row;
    }

    it('a due alert is emailed once and marked sent', async () => {
      const id = await queue(breakGlassAlert().payload);
      const sent: Email[] = [];
      const logs: LogEntry[] = [];
      const counts = await deliverAlerts(
        databaseStore(server),
        async (email) => {
          sent.push(email);
          return { ok: true };
        },
        'https://m.example.test',
        (entry) => logs.push(entry),
      );
      assert.ok(counts.sent >= 1);
      assert.ok(sent.some((e) => e.idempotencyKey === `ops-alert-${id}`));
      assert.deepEqual(await state(id), { attempts: 1, sent: true, last_error: null });
      // Logs hold an outcome and a short reference only.
      for (const entry of logs) {
        assert.deepEqual(
          Object.keys(entry).filter((k) => !['outcome', 'ref', 'code'].includes(k)),
          [],
        );
      }
    });

    it('a failed email stays queued with its code and is retried later, not straight away', async () => {
      const id = await queue(breakGlassAlert().payload);
      const failing = async () => ({ ok: false as const, code: 'http_500' });
      await deliverAlerts(databaseStore(server), failing, 'https://m', () => {});
      assert.deepEqual(await state(id), { attempts: 1, sent: false, last_error: 'http_500' });
      await deliverAlerts(databaseStore(server), failing, 'https://m', () => {});
      assert.equal((await state(id))!.attempts, 1);
    });

    it('the last try logs gave_up, and the alert is not handed out again', async () => {
      const id = await queue(breakGlassAlert().payload);
      await db`update private.ops_alerts set attempts = ${MAX_ATTEMPTS - 1} where id = ${id}`;
      const failing = async () => ({ ok: false as const, code: 'http_500' });
      const logs: LogEntry[] = [];
      await deliverAlerts(databaseStore(server), failing, 'https://m', (entry) => logs.push(entry));
      assert.deepEqual(await state(id), {
        attempts: MAX_ATTEMPTS,
        sent: false,
        last_error: 'http_500',
      });
      assert.ok(logs.some((e) => e.outcome === 'gave_up' && e.ref === id.slice(0, 8)));
      await db`update private.ops_alerts set next_attempt_at = now() where id = ${id}`;
      await deliverAlerts(databaseStore(server), failing, 'https://m', () => {});
      assert.equal((await state(id))!.attempts, MAX_ATTEMPTS);
    });

    it('a payload the email cannot be made from is marked, not sent', async () => {
      const id = await queue({ report_id: 'broken' });
      await deliverAlerts(
        databaseStore(server),
        async () => ({ ok: true }),
        'https://m',
        () => {},
      );
      assert.deepEqual(await state(id), { attempts: 1, sent: false, last_error: 'bad_payload' });
    });
  });

  describe('the handler', () => {
    const secret = 'a'.repeat(40);
    const handler = createOpsAlertsHandler(secret, {
      store: { claim: async () => [], complete: async () => {} },
      send: async () => ({ ok: true }),
      moderationUrl: 'https://m',
      log: () => {},
    });
    const call = (auth?: string, method = 'POST') =>
      handler(
        new Request('http://local/ops-alerts', {
          method,
          headers: auth ? { Authorization: auth } : {},
        }),
      );

    it('refuses a caller without the secret, a member token included', async () => {
      assert.equal((await call()).status, 401);
      assert.equal((await call(`Bearer ${secret}x`)).status, 401);
      assert.equal((await call(`Bearer ${SECRET_KEY}`)).status, 401);
      assert.equal((await call(`Bearer ${secret}`, 'GET')).status, 405);
    });

    it('answers the database job with counts', async () => {
      const res = await call(`Bearer ${secret}`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, sent: 0, failed: 0 });
    });
  });

  describe('the served function', () => {
    let served = false;
    before(async () => {
      const probe = await fetch(`${API_URL}/functions/v1/ops-alerts`, { method: 'POST' }).catch(
        () => null,
      );
      served = probe?.status === 401 && 'OPS_ALERTS_SECRET' in secrets;
    });

    it('ops-alerts refuses a caller without the secret and serves one with it', async (t) => {
      if (!served) {
        const message = 'ops-alerts is not being served with supabase/functions/.env';
        if (process.env.CI) assert.fail(message);
        return t.skip(message);
      }
      const call = (auth: string) =>
        fetch(`${API_URL}/functions/v1/ops-alerts`, {
          method: 'POST',
          headers: { Authorization: auth },
        });
      assert.equal((await call(`Bearer ${SECRET_KEY}`)).status, 401);
      // Nothing is due here, so the fake provider key is never used.
      await db`update private.ops_alerts set sent_at = now() where sent_at is null`;
      const res = await call(`Bearer ${secrets.OPS_ALERTS_SECRET}`);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).ok, true);
    });
  });
});
