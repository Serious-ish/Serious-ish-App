import { z } from 'zod';

import { rpc } from './api';

// The member's likes, rewinds and SuperLikes for this period (FT-055; PRD F4, B05). The server
// counts and enforces them in the same step as each action; this only reads the safe state for
// the Discover buttons and the limit-reached screen. For Free likes "left" is always null: the
// daily number is never shown (TRD 4.8), only whether a like is available. Periods follow the
// server's clock and Toronto's calendar, so the phone's clock and time zone don't matter.

export const allowance = z.object({
  available: z.boolean(),
  unlimited: z.boolean(),
  left: z.number().int().nonnegative().nullable(),
  resets_at: z.string(),
});
const usage = z.object({
  tier: z.enum(['free', 'spark', 'elite']),
  like: allowance,
  rewind: allowance,
  superlike: allowance,
});
export type Usage = z.infer<typeof usage>;
export type Allowance = z.infer<typeof allowance>;

export const usageKeys = { mine: ['my-usage'] } as const;

export const readUsage = () => rpc('my_usage', {}, { schema: usage, kind: 'read' });
