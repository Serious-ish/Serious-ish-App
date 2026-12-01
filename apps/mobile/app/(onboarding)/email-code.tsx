import { space } from '@serious-ish/design-tokens';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { CodeInput } from '@/components/ui/CodeInput';
import { Header } from '@/components/ui/Header';
import { Text } from '@/components/ui/Text';
import { RESEND_GAP_S } from '@/features/auth/phoneAuth';
import {
  requestEmailCode,
  verifyEmailCode,
  type EmailProblem,
} from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';
import { queryClient } from '@/lib/queryClient';
import { useTheme } from '@/theme/useTheme';

// A07 Email code (FT-014). Six boxes, checked as soon as all six are in. A wrong, expired or used
// code shows A10 under the boxes. "Resend code" waits out a 60-second countdown; "Change email"
// goes back to the email, and the name stays saved on the server either way.
export default function EmailCode() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ email: string; wait?: string }>();
  const email = params.email ?? '';
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<EmailProblem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, setWait] = useState(() => Number(params.wait) || RESEND_GAP_S);
  const checked = useRef('');

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const check = async (value: string) => {
    if (checking || value === checked.current) return;
    checked.current = value;
    setChecking(true);
    setError(null);
    setNotice(null);
    const result = await verifyEmailCode(email, value);
    setChecking(false);
    if (!result.ok) {
      setError(result.problem);
      return;
    }
    await queryClient.invalidateQueries({ queryKey: ['email-state'] });
    router.dismissTo('/details');
  };

  const resend = async () => {
    setResending(true);
    setError(null);
    setNotice(null);
    const result = await requestEmailCode(email);
    setResending(false);
    if (result.ok) {
      setWait(RESEND_GAP_S);
      setCode('');
      checked.current = '';
      setNotice(en.auth.resent);
    } else {
      setError(result.problem);
      if (result.problem.retryAfter) setWait(result.problem.retryAfter);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Header title={en.screens.emailCode} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: space.lg + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {error?.show === 'banner' && <Banner kind="error" message={error.message} />}
        {notice && <Banner kind="success" message={notice} onHide={() => setNotice(null)} />}
        <Text>{en.auth.emailCodeSentTo(email)}</Text>
        <CodeInput
          label={en.auth.codeLabel}
          value={code}
          onChangeText={(value) => {
            setCode(value);
            if (value.length < 6) checked.current = '';
            setError(null);
          }}
          onComplete={check}
          error={error?.show === 'inline' ? error.message : undefined}
          autoFocus
        />
        <Button
          label={en.auth.verify}
          onPress={() => check(code)}
          loading={checking}
          disabled={code.length < 6}
        />
        <View style={styles.links}>
          <Button
            variant="text"
            label={wait > 0 ? en.auth.resendIn(wait) : en.auth.resend}
            onPress={resend}
            loading={resending}
            disabled={wait > 0}
          />
          <Button variant="text" label={en.auth.changeEmail} onPress={() => router.back()} />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { padding: space.lg, gap: space.lg },
  links: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap' },
});
