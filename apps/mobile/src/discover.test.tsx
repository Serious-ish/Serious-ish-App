import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import Home from '../app/(tabs)/home';
import { LimitDialog } from '@/features/discovery/LimitDialog';
import { actionAt } from '@/features/discovery/StackCard';
import { en } from '@/i18n/en';
import { track } from '@/lib/analytics';
import { ApiError, edge, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { noteServerTime, resetServerClock } from '@/lib/serverClock';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), navigate: jest.fn(), replace: jest.fn() },
}));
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
// What the server says to a swipe and to Rewind.
let swipe: (target: string) => unknown;
let rewind: () => unknown;
const calls = (name: string) => jest.mocked(rpc).mock.calls.filter(([n]) => n === name);
const feedCalls = () => calls('get_discovery_feed');

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  mockPaused = false;
  feedFails = false;
  people = NAMES;
  swipe = () => ({ swipe_id: 's', action: 'pass', match_id: null, allowance: null });
  rewind = () => ({ card: card('Simone'), allowance: { ...allowance, available: false, left: 0 } });
  jest.mocked(edge).mockImplementation(async (_name, body) => ({
    links: (body as { photo_ids: string[] }).photo_ids.map((id) => ({
      photo_id: id,
      url: `https://x/${id}`,
    })),
  }));
  jest.mocked(rpc).mockImplementation(async (name, args) => {
    if (name === 'my_usage')
      return { tier: 'free', like: allowance, rewind: allowance, superlike: allowance };
    if (name === 'record_swipe') return swipe((args as { target_id: string }).target_id);
    if (name === 'rewind_last_pass') return rewind();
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

const show = (mode: 'light' | 'dark' = 'light', what = <Home />) =>
  render(what, {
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

describe('Saving a choice (FT-030)', () => {
  it.each([
    ['Pass', 'pass'],
    ['Like', 'like'],
    [/^Super like/, 'superlike'],
  ])('%s is saved', async (button, action) => {
    await show();
    await screen.findByText('Simone');
    await press(button);
    await screen.findByText('Alessia');
    expect(calls('record_swipe').map(([, args]) => args)).toEqual([
      { target_id: 'Simone', action },
    ]);
  });

  it.each([
    ['Like', 'LIKE_LIMIT', en.limits.like.title],
    [/^Super like/, 'SUPERLIKE_LIMIT', en.limits.superlike.title],
  ])('%s with none left brings the card back and says so', async (button, code, title) => {
    swipe = () => {
      throw new ApiError(code, 429);
    };
    await show();
    await screen.findByText('Simone');
    await press(button);
    expect(await screen.findByText(title)).toBeTruthy();
    await press('Close');
    await waitFor(() => expect(screen.queryByText(title)).toBeNull());
    expect(screen.getByText('Simone')).toBeTruthy();
    // It can be swiped again.
    swipe = () => ({ swipe_id: 's', action: 'pass', match_id: null, allowance: null });
    await press('Pass');
    expect(await screen.findByText('Alessia')).toBeTruthy();
  });

  it('brings the card back when it can’t be saved', async () => {
    swipe = () => {
      throw new ApiError('SERVER', 500);
    };
    await show();
    await screen.findByText('Simone');
    await press('Pass');
    expect(await screen.findByText(en.errors.D06!)).toBeTruthy();
    expect(screen.getByText('Simone')).toBeTruthy();
  });

  it('says nothing about someone who can no longer be seen', async () => {
    swipe = () => {
      throw new ApiError('NOT_AVAILABLE', 404);
    };
    await show();
    await screen.findByText('Simone');
    await press('Like');
    expect(await screen.findByText('Alessia')).toBeTruthy();
    expect(screen.queryByText(en.errors.D06!)).toBeNull();
  });
});

describe('A mutual like (FT-035)', () => {
  const mutual = (target: string) => ({
    swipe_id: 's',
    action: 'like',
    match_id: target === 'Simone' ? 'match-1' : null,
    allowance,
  });

  it('opens the match screen once, and only for the like that made the match', async () => {
    swipe = mutual;
    await show();
    await screen.findByText('Simone');
    await press('Like');
    await screen.findByText('Alessia');
    await press('Like');
    await screen.findByText('Amara');
    expect(jest.mocked(router.push).mock.calls).toEqual([
      [{ pathname: '/match/[id]', params: { id: 'match-1', member: 'Simone' } }],
    ]);
    expect(jest.mocked(track).mock.calls.filter(([name]) => name === 'match_created')).toHaveLength(
      1,
    );
  });

  it('opens it once when the first reply was lost and the member likes them again', async () => {
    swipe = () => {
      throw new ApiError('OFFLINE', null);
    };
    await show();
    await screen.findByText('Simone');
    await press('Like');
    await screen.findByText(en.errors.G01!);
    expect(router.push).not.toHaveBeenCalled();
    swipe = mutual;
    await press('Like');
    await screen.findByText('Alessia');
    expect(router.push).toHaveBeenCalledTimes(1);
  });
});

describe('Rewind (FT-033)', () => {
  const REWIND = /^Rewind/;
  const passSimone = async () => {
    await screen.findByLabelText('Rewind, 1 left');
    await screen.findByText('Simone');
    await press('Pass');
    await screen.findByText('Alessia');
  };

  it('puts the passed card back on top, once for a double tap', async () => {
    await show();
    await passSimone();
    const button = screen.getByRole('button', { name: REWIND });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
    expect(await screen.findByText('Simone')).toBeTruthy();
    await press(REWIND);
    expect(calls('rewind_last_pass')).toHaveLength(1);
    expect(screen.queryByText(en.limits.rewind.title)).toBeNull();
    expect(screen.getByLabelText('Rewind, 0 left')).toBeTruthy();
    // And can be decided on again, with the others still behind.
    await press('Like');
    expect(await screen.findByText('Alessia')).toBeTruthy();
  });

  it('waits for the pass to be saved', async () => {
    let arrive = () => {};
    swipe = () =>
      new Promise((done) => {
        arrive = () => done({ swipe_id: 's', action: 'pass', match_id: null, allowance: null });
      });
    await show();
    await passSimone();
    await press(REWIND);
    expect(calls('rewind_last_pass')).toHaveLength(0);
    await act(async () => arrive());
    expect(await screen.findByText('Simone')).toBeTruthy();
  });

  it('undoes nothing else when that pass could not be saved', async () => {
    let fail = () => {};
    swipe = () =>
      new Promise((_, reject) => {
        fail = () => reject(new ApiError('SERVER', 500));
      });
    await show();
    await passSimone();
    await press(REWIND);
    await act(async () => fail());
    expect(await screen.findByText('Simone')).toBeTruthy();
    expect(calls('rewind_last_pass')).toHaveLength(0);
  });

  it('brings back someone passed before the app was opened', async () => {
    rewind = () => ({ card: card('Vera'), allowance });
    await show();
    await screen.findByText('Simone');
    await press(REWIND);
    expect(await screen.findByText('Vera')).toBeTruthy();
    await press('Pass');
    expect(await screen.findByText('Simone')).toBeTruthy();
  });

  it.each(['light', 'dark'] as const)('has the deck’s limit box in %s', async (mode) => {
    await show(mode, <LimitDialog limit="rewind" tier="free" onClose={() => {}} />);
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('says when the day’s rewind is used', async () => {
    rewind = () => {
      throw new ApiError('REWIND_LIMIT', 429);
    };
    await show();
    await passSimone();
    await press(REWIND);
    await screen.findByText(en.limits.rewind.title);
    await press('Close');
    await waitFor(() => expect(screen.queryByText(en.limits.rewind.title)).toBeNull());
    expect(screen.getByText('Alessia')).toBeTruthy();
  });

  it('does nothing with no pass to undo', async () => {
    rewind = () => {
      throw new ApiError('NOTHING_TO_REWIND', 409);
    };
    await show();
    await screen.findByText('Simone');
    await press(REWIND);
    expect(calls('rewind_last_pass')).toHaveLength(1);
    expect(screen.getByText('Simone')).toBeTruthy();
    expect(screen.queryByText(en.limits.rewind.title)).toBeNull();
  });

  it('asks again with the same request after a failure, so one tap can’t use two', async () => {
    const works = rewind;
    rewind = () => {
      throw new ApiError('OFFLINE', null);
    };
    await show();
    await passSimone();
    await press(REWIND);
    await screen.findByText(en.errors.G01!);
    rewind = works;
    await press(REWIND);
    expect(await screen.findByText('Simone')).toBeTruthy();
    const ids = calls('rewind_last_pass').map(([, , options]) => options.requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(screen.queryByText(en.errors.G01!)).toBeNull();
  });

  it('is off while the member is paused', async () => {
    mockPaused = true;
    await show();
    expect(await screen.findByRole('button', { name: REWIND, disabled: true })).toBeTruthy();
  });
});

describe('Nobody left, and used-up limits (FT-034)', () => {
  beforeEach(() => {
    people = [];
  });

  it.each(['light', 'dark'] as const)('has the deck’s empty card in %s', async (mode) => {
    await show(mode);
    await screen.findByText(en.discover.emptyBody);
    await screen.findByLabelText('Rewind, 1 left');
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('offers a wider distance and Events, and nothing to buy', async () => {
    await show();
    await press('Widen distance');
    expect(router.push).toHaveBeenCalledWith('/filters');
    await press('Events');
    expect(router.navigate).toHaveBeenCalledWith('/events');
    expect(drawn()).not.toMatch(/Spark|Elite|plans/);
  });

  it('Refresh shows whoever has joined since', async () => {
    await show();
    await screen.findByText(en.discover.emptyBody);
    people = ['Vera'];
    await press('Refresh');
    expect(await screen.findByText('Vera')).toBeTruthy();
  });

  it('says so when Refresh fails, and Try again asks again', async () => {
    await show();
    await screen.findByText(en.discover.emptyBody);
    feedFails = true;
    await press('Refresh');
    await screen.findByText(en.errors.D01!, {}, { timeout: 4000 });
    feedFails = false;
    people = ['Vera'];
    await press('Try again');
    expect(await screen.findByText('Vera')).toBeTruthy();
  });

  it.each([
    ['like', 'free', 'tomorrow'],
    ['rewind', 'free', 'tomorrow'],
    ['superlike', 'free', 'on Monday'],
    ['superlike', 'spark', 'on Monday'],
    ['superlike', 'elite', 'on Monday'],
  ] as const)(
    'says when a used-up %s on %s comes back, without a number',
    async (limit, tier, when) => {
      for (const mode of ['light', 'dark'] as const) {
        const { unmount } = await show(
          mode,
          <LimitDialog limit={limit} tier={tier} onClose={() => {}} />,
        );
        expect(screen.getByText(new RegExp(`refresh(es)? ${when}`))).toBeTruthy();
        expect(screen.queryByText(/\d/)).toBeNull();
        await unmount();
      }
    },
  );

  it('a phone clock set ahead does not bring a used-up rewind back', async () => {
    people = NAMES;
    const now = Date.parse('2026-12-27T12:00:00Z');
    noteServerTime(now, 0, performance.now(), performance.now());
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 7 * 86_400_000);
    rewind = () => ({
      card: card('Simone'),
      allowance: { ...allowance, available: false, left: 0 },
    });
    await show();
    await screen.findByText('Simone');
    await press('Pass');
    await screen.findByText('Alessia');
    await press(/^Rewind/);
    await screen.findByText('Simone');
    await act(() => new Promise((done) => setTimeout(done, 600)));
    await press(/^Rewind/);
    expect(await screen.findByText(en.limits.rewind.title)).toBeTruthy();
    expect(calls('rewind_last_pass')).toHaveLength(1);
    clock.mockRestore();
    resetServerClock();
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
