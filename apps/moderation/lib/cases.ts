import type { Database } from '@serious-ish/shared';

export type QueueRow = Database['public']['Functions']['case_queue']['Returns'][number];

export const REASONS: Record<QueueRow['reason'], string> = {
  underage: 'Underage',
  threat: 'Threat',
  unsafe_event: 'Unsafe event',
  harassment: 'Harassment',
  fake: 'Fake profile',
  scam: 'Scam',
  spam: 'Spam',
  other: 'Something else',
};
export const reasonOf = (reason: string) =>
  Object.hasOwn(REASONS, reason) ? REASONS[reason as QueueRow['reason']] : 'Report';

export const STATUSES: Record<string, string> = {
  new: 'New',
  in_review: 'In review',
  resolved: 'Closed',
  appealed: 'Appealed',
};

// The short number people say to each other; the full one is in the address.
export const caseNumber = (id: string) => id.slice(0, 8).toUpperCase();

export function dueIn(dueAt: string, now = Date.now()): { text: string; late: boolean } {
  const minutes = Math.round((new Date(dueAt).getTime() - now) / 60_000);
  const size = Math.abs(minutes);
  const amount =
    size < 60
      ? `${size} min`
      : size < 48 * 60
        ? `${Math.floor(size / 60)} h`
        : `${Math.floor(size / 1440)} days`;
  return minutes < 0
    ? { text: `${amount} late`, late: true }
    : { text: `Due in ${amount}`, late: false };
}

export type Filter = { urgency: 'all' | 'urgent'; status: 'all' | 'free' | 'mine' };
export const filterOf = (params: Record<string, string | string[] | undefined>): Filter => ({
  urgency: params.urgency === 'urgent' ? 'urgent' : 'all',
  status: params.status === 'free' || params.status === 'mine' ? params.status : 'all',
});
export const matches = (row: QueueRow, f: Filter) =>
  (f.urgency === 'all' || row.urgency === 'urgent') &&
  (f.status === 'all' || (f.status === 'mine') === row.assigned_to_me);
