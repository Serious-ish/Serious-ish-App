import { deckSpace, depth, space } from '@serious-ish/design-tokens';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/Text';
import { useTheme } from '@/theme/useTheme';

// The deck's tinted card with an icon and a line of help: "Reading the code from your messages…",
// "Hold a photo to lift it…".
const CORNER = 22;
const PADDING = 14;

type Props = { icon: ReactNode; text: string; variant?: 'note' | 'noteL'; wide?: boolean };

export function HintCard({ icon, text, variant = 'note', wide = false }: Props) {
  const { c } = useTheme();
  return (
    <View
      style={[
        styles.card,
        styles[wide ? 'noteL' : variant],
        { backgroundColor: c.glass, boxShadow: depth(c).glass },
      ]}
    >
      {icon}
      <Text variant={variant} style={styles.text}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: CORNER,
    paddingVertical: PADDING,
    paddingHorizontal: space.md,
  },
  note: { gap: deckSpace.inline },
  noteL: { gap: deckSpace.cards },
  text: { flex: 1 },
});
