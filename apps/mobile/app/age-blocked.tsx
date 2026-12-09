import { Notice } from '@/components/patterns/Notice';
import { en } from '@/i18n/en';

// A09 Under 18 (FT-017; Frontend Specification 7.1, 7.2): error V01, a full screen with no tabs
// that can't be dismissed, because the status gate keeps every other screen closed. Contact
// support asks for a date of birth correction; Sign out stands in for the PRD's "Close".
export default function AgeBlocked() {
  return <Notice message={en.errors.V01!} body={en.notices.ageBlockedBody} signOut />;
}
