/**
 * The ONLY file in the mobile app that reads environment values (TRD 3.1).
 *
 * Every value here starts with EXPO_PUBLIC_, is baked into the app and can be read by
 * anyone who downloads it. Only public values belong here; secrets live in Edge Function
 * secrets and are reached through an Edge Function.
 *
 * Expo inlines EXPO_PUBLIC_ values only when they are read as `process.env.NAME`
 * literally, so each one is listed by name below.
 */

export type AppEnv = 'development' | 'staging' | 'production';

export interface PublicEnv {
  appEnv: AppEnv;
  supabaseUrl: string;
  supabasePublishableKey: string;
  revenueCatIosKey: string;
  revenueCatAndroidKey: string;
  posthogKey: string;
  posthogHost: string;
  sentryDsn: string;
  // Google sign-in (FT-015): the web client ID is the one Supabase checks the token against; the
  // iOS one opens Google's sheet on iPhone. Both are public. Empty: no Google button.
  googleWebClientId: string;
  googleIosClientId: string;
}

type RawEnv = Record<keyof PublicEnv, string | undefined>;

const APP_ENVS: readonly AppEnv[] = ['development', 'staging', 'production'];

// Analytics and crash data stay in the US region (FE-09, approved 2 November 2026; the privacy
// notice says so). A PostHog address or Sentry DSN anywhere else is refused.
export const POSTHOG_US_HOST = 'https://us.i.posthog.com';
const SENTRY_US_DSN = /^https:\/\/[0-9a-f]+@o\d+\.ingest\.us\.sentry\.io\/\d+$/;

export function parseEnv(raw: RawEnv): PublicEnv {
  const appEnv = raw.appEnv ?? 'development';
  if (!APP_ENVS.includes(appEnv as AppEnv)) {
    throw new Error(`EXPO_PUBLIC_APP_ENV must be one of ${APP_ENVS.join(', ')}`);
  }

  if (raw.posthogHost && raw.posthogHost !== POSTHOG_US_HOST) {
    throw new Error(`EXPO_PUBLIC_POSTHOG_HOST must be ${POSTHOG_US_HOST} (US region)`);
  }
  if (raw.sentryDsn && !SENTRY_US_DSN.test(raw.sentryDsn)) {
    throw new Error('EXPO_PUBLIC_SENTRY_DSN must be a Sentry US-region DSN (ingest.us.sentry.io)');
  }

  return {
    appEnv: appEnv as AppEnv,
    supabaseUrl: raw.supabaseUrl ?? '',
    supabasePublishableKey: raw.supabasePublishableKey ?? '',
    revenueCatIosKey: raw.revenueCatIosKey ?? '',
    revenueCatAndroidKey: raw.revenueCatAndroidKey ?? '',
    posthogKey: raw.posthogKey ?? '',
    posthogHost: raw.posthogHost ?? '',
    sentryDsn: raw.sentryDsn ?? '',
    googleWebClientId: raw.googleWebClientId ?? '',
    googleIosClientId: raw.googleIosClientId ?? '',
  };
}

export const env: PublicEnv = parseEnv({
  appEnv: process.env.EXPO_PUBLIC_APP_ENV,
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
  supabasePublishableKey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  revenueCatIosKey: process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY,
  revenueCatAndroidKey: process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY,
  posthogKey: process.env.EXPO_PUBLIC_POSTHOG_KEY,
  posthogHost: process.env.EXPO_PUBLIC_POSTHOG_HOST,
  sentryDsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
  googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
  googleIosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
});
