import { border, space } from '@serious-ish/design-tokens';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { FocusRing, useFocusRing } from './focus';
import { LineIcon } from './LineIcon';
import { Text } from './Text';

// The deck's checkbox row ("I’m currently studying here"): a 24 square, then the words.
const BOX = 24;
const CORNER = 7;
const ROW = 44;
const GAP = 11;
const TICK = 14;

type Props = { label: string; value: boolean; onValueChange: (value: boolean) => void };

export function Checkbox({ label, value, onValueChange }: Props) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      hitSlop={{ top: 2, bottom: 2 }}
      style={styles.row}
      {...focusProps}
    >
      <View
        style={[
          styles.box,
          value
            ? { backgroundColor: c.brand }
            : { backgroundColor: c.bg, borderWidth: border.control, borderColor: c.muted },
        ]}
      >
        {value && <LineIcon name="check" size={TICK} color={c.onbrand} />}
      </View>
      <Text variant="row" style={styles.label}>
        {label}
      </Text>
      {focused && <FocusRing radius={CORNER} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: ROW,
    flexDirection: 'row',
    alignItems: 'center',
    gap: GAP,
    marginTop: -space.xxs,
  },
  box: {
    width: BOX,
    height: BOX,
    borderRadius: CORNER,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { flex: 1 },
});
