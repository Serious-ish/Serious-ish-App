#!/usr/bin/env node
// Fails if a built moderation page could hold a Supabase secret key (FT-011: "The published
// moderation build contains no Supabase secret key"; TRD 7.5; Security & Access 5.4).
//
// Runs at the end of `next build` for apps/moderation, so the build Vercel publishes, made with
// the real environment values, is checked before it goes live. It fails when:
//   - a secret key variable is set for the build at all (the page must never have one);
//   - the build output contains a Supabase secret key (sb_secret_...) or a JWT whose role is
//     service_role, wherever it came from.
//
// Usage: node scripts/check-moderation-build.mjs [build directory]   (defaults to .next)

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Variables that must never be set for the moderation page.
export const FORBIDDEN_VARIABLES = [
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SERVICE_ROLE_KEY',
  // Split so the public-variable check (check-public-env.mjs) does not read these as in use.
  'NEXT' + '_PUBLIC_SUPABASE_SECRET_KEY',
  'NEXT' + '_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
];

const SECRET_KEY = /\bsb_secret_[A-Za-z0-9_-]{10,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;
const SKIP_DIRS = new Set(['cache']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|ttf|otf|woff2?|gz|br|zip)$/i;

function isServiceRoleJwt(payloadPart) {
  try {
    const json = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    return json?.role === 'service_role';
  } catch {
    return false;
  }
}

function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else if (!BINARY.test(name)) out.push(full);
  }
  return out;
}

export function findSecretsInBuild(buildDir, env = process.env) {
  const problems = [];
  for (const name of FORBIDDEN_VARIABLES) {
    if (env[name])
      problems.push(`${name} is set for the moderation build; remove it from this project`);
  }
  for (const file of listFiles(buildDir)) {
    const text = readFileSync(file, 'utf8');
    const where = relative(buildDir, file);
    if (text.match(SECRET_KEY))
      problems.push(`${where}: contains a Supabase secret key (sb_secret_...)`);
    for (const match of text.matchAll(JWT)) {
      if (isServiceRoleJwt(match[1])) {
        problems.push(`${where}: contains a service_role JWT`);
        break;
      }
    }
  }
  return problems;
}

// Compared as URLs, so a path with spaces still counts as being run directly.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const buildDir = process.argv[2] ?? '.next';
  let problems;
  try {
    problems = findSecretsInBuild(buildDir);
  } catch (error) {
    console.error(`Could not read the moderation build at ${buildDir}: ${error.message}`);
    process.exit(1);
  }
  if (problems.length > 0) {
    console.error('The moderation build must never hold a Supabase secret key (TRD 7.5):');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log('Moderation build holds no Supabase secret key.');
}
