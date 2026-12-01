import { space } from '@serious-ish/design-tokens';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Header } from '@/components/ui/Header';
import { Text } from '@/components/ui/Text';
import { TextField } from '@/components/ui/TextField';
import { requestCode, type AuthProblem } from '@/features/auth/phoneAuth';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// A03 Phone number (FT-013). The "+1" is fixed (Canada and US, SEC-03); a pasted number is
// cleaned. A valid number goes to the code screen; anything else shows its error under the field
// and keeps what was typed. The screen never says whether the number already has an account.
export default function Phone() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const [digits, setDigits] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<AuthProblem | null>(null);

  const send = async () => {
    setSending(true);
    setError(null);
    const result = await requestCode(digits);
    setSending(false);
    if (result.ok) {
      router.push({ pathname: '/sms-code', params: { phone: digits, sentAt: String(Date.now()) } });
    } else if (result.problem.id === 'A05') {
      // A code was sent moments ago (the person came back from the code screen): go on to it.
      router.push({
        pathname: '/sms-code',
        params: { phone: digits, wait: String(result.problem.retryAfter ?? 60) },
      });
    } else {
      setError(result.problem);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Header title={en.screens.phone} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: space.lg + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {error?.show === 'banner' && <Banner kind="error" message={error.message} />}
        <Text>{en.auth.phoneIntro}</Text>
        <TextField
          type="phone"
          label={en.auth.phoneLabel}
          value={digits}
          onChangeText={(next) => {
            setDigits(next);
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
          disabled={digits.length < 10}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { padding: space.lg, gap: space.lg },
});
