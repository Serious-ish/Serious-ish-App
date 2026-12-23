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
  useLocalSearchParams: () => ({ id: mockId }),
}));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/session', () => ({ useSession: () => ({ ready: true, userId: 'me' }) }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  read: jest.fn(),
  rpc: jest.fn(),
  edge: jest.fn(),
}));

let mockId = '';

// FT-035. That a mutual like makes exactly one match, with the longer of the two windows, is tested in
// supabase/tests; that it opens this screen once, in discover.test.tsx.
const NOW = Date.parse('2026-12-23T18:00:00Z');
const inHours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();
let member: () => unknown;
let matches: () => unknown;
const row = (over = {}) => ({
  member_low_id: 'me',
  member_high_id: 'Simone',
  expires_at: inHours(24),
  status_now: 'active',
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockId = '00000000-0000-4000-8000-000000000001';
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
  matches = () => [row()];
  jest.mocked(rpc).mockImplementation(async () => member());
  jest.mocked(edge).mockResolvedValue({ links: [] });
  jest.mocked(read).mockImplementation(async (table) => (table === 'matches' ? matches() : []));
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

  it.each([
    [row(), 'Simone'],
    [row({ member_low_id: 'Alessia', member_high_id: 'me' }), 'Alessia'],
  ])('takes the other person from the match', async (match, other) => {
    matches = () => [match];
    await show();
    await screen.findByText(/liked each other/);
    expect(rpc).toHaveBeenCalledWith('member_card', { p_member_id: other }, expect.anything());
  });

  it.each([
    ['no such match of theirs', []],
    ['one that has expired', [row({ status_now: 'expired' })]],
    ['one that was ended', [row({ status_now: 'unmatched' })]],
  ])('celebrates nothing for %s', async (_what, rows) => {
    matches = () => rows;
    await show();
    await screen.findByText(en.errors.D07!);
    expect(screen.queryByText(/liked each other/)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('says nothing until the match has loaded', async () => {
    let answer = (_rows: unknown) => {};
    matches = () => new Promise((resolve) => (answer = resolve));
    await show();
    expect(screen.queryByText(/match|liked/)).toBeNull();
    await act(async () => answer([row()]));
    await screen.findByText('You and Simone liked each other');
  });

  it('asks the server nothing for a link with a made-up ID', async () => {
    mockId = 'anything&or=(status.eq.active)';
    await show();
    await screen.findByText(en.errors.D07!);
    expect(jest.mocked(read).mock.calls.filter(([table]) => table === 'matches')).toEqual([]);
  });

  it('offers another try when the match can’t be read', async () => {
    matches = () => {
      throw new ApiError('OFFLINE', null);
    };
    await show();
    await screen.findByText(en.errors.G01!);
    matches = () => [row()];
    await press('Try again');
    await screen.findByText('You and Simone liked each other');
  });

  it('shows no time once the deadline has passed', async () => {
    matches = () => [row({ expires_at: inHours(0) })];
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
    [0, null],
    [-3, null],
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
