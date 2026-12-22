import { depth, radius } from '@serious-ish/design-tokens';
import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { LineIcon } from './LineIcon';

// The deck's red circle with a plus: 36 on an empty photo tile, 34 on "Pick your first prompt". Edit profile
// draws a smaller, heavier plus (bold).
// Part of something tappable, never a button itself.
export function PlusBadge({ size = 36, bold = false }: { size?: number; bold?: boolean }) {
  const { c } = useTheme();
  return (
    <View
      style={[
        styles.badge,
        { width: size, height: size, backgroundColor: c.brand, boxShadow: depth(c).small },
      ]}
    >
      <LineIcon name={bold ? 'plusBold' : 'plus'} size={bold ? 16 : size / 2} color={c.onbrand} />
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
});
