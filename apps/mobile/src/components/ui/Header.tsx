import { border, space } from '@serious-ish/design-tokens';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme/useTheme';

import { BackButton } from './Button';
import { Text } from './Text';

// 5.7 Header: 56 high. Top-level screens have a large title (Heading 1); detail screens have a back
// arrow and a centred Heading 3. Clear, so the screen's glow shows through; once content scrolls
// under it, it fills with --bg and gains a --line divider. Sign-up and profile steps use StepScreen.
const HEIGHT = 56;

type Props = { title: string; onBack?: () => void; divider?: boolean };

export function Header({ title, onBack, divider = false }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.header,
        { paddingTop: insets.top },
        divider && {
          backgroundColor: c.bg,
          borderBottomWidth: border.divider,
          borderBottomColor: c.line,
        },
      ]}
    >
      <View style={styles.row}>
        {onBack ? (
          <>
            <BackButton onPress={onBack} />
            <Text variant="h3" accessibilityRole="header" numberOfLines={1} style={styles.centred}>
              {title}
            </Text>
            <View style={styles.balance} />
          </>
        ) : (
          <Text variant="h1" accessibilityRole="header" numberOfLines={1}>
            {title}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: space.lg },
  row: { minHeight: HEIGHT, flexDirection: 'row', alignItems: 'center' },
  centred: { flex: 1, textAlign: 'center' },
  // Keeps the title centred against the back button.
  balance: { width: space['4xl'] },
});
