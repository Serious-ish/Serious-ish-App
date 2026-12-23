import { en, type ErrorId } from '@/i18n/en';

import type { ApiError } from './api';

// How an error is shown (Frontend Specification 8.4, Security 6.1): under the field, as a banner,
// as a full-screen state with one retry, or as a dialog that blocks until acted on. An error whose
// message is null is handled silently.
export type Show = 'inline' | 'banner' | 'screen' | 'dialog' | 'silent';

type Entry = { id: ErrorId; show: Exclude<Show, 'silent'> };

// Every fixed code the server sends, plus the app's own (OFFLINE, TIMEOUT, BAD_REPLY). A server
// code without an entry here fails the build (errorCatalog.test.ts), so a new database function or
// Edge Function adds its codes in the same pull request. 'status' lets the HTTP status decide.
export const catalog = {
  // The app's own codes
  OFFLINE: { id: 'G01', show: 'banner' },
  TIMEOUT: { id: 'G02', show: 'screen' },
  BAD_REPLY: { id: 'G02', show: 'screen' },
  // A photo that is the wrong type, or still too big once resized (FT-024).
  PHOTO_FILE: { id: 'P04', show: 'banner' },

  // General
  NOT_ALLOWED: 'status',
  NOT_AVAILABLE: { id: 'G05', show: 'screen' },
  SERVER_ERROR: { id: 'G02', show: 'screen' },
  // Only a bug in the app can send these, so the person sees the general server message.
  INVALID_REQUEST: { id: 'G02', show: 'screen' },
  METHOD_NOT_ALLOWED: { id: 'G02', show: 'screen' },
  // A write sent without its request ID, or one ID reused for a different action (FT-006).
  REQUEST_ID_REQUIRED: { id: 'G02', show: 'screen' },
  REQUEST_ID_REUSED: { id: 'G02', show: 'screen' },

  // Staff calls on the moderation page (FT-011). The app never sends these; the moderation page
  // shows the same messages (Security & Access R05 to R07).
  STAFF_MFA_REQUIRED: { id: 'R05', show: 'dialog' },
  STAFF_STEP_UP_REQUIRED: { id: 'R05', show: 'dialog' },
  AUDIT_UNAVAILABLE: { id: 'R06', show: 'screen' },
  CASE_ASSIGNED_ELSEWHERE: { id: 'R07', show: 'screen' },
  CASE_CLOSED: { id: 'G02', show: 'screen' },
  SECOND_APPROVAL_REQUIRED: { id: 'G02', show: 'screen' },
  // Report evidence could not be opened (FT-047): the case stays closed, as when its audit fails.
  EVIDENCE_KEY_UNAVAILABLE: { id: 'R06', show: 'screen' },
  // Only raised to an operator rotating the evidence key by hand.
  EVIDENCE_KEY_EXISTS: { id: 'G02', show: 'screen' },
  // Event hosts and booking links (FT-061), staff only: the moderation page shows these when an
  // event cannot be published yet (E03) or its link cannot be used (E02).
  HOST_NOT_READY: { id: 'E03', show: 'banner' },
  AGREEMENT_REQUIRED: { id: 'E03', show: 'banner' },
  LINK_NOT_CHECKED: { id: 'E03', show: 'banner' },
  LINK_NOT_ALLOWED: { id: 'E02', show: 'inline' },
  ALREADY_APPROVED: { id: 'G02', show: 'banner' },
  NOT_FOUND: { id: 'G05', show: 'screen' },

  // Phone sign-in (FT-013). Supabase Auth returns these as the message of its error, from our
  // sign-up check and the send-sms function; src/features/auth/phoneAuth.ts reads them.
  UNSUPPORTED_COUNTRY: { id: 'A02', show: 'inline' },
  PHONE_CODE_TOO_SOON: { id: 'A05', show: 'inline' },
  PHONE_CODE_LIMIT: { id: 'A06', show: 'inline' },
  SMS_UNAVAILABLE: { id: 'A08', show: 'banner' },
  // Checking the code (FT-016): the verify-phone-code function. A wrong code and a number with
  // no account get the same reply. LOCKED: the fifth wrong try ended the code, so a new one is
  // needed; TRIES: too many wrong codes from this network or phone for now.
  PHONE_CODE_WRONG: { id: 'A03', show: 'inline' },
  PHONE_CODE_EXPIRED: { id: 'A04', show: 'inline' },
  PHONE_CODE_LOCKED: { id: 'A06', show: 'inline' },
  PHONE_CODE_TRIES: { id: 'A06', show: 'inline' },

  // Account linking and sessions (FT-016). A social sign-in refused because the email belongs to
  // an existing account surfaces as Supabase Auth's own failure; A13 sends the person to the
  // phone, without saying an account exists. A revoked session is asked to sign in again.
  SIGN_IN_LINK_NOT_ALLOWED: { id: 'A13', show: 'banner' },
  PHONE_PROOF_REQUIRED: { id: 'A17', show: 'dialog' },
  SESSION_REVOKED: { id: 'A15', show: 'dialog' },
  TOO_MANY_SIGN_UPS: { id: 'A06', show: 'inline' },
  // Google and Apple (FT-015). The app never removes a sign-in method, so only a bug sends this.
  SIGN_IN_METHOD_REQUIRED: { id: 'G02', show: 'screen' },

  // Name and email (FT-014). DOB_LOCKED and EMAIL_NOT_VERIFIED guard steps the app never skips.
  // A blank name never reaches the server (P01 is shown first), so a refusal means it can't be used.
  NAME_INVALID: { id: 'P03', show: 'inline' },
  DOB_LOCKED: { id: 'G02', show: 'screen' },
  EMAIL_NOT_VERIFIED: { id: 'G02', show: 'screen' },

  // Changing the phone or email (FT-066). The two "taken" messages have their own words on that screen
  // (en.contact), since A11 is written for someone who isn't signed in. The last two guard steps the
  // app never skips.
  CONTACT_PROOF_REQUIRED: { id: 'A17', show: 'dialog' },
  EMAIL_CODE_WRONG: { id: 'A10', show: 'inline' },
  PHONE_TAKEN: { id: 'A11', show: 'inline' },
  EMAIL_TAKEN: { id: 'A11', show: 'inline' },
  CONTACT_INVALID: { id: 'P03', show: 'inline' },
  CONTACT_CHANGE_NOT_ALLOWED: { id: 'G02', show: 'screen' },

  // The match window (FT-036): a message after the deadline (M02), or to a match that was unmatched
  // or blocked (M03). MATCH_TERMS_FIXED guards the database's own writes, so only a bug sends it.
  MATCH_EXPIRED: { id: 'M02', show: 'banner' },
  MATCH_CLOSED: { id: 'M03', show: 'banner' },
  MATCH_TERMS_FIXED: { id: 'G02', show: 'screen' },

  // Date of birth (FT-017). The app checks the date first, so DOB_INVALID is rare. UNDER_18 and
  // DOB_REQUIRED guard the profile and going live; the app reaches neither without an adult date.
  DOB_INVALID: { id: 'V02', show: 'inline' },
  UNDER_18: { id: 'V01', show: 'screen' },
  DOB_REQUIRED: { id: 'G02', show: 'screen' },

  // Profile builder (FT-022). The app sends only listed answers, so these are rare. A point
  // outside the Toronto area is shown above the map. The app never asks to go live with an
  // unfinished profile.
  PROFILE_REQUIRED: { id: 'P02', show: 'inline' },
  PROFILE_INVALID: { id: 'P03', show: 'inline' },
  // Edit profile saves everything at once, so the server says which words it refused (FT-028).
  BIO_INVALID: { id: 'P03', show: 'inline' },
  PROMPT_INVALID: { id: 'P03', show: 'inline' },
  LOCATION_OUTSIDE_AREA: { id: 'P03', show: 'banner' },
  PROFILE_INCOMPLETE: { id: 'G02', show: 'screen' },

  // Photos (FT-007)
  MIN_PHOTOS: { id: 'P08', show: 'banner' },
  // The first photo is the card photo and needs one clear face (FT-023, FT-024).
  CARD_PHOTO_FACE: { id: 'P07', show: 'banner' },
  POSITION_TAKEN: { id: 'P09', show: 'banner' },
  TOO_MANY_PHOTOS: { id: 'P04', show: 'banner' },
  INVALID_POSITION: { id: 'G02', show: 'banner' },
  // 30 photo slots a day (founder decision, 1 December 2026); only a loop reaches it.
  PHOTO_SLOT_LIMIT: { id: 'G03', show: 'banner' },

  // Usage limits (FT-055): the plan's likes, rewinds or SuperLikes are used up for this period.
  // The limit-reached screen (B05, FT-034) says when they refresh, from my_usage.
  LIKE_LIMIT: { id: 'D03', show: 'dialog' },
  REWIND_LIMIT: { id: 'D04', show: 'dialog' },
  // No pass to undo (FT-033). As in the deck nothing shows; a screen reader is told.
  NOTHING_TO_REWIND: { id: 'D04', show: 'banner' },
  SUPERLIKE_LIMIT: { id: 'D05', show: 'dialog' },

  // Plans (FT-056): sync-plan could not reach RevenueCat. The app treats the purchase as waiting
  // and never shows this; the entry is the general message in case another screen meets it.
  STORE_UNAVAILABLE: { id: 'G02', show: 'banner' },
} as const satisfies Record<string, Entry | 'status'>;

export type ErrorCode = keyof typeof catalog;

export const isKnownCode = (code: string): code is ErrorCode => Object.hasOwn(catalog, code);

// 8.4: what each HTTP status shows when the code does not decide. 409 and 422 carry the
// feature's own code; without one they fall to the general server message.
function byStatus(status: number | null): Entry {
  switch (status) {
    case 401:
      return { id: 'A15', show: 'dialog' };
    case 403:
      return { id: 'G04', show: 'screen' };
    case 404:
      return { id: 'G05', show: 'screen' };
    case 410:
      return { id: 'M01', show: 'screen' };
    case 429:
      return { id: 'G03', show: 'banner' };
    default:
      return { id: 'G02', show: 'screen' };
  }
}

// A code the catalogue does not know shows the general error; api.ts reports it to Sentry.
const unknown: Entry = { id: 'G08', show: 'screen' };

export type ErrorView = {
  id: ErrorId;
  message: string | null;
  show: Show;
  retryAfter: number | null;
};

// The only thing a screen asks about an error: its message and the component to show it in.
export function describeError(error: ApiError): ErrorView {
  const entry = isKnownCode(error.code) ? catalog[error.code] : error.code ? unknown : 'status';
  const { id, show } = entry === 'status' ? byStatus(error.status) : entry;
  const message = en.errors[id];
  return { id, message, show: message === null ? 'silent' : show, retryAfter: error.retryAfter };
}
