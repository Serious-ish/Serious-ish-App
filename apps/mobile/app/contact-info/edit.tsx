import { deckSpace, depth, radius, space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { LineIcon } from '@/components/ui/LineIcon';
import { Text } from '@/components/ui/Text';
import { TextField } from '@/components/ui/TextField';
import { isValidNumber } from '@/features/auth/phoneAuth';
import { cleanEmail, isValidEmail } from '@/features/auth/signUpDetails';
import {
  contactKeys,
  isProven,
  readContact,
  sendContactCode,
  type Channel,
  type Contact,
} from '@/features/contact/contact';
import { ContactScreen } from '@/features/contact/ContactScreen';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

const t = en.contact;
const PILL = { top: 14, height: 32 };
const FIELDS_TOP = 28;
const FIELD_GAP = 18;

// The form behind the proof (FT-066). Save sends a code to whatever changed, the phone first; nothing
// is changed until that code is entered.
export default function EditContact() {
  const [proven] = useState(isProven);
  const contact = useQuery({ queryKey: contactKeys.mine, queryFn: readContact });
  if (!proven) return <Redirect href="/contact-info" />;
  return contact.data ? <Form saved={contact.data} /> : null;
}

function Form({ saved }: { saved: Contact }) {
  const { c } = useTheme();
  const { changed } = useLocalSearchParams<{ changed?: Channel }>();
  // null until typed in, so a change that went through shows as saved.
  const [phone, setPhone] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ at: Channel | 'top'; message: string } | null>(null);

  const newPhone = phone !== null && phone !== (saved.phone ?? '') ? phone : null;
  const newEmail =
    email !== null && cleanEmail(email) !== (saved.email ?? '') ? cleanEmail(email) : null;

  const save = async () => {
    setError(null);
    if (newPhone !== null && !isValidNumber(newPhone)) {
      setError({ at: 'phone', message: en.errors.A01! });
      return;
    }
    if (newEmail !== null && !isValidEmail(newEmail)) {
      setError({ at: 'email', message: en.errors.A09! });
      return;
    }
    const channel = newPhone !== null ? 'phone' : 'email';
    const value = newPhone ?? newEmail!;
    setSaving(true);
    const result = await sendContactCode({ channel, value });
    setSaving(false);
    if (result.ok || result.problem.wait !== null) {
      router.push({
        pathname: '/contact-info/code',
        params: {
          channel,
          value,
          ...(newPhone !== null && newEmail !== null && { thenEmail: newEmail }),
          ...(!result.ok && { wait: String(result.problem.wait) }),
        },
      });
    } else if (result.problem.proof) {
      router.replace({ pathname: '/contact-info', params: { expired: '1' } });
    } else {
      setError({
        at: result.problem.inline ? channel : 'top',
        message: result.problem.message,
      });
    }
  };

  const done = changed === 'phone' ? t.phoneChanged : changed === 'email' ? t.emailChanged : null;
  return (
    <ContactScreen
      lead={t.yours}
      title={t.information}
      onBack={() => router.back()}
      banner={
        error?.at === 'top' ? (
          <Banner kind="error" message={error.message} />
        ) : (
          done && (
            <Banner
              kind="success"
              message={done}
              onHide={() => router.setParams({ changed: undefined })}
            />
          )
        )
      }
      footer={
        <Button
          size="save"
          label={t.save}
          onPress={() => void save()}
          loading={saving}
          disabled={newPhone === null && newEmail === null}
        />
      }
    >
      <View style={[styles.status, { backgroundColor: c.glass, boxShadow: depth(c).status }]}>
        <LineIcon name="check" size={14} color={c.brand} weight={2.4} />
        <Text variant="fieldLabel">{t.confirmed}</Text>
      </View>
      <View style={styles.fields}>
        <TextField
          pill
          type="phone"
          label={en.auth.phoneLabel}
          value={phone ?? saved.phone ?? ''}
          onChangeText={(next) => {
            setPhone(next);
            setError(null);
          }}
          error={error?.at === 'phone' ? error.message : undefined}
        />
        <TextField
          pill
          type="email"
          label={en.auth.emailLabel}
          value={email ?? saved.email ?? ''}
          onChangeText={(next) => {
            setEmail(next);
            setError(null);
          }}
          error={error?.at === 'email' ? error.message : undefined}
        />
      </View>
      <Text variant="note" color="muted" style={styles.note}>
        {t.note}
      </Text>
    </ContactScreen>
  );
}

const styles = StyleSheet.create({
  status: {
    alignSelf: 'center',
    minHeight: PILL.height,
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.onCard,
    marginTop: PILL.top,
    paddingHorizontal: deckSpace.row,
    borderRadius: radius.pill,
  },
  fields: { gap: FIELD_GAP, marginTop: FIELDS_TOP },
  note: { marginTop: space.md, paddingHorizontal: space.xxs },
});
