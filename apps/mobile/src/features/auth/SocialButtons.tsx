import { border, depth, googleLogo, radius, space } from '@serious-ish/design-tokens';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import type { AuthProblem } from './phoneAuth';
import { appleAvailable, googleAvailable, signInWith, type Provider } from './socialAuth';

// "or continue with" and the deck's white pills, Google then Apple (FT-015; Eventbrite is Phase 2,
// FE-14). Each shows only where it works: Apple on iPhone, Google in a build that has its client ID.
// Closing a sheet shows nothing (A12); a failure is handed to the screen (A13). Once signed in, the
// status gate opens the next screen.
const HEIGHT = 52;
const LOGO = 22;
const GAP = 9;

export function SocialButtons({ onProblem }: { onProblem: (problem: AuthProblem | null) => void }) {
  const { c } = useTheme();
  const [apple, setApple] = useState(false);
  const [busy, setBusy] = useState<Provider | null>(null);
  const google = googleAvailable();

  useEffect(() => {
    void appleAvailable().then(setApple);
  }, []);

  const signIn = async (provider: Provider) => {
    if (busy) return;
    setBusy(provider);
    onProblem(null);
    onProblem(await signInWith(provider));
    setBusy(null);
  };

  if (!apple && !google) return null;
  const pill = (provider: Provider, label: string, logo: ReactNode) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: busy === provider, disabled: busy === provider }}
      disabled={busy === provider}
      onPress={() => void signIn(provider)}
      style={({ pressed }) => [
        styles.pill,
        { backgroundColor: pressed ? c.surf : c.raise, boxShadow: depth(c).pill },
      ]}
    >
      {busy === provider ? <ActivityIndicator color={c.ink} /> : logo}
    </Pressable>
  );
  return (
    <View style={styles.block}>
      <View style={styles.or}>
        <View style={[styles.rule, { backgroundColor: c.line }]} />
        <Text variant="hint" color="muted">
          {en.auth.orContinueWith}
        </Text>
        <View style={[styles.rule, { backgroundColor: c.line }]} />
      </View>
      <View style={styles.pills}>
        {google && pill('google', en.auth.continueWithGoogle, <GoogleLogo />)}
        {apple && pill('apple', en.auth.continueWithApple, <AppleLogo color={c.ink} />)}
      </View>
    </View>
  );
}

function GoogleLogo() {
  return (
    <Svg width={LOGO} height={LOGO} viewBox="0 0 48 48" accessible={false}>
      <Path
        fill={googleLogo.yellow}
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <Path
        fill={googleLogo.red}
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <Path
        fill={googleLogo.green}
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <Path
        fill={googleLogo.blue}
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </Svg>
  );
}

function AppleLogo({ color }: { color: string }) {
  return (
    <Svg width={LOGO} height={LOGO} viewBox="0 0 24 24" accessible={false} style={styles.apple}>
      <Path
        fill={color}
        d="M16.37 12.6c-.02-2.3 1.88-3.4 1.97-3.46-1.07-1.57-2.74-1.78-3.33-1.8-1.42-.15-2.77.83-3.49.83-.72 0-1.83-.81-3.01-.79-1.55.02-2.98.9-3.78 2.29-1.61 2.8-.41 6.94 1.16 9.21.77 1.11 1.68 2.36 2.88 2.31 1.16-.05 1.59-.75 2.99-.75 1.4 0 1.79.75 3.01.72 1.24-.02 2.03-1.13 2.79-2.25.88-1.29 1.24-2.53 1.26-2.6-.03-.01-2.42-.93-2.45-3.71zM14.08 5.85c.64-.77 1.07-1.85.95-2.92-.92.04-2.03.61-2.69 1.38-.59.68-1.11 1.77-.97 2.82 1.02.08 2.07-.52 2.71-1.28z"
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  block: { gap: GAP, paddingBottom: space.xxs },
  or: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingBottom: space.xs - 2 },
  rule: { flex: 1, height: border.divider },
  pills: { flexDirection: 'row', gap: GAP },
  pill: {
    flex: 1,
    height: HEIGHT,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  apple: { marginTop: -2 },
});
