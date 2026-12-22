import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import ProfileStep from '../app/(onboarding)/profile/[step]';
import Privacy from '../app/privacy';
import { feetAndInches, furthestStep } from '@/features/profile/profileSteps';
import { en } from '@/i18n/en';
import { ApiError, read, rpc } from '@/lib/api';
import { useGate, type Place } from '@/lib/gate';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(),
  Redirect: jest.fn(() => null),
}));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, rpc: jest.fn(), read: jest.fn() };
});
jest.mock('@/lib/gate', () => ({ ...jest.requireActual('@/lib/gate'), useGate: jest.fn() }));
// FT-022: the 11 profile steps. The server's own checks are in
// supabase/tests/safety/89_profile_builder.test.sql.

const interests = Array.from({ length: 6 }, (_, i) => ({
  id: `00000000-0000-0000-0000-00000000000${i}`,
  name: `Interest ${i}`,
  category: i < 3 ? 'Outdoors' : 'Games',
}));
const row = (over: object = {}) => ({
  display_name: 'Maya',
  area_label: 'Leslieville',
  hometown: null,
  height_cm: null,
  gender: null,
  pronouns: null,
  sexual_orientation: null,
  ethnicity: null,
  relationship_intent: 'Still figuring out',
  education_level: null,
  school: null,
  currently_studying: null,
  employer: null,
  job_title: null,
  has_children: null,
  wants_children: null,
  religion: null,
  politics: null,
  drinking: null,
  smoking: null,
  other_habits: null,
  bio: null,
  hidden_fields: [],
  onboarding_step: 1,
  ...over,
});

const prompts = [
  'A perfect Sunday is',
  'My simple pleasures',
  'Together we could',
  'I’m happiest when',
].map((question, i) => ({ id: `00000000-0000-0000-0000-00000000010${i}`, question }));
const answered = (n: number) =>
  prompts.slice(0, n).map((p, i) => ({ prompt_id: p.id, answer: `Answer ${i}` }));

let profile: object | null;
let answers: object[];
const place = (p: Place) => jest.mocked(useGate).mockReturnValue({ ready: true, place: p });
beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  profile = null;
  answers = [];
  place({ to: 'profile-step', step: 11 });
  jest
    .mocked(rpc)
    .mockImplementation(async (name: string) =>
      name === 'my_sign_up_details'
        ? { first_name: 'Maya', last_name: 'Patel', has_date_of_birth: true, age: 29 }
        : null,
    );
  jest.mocked(read).mockImplementation(async (table: string) => {
    if (table === 'profiles') return profile ? [profile] : [];
    if (table === 'interests') return interests;
    if (table === 'prompts') return prompts;
    if (table === 'prompt_answers') return answers;
    return [];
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
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </ThemeContext>
      </SafeAreaProvider>
    ),
  });
const openStep = async (step: number, mode: 'light' | 'dark' = 'light') => {
  jest.mocked(useLocalSearchParams).mockReturnValue({ step: String(step) });
  await show(<ProfileStep />, mode);
};
const press = async (name: string) => {
  const target = await screen.findByRole('button', { name });
  await act(async () => fireEvent.press(target));
};
const tap = async (name: string) => {
  const target = await screen.findByRole('checkbox', { name });
  await act(async () => fireEvent.press(target));
};
const saved = (step: number) =>
  jest
    .mocked(rpc)
    .mock.calls.find(
      ([name, args]) =>
        name === 'save_my_profile_step' && (args as { p_step: number }).p_step === step,
    )?.[1] as { p_answers: Record<string, unknown> } | undefined;

describe('the step guard', () => {
  it.each<[Place, number]>([
    [{ to: 'details' }, 1],
    [{ to: 'profile-step', step: 4 }, 4],
    [{ to: 'preview' }, 11],
  ])('%o may open up to step %i', (p, step) => expect(furthestStep(p)).toBe(step));

  it('sends a later step back to the first unfinished one', async () => {
    place({ to: 'profile-step', step: 3 });
    await openStep(7);
    expect(jest.mocked(Redirect).mock.calls.at(-1)?.[0]).toEqual({
      href: { pathname: '/profile/[step]', params: { step: '3' } },
    });
  });

  it('shows feet and inches for a height in cm', () => {
    expect(feetAndInches(168)).toEqual({ feet: 5, inches: 6 });
  });
});

describe('P01 The basics', () => {
  it('needs a location answer before it saves', async () => {
    await openStep(1);
    await press(en.auth.continue);
    expect(screen.getByText(en.errors.P02!)).toBeTruthy();
    expect(saved(1)).toBeUndefined();
  });

  it.each(['light', 'dark'] as const)(
    'without location access, explains and continues in the wider area (%s)',
    async (mode) => {
      jest.mocked(Location.requestForegroundPermissionsAsync).mockResolvedValue({
        granted: false,
      } as never);
      await openStep(1, mode);
      expect(await screen.findByText('29')).toBeTruthy();
      await press(`${en.basics.location}, ${en.basics.useLocation}`);
      expect(screen.getByText(en.basics.deniedBody)).toBeTruthy();
      await press(en.basics.continueWithout);
      expect(screen.getByText(en.basics.locationWider)).toBeTruthy();
      expect(screen.toJSON()).toMatchSnapshot();
      await press(en.auth.continue);
      expect(saved(1)?.p_answers).toEqual({ location: null, hometown: '', height_cm: null });
      expect(router.push).toHaveBeenCalledWith({
        pathname: '/profile/[step]',
        params: { step: '2' },
      });
    },
  );

  it('with access, the map point is rounded to about 1 km before it is sent', async () => {
    jest
      .mocked(Location.requestForegroundPermissionsAsync)
      .mockResolvedValue({ granted: true } as never);
    jest.mocked(Location.getCurrentPositionAsync).mockResolvedValue({
      coords: { latitude: 43.70001, longitude: -79.4 },
    } as never);
    await openStep(1);
    await press(`${en.basics.location}, ${en.basics.useLocation}`);
    const map = await screen.findByTestId('map');
    await act(async () =>
      map.props.onRegionChangeComplete({
        latitude: 43.66317,
        longitude: -79.33368,
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
      }),
    );
    await press(en.basics.mapConfirm);
    await act(async () => fireEvent.changeText(screen.getByLabelText(en.basics.height), '168'));
    expect(screen.getByDisplayValue(en.basics.heightShown(5, 6, 168))).toBeTruthy();
    await press(en.auth.continue);
    expect(saved(1)?.p_answers).toEqual({
      location: { lat: 43.66, lng: -79.33 },
      hometown: '',
      height_cm: 168,
    });
  });

  it('coming back shows the saved neighbourhood and keeps it', async () => {
    profile = row({ hometown: 'Hamilton, ON', height_cm: 170 });
    await openStep(1);
    expect(await screen.findByText('Leslieville')).toBeTruthy();
    await press(en.auth.continue);
    expect(saved(1)?.p_answers).toEqual({ hometown: 'Hamilton, ON', height_cm: 170 });
  });

  it('refuses an impossible height under the field', async () => {
    profile = row();
    await openStep(1);
    await act(async () =>
      fireEvent.changeText(await screen.findByLabelText(en.basics.height), '300'),
    );
    await press(en.auth.continue);
    expect(screen.getByText(en.errors.P03!)).toBeTruthy();
    expect(saved(1)).toBeUndefined();
  });
});

describe('the other steps', () => {
  beforeEach(() => {
    profile = row({ onboarding_step: 9 });
  });

  it.each(['light', 'dark'] as const)(
    'P02 needs a gender and keeps hide choices (%s)',
    async (mode) => {
      await openStep(2, mode);
      await press(en.auth.continue);
      expect(screen.getByText(en.errors.P02!)).toBeTruthy();
      expect(saved(2)).toBeUndefined();
      await tap(en.profile.options.woman!);
      await tap('she/her');
      await act(async () =>
        fireEvent.press(screen.getByRole('switch', { name: en.profile.identity.hidePronouns })),
      );
      expect(screen.toJSON()).toMatchSnapshot();
      await press(en.auth.continue);
      expect(saved(2)?.p_answers).toEqual({
        gender: 'woman',
        pronouns: 'she/her',
        sexuality: null,
        ethnicity: null,
        hidden: ['pronouns'],
      });
    },
  );

  it('P02 takes the member’s own pronouns in place of a listed answer', async () => {
    await openStep(2);
    const label = en.profile.identity.ownPronouns;
    await tap(en.profile.options.woman!);
    await tap('she/her');
    expect(screen.queryByLabelText(label)).toBeNull();
    await tap(en.profile.identity.addPronouns);
    await act(async () => fireEvent.changeText(screen.getByLabelText(label), 'xe/xem'));
    await press(en.auth.continue);
    expect(saved(2)?.p_answers).toMatchObject({ pronouns: 'xe/xem' });
  });

  it('P03 starts at Everyone, specific choices turn it off, and a skipped intent is left to the server', async () => {
    profile = row({ onboarding_step: 2 });
    await openStep(3);
    await tap(en.profile.options.women!);
    await tap(en.profile.options.non_binary_people!);
    await press(en.auth.continue);
    expect(saved(3)?.p_answers).toEqual({ seeking: ['women', 'non_binary_people'], intent: null });
  });

  it('P03 needs someone to date', async () => {
    await openStep(3);
    await tap(en.profile.options.everyone!);
    await press(en.auth.continue);
    expect(screen.getByText(en.errors.P02!)).toBeTruthy();
    expect(saved(3)).toBeUndefined();
  });

  it('P06 can hide the answer from the profile', async () => {
    await openStep(6);
    await tap(en.profile.options.buddhist!);
    await act(async () =>
      fireEvent.press(screen.getByRole('switch', { name: en.profile.hideFromProfile })),
    );
    await press(en.auth.continue);
    expect(saved(6)?.p_answers).toEqual({ religion: 'buddhist', hidden: ['religion'] });
  });

  it('P08 can hide the lifestyle answers', async () => {
    profile = row({ onboarding_step: 7 });
    await openStep(8);
    await act(async () =>
      fireEvent.press(await screen.findByRole('switch', { name: en.profile.hideFromProfile })),
    );
    await press(en.auth.continue);
    expect(saved(8)?.p_answers).toMatchObject({ hidden: ['drinking', 'smoking', 'cannabis'] });
  });

  it.each(['light', 'dark'] as const)(
    'Account & privacy hides and shows each answer given (%s)',
    async (mode) => {
      profile = row({
        onboarding_step: 11,
        height_cm: 168,
        ethnicity: 'prefer_not_to_say',
        religion: 'buddhist',
        politics: 'liberal',
        other_habits: { cannabis: 'never' },
        hidden_fields: ['politics'],
      });
      await show(<Privacy />, mode);
      const religion = await screen.findByRole('switch', { name: 'Religion, Buddhist' });
      expect(religion.props.accessibilityState.checked).toBe(true);
      expect(
        screen.getByRole('switch', { name: 'Politics, Liberal' }).props.accessibilityState.checked,
      ).toBe(false);
      // Nothing to hide: not answered, or "Prefer not to say".
      expect(screen.getAllByRole('switch')).toHaveLength(4);
      expect(screen.toJSON()).toMatchSnapshot();

      await act(async () => fireEvent.press(religion));
      expect(rpc).toHaveBeenCalledWith(
        'set_my_field_hidden',
        { p_field: 'religion', p_hidden: true },
        expect.anything(),
      );
      expect(
        screen.getByRole('switch', { name: 'Religion, Buddhist' }).props.accessibilityState.checked,
      ).toBe(false);
    },
  );

  it('puts a switch back, and says so, when the server does not save it', async () => {
    profile = row({ religion: 'buddhist' });
    await show(<Privacy />);
    const religion = await screen.findByRole('switch', { name: 'Religion, Buddhist' });
    jest.mocked(rpc).mockRejectedValueOnce(new ApiError('SERVER_ERROR', null));
    await act(async () => fireEvent.press(religion));
    expect(
      screen.getByRole('switch', { name: 'Religion, Buddhist' }).props.accessibilityState.checked,
    ).toBe(true);
    expect(screen.getByText(en.errors.G02!)).toBeTruthy();
  });

  it('P04 asks for education, then work, and saves both together', async () => {
    await openStep(4);
    await tap(en.profile.options.undergraduate!);
    await press(en.auth.continue);
    expect(saved(4)).toBeUndefined();
    await act(async () =>
      fireEvent.changeText(
        await screen.findByLabelText(en.profile.work.jobTitle),
        'Policy analyst',
      ),
    );
    await press(en.auth.continue);
    expect(saved(4)?.p_answers).toMatchObject({
      education: 'undergraduate',
      job_title: 'Policy analyst',
    });
  });

  it('P02 keeps the answers the deck does not draw behind “More options”', async () => {
    await openStep(2);
    const more = await screen.findAllByRole('checkbox', { name: en.profile.moreOptions });
    const before = screen.getAllByRole('checkbox').length;
    await act(async () => fireEvent.press(more[0]!));
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(before);
  });

  it('P04 can be skipped, one frame at a time', async () => {
    await openStep(4);
    await press(en.ui.skip);
    expect(saved(4)).toBeUndefined();
    await screen.findByLabelText(en.profile.work.jobTitle);
    await press(en.ui.skip);
    // Education as it was before, and nothing about work.
    expect(saved(4)?.p_answers).toEqual({ education: null, school: '', studying: false });
  });

  it('P09 takes up to five interests', async () => {
    await openStep(9);
    for (const i of interests) await tap(i.name);
    expect(screen.getByText(en.profile.choose(5, 5))).toBeTruthy();
    await press(en.auth.continue);
    expect(saved(9)?.p_answers).toEqual({ interests: interests.slice(0, 5).map((i) => i.id) });
  });

  it('a refused answer shows above the step and the answers stay', async () => {
    jest.mocked(rpc).mockRejectedValueOnce(new ApiError('PROFILE_INVALID', 422));
    await openStep(7);
    await tap(en.profile.options.moderate!);
    await press(en.auth.continue);
    expect(screen.getByText(en.errors.P03!)).toBeTruthy();
    expect(
      screen.getByRole('checkbox', { name: en.profile.options.moderate! }).props.accessibilityState,
    ).toEqual({
      checked: true,
    });
  });

  it('a step whose saved answers fail to load can be tried again', async () => {
    jest.mocked(read).mockRejectedValueOnce(new ApiError('OFFLINE', null));
    await openStep(7);
    expect(await screen.findByText(en.errors.G01!)).toBeTruthy();
    await press(en.ui.tryAgain);
    expect(await screen.findByText(en.profile.politics.helper)).toBeTruthy();
  });
});

describe('P11 prompts and bio (FT-025)', () => {
  const t = en.profile.prompts;
  const sent = () =>
    jest
      .mocked(rpc)
      .mock.calls.filter(([name]) => name === 'save_my_prompts')
      .map(([, args]) => args);
  const type = async (label: string, text: string) =>
    act(async () => fireEvent.changeText(await screen.findByLabelText(label), text));
  const bioLabel = t.bio;
  beforeEach(() => {
    profile = row({ onboarding_step: 10 });
  });

  it('can be skipped, and the status gate decides what comes next', async () => {
    await openStep(11);
    await press(en.ui.skip);
    expect(sent()).toEqual([]);
    expect(saved(11)?.p_answers).toEqual({});
    expect(router.replace).toHaveBeenCalledWith('/');
  });

  it('a chosen prompt is answered, saved at once and shown as a card', async () => {
    await openStep(11);
    await press(t.pick[0]!);
    await press(prompts[0]!.question);
    await type(prompts[0]!.question, '  Cook  something slow ');
    await press(t.save);
    expect(sent()).toEqual([
      { p_answers: [{ prompt_id: prompts[0]!.id, answer: 'Cook something slow' }], p_bio: '' },
    ]);
    expect(await screen.findByText('Cook something slow')).toBeTruthy();
    expect(screen.getByRole('button', { name: t.pick[1]! })).toBeTruthy();
  });

  it('Finish stays closed until three are answered; then there is no way to add a fourth', async () => {
    const closed = async (name: string) => {
      const button = await screen.findByRole('button', { name });
      return button.props.accessibilityState?.disabled ?? button.props['aria-disabled'];
    };
    answers = answered(2);
    await openStep(11);
    expect(await closed(t.finish[2]!)).toBe(true);
    await screen.unmount();
    queryClient.clear();
    answers = answered(3);
    await openStep(11);
    await screen.findByText('Answer 2');
    expect(screen.queryByText(t.library)).toBeNull();
    expect(screen.queryByText(prompts[3]!.question)).toBeNull();
    await press(t.finish[3]!);
    expect(router.replace).toHaveBeenCalledWith('/');
  });

  it('an answer is edited in place, or removed', async () => {
    answers = answered(2);
    await openStep(11);
    const edit = await screen.findAllByRole('button', { name: en.ui.edit });
    await act(async () => fireEvent.press(edit[0]!));
    await type(prompts[0]!.question, 'New words');
    await press(t.save);
    expect(sent()[0]).toMatchObject({
      p_answers: [
        { prompt_id: prompts[0]!.id, answer: 'New words' },
        { prompt_id: prompts[1]!.id, answer: 'Answer 1' },
      ],
    });
    await act(async () => fireEvent.press(screen.getAllByRole('button', { name: en.ui.edit })[1]!));
    await press(t.remove);
    expect(sent()[1]).toMatchObject({
      p_answers: [{ prompt_id: prompts[0]!.id, answer: 'New words' }],
    });
  });

  it('a refused answer shows the standard message under it and keeps the words', async () => {
    jest.mocked(rpc).mockRejectedValueOnce(new ApiError('PROFILE_INVALID', 422));
    await openStep(11);
    await press(prompts[1]!.question);
    await type(prompts[1]!.question, 'Call 416 555 0123');
    await press(en.ui.skip);
    expect(screen.getByText(en.errors.P03!)).toBeTruthy();
    expect(screen.getByDisplayValue('Call 416 555 0123')).toBeTruthy();
    expect(saved(11)).toBeUndefined();
  });

  it('Skip keeps an open answer and the bio before moving on', async () => {
    await openStep(11);
    await press(prompts[1]!.question);
    await type(prompts[1]!.question, 'Slow');
    await type(bioLabel, 'Hello there');
    await press(en.ui.skip);
    expect(sent().at(-1)).toEqual({
      p_answers: [{ prompt_id: prompts[1]!.id, answer: 'Slow' }],
      p_bio: 'Hello there',
    });
    expect(router.replace).toHaveBeenCalledWith('/');
  });

  it('a refused bio shows under the bio', async () => {
    jest.mocked(rpc).mockRejectedValueOnce(new ApiError('PROFILE_INVALID', 422));
    await openStep(11);
    await type(bioLabel, 'example.com');
    await press(en.ui.skip);
    expect(screen.getByText(en.errors.P03!)).toBeTruthy();
    expect(saved(11)).toBeUndefined();
  });

  it('without the library the bio and Skip still work', async () => {
    const usual = jest.mocked(read).getMockImplementation()!;
    jest.mocked(read).mockImplementation(async (table, ...rest) => {
      if (table === 'prompts') throw new ApiError('SERVER_ERROR', 500);
      return usual(table, ...rest);
    });
    await openStep(11);
    expect(await screen.findByText(t.loadFailed)).toBeTruthy();
    expect(screen.getByLabelText(bioLabel)).toBeTruthy();
  });

  it.each(['light', 'dark'] as const)('matches its snapshot (%s)', async (mode) => {
    answers = answered(2);
    await openStep(11, mode);
    await screen.findByText(t.pick[2]!);
    expect(screen.toJSON()).toMatchSnapshot();
  });
});
