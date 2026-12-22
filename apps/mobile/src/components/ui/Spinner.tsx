import { radius } from '@serious-ish/design-tokens';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '@/theme/useTheme';

// The deck's half ring beside "Reading the code from your messages…". Still with reduce motion on.
const SIZE = 27;
const TURN_MS = 1200;

export function Spinner() {
  const { c } = useTheme();
  const reduce = useReducedMotion();
  const turn = useSharedValue(0);
  useEffect(() => {
    if (!reduce)
      turn.set(withRepeat(withTiming(360, { duration: TURN_MS, easing: Easing.linear }), -1));
  }, [reduce, turn]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));
  return (
    <Animated.View
      style={[styles.ring, { borderTopColor: c.ink, borderRightColor: c.ink }, spin]}
    />
  );
}

const styles = StyleSheet.create({
  ring: {
    width: SIZE,
    height: SIZE,
    borderRadius: radius.pill,
    borderWidth: 2.5,
    borderColor: 'transparent',
  },
});
