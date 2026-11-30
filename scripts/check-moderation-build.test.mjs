// Proves the moderation build check catches every way a secret key could reach the page
// (FT-011). Run with `node --test scripts/check-moderation-build.test.mjs`.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { findSecretsInBuild } from './check-moderation-build.mjs';

const dirs = [];
function build(files) {
  const dir = mkdtempSync(join(tmpdir(), 'moderation-build-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}
const jwt = (payload) =>
  [
    'eyJhbGciOiJIUzI1NiJ9',
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    'c2lnbmF0dXJlLWJ5dGVz',
  ].join('.');

describe('moderation build check', () => {
  after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it('accepts a build holding only the publishable key and a member-level token', () => {
    const dir = build({
      'static/chunks/app.js': `const key = "sb_publishable_ACJWlzQHlZjBrEguHvfOxg";
        const anon = "${jwt({ role: 'anon' })}";`,
    });
    assert.deepEqual(findSecretsInBuild(dir, {}), []);
  });

  it('catches a secret key in browser code', () => {
    const secret = 'sb_' + 'secret_' + 'N7UND0UgjKTVK-Uodkm0Hg_x';
    const dir = build({
      'static/chunks/app.js': `fetch(url, { headers: { apikey: "${secret}" } })`,
    });
    assert.equal(findSecretsInBuild(dir, {}).length, 1);
  });

  it('catches a service_role token in server output', () => {
    const dir = build({ 'server/app/page.js': `const k = "${jwt({ role: 'service_role' })}";` });
    assert.match(findSecretsInBuild(dir, {})[0], /service_role JWT/);
  });

  it('fails when a secret key variable is set for the build, even if unused', () => {
    const dir = build({ 'static/chunks/app.js': '' });
    assert.match(
      findSecretsInBuild(dir, { SUPABASE_SECRET_KEY: 'x' })[0],
      /SUPABASE_SECRET_KEY is set/,
    );
  });
});
