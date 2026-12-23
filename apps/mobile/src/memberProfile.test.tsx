import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import Home from '../app/(tabs)/home';
import Member from '../app/member/[id]';
import { en } from '@/i18n/en';
import { ApiError, edge, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: () => true, navigate: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ id: 'Simone' }),
}));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }));
jest.mock('@/lib/session', () => ({ useSession: () => ({ ready: true, userId: 'me' }) }));
jest.mock('@/lib/gate', () => ({
  ...jest.requireActual('@/lib/gate'),
  useGate: () => ({ place: { to: 'tabs', paused: false } }),
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  rpc: jest.fn(),
  edge: jest.fn(),
}));

// FT-031: another member's full profile. Which answers and photos the server lets out is tested with
// member_card itself, in supabase/tests/safety.

const card = (name: string) => ({
  member_id: name,
  display_name: name,
  age: 31,
  area_label: 'Cabbagetown, Toronto',
  relationship_intent: 'Serious',
  distance_band: 'under_5_km',
  photos: [{ photo_id: `${name}-1` }, { photo_id: `${name}-2` }],
  prompts: [{ question: 'My simple pleasures', answer: 'The ferry to Ward’s Island.' }],
  interests: ['Trail running'],
  answers: { job_title: 'Policy analyst' },
});
const allowance = { available: true, unlimited: false, left: 1, resets_at: '2026-12-28T05:00:00Z' };
// What the server says of Simone when the profile opens.
let member: () => unknown;

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  member = () => ({ ...card('Simone'), bio: 'Moved back from Montreal.' });
  jest.mocked(edge).mockImplementation(async (_name, body) => ({
    links: (body as { photo_ids: string[] }).photo_ids.map((id) => ({
      photo_id: id,
      url: `https://x/${id}`,
    })),
  }));
  jest.mocked(rpc).mockImplementation(async (name) => {
    if (name === 'my_usage')
      return { tier: 'free', like: allowance, rewind: allowance, superlike: allowance };
    if (name === 'member_card') return member();
    if (name === 'record_swipe')
      return { swipe_id: 's', action: 'pass', match_id: null, allowance: null };
    return { cards: ['Simone', 'Alessia'].map((n) => ({ ...card(n), new_here: false })) };
  });
});
afterEach(() => queryClient.clear());

const show = (what: 'profile' | 'stack' | 'both', mode: 'light' | 'dark' = 'light') =>
  render(
    <>
      {what !== 'profile' && <Home />}
      {what !== 'stack' && <Member />}
    </>,
    {
      wrapper: ({ children }) => (
        <SafeAreaProvider
          initialMetrics={{
            frame: { x: 0, y: 0, width: 393, height: 852 },
            insets: { top: 0, left: 0, right: 0, bottom: 0 },
          }}
        >
          <ThemeContext
            value={{ c: palette[mode], mode, preference: mode, setPreference: () => {} }}
          >
            <QueryClientProvider client={queryClient}>
              <GestureHandlerRootView>{children}</GestureHandlerRootView>
            </QueryClientProvider>
          </ThemeContext>
        </SafeAreaProvider>
      ),
    },
  );
const press = async (target: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => fireEvent.press(target));
const onStack = (name: RegExp) => screen.queryByRole('button', { name });

describe('Another member’s full profile (B02)', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show('profile', mode);
    await screen.findByText('Moved back from Montreal.');
    await waitFor(() => expect(JSON.stringify(screen.toJSON())).toContain('https://x/Simone-2'));
    await screen.findByLabelText('Super like, 1 left');
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('shows the distance only as a band', async () => {
    await show('profile');
    expect(await screen.findByText('Under 5 km away from you')).toBeTruthy();
    expect(screen.getByText(/^Under 5 km away · Policy analyst$/)).toBeTruthy();
  });

  it('shows the area alone when the server gives no distance', async () => {
    member = () => ({ ...card('Simone'), distance_band: undefined });
    await show('profile');
    expect(await screen.findByText(/^Cabbagetown, Toronto · Policy analyst$/)).toBeTruthy();
    expect(screen.queryByText(/from you/)).toBeNull();
  });

  // Until Report (FT-049) and Block (FT-050) exist, it must not look as if it had done something.
  it('has the way to report or block, off for now', async () => {
    await show('profile');
    expect(
      await screen.findByRole('button', { name: 'Report or block Simone', disabled: true }),
    ).toBeTruthy();
  });

  it('opens from the card and from its info button', async () => {
    await show('stack');
    await press(await screen.findByRole('button', { name: /^Simone, 31/ }));
    await press(screen.getByRole('button', { name: en.discover.fullProfile }));
    expect(jest.mocked(router.navigate).mock.calls).toEqual(
      Array(2).fill([{ pathname: '/member/[id]', params: { id: 'Simone' } }]),
    );
  });

  it('goes back and leaves the stack alone', async () => {
    await show('both');
    await press(await screen.findByRole('button', { name: en.nav.back }));
    expect(router.back).toHaveBeenCalledTimes(1);
    await act(async () => new Promise((done) => setTimeout(done, 700)));
    expect(onStack(/^Simone, 31/)).toBeTruthy();
  });

  it.each(['Pass', 'Like', 'Super like, 1 left'])('closes on %s, then the card goes', async (n) => {
    await show('both');
    await screen.findByText('Moved back from Montreal.');
    await waitFor(() => expect(screen.getAllByRole('button', { name: n })).toHaveLength(2));
    const button = screen.getAllByRole('button', { name: n })[1]!;
    await press(button);
    await press(button);
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(onStack(/^Simone, 31/)).toBeTruthy();
    await waitFor(() => expect(onStack(/^Alessia, 31/)).toBeTruthy(), { timeout: 3000 });
  });

  it('saves the choice once, with or without a card under it', async () => {
    const saved = () =>
      jest
        .mocked(rpc)
        .mock.calls.filter(([name]) => name === 'record_swipe')
        .map(([, args]) => args);
    const both = await show('both');
    await screen.findByText('Moved back from Montreal.');
    await press(screen.getAllByRole('button', { name: 'Pass' })[1]!);
    await waitFor(() => expect(onStack(/^Alessia, 31/)).toBeTruthy(), { timeout: 3000 });
    expect(saved()).toEqual([{ target_id: 'Simone', action: 'pass' }]);
    await both.unmount();
    await show('profile');
    await press(await screen.findByRole('button', { name: 'Like' }));
    expect(saved()[1]).toEqual({ target_id: 'Simone', action: 'like' });
  });

  it.each([
    ['LIKE_LIMIT', 429, en.limits.like.title],
    ['SERVER', 500, en.errors.D06!],
  ])('with no card under it, stays and says so after %s', async (code, status, words) => {
    const answer = jest.mocked(rpc).getMockImplementation()!;
    let fails = true;
    jest.mocked(rpc).mockImplementation(async (name, ...rest) => {
      if (name === 'record_swipe' && fails) throw new ApiError(code, status);
      return answer(name, ...rest);
    });
    await show('profile');
    await press(await screen.findByRole('button', { name: 'Like' }));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(router.back).not.toHaveBeenCalled();
    await press(screen.getByRole('button', { name: en.ui.close }));
    await waitFor(() => expect(screen.queryByText(words)).toBeNull());
    fails = false;
    await press(screen.getByRole('button', { name: 'Like' }));
    await waitFor(() => expect(router.back).toHaveBeenCalledTimes(1));
  });

  it('with no card under it, a mutual like opens the match screen in its place', async () => {
    const answer = jest.mocked(rpc).getMockImplementation()!;
    jest
      .mocked(rpc)
      .mockImplementation(async (name, ...rest) =>
        name === 'record_swipe'
          ? { swipe_id: 's', action: 'like', match_id: 'match-1', allowance }
          : answer(name, ...rest),
      );
    await show('profile');
    await press(await screen.findByRole('button', { name: 'Like' }));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith({
        pathname: '/match/[id]',
        params: { id: 'match-1', member: 'Simone' },
      }),
    );
    expect(router.back).not.toHaveBeenCalled();
  });

  it('does not keep a choice for a card that comes later', async () => {
    const profile = await show('profile');
    await press(await screen.findByRole('button', { name: 'Like' }));
    await profile.unmount();
    await show('stack');
    await screen.findByRole('button', { name: /^Simone, 31/ });
    await act(async () => new Promise((done) => setTimeout(done, 700)));
    expect(onStack(/^Simone, 31/)).toBeTruthy();
  });

  it('says only that they aren’t available, and takes their card away', async () => {
    member = () => null;
    await show('both');
    await screen.findByText(en.errors.D07!);
    expect(screen.queryByText('Under 5 km away from you')).toBeNull();
    await press(screen.getByRole('button', { name: en.nav.back }));
    await waitFor(() => expect(onStack(/^Alessia, 31/)).toBeTruthy(), { timeout: 3000 });
  });

  it('does not go on showing the stack’s copy once the reload has failed', async () => {
    let fail = () => {};
    member = () =>
      new Promise((_, reject) => {
        fail = () => reject(new ApiError('NOT_ALLOWED', 403));
      });
    await show('stack');
    await screen.findByRole('button', { name: /^Simone, 31/ });
    await show('profile');
    await screen.findByText('Under 5 km away from you');
    await act(async () => fail());
    expect(await screen.findByRole('button', { name: en.ui.tryAgain })).toBeTruthy();
    expect(screen.queryByText('Under 5 km away from you')).toBeNull();
  });

  it('says so when it can’t load, and tries again', async () => {
    const works = member;
    member = () => {
      throw new ApiError('NOT_ALLOWED', 403);
    };
    await show('profile');
    const again = await screen.findByRole('button', { name: en.ui.tryAgain });
    member = works;
    await press(again);
    expect(await screen.findByText('Moved back from Montreal.')).toBeTruthy();
  });
});
