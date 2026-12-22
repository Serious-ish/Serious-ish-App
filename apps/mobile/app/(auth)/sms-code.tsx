import { space } from '@serious-ish/design-tokens';
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { HintCard } from '@/components/patterns/HintCard';
import { StepScreen } from '@/components/patterns/StepScreen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { CodeInput } from '@/components/ui/CodeInput';
import { Spinner } from '@/components/ui/Spinner';
import { formatPhone } from '@/components/ui/TextField';
import { AskRow } from '@/features/auth/AskRow';
import {
  RESEND_GAP_S,
  SIGN_UP_STEPS,
  requestCode,
  verifyCode,
  type AuthProblem,
  type Mode,
} from '@/features/auth/phoneAuth';
import { useCountdown } from '@/features/auth/useCountdown';
import { en } from '@/i18n/en';

// A04 SMS code (FT-013). Six boxes that take a typed, pasted or suggested code and check it as
// soon as all six are in. A wrong or expired code shows its error under the boxes and keeps the
// number; "Resend code" waits out a 60-second countdown that mirrors the server's limit. It counts
// to a fixed time, so it stays right while the person is away reading the text.
// On success the session changes and the status gate opens the next step on its own. With
// mode=add, the code confirms the phone a Google or Apple sign-up is adding (FT-015).
export default function SmsCode() {
  const params = useLocalSearchParams<{
    phone: string;
    sentAt?: string;
    wait?: string;
    mode?: Mode;
    returning?: string;
  }>();
  const phone = params.phone ?? '';
  const mode = params.mode ?? 'sign-in';
  const [sentAt, setSentAt] = useState(() => Number(params.sentAt) || Date.now());
  const [code, setCode] = useState('');
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<AuthProblem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, restartWait] = useCountdown(Number(params.wait) || RESEND_GAP_S);
  const checked = useRef('');

  const check = async (value: string) => {
    // A suggested code can arrive twice (autofill, then the change event); check it once.
    if (checking || value === checked.current) return;
    checked.current = value;
    setChecking(true);
    setError(null);
    setNotice(null);
    const result = await verifyCode(phone, value, sentAt, mode);
    setChecking(false);
    if (!result.ok) setError(result.problem);
  };

  const resend = async () => {
    setResending(true);
    setError(null);
    setNotice(null);
    const result = await requestCode(phone, mode);
    setResending(false);
    if (result.ok) {
      // Adding a number that turned out to have an account switched to signing in to it.
      if (result.mode !== mode) router.setParams({ mode: result.mode });
      setSentAt(Date.now());
      restartWait(RESEND_GAP_S);
      setCode('');
      checked.current = '';
      setNotice(en.auth.resent);
    } else {
      setError(result.problem);
      if (result.problem.retryAfter) restartWait(result.problem.retryAfter);
    }
  };

  return (
    <StepScreen
      title={en.screens.smsCode}
      intro={en.auth.codeSentTo(formatPhone(phone))}
      step={params.returning ? undefined : { n: 2, of: SIGN_UP_STEPS }}
      onBack={() => router.back()}
      footer={
        <Button
          label={en.auth.continue}
          onPress={() => check(code)}
          loading={checking}
          disabled={code.length < 6}
        />
      }
    >
      {error?.show === 'banner' && <Banner kind="error" message={error.message} />}
      {notice && <Banner kind="success" message={notice} onHide={() => setNotice(null)} />}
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
      <View style={styles.card}>
        <HintCard icon={<Spinner />} text={en.auth.readingCode} variant="noteL" />
      </View>
      <View style={styles.asks}>
        <AskRow
          ask={en.auth.didntArrive}
          label={wait > 0 ? en.auth.resendIn(wait) : en.auth.resend}
          onPress={resend}
          loading={resending}
          disabled={wait > 0}
        />
        <AskRow
          ask={en.auth.wrongNumber}
          label={en.auth.changeNumber}
          onPress={() => router.back()}
        />
      </View>
    </StepScreen>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: space.xxs },
  asks: { gap: space.xs, marginTop: space.xxs },
});
