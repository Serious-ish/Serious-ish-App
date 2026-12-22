import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';

import { StepScreen } from '@/components/patterns/StepScreen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { SIGN_UP_STEPS } from '@/features/auth/phoneAuth';
import {
  cleanEmail,
  readEmailState,
  requestEmailCode,
  type EmailProblem,
} from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';

// A06 Email (FT-014). A valid email goes to the code screen; an invalid one or one another account
// already uses shows its error under the field (A09, A11). An email still waiting for its code is
// filled back in. Back returns to the name, which is kept.
export default function Email() {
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
    <StepScreen
      title={en.screens.email}
      intro={en.auth.emailIntro}
      step={{ n: 4, of: SIGN_UP_STEPS }}
      onBack={() => router.back()}
      footer={
        <Button
          label={en.auth.sendCode}
          onPress={send}
          loading={sending}
          disabled={email.trim() === ''}
        />
      }
    >
      {error?.show === 'banner' && <Banner kind="error" message={error.message} />}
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
    </StepScreen>
  );
}
