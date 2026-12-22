import { deckSpace, depth, gutter, radius, space } from '@serious-ish/design-tokens';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/ui/Button';
import { Glow } from '@/components/ui/Glow';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// The deck's measurements.
const BAR = 56;
// 32 to the bottom edge, home bar included; more where Android's buttons are taller than that.
const BOTTOM = 32;
const HOME_BAR = 34;
export const bottomSpace = (inset: number, bottom = BOTTOM) =>
  inset <= HOME_BAR ? bottom : inset + space.xs;
const COUNT = 30;
const SKIP = 44;

type Props = {
  title: string;
  intro?: string;
  onBack?: () => void;
  // Which step this is, in the small white pill: beside the back arrow in sign-up, and at the end
  // of the red line on the profile steps.
  step?: { n: number; of: number; line?: boolean };
  onSkip?: () => void;
  // The content takes the height that is left, as on the card preview.
  fill?: boolean;
  // The main button and anything that explains it, pinned above the safe area and the keyboard.
  footer: ReactNode;
  children?: ReactNode;
};

// Every sign-up and profile step (Frontend Specification 04 and 5.8, from the deck): the glow, the
// back arrow and step counter in white pills, a large title with one line of help under it, the
// fields, and one red button at the bottom.
export function StepScreen({
  title,
  intro,
  onBack,
  step,
  onSkip,
  fill = false,
  footer,
  children,
}: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const count = step && en.ui.step(step.n, step.of);
  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow />
      <KeyboardAvoidingView
        style={styles.screen}
        behavior="padding"
        // The footer already clears the home bar, which the keyboard covers.
        keyboardVerticalOffset={space.md - bottomSpace(insets.bottom)}
      >
        <View style={[styles.bar, { marginTop: insets.top }]}>
          {onBack && <BackButton onPress={onBack} />}
          {step?.line && (
            <View style={styles.line}>
              <ProgressBar label={count!} progress={step.n / step.of} />
            </View>
          )}
          {count && (
            <View style={[styles.count, { backgroundColor: c.raise, boxShadow: depth(c).counter }]}>
              <Text variant="counter" control>
                {count}
              </Text>
            </View>
          )}
          {onSkip && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={en.ui.skip}
              onPress={onSkip}
              style={styles.skip}
            >
              <Text variant="skip" control color="muted">
                {en.ui.skip}
              </Text>
            </Pressable>
          )}
        </View>
        <ScrollView
          contentContainerStyle={[styles.body, fill && styles.fill]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.heading}>
            <Text variant="h1" accessibilityRole="header">
              {title}
            </Text>
            {intro && (
              <Text variant="intro" color="muted">
                {intro}
              </Text>
            )}
          </View>
          {children}
        </ScrollView>
        <View style={[styles.footer, { paddingBottom: bottomSpace(insets.bottom) }]}>{footer}</View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: {
    minHeight: BAR,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: gutter,
  },
  line: { flex: 1 },
  count: {
    minHeight: COUNT,
    justifyContent: 'center',
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
  },
  skip: {
    minHeight: SKIP,
    justifyContent: 'center',
    paddingHorizontal: space.sm,
    marginRight: -space.xs,
  },
  body: {
    paddingHorizontal: gutter,
    paddingTop: space.xxs,
    // Room for the last card's shadow, which the scroll view would cut off.
    paddingBottom: space.xl,
    gap: deckSpace.fields,
  },
  fill: { flexGrow: 1, paddingBottom: 0 },
  // 16 under the heading, where fields are 15 apart.
  heading: { gap: deckSpace.footer.gap, marginBottom: space.md - deckSpace.fields },
  footer: {
    paddingHorizontal: gutter,
    paddingTop: deckSpace.footer.top,
    gap: deckSpace.footer.gap,
  },
});
