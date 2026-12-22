import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import Filters from '../app/filters';
import { en } from '@/i18n/en';
import { ApiError, read, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  read: jest.fn(),
  rpc: jest.fn(),
}));

// FT-032: the screen. What each filter does to the cards is tested in
// supabase/tests/safety/100_basic_filters.test.sql.
const t = en.filters;
const saved = {
  seeking_genders: ['women'],
  age_min: 27,
  age_max: 38,
  max_distance_km: 25,
  go_further: true,
  active_this_week: true,
  complete_profiles_only: false,
};

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  jest.mocked(read).mockResolvedValue([saved]);
  jest.mocked(rpc).mockResolvedValue(null);
});
afterEach(() => queryClient.clear());

const show = async (mode: 'light' | 'dark' = 'light', expected: string = t.basics) => {
  await render(<Filters />, {
    wrapper: ({ children }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 402, height: 874 },
          insets: { top: 62, left: 0, right: 0, bottom: 34 },
        }}
      >
        <ThemeContext value={{ c: palette[mode], mode, preference: mode, setPreference: () => {} }}>
          <QueryClientProvider client={queryClient}>
            <GestureHandlerRootView>{children}</GestureHandlerRootView>
          </QueryClientProvider>
        </ThemeContext>
      </SafeAreaProvider>
    ),
  });
  await screen.findByText(expected);
};
const press = async (role: 'button' | 'radio' | 'switch', name: string | RegExp) =>
  act(async () => fireEvent.press(screen.getByRole(role, { name })));
const slide = async (label: string, action: 'increment' | 'decrement') =>
  act(async () =>
    fireEvent(screen.getByLabelText(label), 'accessibilityAction', {
      nativeEvent: { actionName: action },
    }),
  );
const sent = () => jest.mocked(rpc).mock.calls.at(-1);

describe('Filters (B03)', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(mode);
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('has the six basic filters, as saved, and nothing to buy', async () => {
    await show();
    expect(screen.getByRole('radio', { name: 'Women' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Everyone' })).not.toBeChecked();
    expect(screen.getAllByRole('adjustable').map((s) => s.props.accessibilityValue.text)).toEqual([
      '27',
      '38',
      '25 km',
    ]);
    expect(screen.getAllByRole('switch').map((s) => s.props.accessibilityState.checked)).toEqual([
      true,
      true,
      false,
    ]);
    expect(screen.queryByText(/elite|verified|plan/i)).toBeNull();
  });

  it('saves all six on Show people, gets new cards and goes back', async () => {
    await show();
    const reset = jest.spyOn(queryClient, 'resetQueries');
    await press('radio', 'Men');
    await slide('Age range, Youngest', 'increment');
    await slide('Age range, Oldest', 'decrement');
    await slide(t.distance, 'increment');
    await press('switch', /Go further/);
    await press('switch', /Active this week/);
    await press('switch', /Complete profiles/);
    expect(rpc).not.toHaveBeenCalled();
    await press('button', t.apply);
    expect(sent()?.slice(0, 2)).toEqual([
      'save_my_filters',
      {
        p_seeking: ['men'],
        p_age_min: 28,
        p_age_max: 37,
        p_max_distance_km: 26,
        p_go_further: false,
        p_active_this_week: false,
        p_complete_profiles: true,
      },
    ]);
    expect(reset).toHaveBeenCalledWith({ queryKey: ['discover'] });
    expect(router.back).toHaveBeenCalled();
  });

  it('shows the oldest age as 60+ and saves it as no limit', async () => {
    jest.mocked(read).mockResolvedValue([{ ...saved, age_min: 18, age_max: 99 }]);
    await show();
    expect(screen.getByText('18 – 60+', { includeHiddenElements: true })).toBeTruthy();
    await press('button', t.apply);
    expect(sent()?.[1]).toMatchObject({ p_age_max: 99 });
  });

  it('keeps the youngest under the oldest', async () => {
    jest.mocked(read).mockResolvedValue([{ ...saved, age_min: 30, age_max: 31 }]);
    await show();
    await slide('Age range, Youngest', 'increment');
    await slide('Age range, Oldest', 'decrement');
    expect(screen.getByText('30 – 31', { includeHiddenElements: true })).toBeTruthy();
  });

  it('keeps groups the three choices cannot show, and names them', async () => {
    jest
      .mocked(read)
      .mockResolvedValue([{ ...saved, seeking_genders: ['non_binary_people', 'women'] }]);
    await show();
    expect(screen.getByText('Non-binary people, Women')).toBeTruthy();
    for (const choice of screen.getAllByRole('radio')) expect(choice).not.toBeChecked();
    await press('button', t.apply);
    expect(sent()?.[1]).toMatchObject({ p_seeking: ['non_binary_people', 'women'] });
  });

  it('Reset puts back the starting filters, but not who to date', async () => {
    await show();
    await press('radio', 'Men');
    await press('button', t.reset);
    expect(rpc).not.toHaveBeenCalled();
    await press('button', t.apply);
    expect(sent()?.[1]).toEqual({
      p_seeking: ['women'],
      p_age_min: 18,
      p_age_max: 99,
      p_max_distance_km: 25,
      p_go_further: false,
      p_active_this_week: false,
      p_complete_profiles: false,
    });
  });

  it('stays, with the reason and the choices, when the save fails', async () => {
    jest.mocked(rpc).mockRejectedValue(new ApiError('SERVER_ERROR', 500));
    await show();
    await press('radio', 'Men');
    await press('button', t.apply);
    expect(await screen.findByText(en.errors.G02!)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Men' })).toBeChecked();
    expect(router.back).not.toHaveBeenCalled();
  });

  it('offers another try when they cannot be read', async () => {
    jest.mocked(read).mockRejectedValueOnce(new ApiError('SERVER_ERROR', 500));
    await show('light', en.errors.G02!);
    await act(async () =>
      fireEvent.press(await screen.findByRole('button', { name: /again|retry/i })),
    );
    expect(await screen.findByText(t.basics)).toBeTruthy();
  });
});
