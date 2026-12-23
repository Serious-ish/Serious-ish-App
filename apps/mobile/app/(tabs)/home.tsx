import {
  deckSpace,
  depth,
  icon,
  logoBall,
  radius,
  space,
  typography,
} from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/patterns/Screen';
import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { ErrorState } from '@/components/ui/ErrorState';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { TOUCH } from '@/components/ui/constants';
import { LineIcon } from '@/components/ui/LineIcon';
import { Skeleton } from '@/components/ui/Skeleton';
import { Text } from '@/components/ui/Text';
import { AllowanceBadge, withAllowance } from '@/features/discovery/AllowanceBadge';
import { useStack } from '@/features/discovery/feed';
import { LimitDialog } from '@/features/discovery/LimitDialog';
import { StackCard } from '@/features/discovery/StackCard';
import { useMyPhoto } from '@/features/profile/photos';
import { en } from '@/i18n/en';
import { track } from '@/lib/analytics';
import { useGate } from '@/lib/gate';
import { readUsage, usageKeys, type Allowance } from '@/lib/usage';
import { useTheme } from '@/theme/useTheme';

// B01, Discover, as the deck draws it: the name and two buttons, then the stack (FT-029).
const HEADER = { top: 6, bottom: 14 };
const BUTTON = 44;
const CORNER = 32;
const BALL = 64;
const MARK = 40;
// Under the stack: the floating tab bar, and the deck's space above it.
const TAB_BAR = 76;
// The top card and the two behind it.
const DRAWN = 3;

const t = en.discover;

export default function Page() {
  const insets = useSafeAreaInsets();
  const { place } = useGate();
  // A paused member is out of Discover both ways; the banner says so.
  const paused = place.to === 'tabs' && place.paused;
  const stack = useStack(!paused);
  const { data: usage } = useQuery({ queryKey: usageKeys.mine, queryFn: readUsage });
  // Ready for the match moment.
  useMyPhoto();
  const top = stack.cards[0]?.member_id;
  useEffect(() => {
    if (top) track('discover_card_viewed');
  }, [top]);

  return (
    <Screen header={<Header rewind={usage?.rewind} onRewind={paused ? undefined : stack.rewind} />}>
      <View style={[styles.stack, { marginBottom: TAB_BAR + insets.bottom }]}>
        {paused ? null : top ? (
          // Drawn from the back, so the top card is over the others.
          stack.cards
            .slice(0, DRAWN)
            .map((card, i) => (
              <StackCard
                key={stack.keyOf(card.member_id)}
                card={card}
                place={i}
                superlike={usage?.superlike}
                onLeave={(left, ...how) => stack.choose(left.member_id, ...how)}
              />
            ))
            .reverse()
        ) : stack.failed && !stack.loading ? (
          <ErrorState message={en.errors.D01!} onRetry={stack.retry} />
        ) : stack.loading ? (
          <Loading />
        ) : (
          <Empty onRefresh={stack.refresh} />
        )}
        {stack.problem && (
          <View style={styles.problem}>
            <Banner kind="error" message={stack.problem} onHide={stack.closeProblem} />
          </View>
        )}
      </View>
      <LimitDialog limit={stack.limit} tier={usage?.tier} onClose={stack.closeLimit} />
    </Screen>
  );
}

function Header({
  rewind,
  onRewind,
}: {
  rewind: Allowance | undefined;
  onRewind: (() => void) | undefined;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + HEADER.top }]}>
      <Text variant="wordmark" accessibilityRole="header" numberOfLines={1} style={styles.flex}>
        {t.wordmark}
      </Text>
      <HeaderButton
        icon="rewind"
        label={withAllowance(t.rewind, rewind)}
        allowance={rewind}
        onPress={onRewind}
      />
      <HeaderButton icon="filters" label={t.filters} onPress={() => router.push('/filters')} />
    </View>
  );
}

function HeaderButton({
  icon: name,
  label,
  allowance,
  onPress,
}: {
  icon: 'rewind' | 'filters';
  label: string;
  allowance?: Allowance;
  onPress?: () => void;
}) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress }}
      disabled={!onPress}
      onPress={onPress}
      hitSlop={(TOUCH - BUTTON) / 2}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: pressed ? c.surf : c.raise, boxShadow: depth(c).pill },
      ]}
      {...focusProps}
    >
      <LineIcon name={name} size={icon.sm} color={c.ink} />
      <AllowanceBadge allowance={allowance} />
      {focused && <FocusRing radius={radius.pill} />}
    </Pressable>
  );
}

// The shape of a card.
function Loading() {
  const { c } = useTheme();
  const bone = { backgroundColor: c.raise };
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t.loading}
      style={styles.flex}
    >
      <Skeleton width="100%" height="100%" radius={CORNER} />
      <View style={styles.bones}>
        <View style={[styles.bone, styles.boneName, bone]} />
        <View style={[styles.bone, styles.boneLine, bone]} />
        <View style={styles.boneTags}>
          {[92, 70, 76].map((width) => (
            <View key={width} style={[styles.bone, styles.boneTag, { width }, bone]} />
          ))}
        </View>
        <View style={styles.boneButtons}>
          {[56, 68, 56].map((size, i) => (
            <View key={i} style={[styles.bone, { width: size, height: size }, bone]} />
          ))}
        </View>
      </View>
    </View>
  );
}

// B04, nobody left (FT-034; PRD C7): what the member can do about it, and never a plan to buy.
function Empty({ onRefresh }: { onRefresh: () => void }) {
  const { c } = useTheme();
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${t.emptyStart} ${t.emptyEnd}`);
  }, []);
  return (
    // It scrolls only when large text makes it taller than the card.
    <ScrollView
      alwaysBounceVertical={false}
      style={[styles.emptyCard, { backgroundColor: c.glass, boxShadow: depth(c).empty }]}
      contentContainerStyle={styles.empty}
    >
      <View
        style={[
          styles.ball,
          { experimental_backgroundImage: logoBall.fill, boxShadow: logoBall.glow },
        ]}
      >
        <Image
          source={require('../../assets/images/logo-mark.png')}
          style={styles.mark}
          accessible={false}
        />
      </View>
      <Text variant="title" accessibilityRole="header" style={styles.centred}>
        <Text variant="title" color="muted" style={typography.heroAge}>
          {t.emptyStart}
        </Text>
        {` ${t.emptyEnd}`}
      </Text>
      <Text variant="emptyBody" color="muted" style={[styles.centred, styles.emptyBody]}>
        {t.emptyBody}
      </Text>
      <Button label={t.widen} size="card" onPress={() => router.push('/filters')} />
      <Button
        label={en.nav.events}
        size="card"
        variant="secondary"
        onPress={() => router.navigate('/events')}
      />
      <Button label={t.refresh} variant="text" onPress={onRefresh} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    paddingBottom: HEADER.bottom,
  },
  button: {
    width: BUTTON,
    height: BUTTON,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  stack: { flex: 1, marginHorizontal: space.md },
  problem: { position: 'absolute', top: 0, left: 0, right: 0 },
  emptyCard: { flex: 1, borderRadius: CORNER },
  empty: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: deckSpace.row,
    padding: space['2xl'],
  },
  ball: {
    width: BALL,
    height: BALL,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  mark: { width: MARK, height: MARK },
  centred: { textAlign: 'center' },
  emptyBody: { maxWidth: 250 },
  bones: { position: 'absolute', left: space.lg, right: space.lg, bottom: 38 },
  bone: { borderRadius: radius.pill },
  boneName: { width: 150, height: 28 },
  boneLine: { width: 210, height: 14, marginTop: deckSpace.inline },
  boneTags: { flexDirection: 'row', gap: deckSpace.onCard, marginTop: deckSpace.cards },
  boneTag: { height: 29 },
  boneButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: deckSpace.card,
    marginTop: deckSpace.card,
  },
});
