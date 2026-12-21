// The staging tools' safety checks and sample (RL-001). These run without a database; running
// `pnpm staging:seed --local` against the local stack exercises the SQL itself.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import jpeg from 'jpeg-js';

import { SEED_SIZE, isSeedPhone, phoneFor, seedMembers } from './fixtures.mjs';
import { HEIGHT, WIDTH, placeholderPhoto } from './placeholder-photo.mjs';
import { isFictionalNumber, normalizePhone } from './reset-account.mjs';
import { buildSample, mergeTestNumbers, stableId } from './seed.mjs';
import { MARKERS, PRODUCTION_REFS, STAGING_REFS, chooseTarget, guardSql } from './target.mjs';

describe('choosing where to run', () => {
  it('refuses the production project by name', () => {
    assert.throws(() => chooseTarget(['--project', PRODUCTION_REFS[0]]), /production project/);
  });

  it('refuses a project that is not a known staging project', () => {
    assert.throws(() => chooseTarget(['--project', 'abcdefghijklmnopqrst']), /not a known staging/);
  });

  it('needs exactly one target', () => {
    assert.throws(() => chooseTarget([]), /Choose one target/);
    assert.throws(
      () => chooseTarget(['--local', '--project', STAGING_REFS[0]]),
      /Choose one target/,
    );
    assert.throws(() => chooseTarget(['--project']), /needs a project ref/);
  });

  it('accepts staging and the local stack, each with its own marker', () => {
    assert.equal(chooseTarget(['--project', STAGING_REFS[0]]).marker, MARKERS.staging);
    assert.equal(chooseTarget(['--local']).marker, MARKERS.local);
  });

  it('checks the database marker inside every batch', () => {
    const guard = guardSql(MARKERS.staging);
    assert.match(guard, /shobj_description/);
    assert.match(guard, /'serious-ish:staging'/);
    assert.match(guard, /raise exception 'NOT_A_TEST_DATABASE/);
  });
});

describe('the sample closed beta', () => {
  const members = seedMembers();
  const ids = members.map((m) => stableId('member', m.n));
  const sample = buildSample(ids, Date.parse('2026-12-21T17:00:00Z'));

  it('has 50 members, 25 per gender, on every plan', () => {
    assert.equal(members.length, SEED_SIZE);
    assert.equal(members.filter((m) => m.gender === 'woman').length, 25);
    assert.equal(members.filter((m) => m.gender === 'man').length, 25);
    const count = (tier) => members.filter((m) => m.tier === tier).length;
    assert.deepEqual([count('free'), count('spark'), count('elite')], [30, 12, 8]);
    assert.ok(members.some((m) => m.plan === 'grace'));
    assert.ok(members.some((m) => m.plan === 'lapsed' && m.tier === 'free'));
  });

  it('gives one woman and one man on each plan a sign-in number', () => {
    const signIn = members.filter((m) => m.signIn);
    assert.equal(signIn.length, 6);
    for (const tier of ['free', 'spark', 'elite']) {
      assert.deepEqual(
        signIn
          .filter((m) => m.tier === tier)
          .map((m) => m.gender)
          .sort(),
        ['man', 'woman'],
      );
    }
  });

  it('uses only fictional numbers and example addresses', () => {
    for (const m of members) {
      assert.ok(isFictionalNumber(m.phone), m.phone);
      assert.ok(isSeedPhone(m.phone));
      assert.match(m.email, /@example\.com$/);
    }
    assert.equal(isSeedPhone(phoneFor(SEED_SIZE)), false);
  });

  it('makes every member an adult', () => {
    const now = Date.parse('2026-12-21T17:00:00Z');
    for (const m of sample.members) {
      const years = (now - Date.parse(m.date_of_birth)) / (365.25 * 86_400_000);
      assert.ok(years >= 18, `${m.first_name} is ${years}`);
    }
  });

  it('covers each plan’s match deadline, unlocked chats and expired chats', () => {
    const live = sample.matches.filter((m) => m.status === 'active');
    assert.deepEqual(
      [...new Set(live.map((m) => m.window_hours))].sort((a, b) => a - b),
      [24, 48, 168],
    );
    const open = sample.matches.filter((m) => m.status === 'chat_open');
    assert.ok(open.length >= 2);
    for (const m of open)
      assert.ok(m.low_first_message_at && m.high_first_message_at && m.chat_opened_at);
    const expired = sample.matches.filter((m) => m.status === 'expired');
    assert.ok(expired.length >= 2);
    for (const m of expired)
      assert.ok(Date.parse(m.expires_at) < Date.parse('2026-12-21T17:00:00Z'));
    for (const m of sample.matches) assert.ok(m.low < m.high);
  });

  it('gives a Free and Spark match the longer window', () => {
    const mixed = sample.matches.find((m) => m.key === '2-1');
    assert.equal(mixed.window_hours, 48);
  });

  it('includes open, in-review and resolved cases, and holds for urgent safety reports', () => {
    const statuses = new Set(sample.reports.map((r) => r.status));
    assert.deepEqual([...statuses].sort(), ['in_review', 'new', 'resolved']);
    for (const r of sample.reports) {
      assert.equal(r.hold, r.urgency === 'urgent' && ['threat', 'underage'].includes(r.reason));
    }
    assert.ok(sample.reports.some((r) => r.message));
  });

  it('keeps the same photo paths on every run', () => {
    const again = buildSample(ids);
    assert.deepEqual(
      again.members.map((m) => m.photos),
      sample.members.map((m) => m.photos),
    );
  });
});

describe('placeholder photos', () => {
  it('are portrait JPEGs', () => {
    const image = jpeg.decode(placeholderPhoto('M', 0, 1));
    assert.equal(image.width, WIDTH);
    assert.equal(image.height, HEIGHT);
  });
});

describe('test phone numbers', () => {
  it('adds the sign-in numbers and keeps the ones already there', () => {
    assert.equal(
      mergeTestNumbers('14165550101=654321', ['14165550150', '14165550151']),
      '14165550101=654321,14165550150=123456,14165550151=123456',
    );
    assert.equal(mergeTestNumbers('', ['16475550150']), '16475550150=123456');
    assert.equal(mergeTestNumbers('16475550150=123456', ['16475550150']), '16475550150=123456');
  });
});

describe('resetting an account', () => {
  it('only accepts numbers from the fictional 555-01xx block', () => {
    assert.equal(normalizePhone('+1 (416) 555-0150'), '14165550150');
    assert.equal(normalizePhone('416 555 0150'), '14165550150');
    assert.ok(isFictionalNumber('14165550150'));
    assert.ok(isFictionalNumber('16475550199'));
    assert.equal(isFictionalNumber('14165550200'), false);
    assert.equal(isFictionalNumber('14165551234'), false);
  });
});
