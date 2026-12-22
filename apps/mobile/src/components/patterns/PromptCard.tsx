import { depth, radius, space } from '@serious-ish/design-tokens';
import { Pressable, StyleSheet, View } from 'react-native';

import { TOUCH } from '@/components/ui/constants';
import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { LinkText } from '@/components/ui/LinkText';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// The deck's prompt card: a tinted card, the question small and grey, the answer in Sora. Used on the prompts step, the card preview
// (FT-027) and the full profile (FT-031); only the member's own cards have Edit, at the top right as
// in the deck.
const CORNER = 22;
const PADDING = 18;

export function PromptCard({
  question,
  answer,
  onEdit,
}: {
  question: string;
  answer: string;
  onEdit?: () => void;
}) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  return (
    <View style={[styles.card, { backgroundColor: c.glass, boxShadow: depth(c).glass }]}>
      <View style={styles.words} accessible accessibilityLabel={`${question}. ${answer}`}>
        <Text variant="promptQuestion" color="muted" style={onEdit && styles.besideEdit}>
          {question}
        </Text>
        <Text variant="promptAnswer">{answer}</Text>
      </View>
      {onEdit && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={en.ui.edit}
          accessibilityHint={question}
          onPress={onEdit}
          style={styles.edit}
          {...focusProps}
        >
          <LinkText small>{en.ui.edit}</LinkText>
          {focused && <FocusRing radius={radius.sm} />}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: CORNER, padding: PADDING },
  words: { gap: space.xs },
  besideEdit: { paddingRight: TOUCH },
  // A full touch area in the card's corner, with the word level with the question.
  edit: {
    position: 'absolute',
    top: 0,
    right: 0,
    minWidth: TOUCH + space.xs,
    minHeight: TOUCH,
    alignItems: 'flex-end',
    paddingTop: PADDING - 1,
    paddingRight: PADDING,
  },
});
