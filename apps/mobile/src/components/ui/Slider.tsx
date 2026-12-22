import { border, radius, sliderTrack, space } from '@serious-ish/design-tokens';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';

import { useTheme } from '@/theme/useTheme';

import { TOUCH } from './constants';
import { Text } from './Text';

// The deck's slider, from Filters: a small word, then an outlined 8-point track filled to a 16-point
// dot. Dragging anywhere along the track moves the dot, so nobody has to hit it.
const ROW = 20;
const NAME = 58;
const TRACK = 8;
const THUMB = 16;
const SIDE = 2; // the deck's space at each end of the track
const NEAR = 6; // half the gap to the next slider
const SLOP = TOUCH - ROW;
// Sideways before it moves, so a scroll that starts here still scrolls.
const START = 4;

type Props = {
  // The word before the track, and the whole name for the screen reader.
  name: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
  // The value in words, e.g. "50 km".
  text: string;
  // One of two close together: its 48-point touch area grows away from the other.
  pair?: 'upper' | 'lower';
};

export function Slider({ name, label, min, max, value, onChange, text, pair }: Props) {
  const { c, mode } = useTheme();
  const above = pair === 'upper' ? SLOP - NEAR : pair === 'lower' ? NEAR : SLOP / 2;
  const track = sliderTrack[mode];
  const [width, setWidth] = useState(0);
  const start = useRef(value);
  const travel = width - THUMB;
  const x = travel > 0 ? ((value - min) / (max - min)) * travel : 0;

  const move = (to: number) => {
    const next = Math.min(max, Math.max(min, Math.round(to)));
    if (next !== value) onChange(next);
  };
  const pan = usePanGesture({
    runOnJS: true,
    activeOffsetX: [-START, START],
    onBegin: () => {
      start.current = value;
    },
    onUpdate: (e) => {
      if (travel > 0) move(start.current + (e.translationX * (max - min)) / travel);
    },
  });

  return (
    <View style={styles.row}>
      <Text
        variant="fieldLabel"
        color="muted"
        style={styles.name}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        {name}
      </Text>
      <GestureDetector gesture={pan}>
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityValue={{ min, max, now: value, text }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) =>
            move(value + (e.nativeEvent.actionName === 'increment' ? 1 : -1))
          }
          hitSlop={{ top: above, bottom: SLOP - above }}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          style={styles.area}
        >
          <View style={[styles.track, { backgroundColor: track.empty, borderColor: track.edge }]} />
          <View
            style={[
              styles.track,
              styles.filled,
              { width: x + THUMB / 2, backgroundColor: c.ink, borderColor: track.filledEdge },
            ]}
          />
          <View style={[styles.thumb, { left: x, backgroundColor: c.ink }]} />
        </View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { height: ROW, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  name: { width: NAME },
  area: { flex: 1, height: ROW, marginHorizontal: SIDE, justifyContent: 'center' },
  track: { height: TRACK, borderWidth: border.divider, borderRadius: radius.pill },
  filled: {
    position: 'absolute',
    left: 0,
    borderRightWidth: 0,
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
  },
  thumb: { position: 'absolute', width: THUMB, height: THUMB, borderRadius: radius.pill },
});
