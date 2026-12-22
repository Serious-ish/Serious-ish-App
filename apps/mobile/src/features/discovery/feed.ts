import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { z } from 'zod';

import { memberCard, type MemberCard } from '@/features/profile/myCard';
import { rpc } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { useSession } from '@/lib/session';

import type { SwipeAction } from './SwipeButtons';

// Discover's cards (FT-029; PRD C1). The server picks them, by both people's preferences, and sends
// each as the same safe card the preview shows.
const feedCard = memberCard.extend({ new_here: z.boolean() });
export type FeedCard = z.infer<typeof feedCard>;

// As many as the server sends at once: fewer means there are no more.
const PAGE = 10;
// The top card and the two behind it, so the stack never runs dry while there are more.
const REFILL = 4;
// Coming back to the app after this long gets the cards again, as those people have them now.
const FRESH_MS = 10 * 60_000;

const feedKey = (userId: string | null) => ['discover', userId];

const readFeed = async (except: string[]) =>
  (
    await rpc(
      'get_discovery_feed',
      { p_except: except },
      { schema: z.object({ cards: z.array(feedCard) }), kind: 'read' },
    )
  ).cards;

export function useStack(enabled: boolean) {
  const { userId } = useSession();
  const [gone, setGone] = useState<string[]>([]);
  const feed = useInfiniteQuery({
    queryKey: feedKey(userId),
    queryFn: ({ pageParam }) => readFeed(pageParam),
    initialPageParam: [] as string[],
    getNextPageParam: (last, pages) =>
      last.length < PAGE ? undefined : pages.flat().map((card) => card.member_id),
    enabled: enabled && userId !== null,
    staleTime: FRESH_MS,
  });
  const { hasNextPage, isFetching, isError, fetchNextPage } = feed;
  const cards = (feed.data?.pages.flat() ?? []).filter((card) => !gone.includes(card.member_id));

  const low = cards.length < REFILL && hasNextPage && !isFetching && !isError;
  useEffect(() => {
    if (low) void fetchNextPage();
  }, [low, fetchNextPage]);

  return {
    cards,
    loading: isFetching,
    failed: isError,
    retry: () => void (feed.data ? fetchNextPage() : feed.refetch()),
    // Off the stack for as long as the app stays open. Saving the choice is record_swipe (FT-030).
    remove: (id: string) => setGone((now) => [...now, id]),
  };
}

// Another member's full profile (FT-031). It opens with the card the stack already has, while the
// server is asked for it as it is now. Null when they can no longer be seen; the server gives no reason.
export function useMember(id: string) {
  const { userId } = useSession();
  return useQuery({
    queryKey: ['member', userId, id],
    queryFn: () =>
      rpc('member_card', { p_member_id: id }, { schema: memberCard.nullable(), kind: 'read' }),
    enabled: userId !== null,
    staleTime: 0,
    gcTime: 0,
    placeholderData: (): MemberCard | undefined =>
      queryClient
        .getQueryData<InfiniteData<FeedCard[]>>(feedKey(userId))
        ?.pages.flat()
        .find((card) => card.member_id === id),
  });
}

// A choice made on a full profile goes to the card under it, which then leaves as if it had been
// swiped. 'gone' is a member who can no longer be seen. Nothing is kept: with no card to take it, a
// choice must not wait and act on one that comes later.
// It only moves the card. Saving the swipe belongs to the screen the choice is made on: a profile can
// be open with no card under it.
export type Decision = SwipeAction | 'gone';
const cards = new Map<string, (decision: Decision) => void>();
export const decide = (id: string, decision: Decision) => cards.get(id)?.(decision);
export function onDecision(id: string, act: (decision: Decision) => void) {
  cards.set(id, act);
  return () => {
    cards.delete(id);
  };
}
