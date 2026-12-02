import { Dialog } from '@/components/ui/Dialog';
import { en } from '@/i18n/en';

import { addSignIn, setPendingLink, usePendingLink } from './socialAuth';

// After a phone code, offers once to add the Google or Apple sign-in that couldn't be used on its
// own: one refused on Welcome, or one whose new account met a number that already had an account
// (FT-015; Security & Access 2.3, error A14). It sits over whichever screen the gate opens, so it
// lives beside the screens rather than on the code screen.
export function LinkOffer({ signedIn }: { signedIn: boolean }) {
  const provider = usePendingLink();
  const name = en.auth.providerName[provider ?? 'google'];
  const close = () => setPendingLink(null);
  return (
    <Dialog
      visible={signedIn && provider !== null}
      title={en.auth.linkTitle(name)}
      body={en.auth.linkBody(name)}
      primary={{
        label: en.auth.linkAdd(name),
        onPress: () => {
          close();
          // The sheet opens over the app; if it doesn't finish, nothing changes.
          if (provider) void addSignIn(provider);
        },
      }}
      secondary={{ label: en.auth.notNow, onPress: close }}
      onDismiss={close}
    />
  );
}
