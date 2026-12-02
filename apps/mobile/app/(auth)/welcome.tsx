import { space } from '@serious-ish/design-tokens';
import * as AppleAuthentication from 'expo-apple-authentication';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { GoogleButton, SOCIAL_HEIGHT } from '@/features/auth/GoogleButton';
import type { AuthProblem } from '@/features/auth/phoneAuth';
import {
  appleAvailable,
  googleAvailable,
  signInWith,
  type Provider,
} from '@/features/auth/socialAuth';
import { en } from '@/i18n/en';
import { openLegal } from '@/lib/legal';
import { useTheme } from '@/theme/useTheme';

// A02 Welcome (FT-013, FT-015): the wordmark and a one-line headline, centred (Frontend
// Specification 3.4), with "Continue with phone", Apple (iPhone only) and Google, and links to the
// Terms and Privacy Policy. Closing the Apple or Google sheet shows nothing (A12); a failure shows
// A13 above the buttons. Once signed in, the status gate opens the next screen.
export default function Welcome() {
  const { c, mode } = useTheme();
  const insets = useSafeAreaInsets();
  const [apple, setApple] = useState(false);
  const [busy, setBusy] = useState<Provider | null>(null);
  const [problem, setProblem] = useState<AuthProblem | null>(null);

  useEffect(() => {
    void appleAvailable().then(setApple);
  }, []);

  const signIn = async (provider: Provider) => {
    if (busy) return;
    setBusy(provider);
    setProblem(null);
    setProblem(await signInWith(provider));
    setBusy(null);
  };

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: c.bg,
          paddingTop: insets.top + space['5xl'],
          paddingBottom: insets.bottom + space.lg,
        },
      ]}
    >
      <View style={styles.headline}>
        <Text variant="displayL" accessibilityRole="header" style={styles.centred}>
          {en.auth.wordmark}
        </Text>
        <Text variant="bodyL" color="muted" style={styles.centred}>
          {en.auth.tagline}
        </Text>
      </View>
      <View style={styles.actions}>
        {problem && <Banner kind="error" message={problem.message} />}
        <Button label={en.auth.continueWithPhone} onPress={() => router.push('/phone')} />
        {apple && (
          <AppleAuthentication.AppleAuthenticationButton
            // Apple's rules: black on light screens, white on dark. A new key redraws it when the
            // theme changes, which the native button doesn't do by itself.
            key={mode}
            buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
            buttonStyle={
              mode === 'dark'
                ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
            }
            cornerRadius={SOCIAL_HEIGHT / 2}
            style={styles.apple}
            onPress={() => signIn('apple')}
          />
        )}
        {googleAvailable() && (
          <GoogleButton busy={busy === 'google'} onPress={() => signIn('google')} />
        )}
        <Text variant="caption" color="muted" style={styles.centred}>
          {en.auth.agreement(
            <Text
              key="terms"
              variant="caption"
              style={styles.link}
              accessibilityRole="link"
              onPress={() => openLegal('terms')}
            >
              {en.auth.terms}
            </Text>,
            <Text
              key="privacy"
              variant="caption"
              style={styles.link}
              accessibilityRole="link"
              onPress={() => openLegal('privacy')}
            >
              {en.auth.privacy}
            </Text>,
          )}
        </Text>
        {__DEV__ && (
          <Button
            label="Component gallery"
            variant="secondary"
            size="medium"
            onPress={() => router.push('/gallery')}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: space.lg, justifyContent: 'space-between' },
  headline: { gap: space.sm },
  actions: { gap: space.md },
  apple: { height: SOCIAL_HEIGHT },
  centred: { textAlign: 'center' },
  link: { textDecorationLine: 'underline' },
});
