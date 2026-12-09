import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import Details from '../app/(onboarding)/details';
import Email from '../app/(onboarding)/email';
import EmailCode from '../app/(onboarding)/email-code';
import {
  cleanEmail,
  describeEmailError,
  isValidEmail,
  nameProblem,
} from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';
import { ApiError, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { supabase } from '@/lib/supabase';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: jest.fn(),
  Redirect: jest.fn(() => null),
}));
jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      updateUser: jest.fn(),
      verifyOtp: jest.fn(),
      getUser: jest.fn(),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
  },
}));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, rpc: jest.fn() };
});

// FT-014: name, email and email code (PRD A05 to A07). Tests live outside app/, where every file
// is a route.

const auth = supabase!.auth as unknown as Record<'updateUser' | 'verifyOtp' | 'getUser', jest.Mock>;
const userWith = (user: object) => ({ data: { user } });

let details: unknown = null;
beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  details = null;
  jest
    .mocked(rpc)
    .mockImplementation(async (name: string) => (name === 'my_sign_up_details' ? details : null));
  auth.getUser.mockResolvedValue(userWith({ email: null, email_confirmed_at: null }));
  auth.updateUser.mockResolvedValue({ data: { user: {} }, error: null });
  auth.verifyOtp.mockResolvedValue({ data: {}, error: null });
});

const show = (ui: ReactElement, mode: 'light' | 'dark' = 'light') =>
  render(ui, {
    wrapper: ({ children }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 393, height: 852 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ThemeContext value={{ c: palette[mode], mode, preference: mode, setPreference: () => {} }}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </ThemeContext>
      </SafeAreaProvider>
    ),
  });

const button = (name: string) => screen.getByRole('button', { name });
const type = (label: string, text: string) =>
  act(async () => fireEvent.changeText(screen.getByLabelText(label), text));
const press = (name: string) => act(async () => fireEvent.press(button(name)));

describe('emails', () => {
  it('are trimmed and lower-cased before sending', () => {
    expect(cleanEmail('  Maya.Patel@Example.COM ')).toBe('maya.patel@example.com');
  });

  it.each(['maya@', 'maya@nowhere', 'maya patel@example.com', '@example.com'])(
    'refuses %s',
    (email) => expect(isValidEmail(email)).toBe(false),
  );

  it.each([
    [{ status: 0 }, 'send', 'G01'],
    [{ status: 422, code: 'email_exists', message: 'already registered' }, 'send', 'A11'],
    [{ status: 400, code: 'email_address_invalid' }, 'send', 'A09'],
    [{ status: 429, message: 'you can only request this after 41 seconds' }, 'send', 'A05'],
    [{ status: 403, message: 'Token has expired or is invalid' }, 'verify', 'A10'],
    [{ status: 429 }, 'verify', 'A06'],
  ] as const)('%o while %s is %s', (error, step, id) => {
    expect(describeEmailError(error, step).id).toBe(id);
  });
});

describe('A05 Name', () => {
  it('needs both names, and sends nothing while either is blank', async () => {
    await show(<Details />);
    await type(en.auth.firstName, '   ');
    await press(en.auth.continue);
    expect(screen.getAllByText(en.errors.P01!)).toHaveLength(2);
    expect(rpc).not.toHaveBeenCalledWith('save_my_name', expect.anything(), expect.anything());
  });

  it.each(['light', 'dark'] as const)('saves the name and goes to the email (%s)', async (mode) => {
    await show(<Details />, mode);
    await type(en.auth.firstName, 'Maya');
    await type(en.auth.lastName, 'Patel');
    await press(en.auth.continue);
    expect(rpc).toHaveBeenCalledWith(
      'save_my_name',
      { p_first_name: 'Maya', p_last_name: 'Patel' },
      expect.objectContaining({ kind: 'write' }),
    );
    expect(router.push).toHaveBeenCalledWith('/email');
  });

  it('fills in a name saved earlier, so coming back never loses it', async () => {
    details = { first_name: 'Maya', last_name: 'Patel', has_date_of_birth: false, age: null };
    await show(<Details />);
    expect(await screen.findByDisplayValue('Maya')).toBeTruthy();
    expect(screen.getByDisplayValue('Patel')).toBeTruthy();
  });

  it('shows a name that can’t be used under its own field (P03), and sends nothing', async () => {
    await show(<Details />);
    await type(en.auth.firstName, 'Maya');
    await type(en.auth.lastName, 'Patel 😀');
    await press(en.auth.continue);
    expect(screen.getAllByText(en.errors.P03!)).toHaveLength(1);
    expect(screen.queryByText(en.errors.P01!)).toBeNull();
    expect(rpc).not.toHaveBeenCalledWith('save_my_name', expect.anything(), expect.anything());
    await type(en.auth.lastName, 'Patel');
    expect(screen.queryByText(en.errors.P03!)).toBeNull();
  });

  it.each([
    ['', 'P01'],
    ['   ', 'P01'],
    ['Maya', null],
    ['  Mary   Ann ', null],
    ['Zoë-Anne O’Brien', null],
    ['😀', 'P03'],
    ['Maya ❤️', 'P03'],
    ['Ma\u0007ya', 'P03'],
    ['M'.repeat(51), 'P03'],
  ] as const)('checks %j the way the server does (%s)', (name, id) => {
    expect(nameProblem(name)).toBe(id);
  });

  it('shows a refusal the app did not expect above the form', async () => {
    jest.mocked(rpc).mockImplementation(async (name: string) => {
      if (name === 'save_my_name') throw new ApiError('NAME_INVALID', 422);
      return details;
    });
    await show(<Details />);
    await type(en.auth.firstName, 'Maya');
    await type(en.auth.lastName, 'Patel');
    await press(en.auth.continue);
    expect(screen.getByText(en.errors.P03!)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('once the email is confirmed, moves on to The basics for the date of birth', async () => {
    details = { first_name: 'Maya', last_name: 'Patel', has_date_of_birth: false, age: null };
    auth.getUser.mockResolvedValue(
      userWith({ email: 'maya@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' }),
    );
    await show(<Details />);
    await waitFor(() =>
      expect(jest.mocked(Redirect).mock.calls.at(-1)?.[0]).toEqual({ href: '/profile/1' }),
    );
  });
});

describe('A06 Email', () => {
  it('refuses an invalid address without sending (A09)', async () => {
    await show(<Email />);
    await type(en.auth.emailLabel, 'maya@nowhere');
    await press(en.auth.sendCode);
    expect(screen.getByText(en.errors.A09!)).toBeTruthy();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('sends the cleaned address and goes to the code', async () => {
    await show(<Email />, 'dark');
    await type(en.auth.emailLabel, '  Maya@Example.TEST ');
    await press(en.auth.sendCode);
    expect(auth.updateUser).toHaveBeenCalledWith({ email: 'maya@example.test' });
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/email-code',
      params: expect.objectContaining({ email: 'maya@example.test' }),
    });
  });

  it('says when another account already uses the address (A11)', async () => {
    auth.updateUser.mockResolvedValueOnce({
      data: { user: null },
      error: {
        status: 422,
        code: 'email_exists',
        message: 'A user with this email address has already been registered',
      },
    });
    await show(<Email />);
    await type(en.auth.emailLabel, 'taken@example.test');
    await press(en.auth.sendCode);
    expect(screen.getByText(en.errors.A11!)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('fills in an address still waiting for its code', async () => {
    auth.getUser.mockResolvedValue(userWith({ email: null, new_email: 'maya@example.test' }));
    await show(<Email />);
    expect(await screen.findByDisplayValue('maya@example.test')).toBeTruthy();
  });
});

describe('A07 Email code', () => {
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ email: 'maya@example.test' });
  });

  it('a wrong, expired or used code shows A10 under the boxes', async () => {
    auth.verifyOtp.mockResolvedValueOnce({
      data: {},
      error: { status: 403, message: 'Token has expired or is invalid' },
    });
    await show(<EmailCode />);
    await type(en.auth.codeLabel, '000000');
    expect(auth.verifyOtp).toHaveBeenCalledWith({
      email: 'maya@example.test',
      token: '000000',
      type: 'email_change',
    });
    expect(screen.getByText(en.errors.A10!)).toBeTruthy();
    expect(router.dismissTo).not.toHaveBeenCalled();
  });

  it('the right code confirms the email and returns to the sign-up steps', async () => {
    await show(<EmailCode />, 'dark');
    await type(en.auth.codeLabel, '482913');
    expect(router.dismissTo).toHaveBeenCalledWith('/details');
  });

  it('“Change email” goes back to the address', async () => {
    await show(<EmailCode />);
    await press(en.auth.changeEmail);
    expect(router.back).toHaveBeenCalled();
  });
});
