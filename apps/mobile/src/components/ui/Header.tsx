import { border, gutter, space } from '@serious-ish/design-tokens';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme/useTheme';

import { BackButton } from './Button';
import { Text } from './Text';

// 5.7 Header, from the deck: 56 high, a 22-point title; detail screens have the back arrow before it.
// Clear, so the screen's glow shows through; once content scrolls
// under it, it fills with --bg and gains a --line divider. Sign-up and profile steps use StepScreen.
const HEIGHT = 56;

type Props = {
  title: string;
  onBack?: () => void;
  divider?: boolean;
  // After the title, such as the Saved tag.
  trailing?: ReactNode;
};

export function Header({ title, onBack, divider = false, trailing }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.header,
        { paddingTop: insets.top },
        divider && {
          backgroundColor: c.bg,
          borderBottomWidth: border.divider,
          borderBottomColor: c.line,
        },
      ]}
    >
      <View style={[styles.row, onBack && styles.detail]}>
        {onBack && <BackButton onPress={onBack} />}
        <Text variant="title" accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        {trailing}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingRight: space.md },
  row: {
    minHeight: HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    paddingTop: space.xxs,
  },
  // The back arrow starts 6 to the left of its margin, so 16 from the edge.
  detail: { paddingLeft: gutter, paddingBottom: space.xs },
  title: { flex: 1 },
});
