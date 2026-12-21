import { radius, space } from '@serious-ish/design-tokens';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/Button';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// 5.5 Prompt card: --surf, radius 16, padding 16; the question as an overline at 70%, the answer in
// body large. Words are --ink in both themes (2.7). Used on the prompts step, the card preview
// (FT-027) and the full profile (FT-031); only the member's own cards have Edit.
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
  return (
    <View style={[styles.card, { backgroundColor: c.surf }]}>
      <View style={styles.words} accessible accessibilityLabel={`${question}. ${answer}`}>
        <Text variant="overline" style={styles.question}>
          {question}
        </Text>
        <Text variant="bodyL">{answer}</Text>
      </View>
      {onEdit && (
        <View style={styles.edit}>
          <Button
            label={en.ui.edit}
            variant="text"
            size="small"
            onPress={onEdit}
            accessibilityHint={question}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.lg, padding: space.md, gap: space.xs },
  words: { gap: space.xs },
  question: { opacity: 0.7 },
  edit: { alignSelf: 'flex-end' },
});
