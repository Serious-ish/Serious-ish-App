import { useQuery } from '@tanstack/react-query';
import { File } from 'expo-file-system';
import { Image as Photo } from 'expo-image';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Svg, { ClipPath, Defs, Image, Path } from 'react-native-svg';

import type { ShownPhoto } from '@/components/patterns/FrostedPhoto';
import { useTheme } from '@/theme/useTheme';

// The two photos on the match screen, each in the deck's heart.
const SIZE = 130;
const HEART =
  'M65 117C65 117 13 84.5 13 49.8A26 26 0 0 1 65 32.5a26 26 0 0 1 52 17.3c0 34.7-52 67.2-52 67.2Z';
const OVERLAP = -18;
const RING = 4;
// Where the photo sits, top to bottom, when it is taller than its place.
const FOCUS = 0.18;
// Sharp on any phone at this size.
const PIXELS = SIZE * 6;

// They pop in, tilting: past their place, then back to it.
const EASE = Easing.bezier(0.22, 0.61, 0.36, 1);
const POP_MS = 500;
const TURN_AT = 0.6;
const FADE_MS = 240;

type Props = { mine: ShownPhoto | undefined; theirs: ShownPhoto | undefined };

export function Hearts({ mine, theirs }: Props) {
  return (
    <View style={styles.row}>
      <Heart photo={mine} side={-1} />
      <Heart photo={theirs} side={1} />
    </View>
  );
}

// Cut from the copy the phone already has. An SVG picture can't use that copy, or place it by FOCUS.
async function cutSquare({ id, url }: ShownPhoto) {
  const whole = await Photo.loadAsync(
    { uri: url!, cacheKey: id },
    { maxWidth: PIXELS, maxHeight: PIXELS },
  );
  const side = Math.min(whole.width, whole.height);
  const square = await ImageManipulator.manipulate(whole)
    .crop({
      originX: Math.floor((whole.width - side) / 2),
      originY: Math.floor((whole.height - side) * FOCUS),
      width: side,
      height: side,
    })
    .renderAsync();
  const saved = await square.saveAsync({ base64: true, compress: 0.9, format: SaveFormat.JPEG });
  new File(saved.uri).delete();
  return `data:image/jpeg;base64,${saved.base64}`;
}

function Heart({ photo, side }: { photo: ShownPhoto | undefined; side: -1 | 1 }) {
  const { c } = useTheme();
  const reduce = useReducedMotion();
  const { data: picture } = useQuery({
    queryKey: ['heart-photo', photo?.id],
    queryFn: () => cutSquare(photo!),
    enabled: Boolean(photo?.url),
    staleTime: Infinity,
  });

  const pop = useSharedValue(reduce ? 1 : 0);
  const fade = useSharedValue(0);
  useEffect(() => {
    fade.set(withTiming(1, { duration: reduce ? FADE_MS : POP_MS, easing: EASE }));
    if (reduce) return;
    pop.set(
      withSequence(
        withTiming(TURN_AT, { duration: POP_MS * TURN_AT, easing: EASE }),
        withTiming(1, { duration: POP_MS * (1 - TURN_AT), easing: EASE }),
      ),
    );
  }, [fade, pop, reduce]);
  const pose = useAnimatedStyle(() => ({
    opacity: fade.get(),
    transform: [
      { rotate: `${side * interpolate(pop.get(), [0, TURN_AT, 1], [14, 8, 10])}deg` },
      { scale: interpolate(pop.get(), [0, TURN_AT, 1], [0.7, 1.04, 1]) },
    ],
  }));

  const clip = `heart-photo-${side}`;
  return (
    <Animated.View style={[side < 0 ? styles.left : styles.right, pose]}>
      <Svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} accessible={false}>
        <Defs>
          <ClipPath id={clip}>
            <Path d={HEART} />
          </ClipPath>
        </Defs>
        <Path d={HEART} fill={c.surf} />
        {picture && (
          <Image href={{ uri: picture }} width={SIZE} height={SIZE} clipPath={`url(#${clip})`} />
        )}
        <Path d={HEART} fill="none" stroke={c.raise} strokeWidth={RING} />
      </Svg>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  left: { marginRight: OVERLAP },
  right: { marginLeft: OVERLAP },
});
