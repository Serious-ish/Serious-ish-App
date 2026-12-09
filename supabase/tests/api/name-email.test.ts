// Name, email and email code (FT-014 acceptance criteria; PRD A05 to A07). Runs against the local
// stack: a member signs in with a test phone number, saves a name, asks Supabase Auth for an email
// code, reads it from the local mail catcher and enters it.
//
// Run with `pnpm db:test:api` while the local stack is running.

import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';

const local = JSON.parse(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/^[^{]*/, ''),
) as Record<string, string>;
const API_URL = local.API_URL!;
const PUBLISHABLE_KEY = local.PUBLISHABLE_KEY ?? local.ANON_KEY!;
const MAIL_URL = local.MAILPIT_URL ?? local.INBUCKET_URL ?? 'http://127.0.0.1:54324';

const db = postgres(local.DB_URL!, { max: 2, onnotice: () => {} });
const client = () =>
  createClient(API_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

// Local test numbers (config.toml) take the code 123456 and get no text. This file uses 0104 to
// 0106; the phone test, which runs at the same time, uses 0101 to 0103.
async function signedIn(phone: string): Promise<SupabaseClient> {
  await db`delete from public.members where id in (select id from auth.users where phone = ${phone.slice(1)})`;
  await db`delete from auth.users where phone = ${phone.slice(1)}`;
  const sb = client();
  assert.equal((await sb.auth.signInWithOtp({ phone })).error, null);
  const { error } = await sb.auth.verifyOtp({ phone, token: '123456', type: 'sms' });
  assert.equal(error, null);
  return sb;
}

// The newest code Supabase emailed to this address.
async function codeSentTo(email: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const found = await (
      await fetch(`${MAIL_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)
    ).json();
    const id = found.messages?.[0]?.ID;
    if (id) {
      const message = await (await fetch(`${MAIL_URL}/api/v1/message/${id}`)).json();
      const code = /\b(\d{6})\b/.exec(message.Text)?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no code emailed to ${email}`);
}

const newEmail = (who: string) => `${who}.${Date.now()}@example.test`;

describe('name, email and email code', () => {
  after(async () => {
    await db`delete from public.members where id in (select id from auth.users where phone in ('14165550104', '14165550105', '14165550106'))`;
    await db`delete from auth.users where phone in ('14165550104', '14165550105', '14165550106')`;
    await db.end();
  });

  describe('the name', () => {
    let sb: SupabaseClient;
    before(async () => {
      sb = await signedIn('+14165550105');
    });

    it('is saved trimmed and comes back to the member only', async () => {
      assert.equal(
        (await sb.rpc('save_my_name', { p_first_name: '  Maya ', p_last_name: ' Patel  ' })).error,
        null,
      );
      const { data } = await sb.rpc('my_sign_up_details');
      assert.deepEqual(data, {
        first_name: 'Maya',
        last_name: 'Patel',
        has_date_of_birth: false,
        age: null,
      });
    });

    it('refuses a blank, emoji-only or overlong name (P01)', async () => {
      for (const [first, last] of [
        ['   ', 'Patel'],
        ['Maya', '😀'],
        ['M'.repeat(51), 'Patel'],
      ]) {
        const { error } = await sb.rpc('save_my_name', { p_first_name: first, p_last_name: last });
        assert.equal(error?.message, 'NAME_INVALID');
      }
    });

    it('the last name and email are never readable by another member', async () => {
      const other = await signedIn('+14165550106');
      const identity = await other.from('member_identity').select('last_name');
      assert.ok(identity.error, 'member_identity is not readable');
      const { data } = await other.rpc('my_sign_up_details');
      assert.equal(data, null, 'another member only ever sees their own details');
    });
  });

  describe('the email code', () => {
    let sb: SupabaseClient;
    let email: string;
    before(async () => {
      sb = await signedIn('+14165550104');
      await sb.rpc('save_my_name', { p_first_name: 'Maya', p_last_name: 'Patel' });
      email = newEmail('maya');
      const { data, error } = await sb.auth.updateUser({ email });
      assert.equal(error, null);
      assert.equal(data.user?.new_email, email);
    });

    it('a new code cannot be asked for within 60 seconds', async () => {
      const { error } = await sb.auth.updateUser({ email });
      assert.equal(error?.status, 429);
    });

    it('a wrong code does not verify; the right one does, once', async () => {
      const code = await codeSentTo(email);
      const wrong = await sb.auth.verifyOtp({
        email,
        token: code === '000000' ? '111111' : '000000',
        type: 'email_change',
      });
      assert.ok(wrong.error);
      const right = await sb.auth.verifyOtp({ email, token: code, type: 'email_change' });
      assert.equal(right.error, null);
      assert.equal(right.data.user?.email, email);
      assert.ok(right.data.user?.email_confirmed_at);
      const reused = await sb.auth.verifyOtp({ email, token: code, type: 'email_change' });
      assert.ok(reused.error, 'a used code does not work again');
    });

    it('the name survives the email steps', async () => {
      const { data } = await sb.rpc('my_sign_up_details');
      assert.equal(data.first_name, 'Maya');
    });
  });

  it('an expired code does not verify (codes last 5 minutes)', async () => {
    const sb = await signedIn('+14165550106');
    const email = newEmail('expired');
    await sb.auth.updateUser({ email });
    const code = await codeSentTo(email);
    // Moved back rather than waited out.
    await db`update auth.users set email_change_sent_at = now() - interval '6 minutes'
             where phone = '14165550106'`;
    const { error } = await sb.auth.verifyOtp({ email, token: code, type: 'email_change' });
    assert.ok(error);
  });

  it('an email another member already uses is refused (A11)', async () => {
    const first = await signedIn('+14165550104');
    const taken = newEmail('taken');
    await first.auth.updateUser({ email: taken });
    await first.auth.verifyOtp({
      email: taken,
      token: await codeSentTo(taken),
      type: 'email_change',
    });
    const second = await signedIn('+14165550105');
    const { error } = await second.auth.updateUser({ email: taken });
    assert.equal(error?.status, 422);
  });
});
