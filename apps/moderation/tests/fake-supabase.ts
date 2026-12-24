// A stand-in for Supabase, for the browser tests only: sign-in, the authenticator step and the staff
// functions, with the refusals the real ones give. The real rules are tested in supabase/tests.
import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

export const PORT = 54399;
export const PASSPHRASE = 'a long test passphrase';
export const CODE = '123456';

type Staff = { id: string; active: boolean; role: string; enrolled: boolean; factors: Factor[] };
type Factor = { id: string; factor_type: 'totp'; status: 'verified' | 'unverified' };
type Report = {
  id: string;
  reason: string;
  urgency: string;
  status: string;
  assigned: string | null;
  hours: number;
  evidence: object[];
};

const app = (status: Factor['status']): Factor => ({
  id: randomUUID(),
  factor_type: 'totp',
  status,
});
const id = (n: number) => `${n}7c41e0${n}-0000-4000-8000-00000000000${n}`;
export const REPORTED_MEMBER = id(5);
export const CASES = { mine: id(1), urgent: id(2), theirs: id(3), free: id(4) };

function start() {
  const staff: Record<string, Staff> = {
    'parveen@example.test': {
      id: id(9),
      active: true,
      role: 'moderator',
      enrolled: true,
      factors: [app('verified')],
    },
    'new@example.test': {
      id: id(8),
      active: true,
      role: 'moderator',
      enrolled: false,
      factors: [app('unverified')],
    },
    'left@example.test': {
      id: id(7),
      active: false,
      role: 'moderator',
      enrolled: true,
      factors: [app('verified')],
    },
    'support@example.test': {
      id: id(6),
      active: true,
      role: 'support',
      enrolled: true,
      factors: [app('verified')],
    },
  };
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 23, 21, minutes)).toISOString();
  const reports: Report[] = [
    {
      id: CASES.mine,
      reason: 'harassment',
      urgency: 'normal',
      status: 'in_review',
      assigned: id(9),
      hours: 20,
      evidence: [
        {
          id: 'e1',
          kind: 'message_context',
          context_count: 2,
          content: {
            phone: '+1 416 555 0101',
            messages: [
              { from: 'other', body: 'Hi! How was the hike?', sent_at: at(2) },
              {
                from: 'reported',
                body: 'Answer me or else. Text me on 416-555-0199 or bad@example.test',
                sent_at: at(5),
                reported: true,
              },
              {
                from: 'other',
                body: 'Please stop.',
                sent_at: at(9),
                email: 'reporter@example.test',
              },
            ],
          },
        },
        {
          id: 'e2',
          kind: 'profile_snapshot',
          content: {
            name: 'Jordan',
            age: 31,
            bio: 'Climbing, coffee and bad puns.',
            last_name: 'Hidden-Surname',
            prompts: [{ question: 'A perfect Sunday', answer: 'A long walk by the lake.' }],
          },
        },
        {
          id: 'e3',
          kind: 'message_context',
          content: {
            messages: Array.from({ length: 12 }, () => ({ from: 'other', body: 'whole chat' })),
          },
        },
      ],
    },
    {
      id: CASES.urgent,
      reason: 'threat',
      urgency: 'urgent',
      status: 'new',
      assigned: null,
      hours: 5,
      evidence: [],
    },
    {
      id: CASES.theirs,
      reason: 'spam',
      urgency: 'normal',
      status: 'in_review',
      assigned: id(5),
      hours: 3,
      evidence: [],
    },
    {
      id: CASES.free,
      reason: 'fake',
      urgency: 'normal',
      status: 'new',
      assigned: null,
      hours: -2.5,
      evidence: [],
    },
  ];
  // stepAge: how many minutes ago a code counts as given. auditDown: the audit log cannot be written.
  return { staff, reports, views: [] as string[], stepAge: 0, signInAge: 0, auditDown: false };
}
let state = start();

const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
function session(who: Staff, aal: 'aal1' | 'aal2') {
  const now = Math.floor(Date.now() / 1000);
  const amr = [{ method: 'password', timestamp: now - state.signInAge * 60 }];
  if (aal === 'aal2') amr.unshift({ method: 'totp', timestamp: now });
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({
    sub: who.id,
    aal,
    amr,
    role: 'authenticated',
    exp: now + 3600,
    iat: now,
    session_id: randomUUID(),
  })}`;
  const access_token = `${body}.${createHmac('sha256', 'test').update(body).digest('base64url')}`;
  return {
    access_token,
    refresh_token: randomUUID(),
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: now + 3600,
    user: user(who),
  };
}
const user = (who: Staff) => ({
  id: who.id,
  aud: 'authenticated',
  role: 'authenticated',
  factors: who.factors,
});

const QR =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><use href="#none"/><path id="squares" d="M0 0h3v3H0zM6 0h3v3H6zM0 6h3v3H0zM4 4h1v1H4zM6 6h1v1H6zM8 8h1v1H8zM4 1h1v2H4zM5 7h1v1H5z"/></svg>';

const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const send = (status: number, body?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const refuse = (status: number, message: string) =>
    send(status, { code: `PT${status}`, message, details: null, hint: null });
  const input = raw ? JSON.parse(raw) : {};
  const { pathname } = new URL(req.url!, 'http://fake');

  if (pathname === '/test/reset') {
    state = { ...start(), ...input };
    return send(200, {});
  }
  if (pathname === '/test/set') return send(200, Object.assign(state, input));
  if (pathname === '/test/views') return send(200, state.views);

  if (pathname === '/auth/v1/token') {
    const who = state.staff[input.email];
    if (!who || input.password !== PASSPHRASE)
      return send(400, { code: 'invalid_credentials', msg: 'Invalid login credentials' });
    return send(200, session(who, 'aal1'));
  }

  const token = req.headers.authorization?.split(' ')[1]?.split('.')[1];
  const claims = token ? JSON.parse(Buffer.from(token, 'base64url').toString()) : {};
  const who = Object.values(state.staff).find((s) => s.id === claims.sub);
  if (!who) return send(401, { code: 'no_authorization', msg: 'No session' });

  if (pathname === '/auth/v1/user') return send(200, user(who));
  if (pathname === '/auth/v1/logout') return send(204);
  if (pathname === '/auth/v1/factors') {
    const factor = app('unverified');
    who.factors.push(factor);
    return send(200, {
      id: factor.id,
      type: 'totp',
      totp: { qr_code: QR, secret: 'JBSWY3DPEHPK3PXP', uri: '' },
    });
  }
  const factor = pathname.match(/^\/auth\/v1\/factors\/([^/]+)(?:\/(challenge|verify))?$/);
  if (factor) {
    if (req.method === 'DELETE') {
      who.factors = who.factors.filter((f) => f.id !== factor[1]);
      return send(200, { id: factor[1] });
    }
    if (factor[2] === 'challenge')
      return send(200, { id: randomUUID(), type: 'totp', expires_at: 0 });
    if (input.code !== CODE)
      return send(422, { code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' });
    who.factors.find((f) => f.id === factor[1])!.status = 'verified';
    state.stepAge = 0;
    return send(200, session(who, 'aal2'));
  }

  if (pathname === '/rest/v1/staff') return send(200, [{ active: who.active }]);
  if (pathname === '/rest/v1/rpc/finish_staff_enrolment') {
    who.enrolled = true;
    return send(204);
  }
  if (!who.active || who.role !== 'moderator') return refuse(403, 'NOT_ALLOWED');
  if (claims.aal !== 'aal2' || !who.enrolled) return refuse(401, 'STAFF_MFA_REQUIRED');
  if (state.stepAge >= 15) return refuse(401, 'STAFF_STEP_UP_REQUIRED');

  if (pathname === '/rest/v1/rpc/case_queue') {
    const rows = state.reports
      .filter((r) => r.status !== 'resolved' && (!r.assigned || r.assigned === who.id))
      .sort(
        (a, b) =>
          Number(b.urgency === 'urgent') - Number(a.urgency === 'urgent') || a.hours - b.hours,
      );
    return send(
      200,
      rows.map((r) => ({
        id: r.id,
        reason: r.reason,
        urgency: r.urgency,
        status: r.status,
        assigned_to_me: r.assigned !== null,
        sla_due_at: new Date(Date.now() + r.hours * 3_600_000 + 60_000).toISOString(),
        created_at: '2026-12-23T21:00:00Z',
      })),
    );
  }
  const report = state.reports.find((r) => r.id === input.p_report);
  if (!report) return refuse(404, 'NOT_AVAILABLE');
  if (pathname === '/rest/v1/rpc/claim_case') {
    if (report.assigned && report.assigned !== who.id)
      return refuse(403, 'CASE_ASSIGNED_ELSEWHERE');
    Object.assign(report, { assigned: who.id, status: 'in_review' });
    return send(204);
  }
  if (pathname === '/rest/v1/rpc/case_for_review') {
    if (report.assigned !== who.id) return refuse(403, 'CASE_ASSIGNED_ELSEWHERE');
    if (state.auditDown) return refuse(503, 'AUDIT_UNAVAILABLE');
    state.views.push(report.id);
    return send(200, {
      id: report.id,
      reason: report.reason,
      urgency: report.urgency,
      status: report.status,
      read_only: false,
      reported_member_id: REPORTED_MEMBER,
      sla_due_at: new Date(Date.now() + report.hours * 3_600_000 + 60_000).toISOString(),
      created_at: '2026-12-23T21:00:00Z',
      evidence: report.evidence,
    });
  }
  return send(404, {});
});

if (process.argv[1]?.endsWith('fake-supabase.ts')) server.listen(PORT, '127.0.0.1');
