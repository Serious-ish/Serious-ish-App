import { contactBall, gutter, photo, radius, space } from '@serious-ish/design-tokens';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { bottomSpace } from '@/components/patterns/StepScreen';
import { BackButton } from '@/components/ui/Button';
import { Glow } from '@/components/ui/Glow';
import { LineIcon } from '@/components/ui/LineIcon';
import { Text } from '@/components/ui/Text';
import { useTheme } from '@/theme/useTheme';

// The deck's measurements.
const BALL = 64;
const ICON = { shield: 28, lock: 26 };
const TITLE_TOP = 18;
const INTRO = { top: 10, width: 300 };
const BODY = 6;
const BOTTOM = 28;

type Props = {
  icon?: 'shield' | 'lock';
  // The grey first line and the black second one.
  lead: string;
  title: string;
  intro?: string;
  onBack: () => void;
  // Above the heading: what went wrong, or what was changed.
  banner?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

// The frame of the three contact screens: the back arrow, a red ball, a centred heading in two lines,
// and one button at the bottom.
export function ContactScreen({
  icon,
  lead,
  title,
  intro,
  onBack,
  banner,
  footer,
  children,
}: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const bottom = bottomSpace(insets.bottom, BOTTOM);
  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow contact />
      <KeyboardAvoidingView
        style={styles.screen}
        behavior="padding"
        // The bottom space already clears the home bar, which the keyboard covers.
        keyboardVerticalOffset={space.md - bottom}
      >
        <View style={[styles.bar, { paddingTop: insets.top + space.xxs }]}>
          <BackButton onPress={onBack} />
        </View>
        <ScrollView
          contentContainerStyle={[styles.body, { paddingBottom: bottom }]}
          keyboardShouldPersistTaps="handled"
        >
          {banner && <View style={styles.banner}>{banner}</View>}
          {icon && (
            <View
              style={[
                styles.ball,
                {
                  experimental_backgroundImage: contactBall.fill,
                  boxShadow: contactBall.glow,
                },
              ]}
            >
              <LineIcon name={icon} size={ICON[icon]} color={photo.offWhite} weight={1.9} />
            </View>
          )}
          <View style={styles.title} accessible accessibilityRole="header">
            <Text variant="pageLead" color="muted" style={styles.centre}>
              {lead}
            </Text>
            <Text variant="pageTitle" style={styles.centre}>
              {title}
            </Text>
          </View>
          {intro && (
            <Text variant="pageIntro" color="muted" style={[styles.centre, styles.intro]}>
              {intro}
            </Text>
          )}
          {children}
          {footer && <View style={styles.footer}>{footer}</View>}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  // The back arrow starts 6 to the left of its margin, so 16 from the edge.
  bar: { paddingLeft: gutter },
  body: { flexGrow: 1, paddingTop: BODY, paddingHorizontal: space.lg },
  banner: { paddingBottom: space.md },
  ball: {
    width: BALL,
    height: BALL,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  title: { marginTop: TITLE_TOP },
  centre: { textAlign: 'center' },
  intro: { alignSelf: 'center', marginTop: INTRO.top, maxWidth: INTRO.width },
  // At the bottom when there is room, and never closer than 24.
  footer: { flexGrow: 1, justifyContent: 'flex-end', paddingTop: space.xl },
});
