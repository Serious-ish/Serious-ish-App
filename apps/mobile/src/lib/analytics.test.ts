import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  closeAnalyticsForTest,
  EVENTS,
  flushAnalyticsForTest,
  initAnalytics,
  resetAnalytics,
  screenEvent,
  track,
  type EventName,
} from './analytics';

const mockStore = new Map<string, string>();
jest.mock('expo-sqlite/kv-store', () => ({
  __esModule: true,
  default: {
    getItemSync: (key: string) => mockStore.get(key) ?? null,
    setItemSync: (key: string, value: string) => mockStore.set(key, value),
  },
}));

// FT-012: "Only events from the approved list are sent; a test fails if a new event name is not
// on the list." This is the PRD's list (version 2.3, "Analytics events"). Change it only when
// the PRD changes.
const APPROVED = [
  'signup_started',
  'signup_completed',
  'selfie_check_submitted',
  'selfie_passed',
  'manual_review_started',
  'profile_published',
  'discover_card_viewed',
  'like_sent',
  'match_created',
  'message_first_sent',
  'mutual_chat_unlocked',
  'match_expired',
  'event_viewed',
  'organizer_link_opened',
  'paywall_viewed',
  'purchase_confirmed',
  'report_submitted',
  'report_reviewed',
  'account_deleted',
];

// Every track('name') call in the app's own code.
function trackedNames(): string[] {
  const roots = [join(__dirname, '..'), join(__dirname, '../../app')];
  const names: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== '__snapshots__') walk(full);
      } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
        for (const m of readFileSync(full, 'utf8').matchAll(/\btrack\(\s*['"`]([^'"`]+)['"`]/g)) {
          names.push(m[1]!);
        }
      }
    }
  };
  roots.forEach(walk);
  return names;
}

describe('the approved event list', () => {
  it('is exactly the PRD list', () => {
    expect(Object.keys(EVENTS).sort()).toEqual([...APPROVED].sort());
  });

  it('is the only thing the app tracks', () => {
    for (const name of trackedNames()) expect(APPROVED).toContain(name);
  });

  it('drops any other event, including PostHog’s own', () => {
    for (const event of [
      '$screen',
      '$identify',
      '$exception',
      'Application Opened',
      'chat_opened',
    ]) {
      expect(screenEvent({ event, properties: {} })).toBeNull();
    }
  });
});

describe('what an event may carry', () => {
  it('keeps listed properties with allowed values only', () => {
    const sent = screenEvent({
      event: 'purchase_confirmed',
      properties: { plan: 'elite', term: 'free text', price: 29.99, $lib: 'posthog-react-native' },
    });
    expect(sent?.properties).toEqual({ plan: 'elite', $lib: 'posthog-react-native' });
  });

  it('never sends person properties or device details', () => {
    const sent = screenEvent({
      event: 'signup_started',
      properties: { method: 'phone', $device_name: "Maya's iPhone", $locale: 'en-CA' },
      $set: { email: 'maya@example.com' },
      $set_once: { first_name: 'Maya' },
    });
    expect(sent).toEqual({ event: 'signup_started', properties: { method: 'phone' } });
  });

  it('accepts an event listing ID only when it is an ID', () => {
    const ok = '6f1c2a9e-3b7d-4c55-9a51-0b8f2c6d7e10';
    expect(
      screenEvent({ event: 'event_viewed', properties: { event_id: ok } })?.properties,
    ).toEqual({ event_id: ok });
    expect(
      screenEvent({ event: 'event_viewed', properties: { event_id: 'Maya’s birthday drinks' } })
        ?.properties,
    ).toEqual({});
  });
});

// FT-012: "A scan of sent data shows no names, free text, photos, coordinates, birth dates, phone
// numbers or emails" and "The app keeps working if either service is unreachable."
describe('what actually leaves the phone', () => {
  const bodies: string[] = [];
  let reachable = true;

  beforeEach(async () => {
    bodies.length = 0;
    reachable = true;
    await closeAnalyticsForTest();
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      if (!reachable) throw new TypeError('Network request failed');
      if (init?.method === 'POST') bodies.push(String(init.body ?? ''));
      return new Response('{"status":1}', { status: 200 });
    }) as typeof fetch;
    // No retries here, so a failed send settles straight away; the app keeps the default.
    initAnalytics({
      key: 'phc_test',
      host: 'https://us.i.posthog.com',
      overrides: { fetchRetryCount: 0, flushInterval: 0 },
    });
  });

  // Personal data a careless caller might pass, every way it could be passed.
  const personal = {
    name: 'Maya Patel',
    email: 'maya.patel@example.com',
    phone: '+14165550123',
    birth: '1996-04-12',
    coords: '43.6532,-79.3832',
    photo: 'https://x.supabase.co/storage/v1/object/photos/a.jpg',
    text: 'see you at 7 near the market',
  };

  it('holds none of it', async () => {
    const leak = (v: string) => v as never;
    track('signup_started', { method: leak(personal.email) });
    track('like_sent', { kind: 'superlike', ...({ note: personal.text } as object) });
    track('purchase_confirmed', { plan: 'spark', term: leak(personal.birth) });
    track('event_viewed', { event_id: leak(personal.coords) });
    track('profile_published', {
      ...({ first_name: personal.name, phone: personal.phone, photo: personal.photo } as object),
    });
    track(leak('chat_message_sent'), { ...({ body: personal.text } as object) });
    await flushAnalyticsForTest();

    const sent = bodies.join('\n');
    if (process.env.SHOW_SENT) console.log(sent);
    expect(sent).toContain('signup_started');
    expect(sent).toContain('superlike');
    expect(sent).not.toContain('chat_message_sent');
    for (const value of Object.values(personal)) expect(sent).not.toContain(value);
    expect(sent).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/); // an email
    // A phone number: ten digits standing alone, not a run of digits inside a random ID.
    expect(sent).not.toMatch(/(?<![\w-])\+?1?\d{10}(?![\w-])/);
    expect(sent).not.toMatch(/-?\d{1,3}\.\d{3,},\s*-?\d{1,3}\.\d{3,}/); // coordinates
    expect(sent).not.toMatch(/\$device_name|\$set|\$ip/);
  });

  it('never throws or waits when PostHog is unreachable', async () => {
    reachable = false;
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    // track returns straight away; PostHog keeps the event queued and retries later.
    expect(() => track('paywall_viewed')).not.toThrow();
    expect(() => resetAnalytics()).not.toThrow();
    await flushAnalyticsForTest().catch(() => {});
    expect(bodies).toEqual([]);
    logged.mockRestore();
  });

  afterAll(() => closeAnalyticsForTest());

  it('sends nothing without a key', async () => {
    await closeAnalyticsForTest();
    jest.mocked(global.fetch).mockClear();
    initAnalytics({ key: '', host: '' });
    track('paywall_viewed');
    await flushAnalyticsForTest();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

// Typecheck only (never called): a name or value not on the list does not compile.
export function typecheckOnly() {
  // @ts-expect-error not an approved event
  track('chat_message_sent');
  // @ts-expect-error not an allowed value
  track('purchase_confirmed', { plan: 'gold' });
  const name: EventName = 'match_created';
  track(name);
}
