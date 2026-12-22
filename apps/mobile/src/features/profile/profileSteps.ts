import { z } from 'zod';

import { read, rpc } from '@/lib/api';
import { gateKeys, PROFILE_STEPS, type Place } from '@/lib/gate';
import { queryClient } from '@/lib/queryClient';

// The profile builder (FT-022; PRD 4.2 P01 to P11). Each step saves through
// save_my_profile_step, which checks every answer against the same lists as below and moves the
// member's onboarding_step on, so a member who quits resumes at the first unfinished step.
// The lists are the deck's, in its order, less networking (FE-18) and "Other drugs" (FE-20). The
// more… lists are the answers the deck doesn't draw: they wait behind "More options". Their wording
// is in en.ts.

export const choices = {
  gender: ['woman', 'man', 'non_binary'],
  moreGenders: ['trans_woman', 'trans_man', 'genderqueer', 'genderfluid', 'agender', 'two_spirit'],
  pronouns: ['she/her', 'he/him', 'they/them'],
  sexuality: ['straight', 'gay', 'bisexual', 'queer', 'asexual'],
  moreSexualities: ['lesbian', 'pansexual'],
  // Edit profile (FT-028) lists some answers in another order.
  editSexuality: ['straight', 'gay', 'lesbian', 'bisexual', 'queer', 'prefer_not_to_say'],
  editMoreSexualities: ['asexual', 'pansexual'],
  editDrinking: ['never', 'rarely', 'socially', 'often'],
  editCannabis: ['never', 'socially', 'regularly'],
  ethnicity: ['black', 'east_asian', 'south_asian', 'white', 'prefer_not_to_say'],
  moreEthnicities: [
    'southeast_asian',
    'middle_eastern',
    'latin_american',
    'indigenous',
    'mixed',
    'other',
  ],
  seeking: ['everyone', 'women', 'men', 'non_binary_people', 'trans_women', 'trans_men'],
  intent: ['Serious', 'Serious-ish', 'Casual', 'Still figuring out'],
  education: ['high_school', 'undergraduate', 'postgraduate', 'doctorate', 'trade_or_college'],
  has_children: ['no', 'yes_live_with_me', 'yes_live_away', 'prefer_not_to_say'],
  wants_children: ['yes', 'open', 'no', 'not_sure'],
  religion: [
    'christian',
    'catholic',
    'muslim',
    'jewish',
    'hindu',
    'sikh',
    'buddhist',
    'spiritual',
    'agnostic',
    'atheist',
    'other',
  ],
  politics: [
    'liberal',
    'moderate',
    'conservative',
    'left_of_centre',
    'not_political',
    'prefer_not_to_say',
  ],
  drinking: ['socially', 'often', 'rarely', 'never'],
  smoking: ['never', 'socially', 'regularly'],
  cannabis: ['socially', 'regularly', 'never'],
} as const;

export const INTERESTS_MAX = 5;
export const HOMETOWN_MAX = 50;
export const TEXT_MAX = 100;
export const HEIGHT_CM = { min: 120, max: 230 } as const;

// The member's own rows only (row-level security). The stored map point is never readable.
const profileRow = z.object({
  display_name: z.string(),
  area_label: z.string(),
  hometown: z.string().nullable(),
  height_cm: z.number().int().nullable(),
  gender: z.string().nullable(),
  pronouns: z.string().nullable(),
  sexual_orientation: z.string().nullable(),
  ethnicity: z.string().nullable(),
  relationship_intent: z.string(),
  education_level: z.string().nullable(),
  school: z.string().nullable(),
  currently_studying: z.boolean().nullable(),
  employer: z.string().nullable(),
  job_title: z.string().nullable(),
  has_children: z.string().nullable(),
  wants_children: z.string().nullable(),
  religion: z.string().nullable(),
  politics: z.string().nullable(),
  drinking: z.string().nullable(),
  smoking: z.string().nullable(),
  other_habits: z.object({ cannabis: z.string().optional() }).nullable(),
  bio: z.string().nullable(),
  hidden_fields: z.array(z.string()),
  onboarding_step: z.number().int(),
});
const promptAnswer = z.object({ prompt_id: z.string(), answer: z.string() });
export type ProfileDraft = z.infer<typeof profileRow> & {
  seeking: string[];
  interests: string[];
  prompts: z.infer<typeof promptAnswer>[];
};

const interest = z.object({ id: z.string(), name: z.string(), category: z.string() });
export type Interest = z.infer<typeof interest>;

export const profileKeys = { draft: ['profile-draft'], interests: ['interests'] } as const;

// null before The basics is first saved (there is no profile row yet).
export async function readProfileDraft(): Promise<ProfileDraft | null> {
  const [[profile], [preferences], interests, prompts] = await Promise.all([
    read(
      'profiles',
      `select=${Object.keys(profileRow.shape).join(',')}`,
      z.array(profileRow).max(1),
    ),
    read(
      'discovery_preferences',
      'select=seeking_genders',
      z.array(z.object({ seeking_genders: z.array(z.string()) })).max(1),
    ),
    read('member_interests', 'select=interest_id', z.array(z.object({ interest_id: z.string() }))),
    read('prompt_answers', 'select=prompt_id,answer&order=position', z.array(promptAnswer)),
  ]);
  if (!profile) return null;
  return {
    ...profile,
    seeking: preferences?.seeking_genders ?? [],
    interests: interests.map((row) => row.interest_id),
    prompts,
  };
}

export const readInterests = () =>
  read('interests', 'select=id,name,category&order=category,name', z.array(interest));

// Saves one step, then refreshes the draft and the status gate (which reads onboarding_step).
export async function saveStep(step: number, answers: Record<string, unknown>) {
  await rpc(
    'save_my_profile_step',
    { p_step: step, p_answers: answers },
    {
      schema: z.unknown(),
      kind: 'write',
    },
  );
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: profileKeys.draft }),
    queryClient.invalidateQueries({ queryKey: gateKeys.member }),
  ]);
}

// Where Continue goes: the next step, or null after the last one, when the app goes back to the
// start and the status gate picks the card preview.
export const nextStep = (step: number) => (step < PROFILE_STEPS ? step + 1 : null);

// The furthest step a member may open: any finished one, and the first unfinished one. With no
// profile yet that is The basics, which creates it.
export function furthestStep(place: Place) {
  if (place.to === 'profile-step') return place.step;
  if (place.to === 'details') return 1;
  return PROFILE_STEPS;
}

// Everyone is on by default; choosing specific people turns it off, and the other way round.
export function chooseSeeking(now: string[], next: string[]) {
  const added = next.find((v) => !now.includes(v));
  return added === 'everyone' ? ['everyone'] : next.filter((v) => v !== 'everyone');
}

// Feet and inches for the height helper (the deck shows both).
export function feetAndInches(cm: number) {
  const inches = Math.round(cm / 2.54);
  return { feet: Math.floor(inches / 12), inches: inches % 12 };
}
