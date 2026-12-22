import { useLocalSearchParams } from 'expo-router';

import { MessageForm } from '@/components/patterns/MessageForm';
import { en } from '@/i18n/en';
import { useGate } from '@/lib/gate';
import { requestSupport } from '@/lib/support';

// Open to held, suspended, deleted and under-18 members (the root layout's guard). From the
// under-18 block screen (A09), and from Edit profile (?about=date-of-birth), the message asks for a
// date of birth correction.
export default function Support() {
  const { place } = useGate();
  const { about } = useLocalSearchParams<{ about?: string }>();
  const type =
    place.to === 'deleted'
      ? 'deletion_query'
      : place.to === 'age-blocked' || about === 'date-of-birth'
        ? 'dob_correction'
        : 'other';
  return (
    <MessageForm
      title={en.notices.contactSupport}
      intro={en.notices.supportIntro}
      label={en.notices.supportLabel}
      sendLabel={en.notices.supportSend}
      send={async (text) => {
        await requestSupport(type, text);
        return en.notices.supportSent;
      }}
    />
  );
}
