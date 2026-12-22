import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { dateOfBirthProblem, isoDate } from '@/features/auth/signUpDetails';
import { readProfileDraft, saveStep } from '@/features/profile/profileSteps';
import { TheBasics } from '@/features/profile/TheBasics';
import { en } from '@/i18n/en';
import { checkAgeSignal } from '@/lib/ageSignal';
import { ApiError, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, rpc: jest.fn() };
});
// The rest of the step is already answered, so only the date is asked for here.
jest.mock('@/features/profile/profileSteps', () => ({
  ...jest.requireActual('@/features/profile/profileSteps'),
  readProfileDraft: jest.fn(async () => ({
    area_label: 'Leslieville',
    hometown: null,
    height_cm: null,
  })),
  saveStep: jest.fn(async () => {}),
}));
jest.mock('@/lib/session', () => ({ useSession: () => ({ ready: true, userId: 'm1' }) }));
jest.mock('@/lib/ageSignal', () => ({ checkAgeSignal: jest.fn(async () => 'adult') }));

// FT-017: the date of birth at the top of P01 The basics (PRD A08). The server works out the age
// and blocks under 18 (supabase/tests/safety/88_date_of_birth.test.sql); the block screen is in
// notices.test.tsx.

describe('dateOfBirthProblem', () => {
  const today = new Date(2026, 11, 8);

  it.each([
    ['31 February', '2', '31', '2001'],
    ['29 February outside a leap year', '2', '29', '2005'],
    ['month 13', '13', '1', '1990'],
    ['a two-digit year', '4', '1', '90'],
    ['a blank month', '', '1', '1990'],
    ['tomorrow', '12', '9', '2026'],
    ['1 January 1900', '1', '1', '1900'],
  ])('refuses %s (V02)', (_, month, day, year) => {
    expect(dateOfBirthProblem(month, day, year, today)).toBe('V02');
  });

  it.each([
    ['29 February in a leap year', '2', '29', '2004'],
    ['today, which the server then blocks', '12', '8', '2026'],
    ['a single-digit month and day', '4', '1', '1990'],
  ])('accepts %s', (_, month, day, year) => {
    expect(dateOfBirthProblem(month, day, year, today)).toBeNull();
  });

  it('sends the date as YYYY-MM-DD', () => {
    expect(isoDate('4', '1', '1990')).toBe('1990-04-01');
  });
});

let details: object | null;
afterEach(() => queryClient.clear());
beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  details = { first_name: 'Maya', last_name: 'Patel', has_date_of_birth: false, age: null };
  jest.mocked(rpc).mockImplementation(async (name: string) => {
    if (name === 'my_sign_up_details') return details;
    details = { first_name: 'Maya', last_name: 'Patel', has_date_of_birth: true, age: 36 };
    return 'adult';
  });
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

// Typed as DD MM YYYY, then Continue.
const type = async (digits: string) => {
  const field = await screen.findByLabelText(en.basics.dateOfBirth);
  await act(async () => fireEvent.changeText(field, digits));
};
const enter = async (digits: string) => {
  await type(digits);
  await act(async () => fireEvent.press(screen.getByRole('button', { name: en.auth.continue })));
};
const dateSent = () =>
  jest.mocked(rpc).mock.calls.filter(([name]) => name === 'save_my_date_of_birth');

describe('P01 The basics: date of birth', () => {
  it('refuses an impossible date under the fields and sends nothing', async () => {
    await show(<TheBasics />);
    await enter('31022001');
    expect(screen.getByText(en.errors.V02!)).toBeTruthy();
    expect(dateSent()).toEqual([]);
  });

  it.each(['light', 'dark'] as const)(
    'reads the date back in words with the age, then saves it before the step (%s)',
    async (mode) => {
      await show(<TheBasics />, mode);
      expect(await screen.findByText(en.basics.notice)).toBeTruthy();
      await type('01041990');
      expect(screen.getByDisplayValue('1 April 1990')).toBeTruthy();
      expect(screen.getByText(en.basics.yearsOld)).toBeTruthy();
      expect(dateSent()).toEqual([]);
      await enter('01041990');
      expect(rpc).toHaveBeenCalledWith(
        'save_my_date_of_birth',
        { p_date: '1990-04-01' },
        expect.objectContaining({ kind: 'write' }),
      );
      expect(saveStep).toHaveBeenCalledWith(1, { hometown: '', height_cm: null });
      // Locked: the age comes from the server, and there is no field to type in.
      expect(await screen.findByText('36')).toBeTruthy();
      expect(screen.queryByLabelText(en.basics.dateOfBirth)).toBeNull();
      expect(screen.toJSON()).toMatchSnapshot();
    },
  );

  it('saves no date while another answer on the screen is missing, because it can’t be undone', async () => {
    jest.mocked(readProfileDraft).mockResolvedValueOnce(null);
    await show(<TheBasics />);
    await enter('01041990');
    expect(screen.getByText(en.errors.P02!)).toBeTruthy();
    expect(dateSent()).toEqual([]);
  });

  it('does not send the date again when only the rest of the step failed', async () => {
    jest.mocked(saveStep).mockRejectedValueOnce(new ApiError('SERVER_ERROR', 500));
    await show(<TheBasics />);
    await enter('01041990');
    await act(async () => fireEvent.press(screen.getByRole('button', { name: en.auth.continue })));
    expect(dateSent()).toHaveLength(1);
    expect(saveStep).toHaveBeenCalledTimes(2);
  });

  // FT-018: the phone's store age signal is asked only after an adult date (lib/ageSignal.test.ts).
  it('asks for the store age signal after an adult date of birth', async () => {
    await show(<TheBasics />);
    await enter('01041990');
    expect(checkAgeSignal).toHaveBeenCalledWith('m1');
  });

  it('does not ask for the store age signal under 18', async () => {
    jest
      .mocked(rpc)
      .mockImplementation(async (name: string) =>
        name === 'my_sign_up_details' ? details : 'under_18',
      );
    await show(<TheBasics />);
    await enter('01042012');
    expect(checkAgeSignal).not.toHaveBeenCalled();
    expect(saveStep).not.toHaveBeenCalled();
  });

  it('shows a server refusal of the date under the fields', async () => {
    jest.mocked(rpc).mockImplementation(async (name: string) => {
      if (name === 'my_sign_up_details') return details;
      throw new ApiError('DOB_INVALID', 422);
    });
    await show(<TheBasics />);
    await enter('01041990');
    expect(screen.getByText(en.errors.V02!)).toBeTruthy();
  });
});
