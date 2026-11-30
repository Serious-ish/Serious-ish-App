import Storage from 'expo-sqlite/kv-store';
import PostHog, { type PostHogOptions } from 'posthog-react-native';

import { env } from '@/config/env';

// Product analytics (FT-012; PRD "Analytics events"; Security & Access 5.6 and 8.2).
//
// Only the events below are ever sent, each with only the properties listed for it, and each
// property only as one of a few fixed values or an ID. There is no free text anywhere, so a name,
// message, email, phone number, birth date or location has no way in. Events are tied to a random
// ID for this install, never to the member: there is no identify call and no person profile.
//
// Adding an event means adding it to the PRD list first, then here; analytics.test.ts holds the
// approved list and fails if this one differs.

type Allowed = readonly string[] | 'uuid';

export const EVENTS = {
  signup_started: { method: ['phone', 'google', 'apple'] },
  signup_completed: {},
  selfie_check_submitted: {},
  selfie_passed: {},
  manual_review_started: {},
  profile_published: {},
  discover_card_viewed: {},
  like_sent: { kind: ['like', 'superlike'] },
  match_created: {},
  message_first_sent: {},
  mutual_chat_unlocked: {},
  match_expired: {},
  // Event listings are public, so their IDs are not personal (PRD "Event reach").
  event_viewed: { event_id: 'uuid' },
  organizer_link_opened: { event_id: 'uuid' },
  paywall_viewed: {},
  purchase_confirmed: { plan: ['spark', 'elite'], term: ['week', 'month', 'three_months'] },
  report_submitted: {},
  report_reviewed: {},
  account_deleted: {},
} as const satisfies Record<string, Record<string, Allowed>>;

export type EventName = keyof typeof EVENTS;

type PropsOf<E extends EventName> = {
  [K in keyof (typeof EVENTS)[E]]?: (typeof EVENTS)[E][K] extends readonly (infer V)[] ? V : string;
};

// Properties PostHog's own library adds that say nothing about the person: the library, app
// and system versions, the kind of device, and the session. Everything else it adds (device
// name, which can be "Maya's iPhone", screen size, locale, network, and so on) is removed.
const SDK_PROPERTIES = new Set([
  '$lib',
  '$lib_version',
  '$app_version',
  '$app_build',
  '$os_name',
  '$os_version',
  '$device_type',
  '$session_id',
  '$process_person_profile',
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function allowedValue(rule: Allowed | undefined, value: unknown): boolean {
  if (rule === undefined || typeof value !== 'string') return false;
  return rule === 'uuid' ? UUID.test(value) : rule.includes(value);
}

type Outgoing = { event: string; properties?: Record<string, unknown> } & Record<string, unknown>;

// The last step before anything leaves the phone. Drops any event not on the list (including
// PostHog's own screen, lifecycle, identify and exception events) and keeps only allowed
// properties. Person properties ($set, $set_once) are never sent.
export function screenEvent<T extends Outgoing>(event: T): T | null {
  const rules = EVENTS[event.event as EventName] as Record<string, Allowed> | undefined;
  if (!rules) return null;
  const properties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.properties ?? {})) {
    if (SDK_PROPERTIES.has(key) || allowedValue(rules[key], value)) properties[key] = value;
  }
  const { $set: _set, $set_once: _setOnce, ...rest } = event;
  return { ...rest, properties } as unknown as T;
}

export function posthogOptions(host: string): PostHogOptions {
  return {
    host,
    // A random ID for this install, kept across launches so return visits can be counted.
    persistence: 'file',
    customStorage: {
      getItem: (key) => Storage.getItemSync(`posthog.${key}`),
      setItem: (key, value) => Storage.setItemSync(`posthog.${key}`, value),
    },
    personProfiles: 'never',
    disableGeoip: true,
    captureAppLifecycleEvents: false,
    enableSessionReplay: false,
    disableSurveys: true,
    preloadFeatureFlags: false,
    // No feature flags. PostHog still reads its project settings once at start (a plain GET
    // that carries nothing about the person).
    disableRemoteFeatureFlags: true,
    sendFeatureFlagEvent: false,
    // Crashes go to Sentry only.
    errorTracking: { autocapture: false },
    before_send: (event) => screenEvent(event as Outgoing) as typeof event | null,
  };
}

let client: PostHog | null = null;

// No key (development and tests) means nothing is sent.
export function initAnalytics(options?: {
  key?: string;
  host?: string;
  overrides?: Partial<PostHogOptions>;
}) {
  const key = options?.key ?? env.posthogKey;
  const host = options?.host ?? env.posthogHost;
  if (!key || !host || client) return;
  try {
    client = new PostHog(key, { ...posthogOptions(host), ...options?.overrides });
  } catch {
    client = null;
  }
}

// Records one approved event. Never throws and never waits: if PostHog is unreachable the
// event is queued and retried, and the app carries on either way.
export function track<E extends EventName>(name: E, properties?: PropsOf<E>) {
  try {
    client?.capture(name, properties as Record<string, string> | undefined);
  } catch {
    // Analytics must never break the app.
  }
}

// After sign-out or account deletion the next person on this phone starts with a new ID.
export function resetAnalytics() {
  try {
    client?.reset();
  } catch {
    // As above.
  }
}

// Tests only.
export async function flushAnalyticsForTest() {
  await client?.flush();
}
export async function closeAnalyticsForTest() {
  const closing = client;
  client = null;
  await closing?.shutdown(100).catch(() => {});
}
