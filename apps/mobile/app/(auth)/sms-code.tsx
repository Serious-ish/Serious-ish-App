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
import { formatPhone } from '@/components/ui/TextField';
import { RESEND_GAP_S, requestCode, verifyCode, type AuthProblem } from '@/features/auth/phoneAuth';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// A04 SMS code (FT-013). Six boxes that take a typed, pasted or suggested code and check it as
// soon as all six are in. A wrong or expired code shows its error under the boxes and keeps the
// number; "Resend code" waits out a 60-second countdown that mirrors the server's limit.
// On success the session changes and the status gate opens the next step on its own.
export default function SmsCode() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ phone: string; sentAt?: string; wait?: string }>();
  const phone = params.phone ?? '';
  const [sentAt, setSentAt] = useState(() => Number(params.sentAt) || Date.now());
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<AuthProblem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, setWait] = useState(() => Number(params.wait) || RESEND_GAP_S);
  const checked = useRef('');

  // The resend countdown, one second at a time.
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const check = async (value: string) => {
    // A suggested code can arrive twice (autofill, then the change event); check it once.
    if (checking || value === checked.current) return;
    checked.current = value;
    setChecking(true);
    setError(null);
    setNotice(null);
    const result = await verifyCode(phone, value, sentAt);
    setChecking(false);
    if (!result.ok) setError(result.problem);
  };

  const resend = async () => {
    setResending(true);
    setError(null);
    setNotice(null);
    const result = await requestCode(phone);
    setResending(false);
    if (result.ok) {
      setSentAt(Date.now());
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
      <Header title={en.screens.smsCode} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: space.lg + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {error?.show === 'banner' && <Banner kind="error" message={error.message} />}
        {notice && <Banner kind="success" message={notice} onHide={() => setNotice(null)} />}
        <Text>{en.auth.codeSentTo(formatPhone(phone))}</Text>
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
          <Button variant="text" label={en.auth.wrongNumber} onPress={() => router.back()} />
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
