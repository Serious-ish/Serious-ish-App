import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router, usePreventRemove } from 'expo-router';
import type { ReactElement } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import ProfileTab from '../app/(tabs)/profile';
import EditProfile from '../app/edit-profile';
import { en } from '@/i18n/en';
import { ApiError, edge, read, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

// FT-028: Edit profile. The server's own rules (who may save, what is refused, and an approved photo
// staying until its replacement is approved) are tested in
// supabase/tests/safety/96_edit_profile.test.sql.

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-image', () => ({ Image: jest.requireActual('react-native').View }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
  usePreventRemove: jest.fn(),
}));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/session', () => ({ useSession: () => ({ ready: true, userId: 'me' }) }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  rpc: jest.fn(),
  read: jest.fn(),
  edge: jest.fn(),
}));

const t = en.edit;
const uuid = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const questions = ['A perfect Sunday is', 'My simple pleasures', 'Together we could'].map(
  (question, i) => ({ id: uuid(i), question }),
);
const interests = ['Coffee', 'Cooking', 'Brunch', 'Hiking', 'Cycling', 'Museums'].map(
  (name, i) => ({ id: uuid(i), name, category: 'All' }),
);
const profile = {
  display_name: 'Amara',
  area_label: 'Leslieville',
  hometown: 'Hamilton',
  height_cm: 168,
  gender: 'woman',
  pronouns: 'she/her',
  sexual_orientation: 'straight',
  ethnicity: null,
  relationship_intent: 'Casual',
  education_level: null,
  school: 'York University',
  currently_studying: false,
  employer: null,
  job_title: 'Policy analyst',
  has_children: null,
  wants_children: null,
  religion: null,
  politics: null,
  drinking: 'socially',
  smoking: 'never',
  other_habits: { cannabis: 'never' },
  bio: 'Policy by day.',
  hidden_fields: ['religion'],
  onboarding_step: 11,
};
const photos = ['one', 'two'].map((id, i) => ({
  id,
  storage_path: `me/${id}.jpg`,
  position: i + 1,
  moderation_status: 'approved',
  rejection_reason: null,
  replaces: null,
  created_at: '2026-12-01T00:00:00Z',
}));
const allowance = { available: true, unlimited: false, left: 5, resets_at: '2026-12-22T05:00:00Z' };

let refusal: { [name: string]: ApiError };
let failCard: boolean;
beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  refusal = {};
  failCard = false;
  jest.mocked(edge).mockResolvedValue({ links: [{ photo_id: 'one', url: 'https://x/one' }] });
  jest.mocked(read).mockImplementation(
    async (table: string) =>
      (
        ({
          profiles: [profile],
          photos,
          interests,
          prompts: questions,
          prompt_answers: [{ prompt_id: uuid(0), answer: 'Coffee and a run.' }],
          discovery_preferences: [{ seeking_genders: ['everyone'] }],
          member_interests: [{ interest_id: uuid(1) }],
        }) as Record<string, unknown[]>
      )[table] ?? [],
  );
  jest.mocked(rpc).mockImplementation(async (name: string) => {
    if (refusal[name]) throw refusal[name];
    if (name === 'my_sign_up_details')
      return { first_name: 'Amara', last_name: 'Okafor', has_date_of_birth: true, age: 29 };
    if (name === 'my_usage')
      return { tier: 'spark', like: allowance, rewind: allowance, superlike: allowance };
    if (name === 'member_card') {
      if (failCard) throw new ApiError('SERVER_ERROR', 500);
      return {
        member_id: 'me',
        display_name: 'Amara',
        age: 29,
        area_label: 'Leslieville',
        relationship_intent: 'Casual',
        bio: null,
        photos: photos.map((p) => ({ photo_id: p.id })),
        prompts: [],
        interests: [],
        answers: {},
      };
    }
    return null;
  });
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
          <QueryClientProvider client={queryClient}>
            <GestureHandlerRootView>{children}</GestureHandlerRootView>
          </QueryClientProvider>
        </ThemeContext>
      </SafeAreaProvider>
    ),
  });
const press = async (name: string | RegExp, role: 'button' | 'checkbox' | 'link' = 'button') => {
  const [target] = await screen.findAllByRole(role, { name });
  await act(async () => fireEvent.press(target!));
};
const type = async (label: string, words: string) => {
  const field = await screen.findByLabelText(label);
  await act(async () => fireEvent.changeText(field, words));
};
const sent = () =>
  jest
    .mocked(rpc)
    .mock.calls.filter(([name]) => name === 'save_my_profile')
    .map(([, args]) => (args as { p_changes: object }).p_changes);
const guard = () => jest.mocked(usePreventRemove).mock.lastCall!;
const saveButton = () => screen.findByRole('button', { name: t.save });

describe('Edit profile (C06)', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(<EditProfile />, mode);
    await screen.findByText('Coffee');
    await screen.findByText('29 years old');
    await waitFor(() => expect(JSON.stringify(screen.toJSON())).toContain('https://x/one'));
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('saves only what changed, all at once, and says so', async () => {
    await show(<EditProfile />);
    expect(await saveButton()).toBeDisabled();
    await type(en.edit.bio, 'Trail runner.');
    await type(t.firstName, ' Ama ');
    await type(questions[0]!.question, 'A long run.');
    await press('Rarely', 'checkbox');
    await press('Hiking', 'checkbox');
    await press(t.save);
    expect(sent()).toEqual([
      {
        display_name: 'Ama',
        bio: 'Trail runner.',
        prompts: [{ prompt_id: uuid(0), answer: 'A long run.' }],
        steps: {
          8: { drinking: 'rarely', smoking: 'never', cannabis: 'never' },
          9: { interests: [uuid(1), uuid(3)] },
        },
      },
    ]);
    expect(await screen.findByText(t.saved)).toBeTruthy();
    // The tag goes with the next change.
    await type(en.edit.bio, 'Trail runner!');
    expect(screen.queryByText(t.saved)).toBeNull();
  });

  it('putting an answer back leaves nothing to save', async () => {
    await show(<EditProfile />);
    await type(en.edit.bio, 'Other');
    expect(await saveButton()).toBeEnabled();
    await type(en.edit.bio, 'Policy by day.');
    expect(await saveButton()).toBeDisabled();
    expect(guard()[0]).toBe(false);
  });

  it('shows the date of birth as locked, with the way to support', async () => {
    await show(<EditProfile />);
    expect(await screen.findByText('29 years old')).toBeTruthy();
    expect(screen.getByText(t.locked)).toBeTruthy();
    expect(screen.queryByLabelText(en.basics.dateOfBirth)).toBeNull();
    await press(t.dateSupport, 'link');
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/support',
      params: { about: 'date-of-birth' },
    });
  });

  it('leaving with unsaved changes asks first', async () => {
    await show(<EditProfile />);
    await screen.findByText('Coffee');
    expect(guard()[0]).toBe(false);
    await type(en.edit.bio, 'Other');
    expect(guard()[0]).toBe(true);
    const repeat = jest.fn();
    const leave = () =>
      act(async () => guard()[1]!({ data: { action: { type: 'GO_BACK' } }, repeat } as never));
    await leave();
    expect(await screen.findByText(t.unsavedTitle)).toBeTruthy();
    await press(t.keepEditing);
    expect(repeat).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Other')).toBeTruthy();
    await leave();
    await press(t.discard);
    expect(repeat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['OFFLINE', null, en.errors.G01],
    ['SERVER_ERROR', 500, en.errors.G02],
  ] as const)('a failed save (%s) keeps what was typed', async (code, status, message) => {
    refusal.save_my_profile = new ApiError(code, status);
    await show(<EditProfile />);
    await type(en.edit.bio, 'Trail runner.');
    await press(t.save);
    expect(await screen.findByText(message!)).toBeTruthy();
    expect(screen.getByDisplayValue('Trail runner.')).toBeTruthy();
    expect(await saveButton()).toBeEnabled();
    refusal = {};
    await press(t.save);
    expect(sent()).toHaveLength(2);
    expect(await screen.findByText(t.saved)).toBeTruthy();
    expect(screen.queryByText(message!)).toBeNull();
  });

  it('required answers are checked again before anything is sent', async () => {
    await show(<EditProfile />);
    await type(t.firstName, '');
    await press('Woman', 'checkbox');
    await type(en.basics.height, '90');
    await press(t.save);
    expect(sent()).toEqual([]);
    expect(await screen.findByText(en.errors.P02!)).toBeTruthy(); // gender
    expect(screen.getByText(en.errors.P03!)).toBeTruthy(); // height
  });

  it('a bio the server refuses says so by the bio', async () => {
    refusal.save_my_profile = new ApiError('BIO_INVALID', 422);
    await show(<EditProfile />);
    await type(en.edit.bio, 'Call me');
    await press(t.save);
    expect(await screen.findByText(en.errors.P03!)).toBeTruthy();
    expect(screen.getByDisplayValue('Call me')).toBeTruthy();
  });

  it('changes a prompt for another', async () => {
    await show(<EditProfile />);
    await press(t.change);
    await press('My simple pleasures');
    await type('My simple pleasures', 'Fresh bread.');
    await press(t.save);
    expect(sent()[0]).toEqual({ prompts: [{ prompt_id: uuid(1), answer: 'Fresh bread.' }] });
  });

  it('takes off a prompt left empty', async () => {
    await show(<EditProfile />);
    await type(questions[0]!.question, '');
    await press(t.save);
    expect(sent()[0]).toEqual({ prompts: [] });
  });

  it('takes five interests at most', async () => {
    await show(<EditProfile />);
    for (const { name } of interests.filter((i) => i.name !== 'Cooking'))
      await press(name, 'checkbox');
    expect(screen.getByText(t.of(5, 5))).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Museums' })).not.toBeChecked();
  });

  it('removing a photo asks first, and below two is refused with the reason', async () => {
    refusal.remove_photo = new ApiError('MIN_PHOTOS', 409);
    await show(<EditProfile />);
    await press(new RegExp(`^${en.profile.photos.remove}`));
    expect(rpc).not.toHaveBeenCalledWith('remove_photo', expect.anything(), expect.anything());
    expect(await screen.findByText(en.profile.photos.removeTitle)).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: en.profile.photos.remove });
    await act(async () => fireEvent.press(buttons.at(-1)!));
    expect(rpc).toHaveBeenCalledWith('remove_photo', { p_photo_id: 'one' }, expect.anything());
    expect(await screen.findByText(en.errors.P08!)).toBeTruthy();
  });
});

describe('the Profile tab (C05)', () => {
  it.each(['light', 'dark'] as const)('looks like the deck in %s', async (mode) => {
    await show(<ProfileTab />, mode);
    await screen.findByText(t.member('Leslieville', t.plan.spark));
    await waitFor(() => expect(JSON.stringify(screen.toJSON())).toContain('https://x/one'));
    expect(screen.toJSON()).toMatchSnapshot();
  });

  it('opens Edit profile, even when the card cannot be read', async () => {
    failCard = true;
    await show(<ProfileTab />);
    await press(t.title);
    await press(t.row);
    expect(jest.mocked(router.push).mock.calls).toEqual([['/edit-profile'], ['/edit-profile']]);
  });
});
