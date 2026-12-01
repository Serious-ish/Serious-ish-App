import { palette } from '@serious-ish/design-tokens';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import { AppState, Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import Phone from '../app/(auth)/phone';
import SmsCode from '../app/(auth)/sms-code';
import Welcome from '../app/(auth)/welcome';
import {
  CODE_LIFETIME_MS,
  describeAuthError,
  isValidNumber,
  toE164,
} from '@/features/auth/phoneAuth';
import { en } from '@/i18n/en';
import { catalog } from '@/lib/errorCatalog';
import { legalUrls } from '@/lib/legal';
import { supabase } from '@/lib/supabase';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: jest.fn(),
}));
jest.mock('@/lib/supabase', () => ({
  supabase: { auth: { signInWithOtp: jest.fn(), verifyOtp: jest.fn() } },
}));

// FT-013: Welcome, phone number and SMS code. Tests live outside app/, where every file is a route.

const auth = supabase!.auth as unknown as {
  signInWithOtp: jest.Mock;
  verifyOtp: jest.Mock;
};
const authError = (status: number, message: string) => ({ error: { status, message } });

beforeEach(() => {
  jest.clearAllMocks();
  auth.signInWithOtp.mockResolvedValue({ error: null });
  auth.verifyOtp.mockResolvedValue({ error: null });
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
      params: { phone: '4165550123', wait: '37' },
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
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      phone: '+14165550123',
      token: '123456',
      type: 'sms',
    });
  });

  it('shows a wrong code under the boxes and keeps the number (A03)', async () => {
    auth.verifyOtp.mockResolvedValueOnce(authError(403, 'Token has expired or is invalid'));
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
    auth.verifyOtp.mockResolvedValueOnce(authError(403, 'Token has expired or is invalid'));
    await show(<SmsCode />);
    await typeCode('123456');
    expect(screen.getByText(en.errors.A04!)).toBeTruthy();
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
