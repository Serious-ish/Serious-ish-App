import { onPhotoWhite, radius } from '@serious-ish/design-tokens';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import type { Allowance } from '@/lib/usage';
import { useTheme } from '@/theme/useTheme';

// The deck's small count on Rewind and Super like: how many are left, red while there are any.
const SIZE = 14;
const EDGE = 2;

export function AllowanceBadge({ allowance }: { allowance: Allowance | undefined }) {
  const { c } = useTheme();
  if (!allowance) return null;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.badge,
        {
          backgroundColor: allowance.available ? c.brand : c.muted,
          boxShadow: `0 0 0 ${EDGE}px ${c.bg}`,
        },
      ]}
    >
      <Text variant="allowance" allowFontScaling={false} style={styles.words}>
        {allowance.unlimited ? '∞' : allowance.left}
      </Text>
    </View>
  );
}

// The same for a screen reader.
export const withAllowance = (label: string, allowance: Allowance | undefined) =>
  !allowance
    ? label
    : allowance.unlimited
      ? `${label}, ${en.discover.unlimited}`
      : en.discover.left(label, String(allowance.left));

const styles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: -4,
    right: -6,
    minWidth: SIZE,
    height: SIZE,
    alignItems: 'center',
    borderRadius: radius.pill,
  },
  words: { color: onPhotoWhite },
});
