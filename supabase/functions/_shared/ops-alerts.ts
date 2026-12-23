// Emailing operational alerts to the owner (FT-011; Security & Access 5.5). Used by the
// ops-alerts Edge Function; runtime-neutral, so the tests run it under Node.
//
// The database queues alerts (private.ops_alerts) and wakes the function every minute while
// one is due. The function proves the caller with OPS_ALERTS_SECRET, takes the due alerts and
// emails each through Resend. An alert holds IDs and times only, so an email never carries a
// reason, a name or case contents: it says what happened and links to the audit log.

import { timingSafeEqual } from './webhook.ts';

export type OpsAlert = {
  id: string;
  kind:
    'break_glass' | 'sms_spike' | 'retention_failed' | 'event_link_blocked' | 'store_check_stuck';
  payload: Record<string, unknown>;
  attempts: number;
};

export type Email = { subject: string; text: string; html?: string; idempotencyKey: string };

// The result of one send: ok, or a short failure code (never the provider's own text).
export type SendResult = { ok: true } | { ok: false; code: string };

export type AlertStore = {
  claim: () => Promise<OpsAlert[]>;
  complete: (id: string, errorCode: string | null) => Promise<void>;
};

export type LogEntry = {
  outcome: 'sent' | 'failed' | 'gave_up' | 'bad_secret' | 'error';
  ref?: string;
  code?: string;
};

const MIN_SECRET_LENGTH = 32;
// The database stops handing out an alert after this many tries (public.claim_ops_alerts).
export const MAX_ATTEMPTS = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INCIDENT = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

// Composes the email for one alert, or null if the payload is not what the database writes.
export function renderAlert(alert: OpsAlert, moderationUrl: string): Email | null {
  if (alert.kind === 'sms_spike') return renderSmsSpike(alert);
  if (alert.kind === 'retention_failed') return renderRetentionFailed(alert);
  if (alert.kind === 'event_link_blocked') return renderLinkBlocked(alert, moderationUrl);
  if (alert.kind === 'store_check_stuck') return renderStoreCheckStuck(alert);
  if (alert.kind !== 'break_glass') return null;
  const { report_id, staff_id, incident_id, expires_at } = alert.payload;
  if (
    typeof report_id !== 'string' ||
    !UUID.test(report_id) ||
    typeof staff_id !== 'string' ||
    !UUID.test(staff_id) ||
    typeof incident_id !== 'string' ||
    !INCIDENT.test(incident_id) ||
    typeof expires_at !== 'string' ||
    Number.isNaN(Date.parse(expires_at))
  ) {
    return null;
  }
  const until = new Date(expires_at).toLocaleString('en-CA', {
    timeZone: 'America/Toronto',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const audit = `${moderationUrl.replace(/\/+$/, '')}/audit`;
  return {
    subject: `Break-glass access started on case ${report_id.slice(0, 8)}`,
    text: [
      `An admin started emergency read-only access to one case.`,
      ``,
      `Case: ${report_id}`,
      `Incident: ${incident_id}`,
      `Staff account: ${staff_id}`,
      `Access ends: ${until} (Toronto)`,
      ``,
      `The written reason and every view are in the audit log: ${audit}`,
      `If you did not expect this, end the access and review it with the second developer.`,
      ``,
      `This email never includes case contents.`,
    ].join('\n'),
    idempotencyKey: `ops-alert-${alert.id}`,
  };
}

const LINK_PROBLEMS: Record<string, string> = {
  redirect: 'It sends visitors to a different page. Enter the page it ends on instead.',
  broken: 'The page is gone or refuses visitors.',
  unreachable: "The site didn't answer after several tries.",
  site_removed: 'Its site was taken off the approved list.',
};

// An event's booking link was blocked (FT-061; Security & Access E02). The event's ID and the
// reason only: the email never carries the link itself.
function renderLinkBlocked(alert: OpsAlert, moderationUrl: string): Email | null {
  const { event_id, problem, at } = alert.payload;
  if (
    typeof event_id !== 'string' ||
    !UUID.test(event_id) ||
    typeof problem !== 'string' ||
    !(problem in LINK_PROBLEMS) ||
    typeof at !== 'string' ||
    Number.isNaN(Date.parse(at))
  ) {
    return null;
  }
  const when = new Date(at).toLocaleString('en-CA', {
    timeZone: 'America/Toronto',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return {
    subject: `Event booking link blocked: ${event_id.slice(0, 8)}`,
    text: [
      `An event's booking link was blocked, so members can't see the event until it's fixed.`,
      ``,
      `Event: ${event_id}`,
      `Why: ${LINK_PROBLEMS[problem]}`,
      `At: ${when} (Toronto)`,
      ``,
      `Fix the link with set_event_link, or check it again with recheck_event_link.`,
      `Details are in the audit log: ${moderationUrl.replace(/\/+$/, '')}/audit`,
    ].join('\n'),
    idempotencyKey: `ops-alert-${alert.id}`,
  };
}

// Texted sign-in codes reached the hourly threshold (FT-016; Security & Access 2.4 "warn
// operations of SMS-cost spikes"). Counts only: never a number.
const RETENTION_STEPS: Record<string, string> = {
  account: 'Erasing a deleted account',
  file: 'Deleting stored files',
  rejected_photos: 'Removing old rejected photos',
  unmatched_chats: 'Removing old chats after an unmatch',
  export_links: 'Expiring data export links',
};

// A retention step failed (FT-067). IDs, the step and a short code only: never a member's details.
function renderRetentionFailed(alert: OpsAlert): Email | null {
  const { failure_id, step, code, at } = alert.payload;
  if (
    typeof failure_id !== 'string' ||
    !UUID.test(failure_id) ||
    typeof step !== 'string' ||
    !(step in RETENTION_STEPS) ||
    typeof code !== 'string' ||
    !/^[a-z0-9_]{1,40}$/.test(code) ||
    typeof at !== 'string' ||
    Number.isNaN(Date.parse(at))
  ) {
    return null;
  }
  const when = new Date(at).toLocaleString('en-CA', {
    timeZone: 'America/Toronto',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return {
    subject: `Retention purge failed: ${RETENTION_STEPS[step]!.toLowerCase()}`,
    text: [
      `A step of the daily retention purge failed and will be tried again.`,
      ``,
      `Step: ${RETENTION_STEPS[step]}`,
      `Code: ${code}`,
      `Task: ${failure_id}`,
      `At: ${when} (Toronto)`,
      ``,
      `Nothing is reported as erased until it is. An account stays hidden while it waits.`,
      `An admin can list open tasks with retention_failures() and retry one with`,
      `retry_retention_failure('${failure_id}'). You'll get one email per task.`,
    ].join('\n'),
    idempotencyKey: `ops-alert-${alert.id}`,
  };
}

// Plans could not be checked with RevenueCat, many times over (FT-058). One email a day in all, so a
// wrong key or an outage doesn't send one per member. Access still follows the last state saved and
// ends on its date; only a renewal or a refund may be missing.
function renderStoreCheckStuck(alert: OpsAlert): Email | null {
  const { members, attempts, error, at } = alert.payload;
  if (
    typeof members !== 'number' ||
    !Number.isInteger(members) ||
    members < 1 ||
    typeof attempts !== 'number' ||
    !Number.isInteger(attempts) ||
    attempts < 1 ||
    typeof error !== 'string' ||
    !/^[a-z0-9_]{1,40}$/.test(error) ||
    typeof at !== 'string' ||
    Number.isNaN(Date.parse(at))
  ) {
    return null;
  }
  const when = new Date(at).toLocaleString('en-CA', {
    timeZone: 'America/Toronto',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const who = members === 1 ? '1 member' : `${members} members`;
  return {
    subject: `Plan checks failing for ${who}`,
    text: [
      `RevenueCat could not be asked about the plans of ${who}, after up to ${attempts} tries each.`,
      `It keeps trying, at most every 6 hours.`,
      ``,
      `Last error: ${error}`,
      `At: ${when} (Toronto)`,
      ``,
      `Their access follows the last plan saved and ends on its date, so nobody keeps a plan they`,
      `didn't pay for. A renewal or a refund may be missing until the checks go through. Check that`,
      `RevenueCat is up and REVENUECAT_SECRET_API_KEY is set for reconcile-plans. The waiting checks`,
      `are in private.webhook_reconcile_requests. You'll get at most one of these emails a day.`,
    ].join('\n'),
    idempotencyKey: `ops-alert-${alert.id}`,
  };
}

function renderSmsSpike(alert: OpsAlert): Email | null {
  const { sent_last_hour, threshold, at } = alert.payload;
  if (
    !Number.isInteger(sent_last_hour) ||
    !Number.isInteger(threshold) ||
    typeof at !== 'string' ||
    Number.isNaN(Date.parse(at))
  ) {
    return null;
  }
  const when = new Date(at).toLocaleString('en-CA', {
    timeZone: 'America/Toronto',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return {
    subject: `Sign-in texts reached ${sent_last_hour as number} in an hour`,
    text: [
      `Sign-in codes texted in the last hour reached the alert threshold.`,
      ``,
      `Texts in the hour: ${sent_last_hour as number}`,
      `Threshold: ${threshold as number} (phone_code_checks in app_config)`,
      `At: ${when} (Toronto)`,
      ``,
      `This may be SMS pumping. Check Twilio's usage and SMS pumping protection, and Supabase's`,
      `"SMS sent per hour" limit. Each number is still limited to 5 codes an hour.`,
      `You'll get at most one of these an hour.`,
    ].join('\n'),
    idempotencyKey: `ops-alert-${alert.id}`,
  };
}

// Sends through Resend's email API. The idempotency key stops a retried send arriving twice.
export function resendSender(
  settings: { apiKey: string; from: string; to: string[] },
  fetchImpl: typeof fetch = fetch,
) {
  return async (email: Email): Promise<SendResult> => {
    try {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${settings.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': email.idempotencyKey,
        },
        body: JSON.stringify({
          from: settings.from,
          to: settings.to,
          subject: email.subject,
          text: email.text,
          html: email.html,
        }),
      });
      if (res.ok) return { ok: true };
      return { ok: false, code: `http_${res.status}` };
    } catch {
      return { ok: false, code: 'network' };
    }
  };
}

export function requireSecret(name: string, value: string | undefined): string {
  if (!value || value.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `${name} must be set to a random value of at least ${MIN_SECRET_LENGTH} characters`,
    );
  }
  return value;
}

export function parseRecipients(value: string | undefined): string[] {
  const list = (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length === 0 || list.some((s) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))) {
    throw new Error('OPS_ALERT_EMAILS must list at least one email address, separated by commas');
  }
  return list;
}

// Delivers every due alert once. Returns counts for the response.
export async function deliverAlerts(
  store: AlertStore,
  send: (email: Email) => Promise<SendResult>,
  moderationUrl: string,
  log: (entry: LogEntry) => void,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const alert of await store.claim()) {
    const ref = alert.id.slice(0, 8);
    const email = renderAlert(alert, moderationUrl);
    const result: SendResult = email ? await send(email) : { ok: false, code: 'bad_payload' };
    await store.complete(alert.id, result.ok ? null : result.code);
    if (result.ok) {
      sent++;
      log({ outcome: 'sent', ref });
    } else {
      failed++;
      // The last try logs its own outcome, so alerting on the logs (FT-012, RL-002) can tell the
      // owner an alert will never arrive (Security & Access R06).
      const outcome = alert.attempts >= MAX_ATTEMPTS ? 'gave_up' : 'failed';
      log({ outcome, ref, code: result.code });
    }
  }
  return { sent, failed };
}

export type RpcClient = {
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
};

// The queue in the database, reached with the server key.
export function databaseStore(client: RpcClient): AlertStore {
  return {
    claim: async () => {
      const { data, error } = await client.rpc('claim_ops_alerts', { p_limit: 10 });
      if (error || !Array.isArray(data)) throw new Error('claim_ops_alerts failed');
      return data as OpsAlert[];
    },
    complete: async (id, errorCode) => {
      const { error } = await client.rpc('complete_ops_alert', { p_id: id, p_error: errorCode });
      if (error) throw new Error('complete_ops_alert failed');
    },
  };
}

export function createOpsAlertsHandler(
  secret: string,
  deps: {
    store: AlertStore;
    send: (email: Email) => Promise<SendResult>;
    moderationUrl: string;
    log?: (entry: LogEntry) => void;
  },
) {
  const log = deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify({ ops_alerts: entry })));
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return reply(405, { code: 'METHOD_NOT_ALLOWED' });
    if (!timingSafeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
      log({ outcome: 'bad_secret' });
      return reply(401, { code: 'NOT_ALLOWED' });
    }
    try {
      const counts = await deliverAlerts(deps.store, deps.send, deps.moderationUrl, log);
      return reply(200, { ok: true, ...counts });
    } catch {
      log({ outcome: 'error' });
      return reply(500, { code: 'SERVER_ERROR' });
    }
  };
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
