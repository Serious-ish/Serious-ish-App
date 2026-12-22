import { z } from 'zod';

import { en } from '@/i18n/en';
import { rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';

import { feetAndInches, profileKeys, type ProfileDraft } from './profileSteps';

// Hiding and showing answers (FT-026). The server leaves a hidden one out of every card and never
// matches on it; this is only the member's own list of them.

const t = en.privacy;
const words = en.profile;
type Answer = { field: string; label: string; answer: string; hidden: boolean };

// The answers the member has given, in the deck's Edit profile groups. "Prefer not to say" is never
// on the card, so there is nothing to hide.
type Given = Partial<Omit<ProfileDraft, 'seeking' | 'interests' | 'prompts'>>;
export function hideableAnswers(draft: Given): { title: string; answers: Answer[] }[] {
  const option = (value: string | null | undefined) =>
    value && value !== 'prefer_not_to_say' ? (words.options[value] ?? value) : null;
  const cm = draft.height_cm;
  const height = cm && en.basics.heightShown(feetAndInches(cm).feet, feetAndInches(cm).inches, cm);
  const groups: [string, [string, string, string | number | null | undefined][]][] = [
    [
      t.groups.basics,
      [
        ['hometown', t.hometown, draft.hometown],
        ['height_cm', t.height, height],
      ],
    ],
    [
      t.groups.identity,
      [
        ['pronouns', words.identity.pronouns, draft.pronouns],
        ['sexual_orientation', words.identity.sexuality, option(draft.sexual_orientation)],
        ['ethnicity', words.identity.ethnicity, option(draft.ethnicity)],
      ],
    ],
    [
      t.groups.work,
      [
        ['job_title', words.work.jobTitle, draft.job_title],
        ['employer', words.work.employer, draft.employer],
        ['school', words.work.school, draft.school],
        ['education_level', t.education, option(draft.education_level)],
      ],
    ],
    [
      t.groups.lifestyle,
      [
        ['drinking', words.lifestyle.drinking, option(draft.drinking)],
        ['smoking', words.lifestyle.smoking, option(draft.smoking)],
        ['cannabis', words.lifestyle.cannabis, option(draft.other_habits?.cannabis)],
        ['has_children', words.children.has, option(draft.has_children)],
        ['wants_children', words.children.wants, option(draft.wants_children)],
        ['religion', t.religion, option(draft.religion)],
        ['politics', t.politics, option(draft.politics)],
      ],
    ],
  ];
  return groups
    .map(([title, rows]) => ({
      title,
      answers: rows.flatMap(([field, label, answer]) =>
        answer
          ? [
              {
                field,
                label,
                answer: String(answer),
                hidden: draft.hidden_fields?.includes(field) ?? false,
              },
            ]
          : [],
      ),
    }))
    .filter((group) => group.answers.length > 0);
}

// Changes the switch straight away, and puts it back if the server refuses.
export async function setFieldHidden(field: string, hidden: boolean) {
  const show = (on: boolean) =>
    queryClient.setQueryData<ProfileDraft | null>(
      profileKeys.draft,
      (draft) =>
        draft && {
          ...draft,
          hidden_fields: [
            ...draft.hidden_fields.filter((f) => f !== field),
            ...(on ? [field] : []),
          ],
        },
    );
  // A read already on its way would bring the old choice back.
  await queryClient.cancelQueries({ queryKey: profileKeys.draft });
  show(hidden);
  try {
    await rpc(
      'set_my_field_hidden',
      { p_field: field, p_hidden: hidden },
      { schema: z.unknown(), kind: 'write' },
    );
  } catch (error) {
    show(!hidden);
    throw error;
  }
}
