import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Header } from '@/components/ui/Header';
import { Text } from '@/components/ui/Text';
import { FieldError, TextField } from '@/components/ui/TextField';
import {
  dateOfBirthProblem,
  readSignUpDetails,
  saveDateOfBirth,
  signUpKeys,
} from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';
import { checkAgeSignal } from '@/lib/ageSignal';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { useSession } from '@/lib/session';
import { useTheme } from '@/theme/useTheme';

import { BasicsForm } from './BasicsForm';

// P01 The basics (Frontend Specification 7.5; the date of birth is FT-017, location, hometown and
// height are FT-022). The date of birth is asked here once, as Month, Day and a four-digit Year
// with no calendar (5.4), and locks once saved. From then on the step shows only the age, in a red
// pill, above the rest of the step (BasicsForm). Under 18 the server blocks the member and the
// status gate opens the block screen (A09). At 18 or over, the phone's app-store age signal is
// asked once (FT-018); one showing under 18 blocks the same way.
export function TheBasics() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { userId } = useSession();
  const details = useQuery({ queryKey: signUpKeys.details, queryFn: readSignUpDetails });
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [year, setYear] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [learnMore, setLearnMore] = useState(false);
  const age = details.data?.age ?? null;

  const save = async () => {
    setError(null);
    const problem = dateOfBirthProblem(month, day, year);
    setInvalid(problem !== null);
    if (problem) return;
    setSaving(true);
    try {
      // 18 or over by the date: the phone's own age signal is asked next (FT-018). Under 18 by
      // either, the gate opens the block screen.
      if ((await saveDateOfBirth(month, day, year)) === 'adult' && userId) {
        await checkAgeSignal(userId);
      }
    } catch (thrown) {
      const view = describeError(thrown instanceof ApiError ? thrown : new ApiError('', null));
      if (view.id === 'V02') setInvalid(true);
      else setError(view.message);
    } finally {
      setSaving(false);
    }
  };

  // Digits only, up to the field's length; what was typed stays after an error (5.3).
  const digits = (set: (value: string) => void, length: number) => (text: string) =>
    set(text.replace(/\D/g, '').slice(0, length));
  const field = (label: string, value: string, set: (value: string) => void, length: number) => (
    <View style={length === 4 ? styles.year : styles.part}>
      <TextField
        label={label}
        value={value}
        onChangeText={digits(set, length)}
        keyboardType="number-pad"
        error={invalid || undefined}
      />
    </View>
  );

  // Once the date is saved, the rest of the step: only the age is shown from then on.
  if (age !== null) return <BasicsForm age={age} />;

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Header title={en.basics.title} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: space.lg + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {error && <Banner kind="error" message={error} />}
        <Text variant="h3" accessibilityRole="header">
          {en.basics.dateOfBirth}
        </Text>
        {details.isPending ? null : (
          <>
            <View>
              <View style={styles.row}>
                {field(en.basics.month, month, setMonth, 2)}
                {field(en.basics.day, day, setDay, 2)}
                {field(en.basics.year, year, setYear, 4)}
              </View>
              {invalid && <FieldError message={en.errors.V02!} />}
            </View>
            <View style={styles.notice}>
              <Text color="muted">{en.basics.notice}</Text>
              <Button
                label={en.basics.learnMore}
                variant="text"
                onPress={() => setLearnMore(true)}
              />
            </View>
            <Button label={en.auth.continue} onPress={save} loading={saving} />
          </>
        )}
      </ScrollView>
      <Dialog
        visible={learnMore}
        title={en.basics.lockedTitle}
        body={en.basics.lockedBody}
        primary={{ label: en.ui.close, onPress: () => setLearnMore(false) }}
        onDismiss={() => setLearnMore(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { padding: space.lg, gap: space.lg },
  row: { flexDirection: 'row', gap: space.sm },
  part: { flex: 1 },
  year: { flex: 1.5 },
  notice: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.xs },
});
