import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { z } from 'zod';

import { memberCard, type MemberCard } from '@/features/profile/myCard';
import { en } from '@/i18n/en';
import { ApiError, rpc } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { queryClient } from '@/lib/queryClient';
import { timeLeftMs } from '@/lib/serverClock';
import { useSession } from '@/lib/session';
import { newSwipeId, recordSwipe, type SwipeOutcome } from '@/lib/swipes';
import { allowance, usageKeys, type Usage } from '@/lib/usage';

import type { Limit } from './LimitDialog';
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
// After a card comes back, a second tap this soon is part of the first.
const DOUBLE_TAP_MS = 500;

const feedKey = (userId: string | null) => ['discover', userId];

const readFeed = async (except: string[]) =>
  (
    await rpc(
      'get_discovery_feed',
      { p_except: except },
      { schema: z.object({ cards: z.array(feedCard) }), kind: 'read' },
    )
  ).cards;

// Undoes the latest pass (FT-033; PRD C3): the server picks it, charges the plan's rewind and sends that
// person's card, in one step (supabase/migrations/20270104000100_rewind_last_pass.sql). The same request
// ID never undoes two.
type Rewound =
  | { kind: 'done'; card: FeedCard | null }
  | { kind: 'limit' }
  | { kind: 'nothing' }
  | { kind: 'failed'; error: ApiError };
async function rewindLastPass(requestId: string): Promise<Rewound> {
  // Already known to be used up until the server's midnight: no need to ask.
  const known = queryClient.getQueryData<Usage>(usageKeys.mine)?.rewind;
  if (known && !known.available && timeLeftMs(known.resets_at) > 0) return { kind: 'limit' };
  try {
    const { card, allowance: rewind } = await rpc(
      'rewind_last_pass',
      {},
      { schema: z.object({ card: feedCard.nullable(), allowance }), kind: 'write', requestId },
    );
    queryClient.setQueryData<Usage>(usageKeys.mine, (now) => now && { ...now, rewind });
    return { kind: 'done', card };
  } catch (thrown) {
    const error = thrown as ApiError;
    if (error.code === 'NOTHING_TO_REWIND') return { kind: 'nothing' };
    if (error.code !== 'REWIND_LIMIT') return { kind: 'failed', error };
    void queryClient.invalidateQueries({ queryKey: usageKeys.mine });
    return { kind: 'limit' };
  }
}

// What the member reads when a swipe or a rewind fails (D06).
export const failure = (error: ApiError) =>
  (error.code === 'OFFLINE' && describeError(error).message) || en.errors.D06!;

// The match moment (FT-035). The swipe that made the match is the only thing that opens it.
export const matchRoute = (matchId: string, member: string) =>
  ({ pathname: '/match/[id]', params: { id: matchId, member } }) as const;

export function useStack(enabled: boolean) {
  const { userId } = useSession();
  const [gone, setGone] = useState<string[]>([]);
  // How often each card has come back. Each time it is drawn as a new one, where it belongs.
  const [returns, setReturns] = useState<Record<string, number>>({});
  const [limit, setLimit] = useState<Limit | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Swipes on their way to the server; true once that person is dealt with.
  const saving = useRef(new Set<Promise<boolean>>());
  const rewinding = useRef(false);
  const rewindId = useRef<string | null>(null);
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
  const all = feed.data?.pages.flat() ?? [];
  // Someone who came back can be sent again later on: once is enough.
  const cards = all.filter(
    ({ member_id: id }, i) => !gone.includes(id) && all.findIndex((c) => c.member_id === id) === i,
  );

  const low = cards.length < REFILL && hasNextPage && !isFetching && !isError;
  useEffect(() => {
    if (low) void fetchNextPage();
  }, [low, fetchNextPage]);

  // Everyone before them is gone, so they are on top again.
  const putBack = (id: string) => {
    setGone((now) => now.filter((other) => other !== id));
    setReturns((now) => ({ ...now, [id]: (now[id] ?? 0) + 1 }));
  };

  // Saves a choice while its card leaves. If the server doesn't take it, the card comes back (PRD C2).
  const choose = (id: string, decision: Decision, landed: Promise<void>) => {
    const left = landed.then(() => setGone((now) => [...now, id]));
    setProblem(null);
    if (decision === 'gone') return;
    const saved = Promise.all([recordSwipe(id, decision, newSwipeId()), left]).then(([outcome]) => {
      saving.current.delete(saved);
      if (outcome.kind === 'done' && outcome.matchId) router.push(matchRoute(outcome.matchId, id));
      if (outcome.kind === 'done' || outcome.kind === 'gone') return true;
      putBack(id);
      if (outcome.kind === 'failed') setProblem(failure(outcome.error));
      else setLimit(decision === 'superlike' ? 'superlike' : 'like');
      return false;
    });
    saving.current.add(saved);
  };

  // One tap is one rewind, however fast it is repeated.
  const rewind = async () => {
    if (rewinding.current) return;
    rewinding.current = true;
    setProblem(null);
    // The pass to undo may still be on its way. If it fails, its card is back already.
    const saved = await Promise.all(saving.current);
    if (saved.every(Boolean)) {
      // After a failure the server may have done it all the same: ask again with the same ID.
      const requestId = rewindId.current ?? newSwipeId();
      const outcome = await rewindLastPass(requestId);
      rewindId.current = outcome.kind === 'failed' ? requestId : null;
      if (outcome.kind === 'failed') setProblem(failure(outcome.error));
      if (outcome.kind === 'limit') setLimit('rewind');
      if (outcome.kind === 'nothing') AccessibilityInfo.announceForAccessibility(en.errors.D04!);
      if (outcome.kind === 'done' && outcome.card) {
        const { card } = outcome;
        // Passed before the app was last opened: not among the cards it has.
        queryClient.setQueryData<InfiniteData<FeedCard[]>>(feedKey(userId), (now) =>
          now && !now.pages.flat().some((c) => c.member_id === card.member_id)
            ? { ...now, pages: now.pages.map((page, i) => (i === 0 ? [card, ...page] : page)) }
            : now,
        );
        putBack(card.member_id);
        AccessibilityInfo.announceForAccessibility(en.discover.isBack(card.display_name));
        await new Promise((done) => setTimeout(done, DOUBLE_TAP_MS));
      }
    }
    rewinding.current = false;
  };

  return {
    cards,
    keyOf: (id: string) => `${id}-${returns[id] ?? 0}`,
    loading: isFetching,
    failed: isError,
    retry: () => void (feed.isFetchNextPageError ? fetchNextPage() : feed.refetch()),
    refresh: () => void feed.refetch(),
    choose,
    rewind: () => void rewind(),
    limit,
    closeLimit: () => setLimit(null),
    problem,
    closeProblem: () => setProblem(null),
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
// The stack saves it. With no card under the profile it is saved from here, and the profile is given
// the outcome to show.
export type Decision = SwipeAction | 'gone';
const cards = new Map<string, (decision: Decision) => void>();
export function decide(id: string, decision: Decision): Promise<SwipeOutcome> | null {
  const act = cards.get(id);
  if (act) act(decision);
  else if (decision !== 'gone') return recordSwipe(id, decision, newSwipeId());
  return null;
}
export function onDecision(id: string, act: (decision: Decision) => void) {
  cards.set(id, act);
  return () => {
    cards.delete(id);
  };
}
