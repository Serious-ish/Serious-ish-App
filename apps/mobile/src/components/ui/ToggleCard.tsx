import { deckSpace, depth, radius, space } from '@serious-ish/design-tokens';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { FocusRing, useFocusRing } from './focus';
import { Text } from './Text';

// The deck's tinted card with a sentence and a pill at the end (screen 20). The pill is red once on.
const CORNER = 22;
const PILL = 36;

type Props = {
  label: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  // The pill's word, off then on.
  words: readonly [string, string];
};

export function ToggleCard({ label, value, onValueChange, words }: Props) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      style={[styles.card, { backgroundColor: c.glass, boxShadow: depth(c).glass }]}
      {...focusProps}
    >
      <Text variant="note" color="muted" style={styles.label}>
        {label}
      </Text>
      <View
        style={[
          styles.pill,
          value
            ? { backgroundColor: c.brand, boxShadow: depth(c).small }
            : { backgroundColor: c.bg, boxShadow: depth(c).field },
        ]}
      >
        <Text variant="buttonS" control color={value ? 'onbrand' : 'ink'}>
          {words[value ? 1 : 0]}
        </Text>
      </View>
      {focused && <FocusRing radius={CORNER} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderRadius: CORNER,
    paddingVertical: space.md,
    paddingHorizontal: deckSpace.card,
  },
  label: { flex: 1 },
  pill: {
    height: PILL,
    paddingHorizontal: deckSpace.pill,
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
});
