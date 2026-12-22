import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { Text } from './Text';

// The deck's underlined words. Its line sits 3 below the letters, which React Native's own
// underline can't do, so the line is drawn. One line of text only.
export function LinkText({ children, small = false }: { children: string; small?: boolean }) {
  const { c } = useTheme();
  return (
    <View>
      <Text variant={small ? 'edit' : 'noteLink'} control>
        {children}
      </Text>
      <View style={[styles.line, small && styles.low, { backgroundColor: c.ink }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  line: { position: 'absolute', left: 0, right: 0, bottom: 1, height: 1 },
  low: { bottom: -1 },
});
