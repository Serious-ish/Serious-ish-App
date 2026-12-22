import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

import { ApiError, rpc } from '@/lib/api';
import { useSession } from '@/lib/session';

import { checkAgain, readPhotos, usePhotoLinks, type Photo } from './photos';
import { hideableAnswers } from './privacy';

// The member's own card (FT-027), from the same server function Discover reads (member_card), so
// the two cannot differ. A hidden answer never reaches the phone.
export const memberCard = z.object({
  member_id: z.string(),
  display_name: z.string(),
  age: z.number().int(),
  area_label: z.string(),
  // Between two people who both shared their location: never on the member's own card.
  distance_band: z
    .enum(['under_5_km', '5_to_10_km', '10_to_25_km', '25_to_50_km', 'over_50_km'])
    .optional(),
  relationship_intent: z.string(),
  bio: z.string().optional(),
  photos: z.array(z.object({ photo_id: z.string() })),
  prompts: z.array(z.object({ question: z.string(), answer: z.string() })),
  interests: z.array(z.string()),
  answers: z.object({
    hometown: z.string().optional(),
    height_cm: z.number().int().optional(),
    pronouns: z.string().optional(),
    sexual_orientation: z.string().optional(),
    ethnicity: z.string().optional(),
    education_level: z.string().optional(),
    school: z.string().optional(),
    currently_studying: z.boolean().optional(),
    employer: z.string().optional(),
    job_title: z.string().optional(),
    has_children: z.string().optional(),
    wants_children: z.string().optional(),
    religion: z.string().optional(),
    politics: z.string().optional(),
    drinking: z.string().optional(),
    smoking: z.string().optional(),
    cannabis: z.string().optional(),
  }),
});
export type MemberCard = z.infer<typeof memberCard>;

// A place on the card: an approved photo, or one the member still has to wait for or replace.
export type CardPhoto = { id: string; review?: Photo };

async function readMyCard(memberId: string) {
  // The photos first: one approved in between is then on the card, not missing from both.
  const mine = await readPhotos();
  const card = await rpc(
    'member_card',
    { p_member_id: memberId },
    { schema: memberCard.nullable(), kind: 'read' },
  );
  if (!card) throw new ApiError('NOT_AVAILABLE', null);
  return { card, mine, photos: cardPhotos(card, mine) };
}

// The card has only approved photos. The member also sees where the others will be.
export function cardPhotos(card: MemberCard, mine: Photo[]): CardPhoto[] {
  const approved = new Set(card.photos.map((p) => p.photo_id));
  return mine
    .filter((p) => approved.has(p.id) || p.moderation_status !== 'approved')
    .map((p) => (approved.has(p.id) ? { id: p.id } : { id: p.id, review: p }));
}

export function useMyCard() {
  const { userId } = useSession();
  const card = useQuery({
    queryKey: ['my-card', userId],
    queryFn: () => readMyCard(userId!),
    enabled: userId !== null,
    // Always what the server has now, never an answer the member has since hidden.
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (query) => checkAgain(query.state.data?.mine),
  });
  const ids = card.data?.card.photos.map((p) => p.photo_id) ?? [];
  const { data: links = {} } = usePhotoLinks(ids);
  return { ...card, links };
}

export const shownAnswers = ({ answers: { cannabis, ...answers } }: MemberCard) =>
  hideableAnswers({ ...answers, other_habits: { cannabis } });
