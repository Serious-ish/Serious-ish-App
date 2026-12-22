import { deckSpace, depth, space } from '@serious-ish/design-tokens';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui/Text';
import { useTheme } from '@/theme/useTheme';

const CORNER = 22;

// The deck's settings card: a small title over a tinted card of full-width rows.
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View>
      {title && (
        <Text variant="h3" accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
      )}
      {/* The shadow sits outside the part that clips the rows to the corners. */}
      <View style={[styles.card, { backgroundColor: c.glass, boxShadow: depth(c).section }]}>
        <View style={styles.rows}>{children}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { paddingTop: space.xl, paddingBottom: deckSpace.inline, paddingHorizontal: space.xxs },
  card: { borderRadius: CORNER },
  rows: { borderRadius: CORNER, overflow: 'hidden' },
});
