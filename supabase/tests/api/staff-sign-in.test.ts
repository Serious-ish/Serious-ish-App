// Staff sign-in as the moderation page does it (FT-048; Security & Access 2.6, SEC-01, SEC-02), with a
// real session, a real authenticator code and the real database. The page itself is tested in
// apps/moderation/tests; the rules in supabase/tests/safety/70 and 105.
//
// Run with `pnpm db:test:api` while the local stack is running.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { after, before, it } from 'node:test';

import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/^[^{]*/, ''),
) as Record<string, string>;

const db = postgres(local.DB_URL!, { max: 1, onnotice: () => {} });
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const server = createClient(local.API_URL!, local.SECRET_KEY!, options);
const page = createClient(local.API_URL!, local.PUBLISHABLE_KEY ?? local.ANON_KEY!, options);

const email = `staff-sign-in-${randomUUID()}@example.test`;
const password = `a long passphrase ${randomUUID()}`;
let staffId = '';

// The code an authenticator app shows now (RFC 6238).
function totp(secret: string): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/=+$/, '')]
    .map((c) => letters.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(step).digest();
  const at = hash.at(-1)! & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

before(async () => {
  const { data, error } = await server.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(error);
  staffId = data.user!.id;
  await db`insert into public.staff (auth_user_id, role) values (${staffId}, 'moderator')`;
});

// The staff row stays, switched off: the audit log points at it and is never deleted.
after(async () => {
  await db`update public.staff set active = false where auth_user_id = ${staffId}`;
  await db.end();
});

it('opens the queue only after the passphrase and a confirmed authenticator app', async () => {
  const signIn = await page.auth.signInWithPassword({ email, password });
  assert.ifError(signIn.error);
  const queue = async () => (await page.rpc('case_queue')).error?.message ?? 'open';
  assert.equal(await queue(), 'STAFF_MFA_REQUIRED');
  assert.equal(
    (await page.rpc('finish_staff_enrolment')).error?.message,
    'STAFF_MFA_REQUIRED',
    'the passphrase alone does not finish the set-up',
  );

  const enrolled = await page.auth.mfa.enroll({ factorType: 'totp' });
  assert.ifError(enrolled.error);
  const factorId = enrolled.data!.id;
  const verified = await page.auth.mfa.challengeAndVerify({
    factorId,
    code: totp(enrolled.data!.totp.secret),
  });
  assert.ifError(verified.error);
  assert.equal(await queue(), 'STAFF_MFA_REQUIRED');
  assert.ifError((await page.rpc('finish_staff_enrolment')).error);
  assert.equal(await queue(), 'open');

  // The page ends a session eight hours after the passphrase, so the token must say when that was.
  const { data } = await page.auth.getClaims();
  const methods = (data!.claims.amr as { method: string; timestamp: number }[]) ?? [];
  assert.deepEqual(methods.map((m) => m.method).sort(), ['password', 'totp']);
  assert.ok(methods.every((m) => typeof m.timestamp === 'number'));
});
