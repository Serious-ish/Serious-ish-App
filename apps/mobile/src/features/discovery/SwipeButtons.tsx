import {
  border,
  deckSpace,
  depth,
  gradient,
  onCard,
  photoDepth,
  profileBar,
  radius,
  space,
} from '@serious-ish/design-tokens';
import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import Svg, { Defs, Ellipse, LinearGradient, Path, Stop } from 'react-native-svg';

import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { Frost } from '@/components/ui/Frost';
import { LineIcon } from '@/components/ui/LineIcon';
import { en } from '@/i18n/en';
import type { Allowance } from '@/lib/usage';
import { useTheme } from '@/theme/useTheme';

import { AllowanceBadge, withAllowance } from './AllowanceBadge';

// Pass, Super like and Like on the card, as the deck draws them. They do the same as the swipes.
export type SwipeAction = 'pass' | 'like' | 'superlike';

const SMALL = 56;
const BIG = 68;
const BAR_BIG = 66;
const BAR_CORNER = 44;
const t = en.discover;

export const HEART =
  'M12 20.6s-7.6-4.8-7.6-10.2A4.4 4.4 0 0 1 12 7.4a4.4 4.4 0 0 1 7.6 3c0 5.4-7.6 10.2-7.6 10.2Z';

type Props = { superlike: Allowance | undefined; onPress: (action: SwipeAction) => void };

export function SwipeButtons({ superlike, onPress }: Props) {
  return (
    <View style={styles.row}>
      <Round label={t.pass} size={SMALL} look={frosted} onPress={() => onPress('pass')}>
        <Cast colour={onCard.passShadow}>
          <Cross />
        </Cast>
      </Round>
      <Round
        label={withAllowance(t.superLike, superlike)}
        size={BIG}
        look={{ boxShadow: photoDepth.superLike }}
        onPress={() => onPress('superlike')}
      >
        <Image
          source={require('../../../assets/images/super-like.png')}
          style={[styles.logo, styles.round]}
          accessible={false}
        />
        <AllowanceBadge allowance={superlike} />
      </Round>
      <Round label={t.like} size={SMALL} look={frosted} onPress={() => onPress('like')}>
        <Cast colour={onCard.likeShadow}>
          <Heart size={34} fill={gradient.likeHeart} shine={0.7} />
        </Cast>
      </Round>
    </View>
  );
}

// The same three on a full profile, in the deck's floating bar.
export function ProfileButtons({ superlike, onPress }: Props) {
  const { c } = useTheme();
  const plain = { backgroundColor: c.raise, boxShadow: depth(c).action };
  return (
    <View style={[styles.bar, { boxShadow: profileBar.shadow }]}>
      <Frost kind="glass" style={styles.barShape} />
      <Round label={t.pass} size={SMALL} look={plain} onPress={() => onPress('pass')}>
        <Cast colour={profileBar.passShadow} y={2} blur={2}>
          <LineIcon name="remove" size={22} color={c.ink} />
        </Cast>
      </Round>
      <Round
        label={withAllowance(t.superLike, superlike)}
        size={BAR_BIG}
        look={{ boxShadow: profileBar.superLike }}
        onPress={() => onPress('superlike')}
      >
        <Image
          source={require('../../../assets/images/super-like.png')}
          style={[styles.barLogo, styles.round]}
          accessible={false}
        />
      </Round>
      <Round label={t.like} size={SMALL} look={plain} onPress={() => onPress('like')}>
        <Cast colour={profileBar.likeShadow}>
          <Heart size={26} fill={gradient.profileHeart} shine={0.6} />
        </Cast>
      </Round>
    </View>
  );
}

function Round({
  label,
  size,
  look,
  onPress,
  children,
}: {
  label: string;
  size: number;
  look: ViewStyle;
  onPress: () => void;
  children: ReactNode;
}) {
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[styles.button, { width: size, height: size }, look]}
      {...focusProps}
    >
      {children}
      {focused && <FocusRing radius={radius.pill} />}
    </Pressable>
  );
}

// The shadow of the drawing itself, not of its square: each phone has its own way.
export function Cast({
  colour,
  y = 3,
  blur = 4,
  children,
}: {
  colour: string;
  y?: number;
  blur?: number;
  children: ReactNode;
}) {
  return (
    // Kept as a picture on iPhone, or it is worked out again for every frame of a swipe.
    <View
      shouldRasterizeIOS
      style={Platform.select({
        ios: {
          shadowColor: colour,
          shadowOpacity: 1,
          shadowRadius: blur,
          shadowOffset: { width: 0, height: y },
        },
        default: {
          filter: [
            { dropShadow: { offsetX: 0, offsetY: y, standardDeviation: blur, color: colour } },
          ],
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

function Heart({
  size,
  fill: { colors, locations },
  shine,
}: {
  size: number;
  fill: { colors: readonly string[]; locations: readonly number[] };
  shine: number;
}) {
  // Two hearts can be on screen at once, while a profile opens.
  const id = `heart${size}`;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          {colors.map((colour, i) => (
            <Stop key={colour} offset={locations[i]} stopColor={colour} />
          ))}
        </LinearGradient>
      </Defs>
      <Path d={HEART} fill={`url(#${id})`} />
      <Ellipse
        cx={8.6}
        cy={10.4}
        rx={1.9}
        ry={1.2}
        rotation={-30}
        originX={8.6}
        originY={10.4}
        fill={onCard.shine}
        opacity={shine}
      />
    </Svg>
  );
}

// The band under it is already blurred, so no blur of its own.
const frosted = {
  backgroundColor: onCard.button,
  boxShadow: `inset 0 0 0 1px ${onCard.buttonEdge}, ${photoDepth.action}`,
};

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
  round: { borderRadius: radius.pill },
  logo: { width: BIG, height: BIG },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.xs + border.divider,
    paddingHorizontal: deckSpace.inline + border.divider,
    borderRadius: BAR_CORNER,
  },
  barShape: { borderRadius: BAR_CORNER },
  barLogo: { width: BAR_BIG, height: BAR_BIG },
});
