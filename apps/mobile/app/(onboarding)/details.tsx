import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Header } from '@/components/ui/Header';
import { Text } from '@/components/ui/Text';
import { TextField } from '@/components/ui/TextField';
import {
  NAME_MAX,
  nameProblem,
  readEmailState,
  readSignUpDetails,
  saveName,
  signUpKeys,
} from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { queryClient } from '@/lib/queryClient';
import { useTheme } from '@/theme/useTheme';

// A05 Name (FT-014), the first sign-up step after the phone. First and last name are required;
// only the first name is ever shown to others. A saved name is filled back in, so coming back from
// the email steps never loses it. Once the email is confirmed, the date of birth comes next
// (FT-017; until then this screen says so).
export default function Details() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const saved = useQuery({ queryKey: signUpKeys.details, queryFn: readSignUpDetails });
  const email = useQuery({ queryKey: ['email-state'], queryFn: readEmailState });
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [filled, setFilled] = useState(false);
  const [saving, setSaving] = useState(false);
  // Set by the first Continue; from then on each field shows its own problem as it changes.
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fill the form once with what the server already has, unless the person has started typing.
  if (!filled && saved.data) {
    setFirst(saved.data.first_name);
    setLast(saved.data.last_name);
    setFilled(true);
  }

  const done = saved.data && email.data?.confirmed;

  const fieldError = (name: string) => {
    const id = checked ? nameProblem(name) : null;
    return id ? en.errors[id]! : undefined;
  };

  const save = async () => {
    setError(null);
    setChecked(true);
    if (nameProblem(first) || nameProblem(last)) return;
    setSaving(true);
    try {
      await saveName(first, last);
      await queryClient.invalidateQueries({ queryKey: signUpKeys.details });
      router.push('/email');
    } catch (thrown) {
      // The app checks the same rules first, so a refusal from the server is unusual: say so above
      // the form rather than guess which name it was.
      const view = describeError(thrown instanceof ApiError ? thrown : new ApiError('', null));
      setError(view.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Header title={en.screens.details} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: space.lg + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {error && <Banner kind="error" message={error} />}
        {done ? (
          <Text>{en.auth.nextDateOfBirth}</Text>
        ) : (
          <>
            <Text>{en.auth.nameIntro}</Text>
            <TextField
              label={en.auth.firstName}
              value={first}
              onChangeText={(v) => {
                setFirst(v);
                setFilled(true);
              }}
              error={fieldError(first)}
              maxLength={NAME_MAX}
              autoCapitalize="words"
              autoComplete="given-name"
              textContentType="givenName"
              returnKeyType="next"
            />
            <TextField
              label={en.auth.lastName}
              value={last}
              onChangeText={(v) => {
                setLast(v);
                setFilled(true);
              }}
              error={fieldError(last)}
              maxLength={NAME_MAX}
              autoCapitalize="words"
              autoComplete="family-name"
              textContentType="familyName"
              returnKeyType="done"
              onSubmitEditing={save}
            />
            <Button label={en.auth.continue} onPress={save} loading={saving} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { padding: space.lg, gap: space.lg },
});
