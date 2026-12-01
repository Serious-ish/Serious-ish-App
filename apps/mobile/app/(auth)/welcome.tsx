import { space } from '@serious-ish/design-tokens';
import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { openLegal } from '@/lib/legal';
import { useTheme } from '@/theme/useTheme';

// A02 Welcome (FT-013): the wordmark and a one-line headline, centred (Frontend Specification 3.4),
// with "Continue with phone" and links to the Terms and Privacy Policy. Google and Apple join this
// screen in FT-015.
export default function Welcome() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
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
        <Button label={en.auth.continueWithPhone} onPress={() => router.push('/phone')} />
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
  centred: { textAlign: 'center' },
  link: { textDecorationLine: 'underline' },
});
