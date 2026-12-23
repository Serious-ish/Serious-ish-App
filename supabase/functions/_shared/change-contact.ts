// Changing the phone or email on an account (FT-066; PRD C07 and H2; Security & Access 2.4, 2.5).
// Used by the change-contact Edge Function; runtime-neutral, so the tests run it under Node.
//
// The app calls it four times, always with the member's own session:
//
//   {"action": "send",  "step": "current", "channel": "phone" | "email"}
//   {"action": "check", "step": "current", "channel": ..., "code": "123456"}   -> {"proven_until"}
//   {"action": "send",  "step": "new", "channel": ..., "value": "+1..." | "a@b.ca"}
//   {"action": "check", "step": "new", "channel": ..., "value": ..., "code": "123456"}
//
// The rules live in the database (20270103000100_change_contact.sql): which contact a code goes to,
// the limits, the proof and the change itself. This makes the codes, sends them, and tells the old
// phone or email once it has been replaced. The database gets a keyed hash of a code, never the code.
//
// Refusals carry a fixed code, the same ones as signing in where the meaning is the same. Logs hold
// an outcome and an 8-character account reference only: never a phone, an email or a code.

import type { Email } from './ops-alerts.ts';
import { hashCode, newCode as randomCode, type PhoneCodeKeys } from './phone-code.ts';
import { smsBody, type SendResult, type Texter } from './send-sms.ts';
import { clientAddress } from './verify-phone-code.ts';

export type Step = 'current' | 'new';
export type Channel = 'phone' | 'email';
type Target = { userId: string; sessionId: string; step: Step; channel: Channel };

export type Claim =
  | { outcome: 'ok'; destination: string; codeId: string }
  | { outcome: 'too_soon'; retryAfter: number }
  | {
      outcome:
        | 'hourly_limit'
        | 'proof_required'
        | 'taken'
        | 'unsupported_country'
        | 'invalid'
        | 'not_allowed';
    };

export type Check = {
  outcome: 'ok' | 'wrong' | 'locked' | 'expired' | 'too_many' | 'taken' | 'not_allowed';
  oldContact: string | null;
  provenUntil: string | null;
};

export type ContactStore = {
  claim: (args: Target & { value: string | null; codeHash: string }) => Promise<Claim>;
  drop: (codeId: string) => Promise<void>;
  check: (
    args: Target & {
      value: string | null;
      codeHash: string;
      network: string | null;
      device: string | null;
    },
  ) => Promise<Check>;
};

export type LogEntry = { outcome: string; ref?: string; code?: string };

const MAX_BODY_BYTES = 4 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE = /^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/;
const CODE = /^[0-9]{6}$/;
const TEST_CODE = '123456';

type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

export function databaseContactStore(client: RpcClient): ContactStore {
  const target = (t: Target) => ({
    p_user_id: t.userId,
    p_session_id: t.sessionId,
    p_step: t.step,
    p_channel: t.channel,
  });
  const first = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await client.rpc(name, args);
    const row = Array.isArray(data) ? data[0] : null;
    if (error || typeof row?.outcome !== 'string') throw new Error(`${name} failed`);
    return row;
  };
  return {
    claim: async (args) => {
      const row = await first('claim_contact_code', {
        ...target(args),
        p_value: args.value,
        p_code_hash: args.codeHash,
      });
      return {
        outcome: row.outcome,
        destination: row.destination,
        codeId: row.code_id,
        retryAfter: row.retry_after,
      } as Claim;
    },
    drop: async (codeId) => {
      const { error } = await client.rpc('drop_contact_code', { p_code_id: codeId });
      if (error) throw new Error('drop_contact_code failed');
    },
    check: async (args) => {
      const row = await first('check_contact_code', {
        ...target(args),
        p_value: args.value,
        p_code_hash: args.codeHash,
        p_network: args.network,
        p_device: args.device,
      });
      return {
        outcome: row.outcome,
        oldContact: row.old_contact ?? null,
        provenUntil: row.proven_until ?? null,
      };
    },
  };
}

// The session a token belongs to. Only read from a token Supabase Auth has just accepted.
export function sessionOf(token: string): string | null {
  try {
    const part = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const id = JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4))).session_id;
    return typeof id === 'string' && UUID.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function createChangeContactHandler(deps: {
  keys: PhoneCodeKeys;
  store: ContactStore;
  // The account behind a session token and its phone (digits), or null if the session has ended.
  userFor: (token: string) => Promise<{ id: string; phone: string | null } | null>;
  text: Texter;
  email: (to: string, email: Email) => Promise<SendResult>;
  // Supabase's own test numbers (digits), which never get a text: their code is always 123456, as
  // it is for signing in. Local and staging only; empty in production.
  testNumbers?: ReadonlySet<string>;
  newCode?: () => string;
  log?: (entry: LogEntry) => void;
}) {
  const log =
    deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify({ change_contact: entry })));
  const makeCode = deps.newCode ?? randomCode;
  const isTest = (to: string) => deps.testNumbers?.has(to) ?? false;
  const deliver = (channel: Channel, to: string, words: { sms: string; email: Email }) =>
    channel === 'email'
      ? deps.email(to, words.email)
      : isTest(to)
        ? Promise.resolve<SendResult>({ ok: true })
        : deps.text(`+${to}`, words.sms);

  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return reply(413, { code: 'INVALID_REQUEST' });

    const body = parse(raw);
    if (!body) {
      log({ outcome: 'bad_request' });
      return reply(400, { code: 'INVALID_REQUEST' });
    }
    const { action, step, channel, value, code } = body;

    try {
      const token = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
      const user = token ? await deps.userFor(token) : null;
      const sessionId = token && user ? sessionOf(token) : null;
      if (!user || !sessionId) {
        log({ outcome: 'not_signed_in' });
        return reply(401, { code: 'NOT_ALLOWED' });
      }
      const userId = user.id;
      const ref = userId.slice(0, 8);
      const target = { userId, sessionId, step, channel };
      const hash = (c: string) => hashCode(deps.keys, 'contact', `${userId}:${step}:${channel}`, c);

      if (action === 'send') {
        const phone = channel === 'phone' ? (step === 'new' ? value : user.phone) : null;
        const sentCode = phone && isTest(phone) ? TEST_CODE : makeCode();
        const claim = await deps.store.claim({ ...target, value, codeHash: await hash(sentCode) });
        if (claim.outcome !== 'ok') {
          log({ outcome: claim.outcome, ref });
          return refuseSend(claim, channel);
        }
        const sent = await deliver(channel, claim.destination, {
          sms: smsBody(sentCode),
          email: codeEmail(sentCode, step, claim.codeId),
        });
        if (!sent.ok) {
          await deps.store.drop(claim.codeId);
          log({ outcome: 'send_failed', ref, code: sent.code });
          return reply(503, { code: 'SMS_UNAVAILABLE' });
        }
        log({ outcome: 'sent', ref });
        return reply(200, { ok: true });
      }

      const device = req.headers.get('x-device-id');
      const result = await deps.store.check({
        ...target,
        value,
        codeHash: await hash(code!),
        network: clientAddress(req.headers),
        device: device && UUID.test(device) ? device.toLowerCase() : null,
      });
      log({ outcome: `${step}_${result.outcome}`, ref });
      if (result.outcome !== 'ok') return refuseCheck(result.outcome, channel);

      if (step === 'new' && result.oldContact) {
        // The change is already made. The notice is tried twice, and a failure is logged.
        const notice = changedNotice(channel, crypto.randomUUID());
        let told = await deliver(channel, result.oldContact, notice);
        if (!told.ok) told = await deliver(channel, result.oldContact, notice);
        log(
          told.ok
            ? { outcome: 'notice_sent', ref }
            : { outcome: 'notice_failed', ref, code: told.code },
        );
      }
      return reply(200, { ok: true, proven_until: result.provenUntil });
    } catch {
      log({ outcome: 'error' });
      return reply(503, { code: 'SERVER_ERROR' });
    }
  };
}

type Body = {
  action: 'send' | 'check';
  step: Step;
  channel: Channel;
  value: string | null;
  code: string | null;
};

// The request in the database's terms (a phone as digits), or null if it isn't one of the four.
function parse(raw: string): Body | null {
  let b: Record<string, unknown>;
  try {
    b = Object(JSON.parse(raw));
  } catch {
    return null;
  }
  const { action, step, channel, value, code } = b;
  if (action !== 'send' && action !== 'check') return null;
  if (step !== 'current' && step !== 'new') return null;
  if (channel !== 'phone' && channel !== 'email') return null;
  if (action === 'check' && (typeof code !== 'string' || !CODE.test(code))) return null;
  let contact: string | null = null;
  if (step === 'new') {
    if (typeof value !== 'string' || value.length > 254) return null;
    if (channel === 'phone' && !PHONE.test(value)) return null;
    contact = channel === 'phone' ? value.slice(1) : value;
  }
  return {
    action,
    step,
    channel,
    value: contact,
    code: action === 'check' ? (code as string) : null,
  };
}

function refuseSend(claim: Exclude<Claim, { outcome: 'ok' }>, channel: Channel): Response {
  switch (claim.outcome) {
    case 'too_soon':
      return reply(
        429,
        { code: 'PHONE_CODE_TOO_SOON' },
        { 'Retry-After': String(claim.retryAfter) },
      );
    case 'hourly_limit':
      return reply(429, { code: 'PHONE_CODE_LIMIT' });
    case 'proof_required':
      return reply(403, { code: 'CONTACT_PROOF_REQUIRED' });
    case 'taken':
      return taken(channel);
    case 'unsupported_country':
      return reply(422, { code: 'UNSUPPORTED_COUNTRY' });
    case 'not_allowed':
      return reply(403, { code: 'NOT_ALLOWED' });
    case 'invalid':
      return reply(422, { code: 'CONTACT_INVALID' });
  }
}

function refuseCheck(outcome: Exclude<Check['outcome'], 'ok'>, channel: Channel): Response {
  switch (outcome) {
    case 'wrong':
      return channel === 'phone'
        ? reply(400, { code: 'PHONE_CODE_WRONG' })
        : reply(400, { code: 'EMAIL_CODE_WRONG' });
    case 'expired':
      return reply(400, { code: 'PHONE_CODE_EXPIRED' });
    case 'locked':
      return reply(429, { code: 'PHONE_CODE_LOCKED' });
    case 'too_many':
      return reply(429, { code: 'PHONE_CODE_TRIES' });
    case 'taken':
      return taken(channel);
    case 'not_allowed':
      return reply(403, { code: 'NOT_ALLOWED' });
  }
}

const taken = (channel: Channel) =>
  channel === 'phone' ? reply(409, { code: 'PHONE_TAKEN' }) : reply(409, { code: 'EMAIL_TAKEN' });

function reply(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

// The words -------------------------------------------------------------------------------------

const IGNORE =
  'Didn’t ask for this? Nothing changes unless the code is entered, so don’t share it with anyone.';

function codeEmail(code: string, step: Step, id: string): Email {
  const title = step === 'current' ? 'Confirm it’s you' : 'Confirm your new email';
  const lead =
    step === 'current'
      ? 'Enter this code in the Serious-ish app to change your contact information.'
      : 'Enter this code in the Serious-ish app to use this email on your account.';
  return {
    subject: 'Your Serious-ish email code',
    text: [title, '', lead, '', code, '', 'It expires in 5 minutes.', '', IGNORE].join('\n'),
    html: page(title, lead, IGNORE, code),
    idempotencyKey: `contact-code-${id}`,
  };
}

// What the old phone or email is told. It never says what the new one is.
export function changedNotice(channel: Channel, id: string): { sms: string; email: Email } {
  const what = channel === 'phone' ? 'phone number' : 'email address';
  const lead = `The ${what} on your Serious-ish account was changed. This one is no longer on it.`;
  const foot = 'If this wasn’t you, contact Serious-ish support right away.';
  return {
    // Plain apostrophe: a curly one makes the text cost twice as much to send.
    sms: `The ${what} on your Serious-ish account was changed. If this wasn't you, contact Serious-ish support right away.`,
    email: {
      subject: `Your Serious-ish ${what} was changed`,
      text: [lead, '', foot].join('\n'),
      html: page(`Your ${what} was changed`, lead, foot),
      idempotencyKey: `contact-changed-${id}`,
    },
  };
}

// The same look as supabase/templates/email_change.html, the email code in sign-up: no links,
// images or web fonts, in the light and dark palette of packages/design-tokens/palette.ts. Every
// word is ours; nothing a person typed goes in.
function page(title: string, lead: string, foot: string, code?: string): string {
  const sans =
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const table = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
  const codeBlock = code
    ? `<table ${table}><tr><td class="code" align="center" style="background:#f5d8d5;border-radius:14px;padding:20px 12px;font-family:'SF Mono',Menlo,Consolas,'Courier New',monospace;font-size:34px;line-height:40px;font-weight:600;letter-spacing:10px;color:#361616">${code}</td></tr></table>
<p class="ink" style="margin:20px 0 0;${sans};font-size:15px;line-height:22px;color:#361616">It expires in 5 minutes.</p>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light dark" /><meta name="supported-color-schemes" content="light dark" />
<title>${title}</title>
<style>@media (prefers-color-scheme: dark) {
.page { background: #141010 !important; } .card { background: #211c1c !important; border-color: #3d3333 !important; }
.brand { color: #e58a89 !important; } .ink { color: #f3f1f1 !important; } .muted { color: #a59797 !important; }
.code { background: #302221 !important; color: #f3f1f1 !important; } .rule { border-color: #3d3333 !important; } }</style></head>
<body class="page" style="margin:0;padding:0;background:#fbf4f4">
<table class="page" ${table} style="background:#fbf4f4"><tr><td align="center" style="padding:40px 16px">
<table ${table} style="max-width:480px">
<tr><td class="brand" style="padding:0 4px 20px;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:30px;color:#a62625">Serious-ish</td></tr>
<tr><td class="card" style="background:#ffffff;border:1px solid #e9d2d2;border-radius:20px;padding:32px 28px">
<h1 class="ink" style="margin:0 0 8px;${sans};font-size:22px;line-height:28px;font-weight:600;color:#361616">${title}</h1>
<p class="muted" style="margin:0 0 24px;${sans};font-size:16px;line-height:24px;color:#886363">${lead}</p>
${codeBlock}
<p class="muted rule" style="margin:24px 0 0;padding-top:20px;border-top:1px solid #e9d2d2;${sans};font-size:14px;line-height:20px;color:#886363">${foot}</p>
</td></tr></table></td></tr></table></body></html>`;
}
