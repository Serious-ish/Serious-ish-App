import { z } from 'zod';

import { nameProblem } from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';
import { rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';

import type { Place } from './LocationField';
import { HEIGHT_CM, profileKeys, type ProfileDraft } from './profileSteps';
import { tidy, type PromptAnswer } from './prompts';

// Edit profile (FT-028; PRD B5, C06). The screen holds one form; saving sends only what differs from
// the saved profile, all at once, through save_my_profile (20261227000100_edit_profile.sql). The
// date of birth and the hide choices are not part of it.

export type EditForm = {
  name: string;
  bio: string;
  prompts: PromptAnswer[];
  place: Place;
  hometown: string;
  height: string;
  gender: string | null;
  pronouns: string;
  sexuality: string | null;
  ethnicity: string | null;
  jobTitle: string;
  employer: string;
  school: string;
  studying: boolean;
  education: string | null;
  drinking: string | null;
  smoking: string | null;
  cannabis: string | null;
  hasChildren: string | null;
  wantsChildren: string | null;
  religion: string | null;
  politics: string | null;
  intent: string | null;
  seeking: string[];
  interests: string[];
};

export const formFrom = (draft: ProfileDraft): EditForm => ({
  name: draft.display_name,
  bio: draft.bio ?? '',
  prompts: draft.prompts,
  place: { kind: 'kept', label: draft.area_label },
  hometown: draft.hometown ?? '',
  height: draft.height_cm === null ? '' : String(draft.height_cm),
  gender: draft.gender,
  pronouns: draft.pronouns ?? '',
  sexuality: draft.sexual_orientation,
  ethnicity: draft.ethnicity,
  jobTitle: draft.job_title ?? '',
  employer: draft.employer ?? '',
  school: draft.school ?? '',
  studying: draft.currently_studying ?? false,
  education: draft.education_level,
  drinking: draft.drinking,
  smoking: draft.smoking,
  cannabis: draft.other_habits?.cannabis ?? null,
  hasChildren: draft.has_children,
  wantsChildren: draft.wants_children,
  religion: draft.religion,
  politics: draft.politics,
  intent: draft.relationship_intent,
  seeking: draft.seeking,
  interests: draft.interests,
});

// The whole form as the server takes it. A prompt left empty is taken off.
const answersIn = (f: EditForm) => ({
  display_name: tidy(f.name),
  bio: tidy(f.bio),
  prompts: f.prompts
    .map((p) => ({ prompt_id: p.prompt_id, answer: tidy(p.answer) }))
    .filter((p) => p.answer),
  steps: {
    1: {
      hometown: tidy(f.hometown),
      height_cm: f.height === '' ? null : Number(f.height),
      ...(f.place.kind === 'point' && { location: { lat: f.place.lat, lng: f.place.lng } }),
      ...(f.place.kind === 'none' && { location: null }),
    },
    2: {
      gender: f.gender,
      pronouns: tidy(f.pronouns),
      sexuality: f.sexuality,
      ethnicity: f.ethnicity,
    },
    // No answer is Still figuring out (DEC-12).
    3: { seeking: [...f.seeking].sort(), intent: f.intent ?? 'Still figuring out' },
    4: {
      education: f.education,
      school: tidy(f.school),
      studying: f.studying,
      employer: tidy(f.employer),
      job_title: tidy(f.jobTitle),
    },
    5: { has_children: f.hasChildren, wants_children: f.wantsChildren },
    6: { religion: f.religion },
    7: { politics: f.politics },
    8: { drinking: f.drinking, smoking: f.smoking, cannabis: f.cannabis },
    9: { interests: [...f.interests].sort() },
  } as Record<string, object>,
});

// What stops a save, by where it is on the screen, top to bottom. The server repeats every check.
export type EditField =
  'bio' | 'prompts' | 'name' | 'place' | 'height' | 'gender' | 'pronouns' | 'seeking';
export type EditErrors = Partial<Record<EditField, string>>;

const PRONOUNS = /^[A-Za-z]{1,8}(\/[A-Za-z]{1,8}){0,2}$/;
export function problemsIn(form: EditForm): EditErrors {
  const found: EditErrors = {};
  const name = nameProblem(form.name);
  if (name) found.name = en.errors[name]!;
  const cm = Number(form.height);
  if (form.height !== '' && (cm < HEIGHT_CM.min || cm > HEIGHT_CM.max))
    found.height = en.errors.P03!;
  if (!form.gender) found.gender = en.errors.P02!;
  if (tidy(form.pronouns) && !PRONOUNS.test(tidy(form.pronouns))) found.pronouns = en.errors.P03!;
  if (form.seeking.length === 0) found.seeking = en.errors.P02!;
  return found;
}

// The answer a refusal from the server is about, when it names one.
export const refusedField: Record<string, EditField> = {
  NAME_INVALID: 'name',
  BIO_INVALID: 'bio',
  PROMPT_INVALID: 'prompts',
  LOCATION_OUTSIDE_AREA: 'place',
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// What save_my_profile is sent, or null when nothing differs from the saved profile.
export function changesIn(form: EditForm, draft: ProfileDraft) {
  const now = answersIn(form);
  const before = answersIn(formFrom(draft));
  const steps = Object.fromEntries(
    Object.entries(now.steps).filter(([step, answers]) => !same(answers, before.steps[step])),
  );
  const changes = {
    ...(!same(now.display_name, before.display_name) && { display_name: now.display_name }),
    ...(!same(now.bio, before.bio) && { bio: now.bio }),
    ...(!same(now.prompts, before.prompts) && { prompts: now.prompts }),
    ...(Object.keys(steps).length > 0 && { steps }),
  };
  return Object.keys(changes).length > 0 ? changes : null;
}

// The draft as it is once the form is saved.
const savedDraft = (draft: ProfileDraft, form: EditForm): ProfileDraft => {
  const { display_name, bio, prompts } = answersIn(form);
  return {
    ...draft,
    display_name,
    bio: bio || null,
    prompts,
    // The new neighbourhood's name comes with the refresh.
    area_label:
      form.place.kind === 'point'
        ? en.basics.locationChosen
        : form.place.kind === 'none'
          ? en.basics.locationWider
          : draft.area_label,
    hometown: tidy(form.hometown) || null,
    height_cm: form.height === '' ? null : Number(form.height),
    gender: form.gender,
    pronouns: tidy(form.pronouns) || null,
    sexual_orientation: form.sexuality,
    ethnicity: form.ethnicity,
    relationship_intent: form.intent ?? 'Still figuring out',
    seeking: form.seeking,
    education_level: form.education,
    school: tidy(form.school) || null,
    currently_studying: form.studying,
    employer: tidy(form.employer) || null,
    job_title: tidy(form.jobTitle) || null,
    has_children: form.hasChildren,
    wants_children: form.wantsChildren,
    religion: form.religion,
    politics: form.politics,
    drinking: form.drinking,
    smoking: form.smoking,
    other_habits: form.cannabis ? { cannabis: form.cannabis } : null,
    interests: form.interests,
  };
};

// The saved draft is updated in place, so a failed refresh cannot make a saved answer look lost.
export async function saveEdits(form: EditForm, draft: ProfileDraft) {
  const changes = changesIn(form, draft);
  if (!changes) return;
  await rpc('save_my_profile', { p_changes: changes }, { schema: z.unknown(), kind: 'write' });
  queryClient.setQueryData<ProfileDraft | null>(
    profileKeys.draft,
    (now) => now && savedDraft(now, form),
  );
  void queryClient.invalidateQueries({ queryKey: profileKeys.draft });
  void queryClient.invalidateQueries({ queryKey: ['my-card'] });
}
