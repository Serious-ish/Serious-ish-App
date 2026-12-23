import { border, deckSpace, icon, space } from '@serious-ish/design-tokens';
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { FocusRing, useFocusRing } from './focus';
import type { Icon } from './icons';
import { LineIcon } from './LineIcon';
import { Text } from './Text';

// The deck's settings row: at least 56 high, 16 padding, icon or avatar on the left, a chevron when
// tappable, a --sheen fill when pressed, and a full-width divider.
const HEIGHT = 56;
const TALL = 64;
const CHEVRON = 16;

type Props = {
  label: string;
  // A smaller line under the label.
  note?: string;
  // Read instead of the note, where the note's dots would be read one by one.
  noteLabel?: string;
  value?: string;
  icon?: Icon;
  // An avatar or other leading element instead of an icon.
  leading?: ReactNode;
  onPress?: () => void;
  divider?: boolean;
  tall?: boolean;
  loading?: boolean;
  disabled?: boolean;
};

export function ListRow({
  label,
  note,
  noteLabel = note,
  value,
  icon: Glyph,
  leading,
  onPress,
  divider = false,
  tall = false,
  loading = false,
  disabled = false,
}: Props) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  const body = (
    <>
      {Glyph && <Glyph size={icon.sm} color={c.ink} />}
      {leading}
      <View style={styles.label}>
        <Text variant="setting">{label}</Text>
        {note !== undefined && (
          <Text variant="settingNote" color="muted">
            {note}
          </Text>
        )}
      </View>
      {value !== undefined && (
        <Text variant="setting" color="muted">
          {value}
        </Text>
      )}
      {onPress && (
        <View style={styles.chevron}>
          {loading ? (
            <ActivityIndicator size={CHEVRON} color={c.muted} />
          ) : (
            <LineIcon name="next" size={CHEVRON} color={c.muted} />
          )}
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
      accessibilityLabel={[label, noteLabel, value].filter(Boolean).join(', ')}
      accessibilityState={{ disabled, busy: loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        tall && styles.tall,
        // The deck's line is part of the row's height, so what is above it sits half of it higher.
        tall && divider && { paddingBottom: border.divider },
        pressed && { backgroundColor: c.sheen },
      ]}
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
  tall: { minHeight: TALL },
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
