import { googleButton, palette } from '@serious-ish/design-tokens';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import { AppState, Linking, TurboModuleRegistry } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GoogleSignin } from '@react-native-google-signin/google-signin';

import Phone from '../app/(auth)/phone';
import SmsCode from '../app/(auth)/sms-code';
import Welcome from '../app/(auth)/welcome';
import {
  CODE_LIFETIME_MS,
  describeAuthError,
  isValidNumber,
  toE164,
} from '@/features/auth/phoneAuth';
import { LinkOffer } from '@/features/auth/LinkOffer';
import { setPendingLink } from '@/features/auth/socialAuth';
import { en } from '@/i18n/en';
import { ApiError, edge, rpc } from '@/lib/api';
import { catalog } from '@/lib/errorCatalog';
import { legalUrls } from '@/lib/legal';
import { queryClient } from '@/lib/queryClient';
import { signOut } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: {
    push: jest.fn(),
    back: jest.fn(),
    canGoBack: jest.fn(() => true),
    replace: jest.fn(),
    setParams: jest.fn(),
  },
  useLocalSearchParams: jest.fn(),
}));
jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      signInWithOtp: jest.fn(),
      verifyOtp: jest.fn(),
      setSession: jest.fn(),
      updateUser: jest.fn(),
      getSession: jest.fn(),
      signInWithIdToken: jest.fn(),
      linkIdentity: jest.fn(),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
  },
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  rpc: jest.fn(),
  edge: jest.fn(),
}));
jest.mock('@/lib/session', () => ({
  ...jest.requireActual('@/lib/session'),
  signOut: jest.fn(async () => {}),
}));
jest.mock('@/config/env', () => ({
  env: { ...jest.requireActual('@/config/env').env, googleWebClientId: 'web.apps.example' },
}));
jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  getRandomBytes: (n: number) => new Uint8Array(n).fill(171),
  digestStringAsync: jest.fn(async (_algorithm: string, value: string) => `sha256:${value}`),
}));
// Apple's native button, as a plain button that says which style it was given.
jest.mock('expo-apple-authentication', () => {
  const { createElement } = jest.requireActual('react');
  const { Pressable } = jest.requireActual('react-native');
  return {
    isAvailableAsync: jest.fn(async () => false),
    signInAsync: jest.fn(),
    AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
    AppleAuthenticationButtonType: { SIGN_IN: 0, CONTINUE: 1 },
    AppleAuthenticationButtonStyle: { WHITE: 'white', WHITE_OUTLINE: 'outline', BLACK: 'black' },
    AppleAuthenticationButton: ({
      onPress,
      buttonStyle,
    }: {
      onPress: () => void;
      buttonStyle: string;
    }) =>
      createElement(Pressable, {
        accessibilityRole: 'button',
        accessibilityLabel: 'Continue with Apple',
        accessibilityHint: buttonStyle,
        onPress,
      }),
  };
});
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: jest.fn(),
    hasPlayServices: jest.fn(async () => true),
    signIn: jest.fn(),
  },
  isCancelledResponse: (response: { type: string }) => response.type === 'cancelled',
}));

// FT-013: Welcome, phone number and SMS code. FT-015: Google and Apple, and adding the phone after
// them. Tests live outside app/, where every file is a route.

const auth = supabase!.auth as unknown as Record<
  | 'signInWithOtp'
  | 'verifyOtp'
  | 'setSession'
  | 'updateUser'
  | 'getSession'
  | 'signInWithIdToken'
  | 'linkIdentity',
  jest.Mock
>;
const authError = (status: number, message: string) => ({ error: { status, message } });
const google = GoogleSignin as unknown as Record<'signIn' | 'configure', jest.Mock>;
const apple = AppleAuthentication as unknown as Record<
  'isAvailableAsync' | 'signInAsync',
  jest.Mock
>;
// Only Google's native module is switched on and off; every other one stays as it is.
let googleModule: object | null = null;
const realGet = TurboModuleRegistry.get.bind(TurboModuleRegistry);
jest
  .spyOn(TurboModuleRegistry, 'get')
  .mockImplementation(
    (name) => (name === 'RNGoogleSignin' ? googleModule : realGet(name)) as never,
  );

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useLocalSearchParams).mockReturnValue({});
  auth.signInWithOtp.mockResolvedValue({ error: null });
  auth.verifyOtp.mockResolvedValue({ error: null });
  auth.setSession.mockResolvedValue({ error: null });
  jest.mocked(edge).mockResolvedValue({ access_token: 'access', refresh_token: 'refresh' });
  auth.updateUser.mockResolvedValue({ error: null });
  auth.signInWithIdToken.mockResolvedValue({ error: null });
  auth.linkIdentity.mockResolvedValue({ error: null });
  jest.mocked(rpc).mockResolvedValue(null);
  // Expo Go: no Google sign-in module, no Apple sheet.
  googleModule = null;
  apple.isAvailableAsync.mockResolvedValue(false);
  google.signIn.mockResolvedValue({ type: 'success', data: { idToken: 'google-token' } });
  setPendingLink(null);
});

const show = async (ui: ReactElement, mode: 'light' | 'dark' = 'light') =>
  render(ui, {
    wrapper: ({ children }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 393, height: 852 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ThemeContext value={{ c: palette[mode], mode, preference: mode, setPreference: () => {} }}>
          {children}
        </ThemeContext>
      </SafeAreaProvider>
    ),
  });

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const typeNumber = (text: string) =>
  act(async () => fireEvent.changeText(screen.getByLabelText(en.auth.phoneLabel), text));
const typeCode = (text: string) =>
  act(async () => fireEvent.changeText(screen.getByLabelText(en.auth.codeLabel), text));

describe('numbers (A01, A02)', () => {
  it('accepts a North American number and sends it with +1', () => {
    expect(isValidNumber('4165550123')).toBe(true);
    expect(toE164('4165550123')).toBe('+14165550123');
  });

  it.each(['416555012', '0165550123', '4161550123', '41655501234'])('refuses %s', (digits) => {
    expect(isValidNumber(digits)).toBe(false);
  });
});

describe('what each reply shows', () => {
  const sentAt = 1_000_000;
  it.each([
    [{ status: 0, message: 'Network request failed' }, 'send', 'G01', 'banner'],
    [{ status: 422, message: 'UNSUPPORTED_COUNTRY' }, 'send', 'A02', 'inline'],
    [{ status: 429, message: 'PHONE_CODE_TOO_SOON' }, 'send', 'A05', 'inline'],
    [{ status: 429, message: 'PHONE_CODE_LIMIT' }, 'send', 'A06', 'inline'],
    [{ status: 503, message: 'SMS_UNAVAILABLE' }, 'send', 'A08', 'banner'],
    [{ status: 500, message: 'Error sending sms' }, 'send', 'A08', 'banner'],
    [{ status: 400, message: 'Invalid phone number format' }, 'send', 'A01', 'inline'],
    [{ status: 429, message: 'Request rate limit reached' }, 'verify', 'A06', 'inline'],
    [{ status: 403, message: 'Token has expired or is invalid' }, 'verify', 'A03', 'inline'],
  ] as const)('%o while %s is %s', (error, step, id, show) => {
    expect(describeAuthError(error, step, sentAt, sentAt + 60_000)).toMatchObject({ id, show });
  });

  it('reads the wait from Supabase’s own 60-second limit', () => {
    const error = {
      status: 429,
      message: 'For security purposes, you can only request this after 42 seconds.',
    };
    expect(describeAuthError(error, 'send')).toMatchObject({ id: 'A05', retryAfter: 42 });
  });

  it.each([
    'UNSUPPORTED_COUNTRY',
    'PHONE_CODE_TOO_SOON',
    'PHONE_CODE_LIMIT',
    'SMS_UNAVAILABLE',
  ] as const)('takes %s from the error catalogue, the one map of codes', (code) => {
    const entry = catalog[code];
    expect(describeAuthError({ status: 422, message: code }, 'send')).toMatchObject(entry);
  });

  it('calls a refused code expired once 5 minutes have passed (A04)', () => {
    const error = { status: 403, message: 'Token has expired or is invalid' };
    expect(describeAuthError(error, 'verify', sentAt, sentAt + CODE_LIFETIME_MS).id).toBe('A04');
  });
});

describe('Welcome (A02)', () => {
  it.each(['light', 'dark'] as const)('goes to the phone number in %s', async (mode) => {
    await show(<Welcome />, mode);
    expect(screen.getByText(en.auth.wordmark)).toBeTruthy();
    fireEvent.press(button(en.auth.continueWithPhone));
    expect(router.push).toHaveBeenCalledWith('/phone');
  });

  it('opens the Terms and the Privacy Policy as links', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await show(<Welcome />);
    await act(async () => {
      fireEvent.press(screen.getByRole('link', { name: en.auth.terms }));
    });
    await act(async () => {
      fireEvent.press(screen.getByRole('link', { name: en.auth.privacy }));
    });
    expect(open.mock.calls).toEqual([[legalUrls.terms], [legalUrls.privacy]]);
    open.mockRestore();
  });
});

describe('Phone number (A03)', () => {
  it('cleans a pasted number and sends the code to +1', async () => {
    await show(<Phone />);
    await typeNumber('+1 (416) 555-0123');
    expect(screen.getByDisplayValue('(416) 555-0123')).toBeTruthy();
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(auth.signInWithOtp).toHaveBeenCalledWith({ phone: '+14165550123' });
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/sms-code',
      params: expect.objectContaining({ phone: '4165550123' }),
    });
  });

  it('refuses an impossible number without sending anything (A01)', async () => {
    await show(<Phone />);
    await typeNumber('0165550123');
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(screen.getByText(en.errors.A01!)).toBeTruthy();
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('(016) 555-0123')).toBeTruthy();
  });

  it('shows the server’s refusal under the field and keeps the number (A02, A06)', async () => {
    auth.signInWithOtp.mockResolvedValueOnce(authError(429, 'PHONE_CODE_LIMIT'));
    await show(<Phone />, 'dark');
    await typeNumber('4165550123');
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(screen.getByText(en.errors.A06!)).toBeTruthy();
    expect(screen.getByDisplayValue('(416) 555-0123')).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('says when it is offline or texts cannot be sent', async () => {
    auth.signInWithOtp.mockRejectedValueOnce(new TypeError('Network request failed'));
    await show(<Phone />);
    await typeNumber('4165550123');
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(screen.getByText(en.errors.G01!)).toBeTruthy();

    auth.signInWithOtp.mockResolvedValueOnce(authError(503, 'SMS_UNAVAILABLE'));
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(screen.getByText(en.errors.A08!)).toBeTruthy();
  });

  it('goes on to the code when one was sent moments ago', async () => {
    auth.signInWithOtp.mockResolvedValueOnce(
      authError(429, 'For security purposes, you can only request this after 37 seconds.'),
    );
    await show(<Phone />);
    await typeNumber('4165550123');
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/sms-code',
      params: { phone: '4165550123', wait: '37', mode: 'sign-in' },
    });
  });
});

describe('SMS code (A04)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(useLocalSearchParams).mockReturnValue({
      phone: '4165550123',
      sentAt: String(Date.now()),
    });
  });
  afterEach(() => jest.useRealTimers());

  it('checks a pasted or suggested code as soon as all six are in, once', async () => {
    await show(<SmsCode />);
    expect(screen.getByText(en.auth.codeSentTo('(416) 555-0123'))).toBeTruthy();
    await typeCode('123 456');
    await typeCode('123456');
    // The server checks it (five tries per code, FT-016) and passes back Supabase's session.
    expect(edge).toHaveBeenCalledTimes(1);
    expect(edge).toHaveBeenCalledWith(
      'verify-phone-code',
      { phone: '+14165550123', code: '123456', type: 'sms' },
      expect.objectContaining({ kind: 'write' }),
    );
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.setSession).toHaveBeenCalledWith({
      access_token: 'access',
      refresh_token: 'refresh',
    });
  });

  it('shows a wrong code under the boxes and keeps the number (A03)', async () => {
    jest.mocked(edge).mockRejectedValueOnce(new ApiError('PHONE_CODE_WRONG', 400));
    await show(<SmsCode />, 'dark');
    await typeCode('000000');
    expect(screen.getByText(en.errors.A03!)).toBeTruthy();
    expect(screen.getByText(en.auth.codeSentTo('(416) 555-0123'))).toBeTruthy();
  });

  it('calls a code expired after 5 minutes (A04)', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({
      phone: '4165550123',
      sentAt: String(Date.now() - CODE_LIFETIME_MS - 1000),
    });
    jest.mocked(edge).mockRejectedValueOnce(new ApiError('PHONE_CODE_WRONG', 400));
    await show(<SmsCode />);
    await typeCode('123456');
    expect(screen.getByText(en.errors.A04!)).toBeTruthy();
  });

  it('says when the server calls the code expired (A04)', async () => {
    jest.mocked(edge).mockRejectedValueOnce(new ApiError('PHONE_CODE_EXPIRED', 400));
    await show(<SmsCode />);
    await typeCode('123456');
    expect(screen.getByText(en.errors.A04!)).toBeTruthy();
  });

  it('after the fifth wrong try, says there were too many and starts no session (A06)', async () => {
    jest.mocked(edge).mockRejectedValueOnce(new ApiError('PHONE_CODE_LOCKED', 429));
    await show(<SmsCode />);
    await typeCode('123456');
    expect(screen.getByText(en.errors.A06!)).toBeTruthy();
    expect(auth.setSession).not.toHaveBeenCalled();
  });

  it('offline, it says so (G01)', async () => {
    jest.mocked(edge).mockRejectedValueOnce(new ApiError('OFFLINE', null));
    await show(<SmsCode />);
    await typeCode('123456');
    expect(screen.getByText(en.errors.G01!)).toBeTruthy();
  });

  it('lets a new code be asked for only after the 60-second countdown', async () => {
    await show(<SmsCode />);
    const resend = button(en.auth.resendIn(60));
    expect(resend.props.accessibilityState?.disabled ?? resend.props['aria-disabled']).toBeTruthy();
    const tick = () =>
      act(async () => {
        jest.advanceTimersByTime(1_000);
      });
    for (let s = 0; s < 59; s++) await tick();
    expect(button(en.auth.resendIn(1))).toBeTruthy();
    await tick();
    await act(async () => fireEvent.press(button(en.auth.resend)));
    expect(auth.signInWithOtp).toHaveBeenCalledWith({ phone: '+14165550123' });
    expect(screen.getByText(en.auth.resent)).toBeTruthy();
    expect(button(en.auth.resendIn(60))).toBeTruthy();
  });

  it('shows the true time left after coming back from reading the text', async () => {
    // React Native's test setup already makes AppState.addEventListener a mock.
    const listen = jest.mocked(AppState.addEventListener);
    await show(<SmsCode />);
    const onChange = listen.mock.calls.at(-1)![1];
    // In the background no timer runs, but the clock moves on 45 seconds.
    const later = performance.now() + 45_000;
    const clock = jest.spyOn(performance, 'now').mockReturnValue(later);
    await act(async () => onChange('active'));
    expect(button(en.auth.resendIn(15))).toBeTruthy();
    clock.mockRestore();
  });

  it('“Wrong number?” goes back to the number, which is kept there', async () => {
    await show(<SmsCode />);
    fireEvent.press(button(en.auth.wrongNumber));
    expect(router.back).toHaveBeenCalled();
  });
});

describe('Google and Apple on Welcome (FT-015)', () => {
  const withSheets = () => {
    googleModule = {};
    apple.isAvailableAsync.mockResolvedValue(true);
  };

  it.each(['light', 'dark'] as const)(
    'shows Apple and Google in %s, each in its own brand colours',
    async (mode) => {
      withSheets();
      await show(<Welcome />, mode);
      expect(button('Continue with Apple').props.accessibilityHint).toBe(
        mode === 'dark' ? 'white' : 'black',
      );
      expect(button(en.auth.continueWithGoogle)).toHaveStyle({
        backgroundColor: googleButton[mode].fill,
        borderColor: googleButton[mode].outline,
        height: 52,
      });
    },
  );

  it('shows neither where the sheets are missing (Android has no Apple; Expo Go no Google)', async () => {
    await show(<Welcome />);
    expect(screen.queryByRole('button', { name: 'Continue with Apple' })).toBeNull();
    expect(screen.queryByRole('button', { name: en.auth.continueWithGoogle })).toBeNull();
  });

  it('signs in with Google’s token; the gate takes it from there', async () => {
    withSheets();
    await show(<Welcome />);
    await act(async () => fireEvent.press(button(en.auth.continueWithGoogle)));
    expect(google.configure).toHaveBeenCalledWith(
      expect.objectContaining({ webClientId: 'web.apps.example' }),
    );
    expect(auth.signInWithIdToken).toHaveBeenCalledWith({
      provider: 'google',
      token: 'google-token',
    });
    expect(screen.queryByText(en.errors.A13!)).toBeNull();
  });

  it('asks Apple for the name only, with a hashed nonce that Supabase gets unhashed (edge case A03)', async () => {
    withSheets();
    apple.signInAsync.mockResolvedValue({ identityToken: 'apple-token' });
    await show(<Welcome />);
    await act(async () => fireEvent.press(button('Continue with Apple')));
    const nonce = 'ab'.repeat(16);
    expect(apple.signInAsync).toHaveBeenCalledWith({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME],
      nonce: `sha256:${nonce}`,
    });
    expect(auth.signInWithIdToken).toHaveBeenCalledWith({
      provider: 'apple',
      token: 'apple-token',
      nonce,
    });
  });

  it('closing either sheet shows nothing and stays on Welcome (A12)', async () => {
    withSheets();
    google.signIn.mockResolvedValue({ type: 'cancelled', data: null });
    apple.signInAsync.mockRejectedValue(
      Object.assign(new Error(), { code: 'ERR_REQUEST_CANCELED' }),
    );
    await show(<Welcome />);
    await act(async () => fireEvent.press(button(en.auth.continueWithGoogle)));
    await act(async () => fireEvent.press(button('Continue with Apple')));
    expect(auth.signInWithIdToken).not.toHaveBeenCalled();
    expect(screen.queryByText(en.errors.A13!)).toBeNull();
  });

  it('a sheet that fails shows A13', async () => {
    withSheets();
    apple.signInAsync.mockRejectedValue(new Error('The operation couldn’t be completed.'));
    await show(<Welcome />);
    await act(async () => fireEvent.press(button('Continue with Apple')));
    expect(screen.getByText(en.errors.A13!)).toBeTruthy();
  });

  it('a refused sign-in (an email that belongs to an account) shows A13 without saying so, and offers the link after a phone code', async () => {
    withSheets();
    auth.signInWithIdToken.mockResolvedValue(authError(500, 'Database error saving new user'));
    await show(<Welcome />);
    await act(async () => fireEvent.press(button(en.auth.continueWithGoogle)));
    expect(screen.getByText(en.errors.A13!)).toBeTruthy();

    // Not on Welcome: only once the person is signed in with their phone.
    await show(<LinkOffer signedIn={false} />);
    expect(screen.queryByText(en.auth.linkTitle('Google'))).toBeNull();
    await show(<LinkOffer signedIn />);
    expect(screen.getByText(en.auth.linkTitle('Google'))).toBeTruthy();
  });

  it('offline, it says so (G01)', async () => {
    withSheets();
    auth.signInWithIdToken.mockResolvedValue(authError(0, 'Network request failed'));
    await show(<Welcome />);
    await act(async () => fireEvent.press(button(en.auth.continueWithGoogle)));
    expect(screen.getByText(en.errors.G01!)).toBeTruthy();
  });
});

describe('adding Google or Apple after a phone code (FT-015, AC: links only after a phone code)', () => {
  beforeEach(() => {
    googleModule = {};
  });

  it('opens a link window, then adds the sign-in from a fresh sheet', async () => {
    setPendingLink('google');
    await show(<LinkOffer signedIn />);
    await act(async () => fireEvent.press(button(en.auth.linkAdd('Google'))));
    expect(jest.mocked(rpc).mock.calls[0]![0]).toBe('allow_sign_in_link');
    expect(auth.linkIdentity).toHaveBeenCalledWith({ provider: 'google', token: 'google-token' });
    expect(jest.mocked(rpc).mock.invocationCallOrder[0]).toBeLessThan(
      google.signIn.mock.invocationCallOrder[0]!,
    );
  });

  it('adds nothing when the window is refused (no fresh phone code)', async () => {
    jest.mocked(rpc).mockRejectedValue(new Error('PHONE_PROOF_REQUIRED'));
    setPendingLink('google');
    await show(<LinkOffer signedIn />);
    await act(async () => fireEvent.press(button(en.auth.linkAdd('Google'))));
    expect(google.signIn).not.toHaveBeenCalled();
    expect(auth.linkIdentity).not.toHaveBeenCalled();
  });

  it('“Not now” closes it for good', async () => {
    setPendingLink('apple');
    await show(<LinkOffer signedIn />);
    await act(async () => fireEvent.press(button(en.auth.notNow)));
    expect(rpc).not.toHaveBeenCalled();
    await show(<LinkOffer signedIn />);
    expect(screen.queryByText(en.auth.linkTitle('Apple'))).toBeNull();
  });
});

describe('adding the phone after Google or Apple (FT-015, DEC-01)', () => {
  beforeEach(() => jest.mocked(useLocalSearchParams).mockReturnValue({ mode: 'add' }));

  it('texts the number as a phone change and opens the code in add mode', async () => {
    await show(<Phone />);
    expect(screen.getByText(en.auth.addPhoneIntro)).toBeTruthy();
    await typeNumber('4165550123');
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(auth.updateUser).toHaveBeenCalledWith({ phone: '+14165550123' });
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/sms-code',
      params: expect.objectContaining({ phone: '4165550123', mode: 'add' }),
    });
  });

  it('a number that already has an account: drops the unfinished sign-up and signs in to that account, without saying the number is known (edge case A02)', async () => {
    auth.updateUser.mockResolvedValue({
      error: { status: 422, code: 'phone_exists', message: 'Phone number already registered' },
    });
    auth.getSession.mockResolvedValue({
      data: { session: { user: { app_metadata: { provider: 'google' } } } },
    });
    await show(<Phone />);
    await typeNumber('4165550123');
    await act(async () => fireEvent.press(button(en.auth.sendCode)));

    expect(jest.mocked(rpc).mock.calls[0]![0]).toBe('discard_my_unfinished_sign_in');
    expect(signOut).toHaveBeenCalled();
    expect(auth.signInWithOtp).toHaveBeenCalledWith({ phone: '+14165550123' });
    expect(router.setParams).toHaveBeenCalledWith({ mode: 'sign-in' });
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/sms-code',
      params: expect.objectContaining({ phone: '4165550123', mode: 'sign-in' }),
    });
    // Nothing on screen differs from any other number.
    expect(screen.queryByText(en.errors.A14!)).toBeNull();
    expect(screen.queryByText(en.errors.A13!)).toBeNull();
    // Once signed in with the code, Google is offered.
    await show(<LinkOffer signedIn />);
    expect(screen.getByText(en.auth.linkTitle('Google'))).toBeTruthy();
  });

  it('if the server refuses to drop the unfinished sign-up, says so (G02), not offline, and stays signed in', async () => {
    auth.updateUser.mockResolvedValue({
      error: { status: 422, code: 'phone_exists', message: 'Phone number already registered' },
    });
    auth.getSession.mockResolvedValue({ data: { session: null } });
    jest.mocked(rpc).mockRejectedValue(new ApiError('NOT_ALLOWED', 403));
    await show(<Phone />);
    await typeNumber('4165550123');
    await act(async () => fireEvent.press(button(en.auth.sendCode)));
    expect(screen.getByText(en.errors.G02!)).toBeTruthy();
    expect(signOut).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('after that switch, going back from the number opens Welcome (nothing is behind it)', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ mode: 'sign-in' });
    jest.mocked(router.canGoBack).mockReturnValueOnce(false);
    await show(<Phone />);
    await act(async () => fireEvent.press(button(en.nav.back)));
    expect(signOut).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/welcome');
  });

  it('going back signs out and returns to Welcome', async () => {
    await show(<Phone />);
    await act(async () => fireEvent.press(button(en.nav.back)));
    expect(signOut).toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/welcome');
  });

  it('confirms the code as a phone change, and has the gate read the new member', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({
      phone: '4165550123',
      sentAt: String(Date.now()),
      mode: 'add',
    });
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await show(<SmsCode />);
    jest.mocked(edge).mockResolvedValueOnce({});
    await typeCode('123456');
    expect(edge).toHaveBeenCalledWith(
      'verify-phone-code',
      { phone: '+14165550123', code: '123456', type: 'phone_change' },
      expect.objectContaining({ kind: 'write' }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['gate'] });
  });
});
