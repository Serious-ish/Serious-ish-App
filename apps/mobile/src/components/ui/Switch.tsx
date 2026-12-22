import { border, deckSpace, depth, onPhotoWhite, radius, space } from '@serious-ish/design-tokens';
import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '@/theme/useTheme';

import { DISABLED_OPACITY, motion } from './constants';
import { FocusRing, useFocusRing } from './focus';
import { Text } from './Text';

// The deck's switch: a 52 by 32 track, green once on, with a white 26-point knob. The row is a
// settings row, at least 56 high, or 84 with a line under the label (the deck adds its padding to 64).
const TRACK = { width: 52, height: 32 };
const THUMB = 26;
const INSET = (TRACK.height - THUMB) / 2;
const TRAVEL = TRACK.width - THUMB - 2 * INSET;
// On Filters the deck draws it a point smaller, red once on, in a row of 80 with 15 at the sides.
const FILTER = { track: { width: 51, height: 31 }, thumb: 27, inset: 2, row: 80 };
const ROW = 56;
const ROW_DETAIL = 84;

type Props = {
  label: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  // A smaller line under the label.
  detail?: string;
  // What turning it on does, for the screen reader.
  hint?: string;
  divider?: boolean;
  filter?: boolean;
};

// Label on the left, switch on the right, the whole row tappable.
export function Switch({
  label,
  value,
  onValueChange,
  disabled = false,
  detail,
  hint,
  divider = false,
  filter = false,
}: Props) {
  const { c } = useTheme();
  const reduce = useReducedMotion();
  const { focused, focusProps } = useFocusRing();
  const travel = filter ? FILTER.track.width - FILTER.thumb - 2 * FILTER.inset : TRAVEL;
  const x = useSharedValue(value ? travel : 0);
  const thumbStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));

  useEffect(() => {
    const to = value ? travel : 0;
    x.set(reduce ? to : withTiming(to, { duration: motion.press }));
  }, [value, reduce, travel, x]);

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      accessibilityHint={hint}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={({ pressed }) => [
        styles.row,
        filter && styles.filterRow,
        {
          minHeight:
            (filter ? FILTER.row : detail === undefined ? ROW : ROW_DETAIL) +
            (divider ? border.divider : 0),
        },
        divider && { borderBottomWidth: border.divider, borderBottomColor: c.line },
        pressed && { backgroundColor: c.sheen },
      ]}
      {...focusProps}
    >
      <View style={[styles.label, disabled && styles.off]}>
        <Text variant="setting" color={disabled ? 'muted' : 'ink'}>
          {label}
        </Text>
        {detail !== undefined && (
          <Text variant="settingNote" color="muted">
            {detail}
          </Text>
        )}
      </View>
      <View
        style={[
          styles.track,
          filter && FILTER.track,
          { backgroundColor: filter ? (value ? c.brand : c.surf) : value ? c.ok : c.line },
          disabled && styles.off,
        ]}
      >
        <Animated.View
          style={[
            styles.thumb,
            filter && styles.filterThumb,
            { backgroundColor: filter ? onPhotoWhite : c.onbrand, boxShadow: depth(c).knob },
            thumbStyle,
          ]}
        />
      </View>
      {focused && <FocusRing radius={0} inside />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.row,
    paddingHorizontal: space.md,
    paddingVertical: deckSpace.inline,
  },
  filterRow: { gap: space.sm, paddingHorizontal: deckSpace.pill, paddingVertical: space.sm },
  label: { flex: 1 },
  off: { opacity: DISABLED_OPACITY },
  track: { ...TRACK, borderRadius: radius.pill },
  thumb: {
    position: 'absolute',
    top: INSET,
    left: INSET,
    width: THUMB,
    height: THUMB,
    borderRadius: radius.pill,
  },
  filterThumb: {
    top: FILTER.inset,
    left: FILTER.inset,
    width: FILTER.thumb,
    height: FILTER.thumb,
  },
});
