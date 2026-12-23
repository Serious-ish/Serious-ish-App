import { z } from 'zod';

import { track } from './analytics';
import { ApiError, newRequestId, rpc } from './api';
import { queryClient } from './queryClient';
import { allowance, usageKeys, type Usage } from './usage';

// Pass, Like and SuperLike (FT-030; PRD C2, C8; TRD 5 record_swipe). The server does the work in
// one step: it acts once per request ID, keeps the first decision about a person, charges the plan
// limit for a like or SuperLike, and makes the match when the like is mutual
// (supabase/migrations/20261230000100_record_swipe.sql). This file is what the card stack calls;
// the stack keeps the card until the outcome says it can go.

export type SwipeAction = 'pass' | 'like' | 'superlike';

const reply = z.object({
  swipe_id: z.string().uuid(),
  action: z.enum(['pass', 'like', 'superlike']),
  match_id: z.string().uuid().nullable(),
  allowance: allowance.nullable(),
});

export type SwipeOutcome =
  // Stored. matchId is set when this like made a match (the match moment, FT-035).
  | { kind: 'done'; matchId: string | null }
  // Nothing stored: the plan's likes or SuperLikes are used up. The card goes back on the stack
  // and the limit dialog shows (D03 or D05).
  | { kind: 'limit'; error: ApiError }
  // The person can no longer be shown (blocked, on hold, left): drop the card, say nothing.
  | { kind: 'gone' }
  // Anything else, after the call's own retries: the card goes back with a banner. Calling again
  // with the same requestId is safe; it acts at most once.
  | { kind: 'failed'; error: ApiError };

// Make the request ID once, when the person swipes or taps, and pass the same one to every retry
// of that swipe.
export const newSwipeId = newRequestId;

export async function recordSwipe(
  targetId: string,
  action: SwipeAction,
  requestId: string,
): Promise<SwipeOutcome> {
  try {
    const result = await rpc(
      'record_swipe',
      { target_id: targetId, action },
      { schema: reply, kind: 'write', requestId },
    );
    // The reply carries what is left of the allowance just used, so the buttons update at once.
    if (result.allowance && result.action !== 'pass') {
      const left = result.allowance;
      const kind = result.action;
      queryClient.setQueryData<Usage>(usageKeys.mine, (now) => now && { ...now, [kind]: left });
    }
    if (result.action !== 'pass') track('like_sent', { kind: result.action });
    if (result.match_id) track('match_created');
    return { kind: 'done', matchId: result.match_id };
  } catch (thrown) {
    const error = thrown as ApiError;
    if (error.code === 'LIKE_LIMIT' || error.code === 'SUPERLIKE_LIMIT') {
      void queryClient.invalidateQueries({ queryKey: usageKeys.mine });
      return { kind: 'limit', error };
    }
    if (error.code === 'NOT_AVAILABLE') return { kind: 'gone' };
    return { kind: 'failed', error };
  }
}
