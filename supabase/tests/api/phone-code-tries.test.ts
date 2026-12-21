// Five tries per phone code (FT-016 part two; Security & Access 2.4, edge cases A03, A04, A06):
// the code send-sms texts is ours, Supabase's stays sealed, and verify-phone-code signs in only
// after a right code. The handlers run against the real local database and Supabase Auth; the
// served function is called once over HTTP. The database rules are in
// supabase/tests/safety/87_phone_code_tries.test.sql.
//
// Run with `pnpm db:test:api` while the local stack is running and the functions are served.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

import {
  hashCode,
  newCode,
  phoneCodeKeys,
  sealCode,
  unsealCode,
} from '../../functions/_shared/phone-code.ts';
import { createSendSmsHandler, databaseCodeStore } from '../../functions/_shared/send-sms.ts';
import {
  clientAddress,
  createVerifyPhoneCodeHandler,
  databaseCodeChecker,
  supabaseAuthApi,
  type LogEntry,
} from '../../functions/_shared/verify-phone-code.ts';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/^[^{]*/, ''),
) as Record<string, string>;
const API_URL = local.API_URL!;
const SECRET_KEY = local.SECRET_KEY!;
const PUBLISHABLE_KEY = local.PUBLISHABLE_KEY ?? local.ANON_KEY!;

const db = postgres(local.DB_URL!, { max: 2, onnotice: () => {} });
const server = createClient(API_URL, SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const signedOut = () =>
  createClient(API_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

const KEYS = await phoneCodeKeys(Buffer.alloc(32, 9).toString('base64'));
// Supabase's local test numbers (config.toml) get the fixed code 123456 and no text, so these
// tests seal that code themselves, as send-sms does for a real number.
const SIGN_IN = '14165550109';
const ADD = '14165550110';
const SUPABASE_TEST_CODE = '123456';
const MINE = [
  '14165550109',
  '14165550110',
  '14165550120',
  '14165550121',
  '14165550122',
  '14165550123',
];

async function clearMine() {
  await db`delete from public.members where id in (select id from auth.users
             where phone = any(${MINE}) or phone_change = any(${MINE})
                or email like 'code-tries-%@example.test')`;
  await db`delete from auth.users where phone = any(${MINE}) or phone_change = any(${MINE})
             or email like 'code-tries-%@example.test'`;
  await db`delete from private.phone_code_misses`;
}

// Puts our code in front of Supabase's for an account, as send-sms does.
async function storeCode(
  userId: string,
  purpose: 'sms' | 'phone_change',
  phone: string,
  code: string,
) {
  await db`select public.store_phone_code(${userId}, ${purpose},
             ${await hashCode(KEYS, purpose, phone, code)},
             ${await sealCode(KEYS, purpose, phone, SUPABASE_TEST_CODE)})`;
}

const logs: LogEntry[] = [];
const verify = createVerifyPhoneCodeHandler({
  keys: KEYS,
  codes: databaseCodeChecker(server),
  auth: supabaseAuthApi({ url: API_URL, secretKey: SECRET_KEY }),
  log: (entry) => logs.push(entry),
});
async function check(
  phone: string,
  code: string,
  type: 'sms' | 'phone_change' = 'sms',
  headers: Record<string, string> = {},
) {
  const res = await verify(
    new Request('http://local/verify-phone-code', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ phone: `+${phone}`, code, type }),
    }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('five tries per phone code', () => {
  before(clearMine);
  after(async () => {
    try {
      await clearMine();
    } finally {
      await db.end();
    }
  });

  describe('the codes', () => {
    it('are six random digits', () => {
      const codes = Array.from({ length: 200 }, newCode);
      assert.ok(codes.every((c) => /^[0-9]{6}$/.test(c)));
      assert.ok(new Set(codes).size > 190);
    });

    it('hash differently per number and purpose, and seal only for the same number and purpose', async () => {
      const a = await hashCode(KEYS, 'sms', SIGN_IN, '482913');
      assert.match(a, /^[0-9a-f]{64}$/);
      assert.notEqual(a, await hashCode(KEYS, 'sms', ADD, '482913'));
      assert.notEqual(a, await hashCode(KEYS, 'phone_change', SIGN_IN, '482913'));
      const other = await phoneCodeKeys(Buffer.alloc(32, 8).toString('base64'));
      assert.notEqual(a, await hashCode(other, 'sms', SIGN_IN, '482913'));

      const sealed = await sealCode(KEYS, 'sms', SIGN_IN, '654321');
      assert.doesNotMatch(sealed, /654321/);
      assert.equal(await unsealCode(KEYS, 'sms', SIGN_IN, sealed), '654321');
      await assert.rejects(unsealCode(KEYS, 'sms', ADD, sealed));
      await assert.rejects(unsealCode(other, 'sms', SIGN_IN, sealed));
    });

    it('need a key of at least 32 random bytes', async () => {
      await assert.rejects(phoneCodeKeys(Buffer.alloc(16, 1).toString('base64')));
    });
  });

  describe('send-sms', () => {
    const texts: string[] = [];
    let twilioOk = true;
    const HOOK = `v1,whsec_${Buffer.from('c'.repeat(32)).toString('base64')}`;
    const send = createSendSmsHandler(HOOK, {
      store: databaseCodeStore(server),
      keys: KEYS,
      text: async (_to, body) => {
        texts.push(body);
        return twilioOk ? { ok: true } : { ok: false, code: 'http_500' };
      },
      log: () => {},
    });
    const hook = async (payload: unknown) => {
      const body = JSON.stringify(payload);
      const id = `msg_${randomUUID()}`;
      const at = Math.floor(Date.now() / 1000);
      const key = Buffer.from(HOOK.replace(/^v1,whsec_/, ''), 'base64');
      const sig = createHmac('sha256', key).update(`${id}.${at}.${body}`).digest('base64');
      const res = await send(
        new Request('http://local/send-sms', {
          method: 'POST',
          headers: {
            'webhook-id': id,
            'webhook-timestamp': String(at),
            'webhook-signature': `v1,${sig}`,
          },
          body,
        }),
      );
      return res.json();
    };
    const waiting = async (userId: string) =>
      [
        ...(await db`select purpose, code_hash, sealed_code from private.phone_codes
                     where user_id = ${userId}`),
      ] as unknown as {
        purpose: string;
        code_hash: string;
        sealed_code: string;
      }[];

    it('texts a code of its own and keeps Supabase’s sealed', async () => {
      const id = randomUUID();
      await db`insert into auth.users (id, aud, role, phone, created_at, updated_at)
               values (${id}, 'authenticated', 'authenticated', '14165550120', now(), now())`;
      assert.deepEqual(
        await hook({
          user: { id, phone: '14165550120' },
          sms: { otp: '482913', phone: '14165550120' },
        }),
        {},
      );
      const texted = /^([0-9]{6}) is your/.exec(texts.at(-1)!)![1]!;
      assert.notEqual(texted, '482913', 'the member never sees Supabase’s code');
      const [row] = await waiting(id);
      assert.equal(row!.purpose, 'sms');
      assert.equal(row!.code_hash, await hashCode(KEYS, 'sms', '14165550120', texted));
      assert.equal(await unsealCode(KEYS, 'sms', '14165550120', row!.sealed_code), '482913');
    });

    it('sends a Google or Apple account’s code to the phone it is adding', async () => {
      // Supabase sends the new number as sms.phone and user.new_phone, with user.phone empty.
      // Before this, the empty number was refused as outside +1 (A02).
      const id = randomUUID();
      await db`insert into auth.users (id, aud, role, phone_change, created_at, updated_at)
               values (${id}, 'authenticated', 'authenticated', '14165550121', now(), now())`;
      assert.deepEqual(
        await hook({
          user: { id, phone: '', new_phone: '14165550121' },
          sms: { otp: '482913', phone: '14165550121' },
        }),
        {},
      );
      assert.equal((await waiting(id))[0]!.purpose, 'phone_change');
    });

    it('drops the code when the text could not be sent (A08)', async () => {
      const id = randomUUID();
      await db`insert into auth.users (id, aud, role, phone, created_at, updated_at)
               values (${id}, 'authenticated', 'authenticated', '14165550122', now(), now())`;
      twilioOk = false;
      try {
        const reply = (await hook({
          user: { id, phone: '14165550122' },
          sms: { otp: '482913', phone: '14165550122' },
        })) as { error: { message: string } };
        assert.equal(reply.error.message, 'SMS_UNAVAILABLE');
      } finally {
        twilioOk = true;
      }
      assert.deepEqual(await waiting(id), []);
    });
  });

  describe('verify-phone-code', () => {
    let userId = '';
    before(async () => {
      // Supabase makes the account and its own code when the code is asked for.
      assert.equal((await signedOut().auth.signInWithOtp({ phone: `+${SIGN_IN}` })).error, null);
      userId = (await db`select id from auth.users where phone = ${SIGN_IN}`)[0]!.id as string;
    });

    it('allows five tries per code: four wrong, the fifth ends it, then even the right one fails', async () => {
      await storeCode(userId, 'sms', SIGN_IN, '482913');
      for (let i = 0; i < 4; i += 1) {
        assert.deepEqual(await check(SIGN_IN, '000000'), {
          status: 400,
          body: { code: 'PHONE_CODE_WRONG' },
        });
      }
      assert.deepEqual(await check(SIGN_IN, '000000'), {
        status: 429,
        body: { code: 'PHONE_CODE_LOCKED' },
      });
      assert.deepEqual(await check(SIGN_IN, '482913'), {
        status: 429,
        body: { code: 'PHONE_CODE_LOCKED' },
      });
    });

    it('a new code, entered right, signs in to the account once', async () => {
      await storeCode(userId, 'sms', SIGN_IN, '715264');
      const ok = await check(SIGN_IN, '715264');
      assert.equal(ok.status, 200);
      assert.equal((ok.body.user as { id: string }).id, userId);
      assert.equal(typeof ok.body.access_token, 'string');
      assert.equal(typeof ok.body.refresh_token, 'string');
      const members = await db`select count(*)::int as n from public.members where id = ${userId}`;
      assert.equal(members[0]!.n, 1, 'the confirmed phone made the member, as before');

      assert.deepEqual(await check(SIGN_IN, '715264'), {
        status: 400,
        body: { code: 'PHONE_CODE_WRONG' },
      });
    });

    it('an expired code says so (A04)', async () => {
      await storeCode(userId, 'sms', SIGN_IN, '101010');
      await db`update private.phone_codes set expires_at = now() - interval '1 second'
               where user_id = ${userId}`;
      assert.deepEqual(await check(SIGN_IN, '101010'), {
        status: 400,
        body: { code: 'PHONE_CODE_EXPIRED' },
      });
    });

    it('answers a number with no account exactly like a wrong code', async () => {
      assert.deepEqual(await check('14165550123', '482913'), {
        status: 400,
        body: { code: 'PHONE_CODE_WRONG' },
      });
    });

    it('stops a network after too many wrong codes (A06)', async () => {
      await db`update public.app_config set value_json = value_json || '{"wrong_per_network_per_hour": 2}'
               where key = 'phone_code_checks'`;
      try {
        await storeCode(userId, 'sms', SIGN_IN, '202020');
        const from = { 'x-forwarded-for': '203.0.113.77, 10.0.0.1' };
        await check(SIGN_IN, '000000', 'sms', from);
        await check('14165550123', '000000', 'sms', from);
        assert.deepEqual(await check(SIGN_IN, '202020', 'sms', from), {
          status: 429,
          body: { code: 'PHONE_CODE_TRIES' },
        });
        assert.equal(
          (await check(SIGN_IN, '202020', 'sms', { 'x-forwarded-for': '203.0.113.78' })).status,
          200,
        );
      } finally {
        await db`update public.app_config set value_json = value_json || '{"wrong_per_network_per_hour": 20}'
                 where key = 'phone_code_checks'`;
      }
    });

    it('counts a test number’s wrong code, but not its right one', async () => {
      const withTestNumbers = createVerifyPhoneCodeHandler({
        keys: KEYS,
        codes: databaseCodeChecker(server),
        auth: supabaseAuthApi({ url: API_URL, secretKey: SECRET_KEY }),
        testNumbers: new Set([SIGN_IN]),
        log: (entry) => logs.push(entry),
      });
      const headers = {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.90',
        'x-device-id': randomUUID(),
      };
      const call = async (code: string) => {
        const res = await withTestNumbers(
          new Request('http://local/verify-phone-code', {
            method: 'POST',
            headers,
            body: JSON.stringify({ phone: `+${SIGN_IN}`, code, type: 'sms' }),
          }),
        );
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };
      const misses = async () =>
        (
          await db`select count(*)::int as n from private.phone_code_misses
                   where created_at > now() - interval '1 minute'`
        )[0]!.n as number;

      await db`delete from private.phone_codes where user_id = ${userId}`;
      await db`delete from private.phone_code_misses`;
      await db`update auth.users set confirmation_sent_at = now() - interval '2 minutes',
                 recovery_sent_at = now() - interval '2 minutes' where id = ${userId}`;
      assert.equal((await signedOut().auth.signInWithOtp({ phone: `+${SIGN_IN}` })).error, null);

      assert.deepEqual(await call('000000'), { status: 400, body: { code: 'PHONE_CODE_WRONG' } });
      assert.equal(await misses(), 1, 'the wrong code is counted');
      const right = await call(SUPABASE_TEST_CODE);
      assert.equal(right.status, 200);
      assert.equal((right.body.user as { id: string }).id, userId);
      assert.equal(await misses(), 1, 'the right one is not');
    });

    it('adds a phone to a Google or Apple account only with that account’s session', async () => {
      const email = `code-tries-${randomUUID()}@example.test`;
      const created = await server.auth.admin.createUser({
        email,
        password: 'Code-tries-123456',
        email_confirm: true,
      });
      assert.equal(created.error, null);
      const account = signedOut();
      const signIn = await account.auth.signInWithPassword({
        email,
        password: 'Code-tries-123456',
      });
      assert.equal(signIn.error, null);
      assert.equal((await account.auth.updateUser({ phone: `+${ADD}` })).error, null);
      const id = created.data.user!.id;
      await storeCode(id, 'phone_change', ADD, '303030');

      assert.deepEqual(await check(ADD, '303030', 'phone_change'), {
        status: 401,
        body: { code: 'NOT_ALLOWED' },
      });
      assert.deepEqual(
        await check(ADD, '303030', 'sms'),
        {
          status: 400,
          body: { code: 'PHONE_CODE_WRONG' },
        },
        'the code cannot sign anyone in to that number',
      );
      const added = await check(ADD, '303030', 'phone_change', {
        authorization: `Bearer ${signIn.data.session!.access_token}`,
      });
      assert.equal(added.status, 200);
      const [row] =
        await db`select phone, (select count(*)::int from public.members m where m.id = u.id) as members
                             from auth.users u where u.id = ${id}`;
      assert.deepEqual({ ...row }, { phone: ADD, members: 1 });
    });

    it('reads the caller’s address from the gateway', () => {
      const h = (v: string) => new Headers({ 'x-forwarded-for': v });
      assert.equal(clientAddress(h('203.0.113.9, 10.0.0.2')), '203.0.113.9');
      assert.equal(clientAddress(h('2001:db8::1')), '2001:db8::1');
      assert.equal(clientAddress(h('not an address')), null);
      assert.equal(clientAddress(new Headers()), null);
    });

    it('refuses a malformed request or anything but POST', async () => {
      assert.equal((await check(SIGN_IN, '12345')).status, 400);
      assert.equal((await check('447700900123', '123456')).status, 400);
      assert.equal((await verify(new Request('http://local/verify-phone-code'))).status, 405);
    });

    it('never logs the phone number or a code', () => {
      const logged = JSON.stringify(logs);
      assert.ok(logs.length > 0);
      assert.doesNotMatch(logged, /1416555|482913|715264|303030|123456/);
    });
  });

  describe('the served function', () => {
    it('signs in a Supabase test number with its fixed code, and refuses a wrong one', async (t) => {
      const probe = await fetch(`${API_URL}/functions/v1/verify-phone-code`, {
        method: 'POST',
        headers: { apikey: PUBLISHABLE_KEY },
        body: '{}',
      }).catch(() => null);
      if (probe?.status !== 400) {
        const message = 'verify-phone-code is not being served with supabase/functions/.env';
        if (process.env.CI) assert.fail(message);
        t.skip(message);
        return;
      }
      await db`delete from private.phone_codes where user_id = (select id from auth.users where phone = ${SIGN_IN})`;
      const call = (code: string) =>
        fetch(`${API_URL}/functions/v1/verify-phone-code`, {
          method: 'POST',
          headers: { apikey: PUBLISHABLE_KEY, 'content-type': 'application/json' },
          body: JSON.stringify({ phone: `+${SIGN_IN}`, code, type: 'sms' }),
        });
      // Supabase's own 60-second gap is moved back rather than waited out.
      await db`update auth.users set confirmation_sent_at = now() - interval '2 minutes',
                 recovery_sent_at = now() - interval '2 minutes' where phone = ${SIGN_IN}`;
      assert.equal((await signedOut().auth.signInWithOtp({ phone: `+${SIGN_IN}` })).error, null);
      const wrong = await call('000000');
      assert.equal(wrong.status, 400);
      assert.deepEqual(await wrong.json(), { code: 'PHONE_CODE_WRONG' });
      const right = await call(SUPABASE_TEST_CODE);
      assert.equal(right.status, 200);
      assert.equal(((await right.json()) as { user: { phone: string } }).user.phone, SIGN_IN);
    });
  });
});
