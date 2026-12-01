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
  cleanEmail,
  readEmailState,
  requestEmailCode,
  type EmailProblem,
} from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// A06 Email (FT-014). A valid email goes to the code screen; an invalid one or one another account
// already uses shows its error under the field (A09, A11). An email still waiting for its code is
// filled back in. Back returns to the name, which is kept.
export default function Email() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const state = useQuery({ queryKey: ['email-state'], queryFn: readEmailState });
  const [email, setEmail] = useState('');
  const [filled, setFilled] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<EmailProblem | null>(null);

  if (!filled && state.data) {
    setEmail(state.data.pending ?? state.data.email ?? '');
    setFilled(true);
  }

  const send = async () => {
    const address = cleanEmail(email);
    setEmail(address);
    setSending(true);
    setError(null);
    const result = await requestEmailCode(address);
    setSending(false);
    if (result.ok) {
      router.push({
        pathname: '/email-code',
        params: { email: address, sentAt: String(Date.now()) },
      });
    } else if (result.problem.id === 'A05') {
      // A code went to this address moments ago: go on to it.
      router.push({
        pathname: '/email-code',
        params: { email: address, wait: String(result.problem.retryAfter ?? 60) },
      });
    } else {
      setError(result.problem);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Header title={en.screens.email} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: space.lg + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {error?.show === 'banner' && <Banner kind="error" message={error.message} />}
        <Text>{en.auth.emailIntro}</Text>
        <TextField
          type="email"
          label={en.auth.emailLabel}
          value={email}
          onChangeText={(next) => {
            setEmail(next);
            setFilled(true);
            setError(null);
          }}
          error={error?.show === 'inline' ? error.message : undefined}
          autoFocus
          returnKeyType="send"
          onSubmitEditing={send}
        />
        <Button
          label={en.auth.sendCode}
          onPress={send}
          loading={sending}
          disabled={email.trim() === ''}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { padding: space.lg, gap: space.lg },
});
