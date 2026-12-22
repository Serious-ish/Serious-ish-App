import { deckSpace, depth, photo, radius, space } from '@serious-ish/design-tokens';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { TOUCH } from './constants';
import { FocusRing, useFocusRing } from './focus';
import { Frost } from './Frost';
import { Text } from './Text';

// The deck: a selectable chip is 38 high (padded to a 48 touch area), white with a soft shadow, and
// red with a red glow once chosen. 5.7: a read-only chip is 32.
const HEIGHT = 38;
const SMALL = { height: 36, padding: deckSpace.pill }; // on Edit profile
const READ_ONLY_HEIGHT = 32;
const slop = (TOUCH - HEIGHT) / 2;

type Props = {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  onPhoto?: boolean;
  small?: boolean;
};

// Without onPress the chip is read-only. The screen reader hears checked or not. The "up to five" rule belongs to the screen that uses them.
// onPhoto (read-only only): a frosted tag over a photo, the same in both themes (2.5).
export function Chip({ label, selected = false, onPress, onPhoto = false, small = false }: Props) {
  const { c, mode } = useTheme();
  const { focused, focusProps } = useFocusRing();

  if (!onPress) {
    return (
      <View style={[styles.readOnly, !onPhoto && { backgroundColor: c.surf }]}>
        {onPhoto && <Frost kind="chip" style={styles.round} />}
        <Text variant="label" control style={onPhoto ? { color: photo.offWhite } : undefined}>
          {label}
        </Text>
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      hitSlop={{ top: slop, bottom: slop }}
      style={({ pressed }) => [
        styles.chip,
        small && styles.small,
        selected
          ? { backgroundColor: pressed ? c.brandh : c.brand, boxShadow: depth(c).small }
          : {
              backgroundColor: pressed ? c.surf : c.raise,
              boxShadow: depth(c)[small ? 'smallChip' : 'chip'],
            },
      ]}
      {...focusProps}
    >
      {({ pressed }) => {
        // Dark: a pressed brand fill takes a --bg label (2.7).
        const tone = selected ? (pressed && mode === 'dark' ? 'bg' : 'onbrand') : 'ink';
        return (
          <>
            <Text variant={small ? 'profileTag' : 'chip'} control color={tone}>
              {label}
            </Text>
            {focused && <FocusRing radius={radius.pill} />}
          </>
        );
      }}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: HEIGHT,
    minWidth: TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
  },
  small: { minHeight: SMALL.height, paddingHorizontal: SMALL.padding },
  round: { borderRadius: radius.pill },
  readOnly: {
    minHeight: READ_ONLY_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
  },
});
