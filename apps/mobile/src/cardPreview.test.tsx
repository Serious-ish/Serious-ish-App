import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import MyFullProfile from '../app/(onboarding)/full-profile';
import Preview from '../app/(onboarding)/preview';
import { en } from '@/i18n/en';
import { ApiError, edge, read, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
}));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/session', () => ({ useSession: () => ({ ready: true, userId: 'me' }) }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  rpc: jest.fn(),
  read: jest.fn(),
  edge: jest.fn(),
}));

// FT-027: This is your card. What the server leaves out of the card (last name, contact details, hidden
// answers) is tested in supabase/tests/safety/95_privacy_controls.test.sql.

const photo = (id: string, position: number, moderation_status = 'approved') => ({
  id,
  storage_path: `me/${id}.jpg`,
  position,
  moderation_status,
  rejection_reason: null,
  replaces: null,
  created_at: new Date().toISOString(),
});
let photos: ReturnType<typeof photo>[];
let answers: object;
beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  photos = [photo('one', 1), photo('two', 2)];
  answers = { job_title: 'Policy analyst', height_cm: 168, cannabis: 'never' };
  jest.mocked(read).mockImplementation(async () => photos);
  jest.mocked(edge).mockResolvedValue({
    links: [
      { photo_id: 'one', url: 'https://x/one' },
      { photo_id: 'two', url: 'https://x/two' },
    ],
  });
  jest.mocked(rpc).mockImplementation(async () => ({
    member_id: 'me',
    display_name: 'Amara',
    age: 29,
    area_label: 'Leslieville',
    relationship_intent: 'Serious-ish',
    bio: 'Policy by day.',
    photos: photos
      .filter((p) => p.moderation_status === 'approved')
      .map((p) => ({ photo_id: p.id })),
    prompts: [{ question: 'A perfect Sunday is', answer: 'A long run' }],
    interests: ['Cycling', 'Hiking', 'Live jazz', 'Museums'],
    answers,
  }));
});
afterEach(() => queryClient.clear());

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
const press = async (name: string | RegExp) => {
  const target = await screen.findByRole('button', { name });
  await act(async () => fireEvent.press(target));
};

describe('This is your card (P12)', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(<Preview />, mode);
    await screen.findByText('Amara');
    // Once the photo links are in.
    await waitFor(() => expect(JSON.stringify(screen.toJSON())).toContain('https://x/one'));
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('reads the member’s own card from the function Discover uses', async () => {
    await show(<Preview />);
    await screen.findByText('Leslieville · Policy analyst');
    expect(rpc).toHaveBeenCalledWith('member_card', { p_member_id: 'me' }, expect.anything());
    expect(screen.queryByText('Museums')).toBeNull(); // three interests at most
  });

  it('leads on to the age check, back to the steps, and into the full profile', async () => {
    await show(<Preview />);
    await press(/^Amara, 29/);
    expect(router.push).toHaveBeenLastCalledWith('/full-profile');
    await press(en.card.looksRight);
    expect(router.push).toHaveBeenLastCalledWith('/age-check');
    await press(en.card.goBack);
    expect(router.replace).toHaveBeenLastCalledWith({
      pathname: '/profile/[step]',
      params: { step: '11' },
    });
  });

  it.each([
    ['scanning', en.profile.photos.status.scanning, en.errors.P06],
    ['rejected', en.profile.photos.status.rejected, en.errors.P07],
  ])('shows a review tile in place of a %s photo', async (status, label, words) => {
    photos = [photo('one', 1, status), photo('two', 2)];
    await show(<Preview />);
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.getByText(words)).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).not.toContain('https://x/one');
  });

  it('says why when the card cannot be read, and tries again', async () => {
    jest.mocked(rpc).mockRejectedValueOnce(new ApiError('SERVER_ERROR', null));
    await show(<Preview />);
    await press(en.ui.tryAgain);
    expect(await screen.findByText('Amara')).toBeTruthy();
  });
});

describe('the full profile', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(<MyFullProfile />, mode);
    await screen.findByText(en.card.about);
    // Once the photo links are in.
    await waitFor(() => expect(JSON.stringify(screen.toJSON())).toContain('https://x/one'));
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('has the answers the server sent, and no place for one it left out', async () => {
    await show(<MyFullProfile />);
    expect(await screen.findByText('5′6″ · 168 cm')).toBeTruthy();
    expect(screen.getByText('Never')).toBeTruthy();
    expect(screen.getByText(en.profile.preferences.intent)).toBeTruthy();
    expect(screen.queryByText(en.privacy.politics)).toBeNull();
    expect(screen.queryByText(en.privacy.groups.identity)).toBeNull();
  });

  it('shows every photo, with a review tile where one is not approved', async () => {
    photos = [photo('one', 1), photo('two', 2), photo('three', 3, 'scanning')];
    await show(<MyFullProfile />);
    expect(await screen.findByText(en.errors.P06)).toBeTruthy();
    await screen.findByText('A long run');
    expect(JSON.stringify(screen.toJSON())).toContain('https://x/two');
    expect(JSON.stringify(screen.toJSON())).not.toContain('three.jpg');
  });
});
