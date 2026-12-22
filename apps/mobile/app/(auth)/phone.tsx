import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Keyboard } from 'react-native';

import { StepScreen } from '@/components/patterns/StepScreen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Text } from '@/components/ui/Text';
import { TextField } from '@/components/ui/TextField';
import { requestCode, SIGN_UP_STEPS, type AuthProblem, type Mode } from '@/features/auth/phoneAuth';
import { SocialButtons } from '@/features/auth/SocialButtons';
import { en } from '@/i18n/en';
import { openLegal } from '@/lib/legal';
import { signOut } from '@/lib/session';

// A03 Phone number (FT-013). The "+1" is fixed (Canada and US, SEC-03); a pasted number is
// cleaned. A valid number goes to the code screen; anything else shows its error under the field
// and keeps what was typed. The screen never says whether the number already has an account.
// With mode=add, a Google or Apple sign-up adds its phone here (FT-015); going back signs out, and
// the next Google or Apple sign-in returns here. With returning=1 ("I already have an account") it is
// the deck's Welcome back: the same step in other words, with no step counter and "Trouble signing
// in?". Google, Apple and the terms step aside while the keyboard is up, so the number stays in view.
export default function Phone() {
  const { mode = 'sign-in', returning } = useLocalSearchParams<{
    mode?: Mode;
    returning?: string;
  }>();
  const [digits, setDigits] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<AuthProblem | null>(null);

  const [typing, setTyping] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const listeners = [
      Keyboard.addListener('keyboardDidShow', () => setTyping(true)),
      Keyboard.addListener('keyboardDidHide', () => setTyping(false)),
    ];
    return () => listeners.forEach((l) => l.remove());
  }, []);

  const link = (page: 'terms' | 'privacy') => (
    <Text
      key={page}
      variant="legal"
      color="muted"
      accessibilityRole="link"
      onPress={() => openLegal(page)}
    >
      {en.auth[page]}
    </Text>
  );

  const send = async () => {
    setSending(true);
    setError(null);
    const result = await requestCode(digits, mode);
    setSending(false);
    if (result.ok) {
      // A number that already had an account switched to signing in to it (signed out of the
      // unfinished sign-up), so coming back here is a plain sign-in.
      if (result.mode !== mode) router.setParams({ mode: result.mode });
      router.push({
        pathname: '/sms-code',
        params: { phone: digits, sentAt: String(Date.now()), mode: result.mode, returning },
      });
    } else if (result.problem.id === 'A05') {
      // A code was sent moments ago (the person came back from the code screen): go on to it.
      router.push({
        pathname: '/sms-code',
        params: { phone: digits, wait: String(result.problem.retryAfter ?? 60), mode, returning },
      });
    } else {
      setError(result.problem);
    }
  };

  return (
    <>
      <StepScreen
        title={returning ? en.screens.returning : en.screens.phone}
        intro={
          returning
            ? en.auth.returningIntro
            : mode === 'add'
              ? en.auth.addPhoneIntro
              : en.auth.phoneIntro
        }
        step={returning ? undefined : { n: 1, of: SIGN_UP_STEPS }}
        onBack={() => {
          if (mode === 'add') void signOut().then(() => router.replace('/welcome'));
          // After a switch from adding to signing in, nothing is behind this screen.
          else if (router.canGoBack()) router.back();
          else router.replace('/welcome');
        }}
        footer={
          <>
            {mode !== 'add' && !typing && <SocialButtons onProblem={setError} />}
            <Button
              label={en.auth.sendCode}
              onPress={send}
              loading={sending}
              disabled={digits.length < 10}
            />
            {returning && !typing && (
              <Button label={en.auth.trouble} variant="text" onPress={() => setHelp(true)} />
            )}
            {!returning && !typing && (
              <Text variant="legal" color="muted">
                {en.auth.agreement(link('terms'), link('privacy'))}
              </Text>
            )}
          </>
        }
      >
        {error?.show === 'banner' && <Banner kind="error" message={error.message} />}
        <TextField
          type="phone"
          label={en.auth.phoneLabel}
          value={digits}
          onChangeText={(next) => {
            setDigits(next);
            setError(null);
          }}
          error={error?.show === 'inline' ? error.message : undefined}
          returnKeyType="send"
          onSubmitEditing={send}
        />
      </StepScreen>
      <Dialog
        visible={help}
        title={en.auth.trouble}
        body={en.auth.troubleBody}
        primary={{ label: en.ui.close, onPress: () => setHelp(false) }}
        onDismiss={() => setHelp(false)}
      />
    </>
  );
}
