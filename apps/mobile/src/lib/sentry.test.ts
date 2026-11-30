import * as Sentry from '@sentry/react-native';

import { initSentry, reportCrash, scrub, scrubBreadcrumb, scrubText } from './sentry';

jest.mock('@sentry/react-native', () => ({
  captureMessage: jest.fn(),
  captureException: jest.fn(),
  init: jest.fn(),
}));
jest.mock('expo-crypto', () => ({
  randomUUID: () => 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
}));
const mockEnv = { sentryDsn: '', appEnv: 'staging' };
// Read lazily, so each test can turn reporting on.
jest.mock('@/config/env', () => ({
  get env() {
    return mockEnv;
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockEnv.sentryDsn = '';
});

// Frontend Specification 9.17: nothing personal leaves the phone.
describe('scrub', () => {
  it('removes user details, request bodies, headers, cookies and query strings', () => {
    const event = scrub({
      type: undefined,
      user: { id: 'member-1', email: 'maya@example.com', ip_address: '1.2.3.4' },
      request: {
        url: 'https://x.supabase.co/rest/v1/rpc/swipe?access_token=secret',
        method: 'POST',
        data: { message: 'hello' },
        headers: { Authorization: 'Bearer secret' },
        cookies: { session: 'secret' },
        query_string: 'access_token=secret',
      },
      breadcrumbs: [
        { category: 'fetch', data: { url: 'https://x.supabase.co/a?token=secret', body: 'hi' } },
        { category: 'navigation', message: 'opened chat' },
      ],
    });
    const sent = JSON.stringify(event);
    for (const text of ['member-1', 'maya@', '1.2.3.4', 'hello', 'secret', 'hi"']) {
      expect(sent).not.toContain(text);
    }
    expect(event.request).toEqual({
      url: 'https://x.supabase.co/rest/v1/rpc/swipe',
      method: 'POST',
    });
    expect(event.breadcrumbs?.[0]).toEqual({
      category: 'fetch',
      data: { url: 'https://x.supabase.co/a' },
    });
    expect(event.breadcrumbs?.[1]).toEqual({ category: 'navigation', message: 'opened chat' });
  });

  // FT-012: "A crash creates one Sentry event with no personal data."
  it('cleans personal data out of error messages, extra data, contexts and console output', () => {
    const event = scrub({
      type: undefined,
      message: 'Could not save maya.patel@example.com',
      exception: {
        values: [
          {
            type: 'TypeError',
            value:
              'Bad reply for +1 (416) 555-0123 at 43.6532,-79.3832 born 1996-04-12 ' +
              'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtIn0.c2lnbmF0dXJl ' +
              'url https://x.supabase.co/storage/v1/object/sign/photos/a.jpg?token=abc',
          },
        ],
      },
      extra: { draft: 'see you at 7 near the market' },
      contexts: {
        device: { name: "Maya's iPhone", model: 'iPhone16,1' },
        os: { name: 'iOS', version: '19.1' },
        member: { first_name: 'Maya' },
      },
      server_name: "Maya's iPhone",
      breadcrumbs: [{ category: 'console', message: 'draft: see you at 7' }],
    });
    const sent = JSON.stringify(event);
    for (const text of [
      'maya.patel',
      '555-0123',
      '43.6532',
      '1996-04-12',
      'eyJhbGci',
      'token=abc',
      'near the market',
      'Maya',
      'see you',
    ]) {
      expect(sent).not.toContain(text);
    }
    expect(event.exception?.values?.[0]?.value).toBe(
      'Bad reply for [number] at [location] born [date] token [token] ' +
        'url https://x.supabase.co/storage/v1/object/sign/photos/a.jpg',
    );
    expect(event.contexts).toEqual({
      device: { model: 'iPhone16,1' },
      os: { name: 'iOS', version: '19.1' },
    });
    expect(event.breadcrumbs).toEqual([]);
  });

  it('leaves ordinary text alone', () => {
    expect(scrubText('Cannot read property length of undefined (line 42)')).toBe(
      'Cannot read property length of undefined (line 42)',
    );
    expect(scrubBreadcrumb({ category: 'navigation', message: 'opened /match/[id]' })).toEqual({
      category: 'navigation',
      message: 'opened /match/[id]',
    });
  });
});

describe('a crash report', () => {
  it('is sent once per crash, with a reference that matches the report', () => {
    mockEnv.sentryDsn = 'https://key@o1.ingest.us.sentry.io/1';
    const error = new Error('boom');
    const first = reportCrash(error);
    const again = reportCrash(error);
    expect(first).toBe('A1B2C3D4');
    expect(again).toBe(first);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(error, {
      event_id: 'a1b2c3d4e5f64a7b8c9d0e1f2a3b4c5d',
      captureContext: { level: 'fatal', tags: { ref: 'A1B2C3D4' } },
    });
  });

  it('gives no reference and never throws when reporting is off or fails', () => {
    expect(reportCrash(new Error('off'))).toBeNull();
    mockEnv.sentryDsn = 'https://key@o1.ingest.us.sentry.io/1';
    jest.mocked(Sentry.captureException).mockImplementationOnce(() => {
      throw new Error('offline');
    });
    expect(reportCrash(new Error('fails'))).toBeNull();
  });
});

it('stays off without a DSN (development)', () => {
  initSentry();
  expect(Sentry.init).not.toHaveBeenCalled();
});

it('reports to the environment it runs in, with screenshots off', () => {
  mockEnv.sentryDsn = 'https://key@o1.ingest.us.sentry.io/1';
  initSentry();
  expect(Sentry.init).toHaveBeenCalledWith(
    expect.objectContaining({
      environment: 'staging',
      sendDefaultPii: false,
      attachScreenshot: false,
      attachViewHierarchy: false,
    }),
  );
});
