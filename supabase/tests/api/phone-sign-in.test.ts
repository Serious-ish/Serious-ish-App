// Phone sign-up and sign-in (FT-013 acceptance criteria; Security & Access 2.3, 2.4, A01 to A08).
// The send-sms handler runs against the real local database with a fake Twilio; the full path
// (app -> Supabase Auth -> Send SMS hook -> send-sms) runs against the local stack.
//
// Run with `pnpm db:test:api` while the local stack is running and the functions are served.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  createSendSmsHandler,
  databaseCodeStore,
  smsBody,
  twilioTexter,
  verifyHookSignature,
  type LogEntry,
  type SendResult,
} from '../../functions/_shared/send-sms.ts';
import { phoneCodeKeys } from '../../functions/_shared/phone-code.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/^[^{]*/, ''),
) as Record<string, string>;
const API_URL = local.API_URL!;
const SECRET_KEY = local.SECRET_KEY ?? local.SERVICE_ROLE_KEY!;
const PUBLISHABLE_KEY = local.PUBLISHABLE_KEY ?? local.ANON_KEY!;

const db = postgres(local.DB_URL!, { max: 2, onnotice: () => {} });
const server = createClient(API_URL, SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const signedOut = () =>
  createClient(API_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

const HOOK_SECRET = `v1,whsec_${Buffer.from('a'.repeat(32)).toString('base64')}`;
const CODE_KEYS = await phoneCodeKeys(Buffer.alloc(32, 7).toString('base64'));

// Signs a body the way Supabase Auth signs its hook calls (Standard Webhooks).
function signed(body: string, at = Math.floor(Date.now() / 1000), secret = HOOK_SECRET) {
  const id = `msg_${randomUUID()}`;
  const key = Buffer.from(secret.replace(/^v1,whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${at}.${body}`).digest('base64');
  return new Request('http://local/send-sms', {
    method: 'POST',
    headers: {
      'webhook-id': id,
      'webhook-timestamp': String(at),
      'webhook-signature': `v1,${signature}`,
      'content-type': 'application/json',
    },
    body,
  });
}

async function newPhoneUser(phone: string) {
  const id = randomUUID();
  await db`insert into auth.users (id, aud, role, phone, created_at, updated_at)
           values (${id}, 'authenticated', 'authenticated', ${phone}, now(), now())`;
  return id;
}

const hookBody = (userId: string, phone: string, otp = '482913') =>
  JSON.stringify({ user: { id: userId, phone }, sms: { otp } });

// The fictional 555-01xx numbers belong to these tests; earlier runs' accounts are removed. 0104 to
// 0106 belong to the name and email test, and 0109, 0110 and 0120 to 0123 to the code-tries test
// (phone-code-tries.test.ts), which run at the same time.
const OTHER_TEST = [
  '14165550104',
  '14165550105',
  '14165550106',
  '14165550109',
  '14165550110',
  '14165550120',
  '14165550121',
  '14165550122',
  '14165550123',
];
async function clearTestNumbers() {
  await db`delete from public.members where id in (select id from auth.users
             where phone like '1416555%' and phone <> all(${OTHER_TEST}))`;
  await db`delete from auth.users where phone like '1416555%' and phone <> all(${OTHER_TEST})`;
}

describe('phone sign-in', () => {
  before(clearTestNumbers);
  after(async () => {
    await clearTestNumbers();
    await db.end();
  });

  describe('the text', () => {
    it('starts with the code so the phone can suggest it, and says when it expires', () => {
      assert.match(
        smsBody('482913'),
        /^482913 is your Serious-ish code\. It expires in 5 minutes\./,
      );
    });

    it('posts to Twilio with a Messaging Service and reports failures as a short code', async () => {
      const calls: [string, RequestInit][] = [];
      const text = twilioTexter(
        { accountSid: 'AC123', authToken: 'tok', messagingServiceSid: 'MG456' },
        async (url, init) => {
          calls.push([String(url), init!]);
          return new Response('{"body":"482913 is your code"}', { status: 201 });
        },
      );
      assert.deepEqual(await text('+14165550123', 'hello'), { ok: true });
      const [url, init] = calls[0]!;
      assert.equal(url, 'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get('To'), '+14165550123');
      assert.equal(form.get('MessagingServiceSid'), 'MG456');
      assert.equal(
        (init.headers as Record<string, string>).Authorization,
        `Basic ${Buffer.from('AC123:tok').toString('base64')}`,
      );

      const refused = twilioTexter(
        { accountSid: 'AC1', authToken: 't', messagingServiceSid: 'MG1' },
        async () => new Response('{"message":"Authenticate"}', { status: 401 }),
      );
      const offline = twilioTexter(
        { accountSid: 'AC1', authToken: 't', messagingServiceSid: 'MG1' },
        async () => {
          throw new Error('getaddrinfo ENOTFOUND');
        },
      );
      assert.deepEqual(await refused('+14165550123', 'x'), { ok: false, code: 'http_401' });
      assert.deepEqual(await offline('+14165550123', 'x'), { ok: false, code: 'network' });
    });
  });

  describe('the hook signature', () => {
    it('accepts Supabase’s signature and refuses a wrong, old or missing one', async () => {
      const body = hookBody(randomUUID(), '14165550123');
      const ok = signed(body);
      assert.equal(await verifyHookSignature(HOOK_SECRET, ok.headers, body), true);

      const other = `v1,whsec_${Buffer.from('b'.repeat(32)).toString('base64')}`;
      const forged = signed(body, undefined, other);
      assert.equal(await verifyHookSignature(HOOK_SECRET, forged.headers, body), false);

      const old = signed(body, Math.floor(Date.now() / 1000) - 600);
      assert.equal(await verifyHookSignature(HOOK_SECRET, old.headers, body), false);

      assert.equal(await verifyHookSignature(HOOK_SECRET, new Headers(), body), false);
      assert.equal(await verifyHookSignature(HOOK_SECRET, ok.headers, `${body} `), false);
    });
  });

  describe('the send-sms handler', () => {
    const texts: { to: string; body: string }[] = [];
    let twilio: SendResult = { ok: true };
    const logs: LogEntry[] = [];
    const handler = createSendSmsHandler(HOOK_SECRET, {
      store: databaseCodeStore(server),
      keys: CODE_KEYS,
      // The code texted is ours, not Supabase's (FT-016); fixed here so the text can be checked.
      newCode: () => '715264',
      text: async (to, body) => {
        texts.push({ to, body });
        return twilio;
      },
      log: (entry) => logs.push(entry),
    });
    const call = async (userId: string, phone: string, otp?: string) => {
      const res = await handler(signed(hookBody(userId, phone, otp)));
      return { status: res.status, body: await res.json() };
    };

    before(() => {
      texts.length = 0;
      logs.length = 0;
    });

    it('texts the code to the +1 number once the limits allow it', async () => {
      const user = await newPhoneUser('14165550111');
      assert.deepEqual(await call(user, '14165550111'), { status: 200, body: {} });
      assert.deepEqual(texts.at(-1), { to: '+14165550111', body: smsBody('715264') });
    });

    it('refuses a second code within 60 seconds without texting (A05)', async () => {
      const user = await newPhoneUser('14165550112');
      await call(user, '14165550112');
      const sent = texts.length;
      assert.deepEqual(await call(user, '14165550112'), {
        status: 200,
        body: { error: { http_code: 429, message: 'PHONE_CODE_TOO_SOON' } },
      });
      assert.equal(texts.length, sent);
    });

    it('refuses a sixth code within an hour (A06)', async () => {
      const user = await newPhoneUser('14165550113');
      await db`insert into private.phone_code_sends (user_id, requested_at, outcome)
               select ${user}, now() - make_interval(mins => 5 + i * 10), 'sent'
               from generate_series(0, 4) i`;
      assert.deepEqual((await call(user, '14165550113')).body, {
        error: { http_code: 429, message: 'PHONE_CODE_LIMIT' },
      });
    });

    it('refuses a number outside +1 (A02)', async () => {
      assert.deepEqual((await call(randomUUID(), '447700900123')).body, {
        error: { http_code: 422, message: 'UNSUPPORTED_COUNTRY' },
      });
    });

    it('when Twilio fails, says so (A08) and lets the person try again straight away', async () => {
      const user = await newPhoneUser('14165550114');
      twilio = { ok: false, code: 'http_500' };
      assert.deepEqual((await call(user, '14165550114')).body, {
        error: { http_code: 503, message: 'SMS_UNAVAILABLE' },
      });
      twilio = { ok: true };
      assert.deepEqual((await call(user, '14165550114')).body, {});
    });

    it('refuses an unsigned call, a bad payload and anything but POST', async () => {
      const unsigned = await handler(
        new Request('http://local/send-sms', { method: 'POST', body: '{}' }),
      );
      assert.equal(unsigned.status, 401);
      assert.equal(
        (await call(randomUUID(), '14165550115', 'abcdef')).body.error.message,
        'INVALID_REQUEST',
      );
      assert.equal((await handler(new Request('http://local/send-sms'))).status, 405);
    });

    it('never logs the phone number or the code', () => {
      const logged = JSON.stringify(logs);
      assert.ok(logs.length > 0);
      assert.doesNotMatch(logged, /1416555|482913|715264/);
      for (const entry of logs) {
        assert.deepEqual(
          Object.keys(entry).filter((k) => !['outcome', 'ref', 'code'].includes(k)),
          [],
        );
      }
    });
  });

  // The whole path through Supabase Auth, with Supabase's local test numbers (fixed code
  // 123456, no text) and a real-format number that reaches send-sms.
  describe('through Supabase Auth', () => {
    let served = false;
    before(async () => {
      const probe = await fetch(`${API_URL}/functions/v1/send-sms`, { method: 'POST' }).catch(
        () => null,
      );
      served = probe?.status === 401;
    });
    const requireServed = (t: { skip: (m: string) => void }) => {
      if (served) return true;
      const message = 'send-sms is not being served with supabase/functions/.env';
      if (process.env.CI) assert.fail(message);
      t.skip(message);
      return false;
    };
    const membersFor = async (phone: string) =>
      (
        await db`select count(*)::int as n from public.members m join auth.users u on u.id = m.id
                 where u.phone = ${phone}`
      )[0]!.n as number;

    it('a new number with the right code creates exactly one account; again signs in to it', async () => {
      const phone = '+14165550101';
      const auth = signedOut().auth;
      assert.equal((await auth.signInWithOtp({ phone })).error, null);
      assert.equal(await membersFor('14165550101'), 0, 'asking for a code creates no member');

      const wrong = await auth.verifyOtp({ phone, token: '000000', type: 'sms' });
      assert.ok(wrong.error, 'a wrong code is refused');
      assert.equal(await membersFor('14165550101'), 0);

      const first = await auth.verifyOtp({ phone, token: '123456', type: 'sms' });
      assert.equal(first.error, null);
      assert.equal(await membersFor('14165550101'), 1);

      // Sign in again later (the 60-second gap is moved back rather than waited out).
      await db`update auth.users set confirmation_sent_at = now() - interval '2 minutes',
                 recovery_sent_at = now() - interval '2 minutes' where phone = '14165550101'`;
      const again = signedOut().auth;
      assert.equal((await again.signInWithOtp({ phone })).error, null);
      const second = await again.verifyOtp({ phone, token: '123456', type: 'sms' });
      assert.equal(second.data.user?.id, first.data.user?.id, 'the same account');
      assert.equal(await membersFor('14165550101'), 1);
    });

    it('a new code within 60 seconds is refused with the wait (A05)', async () => {
      const phone = '+14165550102';
      const auth = signedOut().auth;
      assert.equal((await auth.signInWithOtp({ phone })).error, null);
      const again = await auth.signInWithOtp({ phone });
      assert.equal(again.error?.status, 429);
      assert.match(again.error?.message ?? '', /after \d+ seconds/);
    });

    it('a number outside +1 is refused before any account exists (A02)', async () => {
      const { error } = await signedOut().auth.signInWithOtp({ phone: '+447700900123' });
      assert.equal(error?.status, 422);
      assert.equal(error?.message, 'UNSUPPORTED_COUNTRY');
      const [{ n }] =
        await db`select count(*)::int as n from auth.users where phone = '447700900123'`;
      assert.equal(n, 0);
    });

    it('signing out refuses the old token on its next request, not an hour later', async () => {
      const phone = '+14165550107';
      const auth = signedOut().auth;
      assert.equal((await auth.signInWithOtp({ phone })).error, null);
      const { data, error } = await auth.verifyOtp({ phone, token: '123456', type: 'sms' });
      assert.equal(error, null);
      const token = data.session!.access_token;
      const ask = () =>
        fetch(`${API_URL}/rest/v1/members?select=id`, {
          headers: { apikey: PUBLISHABLE_KEY, authorization: `Bearer ${token}` },
        });

      assert.equal((await ask()).status, 200, 'the token works while signed in');
      assert.equal((await auth.signOut({ scope: 'local' })).error, null);
      const refused = await ask();
      assert.equal(refused.status, 401);
      assert.equal(((await refused.json()) as { message: string }).message, 'SESSION_REVOKED');
    });

    it('two sign-ins at once for a new number make one account and one member', async () => {
      const phone = '+14165550108';
      const auth = signedOut().auth;
      assert.equal((await auth.signInWithOtp({ phone })).error, null);
      await Promise.all([
        auth.verifyOtp({ phone, token: '123456', type: 'sms' }),
        signedOut().auth.verifyOtp({ phone, token: '123456', type: 'sms' }),
      ]);
      const [{ n }] =
        await db`select count(*)::int as n from auth.users where phone = '14165550108'`;
      assert.equal(n, 1);
      assert.equal(await membersFor('14165550108'), 1);
    });

    it('asking for a code says nothing about whether the number has an account', async () => {
      // 0101 has an account by now; 0103 has never been used.
      await db`update auth.users set confirmation_sent_at = now() - interval '2 minutes',
                 recovery_sent_at = now() - interval '2 minutes' where phone = '14165550101'`;
      const known = await signedOut().auth.signInWithOtp({ phone: '+14165550101' });
      const unknown = await signedOut().auth.signInWithOtp({ phone: '+14165550103' });
      // Supabase also returns messageId: 'test-otp' for the known test number and nothing for the
      // new one. The app never reads it; whether a real number differs the same way is checked on
      // staging (pull request notes).
      const visible = (r: typeof known) => ({
        error: r.error,
        user: r.data.user,
        session: r.data.session,
      });
      assert.deepEqual(visible(known), visible(unknown));
    });

    it('a real number goes through send-sms; with no working Twilio it is A08', async (t) => {
      if (!requireServed(t)) return;
      const { error } = await signedOut().auth.signInWithOtp({ phone: '+14165550199' });
      assert.equal(error?.status, 503);
      assert.equal(error?.message, 'SMS_UNAVAILABLE');
    });
  });
});

// Keeps the local env file honest: the function's hook secret must be set for it to start.
if (existsSync(new URL('../../functions/.env', import.meta.url))) {
  const env = readFileSync(new URL('../../functions/.env', import.meta.url), 'utf8');
  if (!/^SEND_SMS_HOOK_SECRET=v1,whsec_/m.test(env)) {
    console.warn('supabase/functions/.env has no SEND_SMS_HOOK_SECRET; send-sms will not start');
  }
}
