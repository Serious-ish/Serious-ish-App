import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import * as Reanimated from 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import Match from '../app/match/[id]';
import { quoteFor, timeLeft } from '@/features/discovery/match';
import { en } from '@/i18n/en';
import { ApiError, edge, read, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { noteServerTime, resetServerClock } from '@/lib/serverClock';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: () => true, replace: jest.fn(), dismissTo: jest.fn() },
  useLocalSearchParams: () => ({ id: '00000000-0000-4000-8000-000000000001', member: 'Simone' }),
}));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/session', () => ({ useSession: () => ({ ready: true, userId: 'me' }) }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  read: jest.fn(),
  rpc: jest.fn(),
  edge: jest.fn(),
}));

// FT-035. That a mutual like makes exactly one match, with the longer of the two windows, is tested in
// supabase/tests; that it opens this screen once, in discover.test.tsx.
const NOW = Date.parse('2026-12-23T18:00:00Z');
const inHours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();
let member: () => unknown;
let expires: () => unknown;

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  noteServerTime(NOW, 0, performance.now(), performance.now());
  member = () => ({
    member_id: 'Simone',
    display_name: 'Simone',
    age: 31,
    area_label: 'Leslieville',
    relationship_intent: 'Serious',
    photos: [{ photo_id: 'theirs' }],
    prompts: [],
    interests: [],
    answers: {},
  });
  expires = () => [{ expires_at: inHours(24) }];
  jest.mocked(rpc).mockImplementation(async () => member());
  jest.mocked(edge).mockResolvedValue({ links: [] });
  jest.mocked(read).mockImplementation(async (table) => (table === 'matches' ? expires() : []));
});
afterEach(() => {
  queryClient.clear();
  resetServerClock();
  jest.restoreAllMocks();
});

const show = (mode: 'light' | 'dark' = 'light') =>
  render(<Match />, {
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
const press = async (name: string) =>
  act(async () => fireEvent.press(await screen.findByRole('button', { name })));

describe('The match moment (B06)', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(mode);
    await screen.findByText('You have 24h to start the conversation.');
    expect(screen.getByRole('header', { name: 'It’s a match' })).toBeTruthy();
    expect(screen.getByText('You and Simone liked each other')).toBeTruthy();
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('Say hello opens the conversation, Keep swiping goes back', async () => {
    await show();
    await press('Say hello');
    expect(router.dismissTo).toHaveBeenCalledWith({
      pathname: '/chat',
      params: { match: '00000000-0000-4000-8000-000000000001' },
    });
    await press('Keep swiping');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('never guesses the time left', async () => {
    expires = () => {
      throw new ApiError('SERVER', 500);
    };
    await show();
    await screen.findByText('You and Simone liked each other');
    expect(screen.queryByText(/to start the conversation/)).toBeNull();
  });

  it('says only that they aren’t available when they have gone', async () => {
    member = () => null;
    await show();
    await screen.findByText(en.errors.D07!);
    await press('Back');
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('only fades in with reduce motion on', async () => {
    const pop = jest.spyOn(Reanimated, 'withSequence');
    jest.spyOn(Reanimated, 'useReducedMotion').mockReturnValue(true);
    await show();
    await screen.findByText('You and Simone liked each other');
    expect(pop).not.toHaveBeenCalled();
    await waitFor(() => expect(JSON.stringify(screen.toJSON())).not.toContain('"scale":0.7'));
  });
});

describe('the time left', () => {
  it.each([
    [24, '24h'],
    [48, '48h'],
    [168, '1 week'],
    // A match found again after a lost reply is already running.
    [21, '21h'],
    [150, '6 days'],
    [0.2, '1h'],
  ])('%s hours is %s', (hours, words) => {
    expect(timeLeft(inHours(hours))).toBe(words);
  });

  it('goes by the server’s clock, not the phone’s', () => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW + 20 * 3_600_000);
    expect(timeLeft(inHours(24))).toBe('24h');
  });
});

it('keeps one line for a match', () => {
  const lines = ['0', '1', '2'].map((n) => quoteFor(`00000000-0000-4000-8000-00000000000${n}`));
  expect(new Set(lines)).toEqual(new Set(en.match.quotes));
});
