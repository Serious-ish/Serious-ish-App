import type { Json } from '@serious-ish/shared';

// What a reviewer may see of a saved report. Only the fields named here ever leave the server, so
// something extra in a snapshot is never shown by accident. The reporting functions (FT-049) save
// these shapes with private.capture_evidence:
//
//   profile_snapshot  { name, age, bio, prompts: [{ question, answer }] }
//   message_context   { messages: [{ from: 'reported' | 'other', body, sent_at, reported }] }
//   event_snapshot    { title, host, venue, starts_at, description }
export type Message = {
  fromReported: boolean;
  body: string;
  sentAt: string | null;
  reported: boolean;
};
export type Evidence = { id: string } & (
  | { kind: 'profile'; lines: [string, string][] }
  | { kind: 'event'; lines: [string, string][] }
  | { kind: 'messages'; messages: Message[] }
  | { kind: 'unreadable' }
);

export type Case = {
  id: string;
  reason: string;
  urgency: string;
  status: string;
  dueAt: string;
  createdAt: string;
  evidence: Evidence[];
  // An admin's emergency access: how many pieces there are, and nothing in them.
  hiddenCount: number | null;
};

type Fields = Record<string, Json | undefined>;
const fields = (v: Json | undefined): Fields =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {};
const list = (v: Json | undefined) => (Array.isArray(v) ? v : []);

// People type their number or email into bios and messages; a reviewer does not need it.
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
const HIDDEN_PHONE = '[phone number hidden]';
const PHONE = /(?<![\d])\+?\(?\d(?:[\s().-]{0,3}\d){9,14}(?!\d)/g;
// Dates (2027-01-15, 15-01-2027, 15.01.2027) and times (19:30) are evidence. They are set aside
// before looking for phone numbers, which can be written with the same dashes, dots and spaces.
const DATE_OR_TIME =
  /(?<!\d)(?:(?:19|20)\d\d([-.])(?:0[1-9]|1[0-2])\1(?:0[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])([-.])(?:0?[1-9]|[12]\d|3[01])\2(?:19|20)\d\d|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)(?!\d)/;
export const hideContacts = (text: string) => {
  let out = '';
  let rest = text.replace(EMAIL, '[email hidden]');
  for (let m = DATE_OR_TIME.exec(rest); m; m = DATE_OR_TIME.exec(rest)) {
    out += rest.slice(0, m.index).replace(PHONE, HIDDEN_PHONE) + m[0];
    rest = rest.slice(m.index + m[0].length);
  }
  return out + rest.replace(PHONE, HIDDEN_PHONE);
};

const text = (v: Json | undefined) =>
  typeof v === 'string' || typeof v === 'number' ? hideContacts(String(v).trim()) : '';
const filled = (lines: [string, string][]) => lines.filter(([, value]) => value !== '');

// The reported message and at most ten around it.
const MOST_MESSAGES = 11;

function evidenceOf(item: Json): Evidence {
  const { id, kind, content } = fields(item);
  const c = fields(content);
  const key = typeof id === 'string' ? id : '';
  if (kind === 'profile_snapshot') {
    const lines = filled([
      ['Name', text(c.name)],
      ['Age', text(c.age)],
      ['Bio', text(c.bio)],
      ...list(c.prompts)
        .map(fields)
        .map((p): [string, string] => [text(p.question) || 'Prompt', text(p.answer)]),
    ]);
    if (lines.length > 0) return { id: key, kind: 'profile', lines };
  }
  if (kind === 'event_snapshot') {
    const lines = filled([
      ['Event', text(c.title)],
      ['Host', text(c.host)],
      ['Venue', text(c.venue)],
      ['Starts', typeof c.starts_at === 'string' ? when(c.starts_at) : ''],
      ['Description', text(c.description)],
    ]);
    if (lines.length > 0) return { id: key, kind: 'event', lines };
  }
  if (kind === 'message_context') {
    const messages = list(c.messages)
      .map(fields)
      .map((m) => ({
        fromReported: m.from === 'reported',
        body: text(m.body),
        sentAt: typeof m.sent_at === 'string' ? m.sent_at : null,
        reported: m.reported === true,
      }))
      .filter((m) => m.body !== '');
    // Too many is a fault in what was saved, never a reason to show a whole chat.
    if (messages.length > 0 && messages.length <= MOST_MESSAGES)
      return { id: key, kind: 'messages', messages };
  }
  return { id: key, kind: 'unreadable' };
}

export function caseOf(data: Json): Case {
  const c = fields(data);
  const string = (v: Json | undefined) => (typeof v === 'string' ? v : '');
  return {
    id: string(c.id),
    reason: string(c.reason),
    urgency: string(c.urgency),
    status: string(c.status),
    dueAt: string(c.sla_due_at),
    createdAt: string(c.created_at),
    evidence: list(c.evidence).map(evidenceOf),
    hiddenCount: typeof c.evidence_count === 'number' ? c.evidence_count : null,
  };
}

const stamp = new Intl.DateTimeFormat('en-CA', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'America/Toronto',
});
// Toronto time, whichever region the server runs in.
export function when(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : stamp.format(at);
}
