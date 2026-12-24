import { devices, expect, test, type Page } from '@playwright/test';

import { accessOf, safeNext } from '../lib/access/session';
import { hideContacts } from '../lib/evidence';
import { CASES, CODE, PASSPHRASE, PORT, REPORTED_MEMBER } from './fake-supabase';

const fake = (path: string, body: object = {}) =>
  fetch(`http://127.0.0.1:${PORT}/test/${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
  }).then((r) => r.json());
const views = () => fake('views') as Promise<string[]>;

async function passphrase(page: Page, email = 'parveen@example.test', words = PASSPHRASE) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Passphrase').fill(words);
  await page.getByRole('button', { name: 'Log in' }).click();
}
async function code(page: Page, digits = CODE) {
  await page.getByLabel('Six-digit code').fill(digits);
  await page.getByRole('button', { name: 'Continue' }).click();
}
async function logIn(page: Page, email?: string) {
  await page.goto('/login');
  await passphrase(page, email);
  await code(page);
  await page.waitForURL('**/queue');
}

test.beforeEach(() => fake('reset'));

test('nothing but the sign-in page loads without both steps', async ({ page, request }) => {
  for (const path of [
    '/',
    '/queue',
    `/cases/${CASES.mine}`,
    '/audit',
    '/_next/image/../../queue',
  ]) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(303);
    expect(res.headers().location).toContain('/login');
  }
  await page.goto('/queue');
  await passphrase(page);
  await expect(page.getByLabel('Six-digit code')).toBeVisible();
  // The passphrase alone changes nothing.
  await page.goto('/queue');
  await expect(page).toHaveURL(/\/login$/);
  await page.goto(`/cases/${CASES.mine}`);
  await expect(page).toHaveURL(/\/login\?next=/);
  expect(await views()).toEqual([]);

  await code(page, '000000');
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(
    'That code didn’t match. Try again.',
  );
  await code(page);
  // Back to the case the link was for.
  await expect(page.getByRole('heading', { name: 'Harassment' })).toBeVisible();
});

test('a wrong passphrase, someone who left and a stranger read the same', async ({ page }) => {
  await page.goto('/login');
  for (const [email, words] of [
    ['parveen@example.test', 'wrong'],
    ['left@example.test', PASSPHRASE],
    ['stranger@example.test', PASSPHRASE],
  ] as const) {
    await page.reload();
    await passphrase(page, email, words);
    await expect(page.getByRole('main').getByRole('alert')).toHaveText(
      'That email and passphrase didn’t match. Try again.',
    );
    await expect(page.getByLabel('Passphrase')).toBeVisible();
  }
});

test('a new reviewer sets up an authenticator app before anything else', async ({ page }) => {
  await page.goto('/login');
  await passphrase(page, 'new@example.test');
  await page.getByRole('button', { name: 'Show the QR code' }).click();
  const qr = page.getByAltText('QR code for your authenticator app');
  await expect
    .poll(() => qr.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.getByText('JBSWY3DPEHPK3PXP')).toBeVisible();
  await code(page);
  await expect(page.getByRole('heading', { name: 'Review queue' })).toBeVisible();
});

test('the queue lists urgent first and leaves out other reviewers’ cases', async ({ page }) => {
  await logIn(page);
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('ThreatUrgent');
  await expect(rows.nth(1)).toContainText('Fake profile');
  await expect(rows.nth(1)).toContainText('2 h late');
  await expect(rows.nth(2)).toContainText('Harassment');
  await expect(page.getByText('Spam')).toHaveCount(0);

  await page.getByRole('link', { name: 'Mine' }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('link', { name: 'Urgent only' }).click();
  await expect(page.getByText('Nothing to review')).toBeVisible();
  await page.getByRole('link', { name: 'All open' }).click();
  await expect(rows).toHaveCount(1);
  // Looking at the queue opened nothing.
  expect(await views()).toEqual([]);
});

test('a role without cases sees none', async ({ page }) => {
  await logIn(page, 'support@example.test');
  await expect(page.getByText('Your role has no cases to review here.')).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(0);
});

test('opening a case is logged once and shows only what the reviewer needs', async ({ page }) => {
  await logIn(page);
  await page.getByRole('link', { name: 'Open case' }).click();
  await expect(page.getByRole('heading', { name: 'Harassment' })).toBeVisible();
  await expect(page.getByText('Answer me or else.')).toBeVisible();
  await expect(page.getByText('Climbing, coffee and bad puns.')).toBeVisible();
  // More messages than a report may hold are not shown at all.
  await expect(page.getByText('This piece of evidence can’t be shown.')).toBeVisible();
  expect(await views()).toEqual([CASES.mine]);

  // Not on the page, and not in what the server sent either.
  await page.reload();
  const sent = await page.content();
  for (const hidden of ['416', '@example.test', 'Hidden-Surname', 'whole chat', REPORTED_MEMBER])
    expect(sent, hidden).not.toContain(hidden);
});

test('if the view cannot be logged, the case does not open', async ({ page }) => {
  await logIn(page);
  await fake('set', { auditDown: true });
  await page.goto(`/cases/${CASES.mine}`);
  await expect(page.getByText('We couldn’t open the case right now.')).toBeVisible();
  expect(await page.content()).not.toContain('Answer me');
});

test('another reviewer’s case is refused; one nobody has can be taken', async ({ page }) => {
  await logIn(page);
  await page.goto(`/cases/${CASES.theirs}`);
  await expect(page.getByText('This case is assigned to another reviewer.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take case' })).toHaveCount(0);
  await page.goto('/cases/not-a-case');
  await expect(page.getByText('This case isn’t available.')).toBeVisible();
  expect(await views()).toEqual([]);

  await page.goto(`/cases/${CASES.free}`);
  await page.getByRole('button', { name: 'Take case' }).click();
  await expect(page.getByRole('heading', { name: 'Fake profile' })).toBeVisible();
  await page.goto('/queue');
  await page.getByRole('button', { name: 'Take case' }).click();
  await expect(page.getByRole('heading', { name: 'Threat' })).toBeVisible();
  expect(await views()).toEqual([CASES.free, CASES.urgent]);
});

test('an old second step is asked for again, then the case opens', async ({ page }) => {
  await logIn(page);
  await fake('set', { stepAge: 16 });
  await page.getByRole('link', { name: 'Open case' }).click();
  await expect(page.getByText('Confirm your sign-in to continue.')).toBeVisible();
  expect(await views()).toEqual([]);
  await code(page);
  await expect(page.getByRole('heading', { name: 'Harassment' })).toBeVisible();
  expect(await views()).toEqual([CASES.mine]);
});

test('30 idle minutes or logging out ends the session', async ({ page, context }) => {
  await logIn(page);
  await context.clearCookies({ name: 'staff-seen' });
  await page.goto('/queue');
  await expect(page.getByText('You were signed out to keep case material safe.')).toBeVisible();
  await expect(page.getByLabel('Passphrase')).toBeVisible();

  await logIn(page);
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByLabel('Passphrase')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Review queue' })).toHaveCount(0);
  await page.goto('/queue');
  await expect(page).toHaveURL(/\/login$/);
});

test('a page left open clears itself', async ({ page }) => {
  await page.clock.install();
  await logIn(page);
  await page.getByRole('link', { name: 'Open case' }).click();
  await expect(page.getByText('Answer me or else.')).toBeVisible();
  await page.clock.fastForward('30:05');
  await expect(page.getByText('Answer me or else.')).toHaveCount(0);
  await expect(page).toHaveURL(/\/login/);
});

test('the session cookie is out of reach of scripts, and pages are never stored', async ({
  page,
  context,
}) => {
  await logIn(page);
  const cookies = await context.cookies();
  expect(cookies.length).toBeGreaterThan(1);
  for (const cookie of cookies)
    expect(cookie, cookie.name).toMatchObject({ httpOnly: true, secure: true });
  const res = await page.goto(`/cases/${CASES.mine}`);
  expect(res!.headers()['cache-control']).toContain('no-store');
});

test('a narrow screen asks for a desktop browser, in light and dark', async ({ page }) => {
  await logIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Please use a desktop browser')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Review queue' })).toBeHidden();
  const colour = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: 'light' });
  const light = await colour();
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await colour()).not.toBe(light);
});

test('a phone loads no page and logs no view', async ({ browser, page, baseURL }) => {
  await logIn(page);
  const phone = await browser.newContext({
    ...devices['iPhone 15'],
    baseURL,
    storageState: await page.context().storageState(),
  });
  const onPhone = await phone.newPage();
  for (const path of ['/login', '/queue', `/cases/${CASES.mine}`]) {
    await onPhone.goto(path);
    await expect(onPhone.getByText('Please use a desktop browser')).toBeVisible();
    expect(await onPhone.content()).not.toMatch(/Answer me or else|Harassment|Passphrase/);
  }
  await phone.close();
  expect(await views()).toEqual([]);
  // The same session still opens the case on a computer.
  await page.goto(`/cases/${CASES.mine}`);
  await expect(page.getByText('Answer me or else.')).toBeVisible();
  expect(await views()).toEqual([CASES.mine]);
});

test('the rules on their own', () => {
  const now = Date.UTC(2026, 11, 23);
  const claims = (hours: number, aal = 'aal2') => ({
    aal,
    amr: [
      { method: 'totp', timestamp: now / 1000 },
      { method: 'password', timestamp: now / 1000 - hours * 3600 },
    ],
  });
  expect(accessOf(null, true, now)).toBe('signed-out');
  expect(accessOf(claims(1), true, now)).toBe('open');
  expect(accessOf(claims(1), false, now)).toBe('ended');
  expect(accessOf(claims(1, 'aal1'), true, now)).toBe('second-step');
  expect(accessOf(claims(8), true, now)).toBe('ended');
  expect(
    accessOf({ aal: 'aal2', amr: [{ method: 'otp', timestamp: now / 1000 }] }, true, now),
  ).toBe('ended');

  expect(safeNext(`/cases/${CASES.mine}`)).toBe(`/cases/${CASES.mine}`);
  for (const bad of ['//evil.test', 'https://evil.test', '/cases/../admin', '/login', undefined])
    expect(safeNext(bad)).toBe('/queue');

  expect(hideContacts('Call (416) 555-0199, +1 416.555.0199 or a.b@c.test, aged 31')).toBe(
    'Call [phone number hidden], [phone number hidden] or [email hidden] aged 31',
  );
  // Dates and times are evidence, also right beside a number.
  for (const kept of [
    'Doors 2027-01-15 19:30 at the hall',
    'Be there 15-01-2027 19:30:00 or 15.01.2027 9:05',
    '2027-01-15 2027-01-16 2027-01-17',
  ])
    expect(hideContacts(kept)).toBe(kept);
  expect(hideContacts('2027-01-15 19:30 416-555-0199 2027-01-16, +44 20 7946 0958')).toBe(
    '2027-01-15 19:30 [phone number hidden] 2027-01-16, [phone number hidden]',
  );
});
