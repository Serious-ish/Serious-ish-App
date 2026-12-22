import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import Home from '../app/(tabs)/home';
import { actionAt } from '@/features/discovery/StackCard';
import { en } from '@/i18n/en';
import { track } from '@/lib/analytics';
import { ApiError, edge, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() } }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }));
jest.mock('@/lib/session', () => ({ useSession: () => ({ ready: true, userId: 'me' }) }));
let mockPaused = false;
jest.mock('@/lib/gate', () => ({
  ...jest.requireActual('@/lib/gate'),
  useGate: () => ({ place: { to: 'tabs', paused: mockPaused } }),
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  rpc: jest.fn(),
  edge: jest.fn(),
}));

// FT-029: Discover's stack. Who the server puts in it, and in what order, is tested in
// supabase/tests/safety/98_discovery_feed.test.sql.

const NAMES = [
  'Simone',
  'Alessia',
  'Amara',
  'Noor',
  'Jess',
  'Mei',
  'Ana',
  'Kit',
  'Zoe',
  'Lena',
  'Ida',
];
const card = (name: string) => ({
  member_id: name,
  display_name: name,
  age: 31,
  area_label: 'Leslieville',
  relationship_intent: 'Serious',
  photos: [{ photo_id: `${name}-1` }, { photo_id: `${name}-2` }],
  prompts: [],
  interests: ['Trail running', 'Live jazz', 'Museums', 'Baking'],
  answers: { job_title: 'Policy analyst' },
  new_here: name === 'Simone',
  ...(name === 'Simone' && { distance_band: 'under_5_km' }),
});
const allowance = { available: true, unlimited: false, left: 1, resets_at: '2026-12-28T05:00:00Z' };
let people: string[];
let feedFails: boolean;
const feedCalls = () =>
  jest.mocked(rpc).mock.calls.filter(([name]) => name === 'get_discovery_feed');

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  mockPaused = false;
  feedFails = false;
  people = NAMES;
  jest.mocked(edge).mockImplementation(async (_name, body) => ({
    links: (body as { photo_ids: string[] }).photo_ids.map((id) => ({
      photo_id: id,
      url: `https://x/${id}`,
    })),
  }));
  jest.mocked(rpc).mockImplementation(async (name, args) => {
    if (name === 'my_usage')
      return { tier: 'free', like: allowance, rewind: allowance, superlike: allowance };
    if (feedFails) throw new ApiError('SERVER', 500);
    const { p_except } = args as { p_except: string[] };
    return {
      cards: people
        .filter((p) => !p_except.includes(p))
        .slice(0, 10)
        .map(card),
    };
  });
});
afterEach(() => queryClient.clear());

const show = (mode: 'light' | 'dark' = 'light') =>
  render(<Home />, {
    wrapper: ({ children }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 393, height: 852 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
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
const press = async (name: string | RegExp) => {
  const target = await screen.findByRole('button', { name });
  await act(async () => fireEvent.press(target));
};
const drawn = () => JSON.stringify(screen.toJSON());

describe('Discover (B01)', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(mode);
    await screen.findByText('Simone');
    await waitFor(() => expect(drawn()).toContain('https://x/Amara-1'));
    await screen.findByLabelText('Super like, 1 left');
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('shows the distance as a band, the job, three interests and what they want', async () => {
    await show();
    await screen.findByText('Under 5 km away');
    for (const words of ['Policy analyst', 'Museums', 'Serious', 'New here'])
      expect(screen.getByText(words, { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByText('Baking')).toBeNull();
    expect(track).toHaveBeenCalledWith('discover_card_viewed');
  });

  it('opens Filters', async () => {
    await show();
    await press('Filters');
    expect(router.push).toHaveBeenCalledWith('/filters');
  });

  it('shows the area when the server gives no distance', async () => {
    await show();
    await press('Pass');
    await screen.findByText('Alessia');
    expect(screen.getByText('Leslieville')).toBeTruthy();
    expect(screen.queryByText('New here', { includeHiddenElements: true })).toBeNull();
  });

  it('gets the next two cards and the next photo ready, without words', async () => {
    await show();
    await screen.findByText('Simone');
    await waitFor(() => {
      for (const id of ['Simone-1', 'Simone-2', 'Alessia-1', 'Amara-1'])
        expect(drawn()).toContain(`https://x/${id}`);
    });
    expect(drawn()).not.toContain('https://x/Noor-1');
    expect(screen.queryByText('Alessia', { includeHiddenElements: true })).toBeNull();
  });

  it('steps through the photos, and stops at both ends', async () => {
    await show();
    await screen.findByLabelText('Photo 1 of 2 of Simone');
    expect(screen.getByRole('button', { name: 'Previous photo' })).toBeDisabled();
    await press('Next photo');
    expect(screen.getByLabelText('Photo 2 of 2 of Simone')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next photo' })).toBeDisabled();
    await press('Previous photo');
    expect(screen.getByLabelText('Photo 1 of 2 of Simone')).toBeTruthy();
  });

  it.each(['Pass', 'Like', /^Super like/])('moves on with %s', async (button) => {
    await show();
    await screen.findByText('Simone');
    await press(button);
    expect(await screen.findByText('Alessia')).toBeTruthy();
    expect(screen.queryByText('Simone')).toBeNull();
  });

  it('asks for more before the stack runs out, leaving out everyone it already has', async () => {
    await show();
    for (const name of NAMES.slice(0, 7)) {
      await screen.findByText(name);
      await press('Pass');
    }
    await waitFor(() => expect(feedCalls()).toHaveLength(2));
    expect(feedCalls()[1]![1]).toEqual({ p_except: NAMES.slice(0, 10) });
    for (const name of NAMES.slice(7)) {
      await screen.findByText(name);
      await press('Pass');
    }
    expect(await screen.findByText(en.discover.emptyBody)).toBeTruthy();
    expect(feedCalls()).toHaveLength(2);
  });

  it('shows the shape of a card while loading', async () => {
    jest.mocked(rpc).mockReturnValue(new Promise(() => {}));
    await show();
    expect(screen.getByLabelText(en.discover.loading)).toBeTruthy();
  });

  it('says so when it can’t load, and tries again', async () => {
    feedFails = true;
    await show();
    await screen.findByText(en.errors.D01!, {}, { timeout: 4000 });
    feedFails = false;
    await press('Try again');
    expect(await screen.findByText('Simone')).toBeTruthy();
  });

  it('asks for nobody while the member is paused', async () => {
    mockPaused = true;
    await show();
    await screen.findByLabelText('Filters');
    expect(feedCalls()).toHaveLength(0);
  });
});

describe('where a card is dropped', () => {
  it.each([
    [106, 0, 'like'],
    [-106, 0, 'pass'],
    [0, -111, 'superlike'],
    [120, -111, 'like'], // more across than up
    [105, 0, null],
    [0, -110, null],
    [0, 200, null],
  ])('%i across and %i down is %s', (dx, dy, action) => {
    expect(actionAt(dx, dy)).toBe(action);
  });
});
