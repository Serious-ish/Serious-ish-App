import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';

import { en } from '@/i18n/en';
import { read } from '@/lib/api';
import { timeLeftMs } from '@/lib/serverClock';

const HOUR_MS = 3_600_000;
const WEEK_H = 168;

// How long there is to write, in the deck's words. The server set the deadline when it made the match,
// from the longer of the two plans (DEC-02); the phone's clock and plan have no say in it.
export function timeLeft(expiresAt: string) {
  const hours = Math.max(1, Math.round(timeLeftMs(expiresAt) / HOUR_MS));
  if (hours >= WEEK_H) return en.match.week;
  return hours > 48 ? en.match.days(Math.floor(hours / 24)) : en.match.hours(hours);
}

export function useTimeLeft(matchId: string) {
  const { data } = useQuery({
    queryKey: ['match', matchId],
    queryFn: () =>
      read(
        'matches',
        `select=expires_at&id=eq.${matchId}`,
        z.array(z.object({ expires_at: z.string() })).length(1),
      ),
  });
  return data && timeLeft(data[0]!.expires_at);
}

// One of the deck's three lines, always the same one for a match.
export const quoteFor = (matchId: string) =>
  en.match.quotes[Number.parseInt(matchId.slice(-6), 16) % en.match.quotes.length];
