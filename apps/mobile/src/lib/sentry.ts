import * as Sentry from '@sentry/react-native';
import { randomUUID } from 'expo-crypto';

import { env } from '@/config/env';

import type { ApiError } from './api';

// Crash and error reports (Frontend Specification 9.17; FT-012). Personal content is stripped
// before anything leaves the phone: no user details, request bodies, headers, cookies or query
// strings, no console output, and any email, phone number, coordinates or token that ends up in
// an error message is replaced. Screenshots and the view hierarchy are never attached.
export function initSentry() {
  // No DSN (development and tests) means no reporting.
  if (!env.sentryDsn) return;
  try {
    Sentry.init({
      dsn: env.sentryDsn,
      environment: env.appEnv,
      sendDefaultPii: false,
      attachScreenshot: false,
      attachViewHierarchy: false,
      beforeSend: scrub,
      beforeBreadcrumb: scrubBreadcrumb,
    });
  } catch {
    // Reporting must never stop the app opening.
  }
}

const withoutQuery = (url: unknown) => (typeof url === 'string' ? url.split('?')[0] : undefined);

// Things that can slip into an error message. Each is replaced with a fixed marker.
const PATTERNS: [RegExp, string][] = [
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]'], // a JWT
  [/\bsb_(?:secret|publishable)_[\w-]+/g, '[key]'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/(https?:\/\/[^\s?#"']+)\?[^\s#"']*/g, '$1'], // query strings
  [/-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g, '[location]'],
  [/\b(?:19|20)\d{2}-\d{2}-\d{2}\b/g, '[date]'],
  [/\+?\d[\d\s().-]{8,}\d/g, '[number]'], // phone numbers and other long numbers
];

export function scrubText(text: string): string;
export function scrubText(text: string | undefined): string | undefined;
export function scrubText(text: string | undefined) {
  if (text === undefined) return undefined;
  return PATTERNS.reduce((out, [pattern, marker]) => out.replace(pattern, marker), text);
}

// The context blocks the SDK fills with app, system and device facts. Anything else (extra
// data, custom contexts) is dropped; the device's name, which can be a person's name, is too.
const CONTEXTS = new Set(['app', 'os', 'device', 'runtime', 'react_native_context', 'api']);

export function scrub(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  delete event.user;
  delete event.extra;
  delete event.server_name;
  if (event.request) {
    event.request = { url: withoutQuery(event.request.url), method: event.request.method };
  }
  event.message = scrubText(event.message);
  for (const exception of event.exception?.values ?? []) {
    exception.value = scrubText(exception.value);
  }
  if (event.contexts) {
    for (const key of Object.keys(event.contexts)) {
      if (!CONTEXTS.has(key)) delete event.contexts[key];
    }
    if (event.contexts.device) delete event.contexts.device.name;
  }
  event.breadcrumbs = event.breadcrumbs
    ?.map((crumb) => scrubBreadcrumb(crumb))
    .filter((crumb): crumb is Sentry.Breadcrumb => crumb !== null);
  return event;
}

// Keeps a breadcrumb's kind and a cleaned message; drops console output entirely and keeps
// only the address (without its query) of a network call.
export function scrubBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (breadcrumb.category === 'console') return null;
  const { data, message, ...crumb } = breadcrumb;
  return {
    ...crumb,
    ...(message !== undefined && { message: scrubText(message) }),
    ...(data?.url !== undefined && { data: { url: withoutQuery(data.url) } }),
  };
}

// A crash caught by the root error boundary is reported once, and the person is shown a short
// reference: the first 8 characters of the report's ID, also set as its "ref" tag so support can
// search for it. Returns null when reporting is off or fails.
const reported = new WeakMap<object, string | null>();

export function reportCrash(error: unknown): string | null {
  const key = typeof error === 'object' && error !== null ? error : { error };
  if (reported.has(key)) return reported.get(key) ?? null;
  let reference: string | null = null;
  try {
    if (env.sentryDsn) {
      const eventId = randomUUID().replace(/-/g, '');
      const ref = eventId.slice(0, 8).toUpperCase();
      Sentry.captureException(error, {
        event_id: eventId,
        captureContext: { level: 'fatal', tags: { ref } },
      });
      reference = ref;
    }
  } catch {
    reference = null;
  }
  reported.set(key, reference);
  return reference;
}

// 8.4: a server code with no catalogue entry is reported once. The code and status are fixed
// values from our own server, never personal data.
export function reportUnknownCode(error: ApiError) {
  Sentry.captureMessage('Unknown error code', {
    level: 'error',
    tags: { code: error.code, status: String(error.status) },
    contexts: { api: { ref: error.ref } },
  });
}
