import { parseEnv } from './env';

const blank = {
  appEnv: undefined,
  supabaseUrl: undefined,
  supabasePublishableKey: undefined,
  revenueCatIosKey: undefined,
  revenueCatAndroidKey: undefined,
  posthogKey: undefined,
  posthogHost: undefined,
  sentryDsn: undefined,
  googleWebClientId: undefined,
  googleIosClientId: undefined,
};

describe('parseEnv', () => {
  it('defaults to development when no environment is set', () => {
    expect(parseEnv(blank).appEnv).toBe('development');
  });

  it.each(['development', 'staging', 'production'])('accepts %s', (appEnv) => {
    expect(parseEnv({ ...blank, appEnv }).appEnv).toBe(appEnv);
  });

  it('rejects an unknown environment', () => {
    expect(() => parseEnv({ ...blank, appEnv: 'prod' })).toThrow('EXPO_PUBLIC_APP_ENV');
  });

  // FT-012: "The US data location is recorded for the privacy notice."
  it('keeps analytics and crash data in the US region', () => {
    const us = parseEnv({
      ...blank,
      posthogHost: 'https://us.i.posthog.com',
      sentryDsn: 'https://0123abcd@o4508.ingest.us.sentry.io/4508',
    });
    expect(us.posthogHost).toBe('https://us.i.posthog.com');
    expect(() => parseEnv({ ...blank, posthogHost: 'https://eu.i.posthog.com' })).toThrow(
      'US region',
    );
    expect(() =>
      parseEnv({ ...blank, sentryDsn: 'https://0123abcd@o4508.ingest.de.sentry.io/4508' }),
    ).toThrow('US-region');
  });
});
