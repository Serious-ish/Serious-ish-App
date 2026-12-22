import {
  deckSpace,
  onCard,
  onPhotoWhite,
  photo,
  photoDepth,
  radius,
  space,
} from '@serious-ish/design-tokens';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { FrostedPhoto, usePhotoColours, type ShownPhoto } from '@/components/patterns/FrostedPhoto';
import { motion } from '@/components/ui/constants';
import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { LineIcon } from '@/components/ui/LineIcon';
import { Text } from '@/components/ui/Text';
import { usePhotoLinks } from '@/features/profile/photos';
import { en } from '@/i18n/en';
import type { Allowance } from '@/lib/usage';
import { useTheme } from '@/theme/useTheme';

import { onDecision, type Decision, type FeedCard } from './feed';
import { SwipeButtons, type SwipeAction } from './SwipeButtons';

// One card of the stack, as the deck draws it. The top one follows the finger: right is Like, left is
// Pass, up is Super like, and the buttons do the same. The two behind it only show their photo,
// tilted, so it is ready when their turn comes. All movement runs on the phone's animation thread.
const CORNER = 32;
const FOCUS = 0.22; // where a photo sits, top to bottom
const TAGS = 3;
const PIN = 14;

// The deck's distances.
const SIDE = 105;
const UP = { dy: -110, dx: 90 };
const TURN = { per: 13, most: 16 };
const STAMP = { side: 24, up: 40, over: 80 };
const AWAY = { x: 520, y: -760 };
const FLY_MS = 250;
const SETTLE_MS = 240;
const PROFILE_CLOSES_MS = 280;
const BACK = { damping: 18, stiffness: 180 };

const t = en.discover;
const white = { color: onPhotoWhite };

// What a card dropped here means, or null when it goes back.
export function actionAt(dx: number, dy: number): SwipeAction | null {
  'worklet';
  if (dy < UP.dy && Math.abs(dx) < UP.dx) return 'superlike';
  if (dx > SIDE) return 'like';
  if (dx < -SIDE) return 'pass';
  return null;
}

type Props = {
  card: FeedCard;
  // 0 is the top card.
  place: number;
  superlike: Allowance | undefined;
  // It has left the stack: by a choice, or because the member can no longer be seen.
  onGone: (card: FeedCard, action: Decision) => void;
};

export function StackCard({ card, place, superlike, onGone }: Props) {
  const { c } = useTheme();
  const { width } = useWindowDimensions();
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(0);
  const ids = card.photos.map((p) => p.photo_id);
  const { data: links = {} } = usePhotoLinks(ids);
  const photoAt = (i: number): ShownPhoto | undefined => {
    const id = ids[i];
    return id ? { id, url: links[id] } : undefined;
  };
  const top = place === 0;

  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const opacity = useSharedValue(1);
  const depth = useSharedValue(place);
  useEffect(() => {
    depth.set(reduce ? place : withTiming(place, { duration: SETTLE_MS }));
  }, [depth, place, reduce]);

  // One card is one choice, however often it is tapped.
  const leaving = useRef(false);
  const away = Math.max(AWAY.x, width * 1.3);
  const leave = (action: SwipeAction) => {
    if (leaving.current) return;
    leaving.current = true;
    const done = () => onGone(card, action);
    const landed = (finished?: boolean) => {
      'worklet';
      if (finished) runOnJS(done)();
    };
    if (reduce) {
      opacity.set(withTiming(0, { duration: motion.reduced }, landed));
    } else if (action === 'superlike') {
      y.set(withTiming(AWAY.y, { duration: FLY_MS }, landed));
    } else {
      x.set(withTiming(action === 'like' ? away : -away, { duration: FLY_MS }, landed));
    }
  };

  // Pass, Like or Super like on the full profile: the card goes once the profile has faded away.
  const follow = useEffectEvent((decision: Decision) => {
    if (decision === 'gone') onGone(card, decision);
    else leave(decision);
  });
  useEffect(() => {
    let wait: ReturnType<typeof setTimeout>;
    const stop = onDecision(card.member_id, (decision) => {
      wait = setTimeout(() => follow(decision), PROFILE_CLOSES_MS);
    });
    return () => {
      stop();
      clearTimeout(wait);
    };
  }, [card.member_id]);
  const open = () => router.navigate({ pathname: '/member/[id]', params: { id: card.member_id } });

  const pan = usePanGesture({
    enabled: top,
    onUpdate: (e) => {
      'worklet';
      x.set(e.translationX);
      y.set(e.translationY);
    },
    onDeactivate: (e) => {
      'worklet';
      const action = e.canceled ? null : actionAt(e.translationX, e.translationY);
      if (action) {
        runOnJS(leave)(action);
      } else {
        x.set(withSpring(0, BACK));
        y.set(withSpring(0, BACK));
      }
    },
  });

  // Behind: .94 and 4.5 degrees, then .88 and 7 degrees the other way. In between while it comes forward.
  const pose = useAnimatedStyle(() => {
    const d = depth.get();
    const drag = Math.max(-TURN.most, Math.min(TURN.most, x.get() / TURN.per));
    const tilt = d <= 1 ? 4.5 * d : 4.5 - 11.5 * (d - 1);
    return {
      opacity: opacity.get(),
      transform: [
        { translateX: x.get() },
        { translateY: y.get() },
        { scale: 1 - 0.06 * d },
        { translateY: 5 * d },
        { rotate: `${drag + tilt}deg` },
      ],
    };
  });
  // The cards behind are paler: their photo is at 80% and 55% over the empty card.
  const pale = useAnimatedStyle(() => {
    const d = depth.get();
    return { opacity: d <= 1 ? 0.2 * d : 0.2 + 0.25 * (d - 1) };
  });

  const line = [
    card.distance_band ? t.distance[card.distance_band] : card.area_label,
    card.answers.job_title,
  ].filter(Boolean) as string[];
  const intent = en.profile.options[card.relationship_intent] ?? card.relationship_intent;
  const tags = [...card.interests.slice(0, TAGS), intent];
  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        pointerEvents={top ? 'auto' : 'none'}
        accessibilityElementsHidden={!top}
        importantForAccessibility={top ? 'auto' : 'no-hide-descendants'}
        style={[styles.card, { boxShadow: top ? photoDepth.top : photoDepth.behind }, pose]}
      >
        <FrostedPhoto
          photo={photoAt(shown)}
          band={top ? 'stack' : null}
          focus={FOCUS}
          style={styles.photo}
        >
          {top && (
            <>
              {/* The deck opens the profile from anywhere on the card; the sides change the photo. */}
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={open}
                accessible={false}
                importantForAccessibility="no"
              />
              {ids.length > 1 && (
                <Photos name={card.display_name} shown={shown} of={ids.length} onShow={setShown} />
              )}
              {card.new_here && (
                // Read out with the name below.
                <View
                  style={styles.newHere}
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <Text variant="newHere" control color="onbrand">
                    {t.newHere}
                  </Text>
                </View>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.fullProfile}
                hitSlop={space.xs}
                onPress={open}
                style={styles.info}
              >
                <LineIcon name="info" size={INFO_ICON} color={onPhotoWhite} />
              </Pressable>
              <Stamps x={x} y={y} />
              <View style={styles.foot} pointerEvents="box-none">
                <Pressable
                  accessibilityRole="button"
                  accessibilityHint={t.openProfile}
                  onPress={open}
                  accessibilityLabel={[
                    `${card.display_name}, ${card.age}`,
                    ...(card.new_here ? [t.newHere] : []),
                    ...line,
                    ...tags,
                  ].join('. ')}
                >
                  <View style={styles.name}>
                    <Text variant="stackName" numberOfLines={1} style={[white, styles.shrink]}>
                      {card.display_name}
                    </Text>
                    <Text variant="stackAge" style={[white, styles.age]}>
                      {card.age}
                    </Text>
                  </View>
                  <View style={styles.line}>
                    <LineIcon name="pin" size={PIN} color={onPhotoWhite} />
                    {line.map((words, i) => [
                      i > 0 && (
                        <Text key="dot" variant="stackLine" style={[white, styles.dot]}>
                          ·
                        </Text>
                      ),
                      <Text
                        key={words}
                        variant="stackLine"
                        numberOfLines={1}
                        style={[white, i > 0 && styles.shrink]}
                      >
                        {words}
                      </Text>,
                    ])}
                  </View>
                  <View style={styles.tags}>
                    {tags.map((tag) => (
                      <View
                        key={tag}
                        style={[
                          styles.tag,
                          { boxShadow: `inset 0 0 0 1px ${photo.chipEdge}, ${photoDepth.tag}` },
                        ]}
                      >
                        <Text variant="stackTag" control style={white}>
                          {tag}
                        </Text>
                      </View>
                    ))}
                  </View>
                </Pressable>
                <SwipeButtons superlike={superlike} onPress={leave} />
              </View>
              <GetReady photo={photoAt(shown + 1)} />
            </>
          )}
          {!top && (
            <Animated.View
              style={[StyleSheet.absoluteFill, { backgroundColor: c.surf }, pale]}
              pointerEvents="none"
            />
          )}
        </FrostedPhoto>
      </Animated.View>
    </GestureDetector>
  );
}

// The left third goes back a photo and the right third forward. Bars at the top show which one it is.
function Photos({
  name,
  shown,
  of,
  onShow,
}: {
  name: string;
  shown: number;
  of: number;
  onShow: (photo: number) => void;
}) {
  return (
    <>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={t.photo(shown + 1, of, name)}
        accessibilityLiveRegion="polite"
        style={styles.bars}
        pointerEvents="none"
      >
        {Array.from({ length: of }, (_, i) => (
          <View key={i} style={[styles.bar, i !== shown && styles.otherBar]} />
        ))}
      </View>
      <Third
        label={t.previousPhoto}
        side="left"
        disabled={shown === 0}
        onPress={() => onShow(shown - 1)}
      />
      <Third
        label={t.nextPhoto}
        side="right"
        disabled={shown === of - 1}
        onPress={() => onShow(shown + 1)}
      />
    </>
  );
}

function Third({
  label,
  side,
  disabled,
  onPress,
}: {
  label: string;
  side: 'left' | 'right';
  disabled: boolean;
  onPress: () => void;
}) {
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.third, { [side]: 0 }]}
      {...focusProps}
    >
      {focused && <FocusRing radius={CORNER} inside />}
    </Pressable>
  );
}

// The next photo, loaded out of sight so a tap shows it at once.
function GetReady({ photo }: { photo: ShownPhoto | undefined }) {
  usePhotoColours(photo);
  if (!photo?.url) return null;
  return (
    <Image
      source={{ uri: photo.url, cacheKey: photo.id }}
      style={[StyleSheet.absoluteFill, styles.unseen]}
      contentFit="cover"
      pointerEvents="none"
      accessible={false}
    />
  );
}

function Stamps({ x, y }: { x: SharedValue<number>; y: SharedValue<number> }) {
  const like = useAnimatedStyle(() => ({ opacity: (x.get() - STAMP.side) / STAMP.over }));
  const pass = useAnimatedStyle(() => ({ opacity: (-x.get() - STAMP.side) / STAMP.over }));
  const superlike = useAnimatedStyle(() => ({ opacity: (-y.get() - STAMP.up) / STAMP.over }));
  const stamp = (action: 'like' | 'pass' | 'superlike') => {
    const { edge, fill } = action === 'superlike' ? onCard.superLike : onCard[action];
    return { borderColor: edge, backgroundColor: fill };
  };
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View style={[styles.stamp, styles.stampLike, stamp('like'), like]}>
        <Text variant="stamp" allowFontScaling={false} style={white}>
          {t.stamps.like}
        </Text>
      </Animated.View>
      <Animated.View style={[styles.stamp, styles.stampPass, stamp('pass'), pass]}>
        <Text variant="stamp" allowFontScaling={false} style={white}>
          {t.stamps.pass}
        </Text>
      </Animated.View>
      <View style={styles.stampMiddle}>
        <Animated.View style={[styles.stamp, styles.stampSuper, stamp('superlike'), superlike]}>
          <Text variant="stampSuper" allowFontScaling={false} style={white}>
            {t.stamps.superlike}
          </Text>
        </Animated.View>
      </View>
    </View>
  );
}

const TAG = 29;
const EDGE = 18;
const INFO = 28;
const INFO_ICON = 16;
const STAMP_EDGE = 22;
const styles = StyleSheet.create({
  card: { ...StyleSheet.absoluteFill, borderRadius: CORNER },
  photo: { flex: 1, borderRadius: CORNER },
  // Between the top edge and the deck's tags, clear of the corners.
  bars: {
    position: 'absolute',
    top: space.xs,
    left: CORNER,
    right: CORNER,
    flexDirection: 'row',
    gap: space.xxs,
  },
  bar: { flex: 1, height: 3, borderRadius: radius.pill, backgroundColor: onPhotoWhite },
  otherBar: { opacity: 0.4 },
  third: { position: 'absolute', top: 0, bottom: 0, width: '33.33%' },
  unseen: { opacity: 0 },
  newHere: {
    position: 'absolute',
    top: EDGE,
    left: EDGE,
    minHeight: 28,
    justifyContent: 'center',
    paddingHorizontal: deckSpace.inline,
    borderRadius: radius.pill,
    backgroundColor: onCard.newHere,
  },
  // The ticket's, not the deck's: as its tags are drawn, across from New here.
  info: {
    position: 'absolute',
    top: EDGE,
    right: EDGE,
    width: INFO,
    height: INFO,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: photo.shade,
    boxShadow: `inset 0 0 0 1px ${photo.chipEdge}`,
  },
  stamp: { paddingVertical: space.xs, borderWidth: 3, borderRadius: 10 },
  stampLike: {
    position: 'absolute',
    top: STAMP_EDGE,
    left: STAMP_EDGE,
    paddingHorizontal: deckSpace.row,
    transform: [{ rotate: '-13deg' }],
  },
  stampPass: {
    position: 'absolute',
    top: STAMP_EDGE,
    right: STAMP_EDGE,
    paddingHorizontal: deckSpace.row,
    transform: [{ rotate: '13deg' }],
  },
  // Centred on 38% of the way down.
  stampMiddle: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '76%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stampSuper: { paddingHorizontal: space.md },
  foot: { position: 'absolute', left: space.lg, right: space.lg, bottom: 26 },
  name: { flexDirection: 'row', alignItems: 'baseline', gap: deckSpace.section },
  shrink: { flexShrink: 1 },
  age: { opacity: 0.78 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.onCard,
    marginTop: deckSpace.onCard,
    opacity: 0.92,
  },
  dot: { opacity: 0.55 },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: deckSpace.onCard,
    marginTop: deckSpace.cards,
  },
  tag: {
    minHeight: TAG,
    justifyContent: 'center',
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
    // The band under it is already blurred, so no blur of its own.
    backgroundColor: photo.chip,
  },
});
