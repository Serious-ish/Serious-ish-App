import { icon, space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { SettingsGroup } from '@/components/patterns/SettingsGroup';
import { Banner } from '@/components/ui/Banner';
import { ErrorState } from '@/components/ui/ErrorState';
import { LineIcon } from '@/components/ui/LineIcon';
import { ListRow } from '@/components/ui/ListRow';
import {
  contactKeys,
  readContact,
  sendContactCode,
  type Channel,
} from '@/features/contact/contact';
import { ContactScreen } from '@/features/contact/ContactScreen';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

const t = en.contact;
const LIST_TOP = 28;

// C07, Contact information (FT-066): the member first proves it is them, with a code to the phone or
// email already on the account.
export default function ConfirmItsYou() {
  const { c } = useTheme();
  // Sent back here because the 10 minutes ran out.
  const { expired } = useLocalSearchParams<{ expired?: string }>();
  const contact = useQuery({ queryKey: contactKeys.mine, queryFn: readContact });
  const [sending, setSending] = useState<Channel | null>(null);
  const [error, setError] = useState<string | null>(expired ? en.errors.A17! : null);

  const pick = async (channel: Channel) => {
    setSending(channel);
    setError(null);
    const result = await sendContactCode({ channel, value: null });
    setSending(null);
    // One sent moments ago still works: go on to it.
    if (result.ok || result.problem.wait !== null) {
      router.push({
        pathname: '/contact-info/code',
        params: { channel, ...(!result.ok && { wait: String(result.problem.wait) }) },
      });
    } else {
      setError(result.problem.message);
    }
  };

  const { phone, email } = contact.data ?? {};
  return (
    <ContactScreen
      icon="shield"
      lead={t.first}
      title={t.confirm}
      intro={t.intro}
      onBack={() => router.back()}
      banner={error && <Banner kind="error" message={error} />}
    >
      {contact.isError && !contact.data ? (
        <ErrorState message={en.errors.G02!} onRetry={() => void contact.refetch()} />
      ) : (
        contact.data && (
          <View style={styles.list}>
            <SettingsGroup>
              {phone && (
                <ListRow
                  tall
                  leading={<LineIcon name="phone" size={icon.sm} color={c.ink} />}
                  label={t.text}
                  note={t.phoneMasked(phone)}
                  noteLabel={t.phoneEnding(phone)}
                  onPress={() => void pick('phone')}
                  loading={sending === 'phone'}
                  disabled={sending !== null}
                  divider={Boolean(email)}
                />
              )}
              {email && (
                <ListRow
                  tall
                  leading={<LineIcon name="mail" size={icon.sm} color={c.ink} />}
                  label={t.email}
                  note={t.emailMasked(email)}
                  noteLabel={t.emailStarting(email)}
                  onPress={() => void pick('email')}
                  loading={sending === 'email'}
                  disabled={sending !== null}
                />
              )}
            </SettingsGroup>
          </View>
        )
      )}
    </ContactScreen>
  );
}

const styles = StyleSheet.create({ list: { marginTop: LIST_TOP, marginBottom: space.md } });
