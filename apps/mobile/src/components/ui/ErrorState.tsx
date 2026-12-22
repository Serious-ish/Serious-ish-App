import { icon, space } from '@serious-ish/design-tokens';
import { useEffect } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';

import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import { Button } from './Button';
import { WarningCircleIcon } from './icons';
import { Text } from './Text';

type Props = {
  // From describeError(): the catalogue's message, never server text.
  message: string;
  onRetry?: () => void;
  // When the button does something else, such as going back.
  retryLabel?: string;
  // The crash report's short reference (error G08 only), so support can find it.
  reference?: string;
};

// 5.6 Inline error state: a full-screen state for a screen that cannot load. Icon 48, the message
// in Heading 3 and one primary button, "Try again". Announced without moving focus (6.2).
export function ErrorState({ message, onRetry, retryLabel = en.ui.tryAgain, reference }: Props) {
  const { c } = useTheme();
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message);
  }, [message]);

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]} accessibilityLiveRegion="assertive">
      <WarningCircleIcon size={icon.empty} color={c.err} />
      <Text variant="h3" style={styles.message}>
        {message}
      </Text>
      {reference && (
        <Text variant="caption" color="muted" selectable>
          {en.ui.reference(reference)}
        </Text>
      )}
      {onRetry && <Button label={retryLabel} onPress={onRetry} />}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
  },
  message: { textAlign: 'center' },
});
