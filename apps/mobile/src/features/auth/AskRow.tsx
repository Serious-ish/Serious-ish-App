import { space } from '@serious-ish/design-tokens';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { LinkText } from '@/components/ui/LinkText';
import { Text } from '@/components/ui/Text';
import { useTheme } from '@/theme/useTheme';

type Props = {
  ask: string;
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  /** Drawn without the underline, as one grey sentence. The deck does this for "Change email". */
  plain?: boolean;
};

// "Wrong Number? Change Phone Number": the question in grey, then an underlined link. While it can't
// be used yet ("Resend in 0:24") the link is plain grey too, as the deck draws it.
export function AskRow({
  ask,
  label,
  onPress,
  loading = false,
  disabled = false,
  plain = disabled,
}: Props) {
  const { c } = useTheme();
  return (
    <View style={[styles.row, plain && styles.oneSentence]}>
      <Text variant="noteL" color="muted">
        {ask}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled, busy: loading }}
        disabled={disabled || loading}
        onPress={onPress}
        hitSlop={space.sm}
      >
        {loading ? (
          <ActivityIndicator color={c.ink} />
        ) : plain ? (
          <Text variant="noteL" color="muted">
            {label}
          </Text>
        ) : (
          <LinkText>{label}</LinkText>
        )}
      </Pressable>
    </View>
  );
}

const ASK_GAP = 6;

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: ASK_GAP },
  oneSentence: { columnGap: ASK_GAP / 2 },
});
