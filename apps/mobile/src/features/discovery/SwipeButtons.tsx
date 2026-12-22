import { deckSpace, gradient, onCard, photoDepth, radius, space } from '@serious-ish/design-tokens';
import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Defs, Ellipse, LinearGradient, Path, Stop } from 'react-native-svg';

import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { en } from '@/i18n/en';
import type { Allowance } from '@/lib/usage';

import { AllowanceBadge, withAllowance } from './AllowanceBadge';

// Pass, Super like and Like on the card, as the deck draws them. They do the same as the swipes.
export type SwipeAction = 'pass' | 'like' | 'superlike';

const SMALL = 56;
const BIG = 68;
const t = en.discover;

type Props = { superlike: Allowance | undefined; onPress: (action: SwipeAction) => void };

export function SwipeButtons({ superlike, onPress }: Props) {
  return (
    <View style={styles.row}>
      <Round label={t.pass} size={SMALL} onPress={() => onPress('pass')}>
        <Cast colour={onCard.passShadow}>
          <Cross />
        </Cast>
      </Round>
      <Round
        label={withAllowance(t.superLike, superlike)}
        size={BIG}
        onPress={() => onPress('superlike')}
      >
        <Image
          source={require('../../../assets/images/super-like.png')}
          style={[styles.logo, styles.round]}
          accessible={false}
        />
        <AllowanceBadge allowance={superlike} />
      </Round>
      <Round label={t.like} size={SMALL} onPress={() => onPress('like')}>
        <Cast colour={onCard.likeShadow}>
          <Heart />
        </Cast>
      </Round>
    </View>
  );
}

function Round({
  label,
  size,
  onPress,
  children,
}: {
  label: string;
  size: number;
  onPress: () => void;
  children: ReactNode;
}) {
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[
        styles.button,
        size === SMALL && styles.frosted,
        {
          width: size,
          height: size,
          boxShadow:
            size === BIG
              ? photoDepth.superLike
              : `inset 0 0 0 1px ${onCard.buttonEdge}, ${photoDepth.action}`,
        },
      ]}
      {...focusProps}
    >
      {children}
      {focused && <FocusRing radius={radius.pill} />}
    </Pressable>
  );
}

// The shadow of the drawing itself, not of its square: each phone has its own way.
function Cast({ colour, children }: { colour: string; children: ReactNode }) {
  return (
    // Kept as a picture on iPhone, or it is worked out again for every frame of a swipe.
    <View
      shouldRasterizeIOS
      style={Platform.select({
        ios: {
          shadowColor: colour,
          shadowOpacity: 1,
          shadowRadius: 4,
          shadowOffset: { width: 0, height: 3 },
        },
        default: {
          filter: [{ dropShadow: { offsetX: 0, offsetY: 3, standardDeviation: 4, color: colour } }],
        },
      })}
    >
      {children}
    </View>
  );
}

function Cross() {
  const [from, to] = gradient.passCross.colors;
  return (
    <Svg width={26} height={26} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Defs>
        <LinearGradient id="cross" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={from} />
          <Stop offset="1" stopColor={to} />
        </LinearGradient>
      </Defs>
      <Path d="M6 6l12 12M18 6 6 18" stroke="url(#cross)" strokeWidth={3.2} strokeLinecap="round" />
      <Path
        d="M7.2 6.6 9 8.4M16.8 6.6 15 8.4"
        stroke={onCard.shine}
        strokeWidth={1}
        strokeLinecap="round"
        opacity={0.9}
      />
    </Svg>
  );
}

function Heart() {
  const { colors, locations } = gradient.likeHeart;
  return (
    <Svg width={34} height={34} viewBox="0 0 24 24" accessible={false}>
      <Defs>
        <LinearGradient id="heart" x1="0" y1="0" x2="0" y2="1">
          {colors.map((colour, i) => (
            <Stop key={colour} offset={locations[i]} stopColor={colour} />
          ))}
        </LinearGradient>
      </Defs>
      <Path
        d="M12 20.6s-7.6-4.8-7.6-10.2A4.4 4.4 0 0 1 12 7.4a4.4 4.4 0 0 1 7.6 3c0 5.4-7.6 10.2-7.6 10.2Z"
        fill="url(#heart)"
      />
      <Ellipse
        cx={8.6}
        cy={10.4}
        rx={1.9}
        ry={1.2}
        rotation={-30}
        originX={8.6}
        originY={10.4}
        fill={onCard.shine}
        opacity={0.7}
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: deckSpace.card,
    marginTop: deckSpace.card,
    paddingBottom: space.sm,
  },
  button: { alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  // The band under it is already blurred, so no blur of its own.
  frosted: {
    backgroundColor: onCard.button,
  },
  round: { borderRadius: radius.pill },
  logo: { width: BIG, height: BIG },
});
