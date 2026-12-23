import { deckSpace, depth, radius, space } from '@serious-ish/design-tokens';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { Button } from '@/components/ui/Button';
import { LineIcon } from '@/components/ui/LineIcon';
import { usePresence } from '@/components/ui/presence';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import type { Usage } from '@/lib/usage';
import { useTheme } from '@/theme/useTheme';

import { HEART } from './SwipeButtons';

// B05, a limit reached: the deck's box for used-up likes, with its words for the other two. Its "See
// plans" button comes with the plans themselves (FT-059); until then the box only closes.
export type Limit = 'like' | 'rewind' | 'superlike';

const CORNER = 30;
const BALL = 64;
const GLYPH = 30;
const POP_MS = 260;
const POP_FROM = 0.9;

type Props = { limit: Limit | null; tier: Usage['tier'] | undefined; onClose: () => void };

export function LimitDialog({ limit, tier = 'free', onClose }: Props) {
  const { c } = useTheme();
  const { mounted, progress, move } = usePresence(limit !== null, POP_MS);
  const scrim = useAnimatedStyle(() => ({ opacity: progress.get() }));
  const box = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ scale: move ? POP_FROM + (1 - POP_FROM) * progress.get() : 1 }],
  }));
  // Its words stay while it fades away.
  const [last, setLast] = useState<Limit>('like');
  if (limit && limit !== last) setLast(limit);
  const words = last === 'superlike' && tier !== 'free' ? en.limits.paidSuperlike : en.limits[last];

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.centre}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }, scrim]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={onClose}
            accessible={false}
            importantForAccessibility="no"
          />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal
          style={[styles.box, { backgroundColor: c.raise, boxShadow: depth(c).dialog }, box]}
        >
          <View style={[styles.ball, { backgroundColor: c.surf }]}>
            {last === 'rewind' ? (
              <LineIcon name="rewind" size={GLYPH} color={c.brand} />
            ) : (
              <Svg width={GLYPH} height={GLYPH} viewBox="0 0 24 24" accessible={false}>
                <Path d={HEART} fill={c.brand} />
              </Svg>
            )}
          </View>
          <Text variant="dialogTitle" accessibilityRole="header" style={styles.centred}>
            {words.title}
          </Text>
          <Text variant="dialogBody" color="muted" style={[styles.centred, styles.body]}>
            {words.body}
          </Text>
          <View style={styles.actions}>
            <Button label={en.ui.close} size="dialog" onPress={onClose} />
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  centre: { flex: 1, justifyContent: 'center', paddingHorizontal: space.xl },
  box: {
    alignItems: 'center',
    paddingTop: deckSpace.dialog.top,
    paddingHorizontal: deckSpace.dialog.sides,
    paddingBottom: deckSpace.card,
    borderRadius: CORNER,
  },
  ball: {
    width: BALL,
    height: BALL,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.md,
    borderRadius: radius.pill,
  },
  centred: { textAlign: 'center' },
  body: { maxWidth: 270, marginTop: deckSpace.inline },
  actions: { alignSelf: 'stretch', marginTop: deckSpace.dialog.actions },
});
