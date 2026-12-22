import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { z } from 'zod';

import { memberCard } from '@/features/profile/myCard';
import { rpc } from '@/lib/api';
import { useSession } from '@/lib/session';

// Discover's cards (FT-029; PRD C1). The server picks them, by both people's preferences, and sends
// each as the same safe card the preview shows.
const feedCard = memberCard.extend({
  distance_band: z
    .enum(['under_5_km', '5_to_10_km', '10_to_25_km', '25_to_50_km', 'over_50_km'])
    .optional(),
  new_here: z.boolean(),
});
export type FeedCard = z.infer<typeof feedCard>;

// As many as the server sends at once: fewer means there are no more.
const PAGE = 10;
// The top card and the two behind it, so the stack never runs dry while there are more.
const REFILL = 4;
// Coming back to the app after this long gets the cards again, as those people have them now.
const FRESH_MS = 10 * 60_000;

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
    queryKey: ['discover', userId],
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
