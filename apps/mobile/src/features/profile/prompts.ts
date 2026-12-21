import { z } from 'zod';

import { read, rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';

import { profileKeys, type ProfileDraft } from './profileSteps';

// Prompts and bio (FT-025; PRD P11). save_my_prompts applies the same limits and screens the words
// before storing them (20261224000100_prompts_and_bio.sql).
export const PROMPTS_MAX = 3;
export const ANSWER_MAX = 150;
export const BIO_MAX = 300;

export type PromptAnswer = ProfileDraft['prompts'][number];

const prompt = z.object({ id: z.string(), question: z.string() });

// The questions to choose from, and any retired one this member has answered.
export const promptsKey = ['prompts'] as const;
export const readPrompts = () =>
  read('prompts', 'select=id,question&order=question', z.array(prompt));

// As the server stores it.
export const tidy = (text: string) => text.trim().replace(/\s+/g, ' ');

// Saves the whole list and the bio, then updates the draft in place, so a failed refresh cannot
// make a saved answer look lost.
export async function savePrompts(prompts: PromptAnswer[], bio: string) {
  await rpc(
    'save_my_prompts',
    { p_answers: prompts, p_bio: tidy(bio) },
    { schema: z.unknown(), kind: 'write' },
  );
  queryClient.setQueryData<ProfileDraft | null>(
    profileKeys.draft,
    (draft) => draft && { ...draft, prompts, bio: tidy(bio) || null },
  );
}
