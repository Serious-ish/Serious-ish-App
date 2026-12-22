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
import { AskRow } from '@/features/auth/AskRow';
import { RESEND_GAP_S, SIGN_UP_STEPS } from '@/features/auth/phoneAuth';
import {
  requestEmailCode,
  verifyEmailCode,
  type EmailProblem,
} from '@/features/auth/signUpDetails';
import { useCountdown } from '@/features/auth/useCountdown';
import { en } from '@/i18n/en';
import { queryClient } from '@/lib/queryClient';

// A07 Email code (FT-014). Six boxes, checked as soon as all six are in. A wrong, expired or used
// code shows A10 under the boxes. "Resend code" waits out a 60-second countdown; "Change email"
// goes back to the email, and the name stays saved on the server either way.
export default function EmailCode() {
  const params = useLocalSearchParams<{ email: string; wait?: string }>();
  const email = params.email ?? '';
  const [code, setCode] = useState('');
  // The code arrived in one go, from the clipboard or the keyboard's suggestion.
  const [pasted, setPasted] = useState(false);
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<EmailProblem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, restartWait] = useCountdown(Number(params.wait) || RESEND_GAP_S);
  const checked = useRef('');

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
      title={en.screens.emailCode}
      intro={en.auth.emailCodeSentTo(email)}
      step={{ n: 5, of: SIGN_UP_STEPS }}
      onBack={() => router.back()}
      footer={
        <Button
          label={en.auth.verify}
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
          setPasted(value.length - code.length > 1);
          setCode(value);
          if (value.length < 6) checked.current = '';
          setError(null);
        }}
        onComplete={check}
        error={error?.show === 'inline' ? error.message : undefined}
        autoFocus
      />
      {pasted && (
        <View style={styles.card}>
          <HintCard icon={<Spinner />} text={en.auth.pastedCode} variant="noteL" />
        </View>
      )}
      <View style={styles.asks}>
        <AskRow
          ask={en.auth.didntArrive}
          label={wait > 0 ? en.auth.resendIn(wait) : en.auth.resend}
          onPress={resend}
          loading={resending}
          disabled={wait > 0}
        />
        <AskRow
          ask={en.auth.wrongAddress}
          label={en.auth.changeEmail}
          plain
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
