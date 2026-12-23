import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { CodeInput } from '@/components/ui/CodeInput';
import { formatPhone } from '@/components/ui/TextField';
import { AskRow } from '@/features/auth/AskRow';
import { RESEND_GAP_S } from '@/features/auth/phoneAuth';
import { useCountdown } from '@/features/auth/useCountdown';
import {
  checkContactCode,
  contactKeys,
  readContact,
  sendContactCode,
  type Channel,
  type ContactProblem,
} from '@/features/contact/contact';
import { ContactScreen } from '@/features/contact/ContactScreen';
import { en } from '@/i18n/en';

const t = en.contact;
const BOXES_TOP = 28;
const RESEND_TOP = 18;

// The code for either step (FT-066). Without a value it went to the phone or email on the account, and
// the right one opens the form. With one it went to the new phone or email, and the right one changes
// it. thenEmail: both were edited, so the new email's code comes next.
export default function ContactCode() {
  const {
    channel,
    value = null,
    thenEmail,
    wait,
  } = useLocalSearchParams<{
    channel: Channel;
    value?: string;
    thenEmail?: string;
    wait?: string;
  }>();
  const contact = useQuery({ queryKey: contactKeys.mine, queryFn: readContact });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'checking' | 'resending' | null>(null);
  const [resent, setResent] = useState(false);
  const [problem, setProblem] = useState<ContactProblem | null>(null);
  const [left, restart] = useCountdown(Number(wait) || RESEND_GAP_S);
  const checked = useRef('');

  const target = { channel, value };
  const to = value ?? contact.data?.[channel] ?? '';

  const failed = (next: ContactProblem) => {
    if (next.proof) {
      router.dismissTo({ pathname: '/contact-info', params: { expired: '1' } });
      return;
    }
    setProblem(next);
  };

  const check = async (entered: string) => {
    // A suggested code can arrive twice (autofill, then the change event); check it once.
    if (busy || entered === checked.current) return;
    checked.current = entered;
    setBusy('checking');
    setProblem(null);
    const result = await checkContactCode(target, entered);
    if (!result.ok) {
      setBusy(null);
      failed(result.problem);
      return;
    }
    if (value === null) {
      // The form takes the place of both screens, so Back leaves for the Profile tab.
      router.dismiss();
      router.replace('/contact-info/edit');
      return;
    }
    if (thenEmail) {
      const next = await sendContactCode({ channel: 'email', value: thenEmail });
      if (next.ok || next.problem.wait !== null) {
        router.replace({
          pathname: '/contact-info/code',
          params: {
            channel: 'email',
            value: thenEmail,
            ...(!next.ok && { wait: String(next.problem.wait) }),
          },
        });
        return;
      }
      // The phone is changed. The form still holds the new email, and Save says what is wrong with it.
    }
    router.dismissTo({ pathname: '/contact-info/edit', params: { changed: channel } });
  };

  const resend = async () => {
    setBusy('resending');
    setProblem(null);
    const result = await sendContactCode(target);
    setBusy(null);
    if (result.ok) {
      setResent(true);
      setCode('');
      checked.current = '';
      restart(RESEND_GAP_S);
    } else {
      if (result.problem.wait !== null) restart(result.problem.wait);
      failed(result.problem);
    }
  };

  return (
    <ContactScreen
      icon="lock"
      lead={t.enter}
      title={t.sixDigits}
      intro={t.sentTo(channel === 'phone' ? t.phone(formatPhone(to)) : to)}
      onBack={() => router.back()}
      banner={problem && !problem.inline && <Banner kind="error" message={problem.message} />}
      footer={
        <Button
          size="save"
          label={en.auth.verify}
          onPress={() => void check(code)}
          loading={busy === 'checking'}
          disabled={code.length < 6}
        />
      }
    >
      <View style={styles.boxes}>
        <CodeInput
          outlined
          label={en.auth.codeLabel}
          value={code}
          onChangeText={(next) => {
            setCode(next);
            if (next.length < 6) checked.current = '';
            setProblem(null);
          }}
          onComplete={(entered) => void check(entered)}
          error={problem?.inline ? problem.message : undefined}
          autoFocus
        />
      </View>
      <View style={styles.resend}>
        <AskRow
          ask={t.didntGetIt}
          label={left === 0 ? en.auth.resend : resent ? t.sentAgain : en.auth.resendIn(left)}
          onPress={() => void resend()}
          loading={busy === 'resending'}
          disabled={left > 0}
        />
      </View>
    </ContactScreen>
  );
}

const styles = StyleSheet.create({
  boxes: { marginTop: BOXES_TOP },
  resend: { alignSelf: 'center', marginTop: RESEND_TOP },
});
