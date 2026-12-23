import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

import { en } from '@/i18n/en';
import { read } from '@/lib/api';
import { timeLeftMs } from '@/lib/serverClock';
import { useSession } from '@/lib/session';

const HOUR_MS = 3_600_000;
const WEEK_H = 168;

const matchRow = z.object({
  member_low_id: z.string(),
  member_high_id: z.string(),
  expires_at: z.string(),
  status_now: z.string(),
});

// A match of the member's own, and who it is with. The server shows a match only to the two people in
// it, so a link can't make one up. Null when there is none, or it is no longer waiting for a message.
export function useMatch(matchId: string) {
  const { userId } = useSession();
  return useQuery({
    queryKey: ['match', userId, matchId],
    queryFn: async () => {
      if (!z.guid().safeParse(matchId).success) return null;
      const [row] = await read(
        'matches',
        `select=member_low_id,member_high_id,expires_at,status_now&id=eq.${matchId}`,
        z.array(matchRow).max(1),
      );
      if (row?.status_now !== 'active') return null;
      const other = row.member_low_id === userId ? row.member_high_id : row.member_low_id;
      return { other, expiresAt: row.expires_at };
    },
    enabled: userId !== null,
  });
}

// How long there is to write, in the deck's words, or null once it is over. The server set the deadline
// when it made the match, from the longer of the two plans (DEC-02); the phone's clock and plan have no
// say in it.
export function timeLeft(expiresAt: string) {
  const ms = timeLeftMs(expiresAt);
  if (ms <= 0) return null;
  const hours = Math.max(1, Math.round(ms / HOUR_MS));
  if (hours >= WEEK_H) return en.match.week;
  return hours > 48 ? en.match.days(Math.floor(hours / 24)) : en.match.hours(hours);
}

// One of the deck's three lines, always the same one for a match.
export const quoteFor = (matchId: string) =>
  en.match.quotes[Number.parseInt(matchId.slice(-6), 16) % en.match.quotes.length];
