import { border, deckSpace, icon, space } from '@serious-ish/design-tokens';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { FocusRing, useFocusRing } from './focus';
import type { Icon } from './icons';
import { LineIcon } from './LineIcon';
import { Text } from './Text';

// The deck's settings row: at least 56 high, 16 padding, icon or avatar on the left, a chevron when
// tappable, a --sheen fill when pressed, and a full-width divider.
const HEIGHT = 56;
const CHEVRON = 16;

type Props = {
  label: string;
  value?: string;
  icon?: Icon;
  // An avatar or other leading element instead of an icon.
  leading?: ReactNode;
  onPress?: () => void;
  divider?: boolean;
};

export function ListRow({ label, value, icon: Glyph, leading, onPress, divider = false }: Props) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  const body = (
    <>
      {Glyph && <Glyph size={icon.sm} color={c.ink} />}
      {leading}
      <Text variant="setting" style={styles.label}>
        {label}
      </Text>
      {value !== undefined && (
        <Text variant="setting" color="muted">
          {value}
        </Text>
      )}
      {onPress && (
        <View style={styles.chevron}>
          <LineIcon name="next" size={CHEVRON} color={c.muted} />
        </View>
      )}
      {divider && <View style={[styles.divider, { backgroundColor: c.line }]} />}
      {focused && <FocusRing radius={0} inside />}
    </>
  );

  if (!onPress) return <View style={styles.row}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value !== undefined ? `${label}, ${value}` : label}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: c.sheen }]}
      {...focusProps}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.row,
    paddingHorizontal: space.md,
  },
  label: { flex: 1 },
  chevron: { opacity: 0.7 },
  divider: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: border.divider,
  },
});
