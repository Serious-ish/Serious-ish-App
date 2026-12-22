import { router } from 'expo-router';
import { useState } from 'react';

import { Dialog } from '@/components/ui/Dialog';
import { en } from '@/i18n/en';
import { signOut } from '@/lib/session';

// The deck has a back arrow on every step, but nothing is behind the first step after a code. There
// it offers to stop for now: everything saved stays saved, and signing in again carries on.
export function useLeave() {
  const [asking, setAsking] = useState(false);
  return {
    ask: () => setAsking(true),
    dialog: (
      <Dialog
        visible={asking}
        title={en.auth.leaveTitle}
        body={en.auth.leaveBody}
        primary={{ label: en.auth.keepGoing, onPress: () => setAsking(false) }}
        secondary={{
          label: en.notices.signOut,
          onPress: () => void signOut().then(() => router.replace('/welcome')),
        }}
        onDismiss={() => setAsking(false)}
      />
    ),
  };
}
