// What a reviewer reads for each refusal from the database (Security & Access 6.5, R05 to R09).
// Never the database's own words.
const MESSAGES: Record<string, string> = {
  CASE_ASSIGNED_ELSEWHERE: 'This case is assigned to another reviewer.',
  CASE_CLOSED: 'This case is already closed.',
  NOT_AVAILABLE: 'This case isn’t available.',
  NOT_ALLOWED: 'Your role can’t open this.',
};

const STEP_UP = new Set(['STAFF_MFA_REQUIRED', 'STAFF_STEP_UP_REQUIRED']);
export const needsStepUp = (code: string) => STEP_UP.has(code);

// Anything unknown, a failed audit entry included, reads the same: nothing was opened.
export const caseMessage = (code: string) =>
  MESSAGES[code] ?? 'We couldn’t open the case right now.';
