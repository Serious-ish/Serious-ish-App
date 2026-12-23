import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ComponentType } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import ContactCode from '../app/contact-info/code';
import EditContact from '../app/contact-info/edit';
import ConfirmItsYou from '../app/contact-info/index';
import { contactKeys } from '@/features/contact/contact';
import { en } from '@/i18n/en';
import { ApiError, edge } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { supabase } from '@/lib/supabase';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: {
    push: jest.fn(),
    back: jest.fn(),
    replace: jest.fn(),
    dismiss: jest.fn(),
    dismissTo: jest.fn(),
    setParams: jest.fn(),
  },
  useLocalSearchParams: jest.fn(),
  Redirect: ({ href }: { href: string }) => {
    const { Text } = jest.requireActual('react-native');
    return <Text>{`to ${href}`}</Text>;
  },
}));
jest.mock('@/lib/installId', () => ({ installId: async () => 'install-1' }));
jest.mock('@/lib/supabase', () => ({
  supabase: { auth: { getUser: jest.fn(), onAuthStateChange: jest.fn() } },
}));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), edge: jest.fn() }));

// FT-066: the screens. The rules are in supabase/tests/safety/101_change_contact.test.sql.
const t = en.contact;
const user = (phone: string, email: string) =>
  jest
    .mocked(supabase!.auth.getUser)
    .mockResolvedValue({ data: { user: { phone, email } }, error: null } as never);

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  jest.mocked(edge).mockResolvedValue({ ok: true });
  user('14165550123', 'amara@example.test');
});
afterEach(() => queryClient.clear());

const show = async (
  Screen: ComponentType,
  expected: string,
  params: Record<string, string> = {},
  mode: 'light' | 'dark' = 'light',
) => {
  jest.mocked(useLocalSearchParams).mockReturnValue(params);
  await render(<Screen />, {
    wrapper: ({ children }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 402, height: 874 },
          insets: { top: 62, left: 0, right: 0, bottom: 34 },
        }}
      >
        <ThemeContext value={{ c: palette[mode], mode, preference: mode, setPreference: () => {} }}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </ThemeContext>
      </SafeAreaProvider>
    ),
  });
  await screen.findByText(expected);
};
const prove = () => queryClient.setQueryData(contactKeys.proven, Date.now() + 60_000);
const press = async (name: string | RegExp) =>
  act(async () => fireEvent.press(screen.getByRole('button', { name })));
const type = async (label: string, text: string) =>
  act(async () => fireEvent.changeText(screen.getByLabelText(label), text));
const refuse = (code: string, status: number, retryAfter?: number) =>
  jest.mocked(edge).mockRejectedValueOnce(new ApiError(code, status, retryAfter));
const sent = () => jest.mocked(edge).mock.calls.map(([, body]) => body);

describe('First, confirm it’s you', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(ConfirmItsYou, t.text, {}, mode);
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('sends the code to the one picked, showing neither in full', async () => {
    await show(ConfirmItsYou, '+1 ••• ••• 0123');
    expect(screen.getByText('a•••••@example.test')).toBeOnTheScreen();
    await press(/^Email me a code/);
    expect(sent()).toEqual([{ action: 'send', step: 'current', channel: 'email' }]);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/contact-info/code',
      params: { channel: 'email' },
    });
  });

  it('offers only what the account has', async () => {
    user('14165550123', '');
    await show(ConfirmItsYou, t.text);
    expect(screen.queryByText(t.email)).toBeNull();
  });

  it('goes on to a code sent moments ago, with the rest of its minute', async () => {
    await show(ConfirmItsYou, t.text);
    refuse('PHONE_CODE_TOO_SOON', 429, 41);
    await press(/^Text me a code/);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/contact-info/code',
      params: { channel: 'phone', wait: '41' },
    });
  });

  it('stays, and says so, when no code could be sent', async () => {
    await show(ConfirmItsYou, t.text);
    refuse('SMS_UNAVAILABLE', 503);
    await press(/^Text me a code/);
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByText(en.errors.A08!)).toBeOnTheScreen();
  });
});

describe('Enter the six-digit code', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(ContactCode, 'Sent to +1 416 555 0123', { channel: 'phone' }, mode);
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('opens the form with the right code to the current one', async () => {
    await show(ContactCode, 'Sent to +1 416 555 0123', { channel: 'phone' });
    await type(en.auth.codeLabel, '123456');
    expect(jest.mocked(edge).mock.calls[0]).toEqual([
      'change-contact',
      { action: 'check', step: 'current', channel: 'phone', code: '123456' },
      expect.objectContaining({ headers: { 'x-device-id': 'install-1' } }),
    ]);
    expect(router.replace).toHaveBeenCalledWith('/contact-info/edit');
    expect(queryClient.getQueryData(contactKeys.proven)).toBeGreaterThan(Date.now() + 590_000);
  });

  it('changes nothing with a wrong code', async () => {
    await show(ContactCode, 'Sent to +1 416 555 0145', { channel: 'phone', value: '4165550145' });
    refuse('PHONE_CODE_WRONG', 400);
    await type(en.auth.codeLabel, '999999');
    expect(screen.getByText(en.errors.A03!)).toBeOnTheScreen();
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(contactKeys.mine)).toEqual({
      phone: '4165550123',
      email: 'amara@example.test',
    });
  });

  it('returns to the form once the new number is confirmed', async () => {
    await show(ContactCode, 'Sent to +1 416 555 0145', { channel: 'phone', value: '4165550145' });
    await type(en.auth.codeLabel, '123456');
    expect(sent()).toEqual([
      { action: 'check', step: 'new', channel: 'phone', value: '+14165550145', code: '123456' },
    ]);
    expect(queryClient.getQueryData(contactKeys.mine)).toMatchObject({ phone: '4165550145' });
    expect(router.dismissTo).toHaveBeenCalledWith({
      pathname: '/contact-info/edit',
      params: { changed: 'phone' },
    });
  });

  it('asks for the new email’s code next when both were changed', async () => {
    await show(ContactCode, 'Sent to +1 416 555 0145', {
      channel: 'phone',
      value: '4165550145',
      thenEmail: 'new@example.test',
    });
    await type(en.auth.codeLabel, '123456');
    expect(sent()[1]).toEqual({
      action: 'send',
      step: 'new',
      channel: 'email',
      value: 'new@example.test',
    });
    expect(router.replace).toHaveBeenCalledWith({
      pathname: '/contact-info/code',
      params: { channel: 'email', value: 'new@example.test' },
    });
  });

  it('starts again when the 10 minutes are over', async () => {
    await show(ContactCode, 'Sent to +1 416 555 0145', { channel: 'phone', value: '4165550145' });
    refuse('CONTACT_PROOF_REQUIRED', 403);
    await type(en.auth.codeLabel, '123456');
    expect(router.dismissTo).toHaveBeenCalledWith({
      pathname: '/contact-info',
      params: { expired: '1' },
    });
  });
});

describe('Your contact information', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    prove();
    await show(EditContact, t.confirmed, {}, mode);
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('is closed without the proof', async () => {
    await show(EditContact, 'to /contact-info');
    expect(screen.queryByText(t.confirmed)).toBeNull();
  });

  it('has nothing to save until something is different', async () => {
    prove();
    await show(EditContact, t.confirmed);
    expect(screen.getByRole('button', { name: t.save })).toBeDisabled();
    await type(en.auth.emailLabel, ' Amara@Example.test');
    expect(screen.getByRole('button', { name: t.save })).toBeDisabled();
    await type(en.auth.emailLabel, 'new@example.test');
    expect(screen.getByRole('button', { name: t.save })).toBeEnabled();
  });

  it('sends the phone’s code first when both are different', async () => {
    prove();
    await show(EditContact, t.confirmed);
    await type(en.auth.phoneLabel, '416 555 0145');
    await type(en.auth.emailLabel, 'new@example.test');
    await press(t.save);
    expect(sent()).toEqual([
      { action: 'send', step: 'new', channel: 'phone', value: '+14165550145' },
    ]);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/contact-info/code',
      params: { channel: 'phone', value: '4165550145', thenEmail: 'new@example.test' },
    });
  });

  it('refuses one that is on another account', async () => {
    prove();
    await show(EditContact, t.confirmed);
    await type(en.auth.emailLabel, 'taken@example.test');
    refuse('EMAIL_TAKEN', 409);
    await press(t.save);
    expect(screen.getByText(t.emailTaken)).toBeOnTheScreen();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('checks the form before asking for a code', async () => {
    prove();
    await show(EditContact, t.confirmed);
    await type(en.auth.phoneLabel, '416 555');
    await press(t.save);
    expect(screen.getByText(en.errors.A01!)).toBeOnTheScreen();
    expect(edge).not.toHaveBeenCalled();
  });

  it('says what was changed', async () => {
    prove();
    await show(EditContact, t.phoneChanged, { changed: 'phone' });
  });
});
