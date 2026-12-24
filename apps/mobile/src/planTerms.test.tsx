import { palette } from '@serious-ish/design-tokens';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState, type ReactNode } from 'react';

import { firstTerm, PlanTerms, renewalDate } from '@/features/plans/PlanTerms';
import type { PlanOption, Term } from '@/lib/purchases';
import { ThemeContext } from '@/theme/ThemeProvider';

// FT-057: the three lengths of a plan. What may be sold at all is checked in purchases.test.ts, and
// how the rows look in the gallery's snapshots.

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));

const option = (term: Term, weeklyAmount: number, price: string) =>
  ({ tier: 'spark', term, price, weekly: `$${weeklyAmount}`, weeklyAmount }) as PlanOption;
const spark = [
  option('week', 14.99, '$14.99'),
  option('month', 8.99, '$38.99'),
  option('quarter', 6.99, '$90.99'),
];

function Plans({ options }: { options?: PlanOption[] }) {
  const [chosen, setChosen] = useState(firstTerm(options ?? []));
  return (
    <PlanTerms
      options={options}
      chosen={chosen}
      onChoose={setChosen}
      today={new Date(2026, 11, 24)}
    />
  );
}
const wrapper = ({ children }: { children: ReactNode }) => (
  <ThemeContext
    value={{ c: palette.light, mode: 'light', preference: 'light', setPreference: () => {} }}
  >
    {children}
  </ThemeContext>
);
const rows = () => screen.getAllByRole('radio').map((row) => row.props.accessibilityLabel);

it('shows exactly three lengths, with the longest chosen first', async () => {
  await render(<Plans options={spark} />, { wrapper });
  expect(rows()).toEqual([
    '1 week, $14.99',
    '1 month, $8.99 per week, Save 40%',
    '3 months, $6.99 per week, Save 53%',
  ]);
  expect(screen.getByRole('radio', { name: /3 months/ })).toBeChecked();
});

it("shows the store's total, the period and the renewal for the chosen length", async () => {
  await render(<Plans options={spark} />, { wrapper });
  expect(screen.getByText('Total today: $90.99, plus any tax')).toBeOnTheScreen();
  expect(
    screen.getByText('Renews at $90.99 every 3 months, starting March 24, 2027, until you cancel.'),
  ).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('radio', { name: /1 month/ }));
  expect(screen.getByText('Total today: $38.99, plus any tax')).toBeOnTheScreen();
  expect(
    screen.getByText('Renews at $38.99 every month, starting January 24, 2027, until you cancel.'),
  ).toBeOnTheScreen();
});

it('disables a length that is not on sale, and claims no saving without the 1-week price', async () => {
  await render(<Plans options={spark.slice(1, 2)} />, { wrapper });
  expect(rows()).toEqual([
    '1 week, Not available right now',
    '1 month, $8.99 per week',
    '3 months, Not available right now',
  ]);
  const gone = screen.getByRole('radio', { name: /3 months/ });
  expect(gone).toBeDisabled();
  await fireEvent.press(gone);
  expect(screen.getByRole('radio', { name: /1 month/ })).toBeChecked();
});

it('shows no price at all while loading or with nothing on sale', async () => {
  const { rerender } = await render(<Plans />, { wrapper });
  expect(rows()).toEqual(['1 week, Loading', '1 month, Loading', '3 months, Loading']);
  await rerender(<Plans options={[]} />);
  expect(screen.getAllByText('Not available right now')).toHaveLength(3);
  expect(screen.queryByText(/\$|Total/)).toBeNull();
});

it('renews on the same day, or on the last day of a shorter month', () => {
  const on = (term: Term, y: number, m: number, d: number) =>
    renewalDate(term, new Date(y, m - 1, d)).toDateString();
  expect(on('week', 2026, 12, 28)).toBe('Mon Jan 04 2027');
  expect(on('month', 2027, 1, 31)).toBe('Sun Feb 28 2027');
  expect(on('quarter', 2026, 11, 30)).toBe('Sun Feb 28 2027');
});
