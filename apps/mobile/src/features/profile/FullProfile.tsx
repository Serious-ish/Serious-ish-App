import {
  deckSpace,
  depth,
  icon,
  onPhotoWhite,
  palette,
  photo as onPhoto,
  photoDepth,
  radius,
  space,
} from '@serious-ish/design-tokens';
import { Image } from 'expo-image';
import { Fragment, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FrostedPhoto } from '@/components/patterns/FrostedPhoto';
import { PromptCard } from '@/components/patterns/PromptCard';
import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { Glow } from '@/components/ui/Glow';
import { LineIcon } from '@/components/ui/LineIcon';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import { shownAnswers, type CardPhoto, type MemberCard } from './myCard';
import { ReviewTile } from './ReviewTile';

// The deck's full profile: the first photo, About, then each prompt with the next photo after it, and
// the area. The deck draws no place for the other answers, so they follow in its own cards, named as
// in its Edit profile. Another member's (FT-031) also has the distance as a band, the way to report or
// block them, and Pass, Super like and Like in a bar over it.
const t = en.card;
const words = en.profile;

type Props = {
  card: MemberCard;
  photos: CardPhoto[];
  links: Record<string, string>;
  onBack: () => void;
  // Another member's profile only.
  actions?: ReactNode;
};

export function FullProfile({ card, photos, links, onBack, actions }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  // Clear of the home indicator, and of Android's buttons.
  const barGap = Math.max(BAR.bottom, insets.bottom - space.xs);
  const [first, ...rest] = photos;
  const { bio, interests, prompts, answers } = card;
  const distance = card.distance_band && en.discover.distance[card.distance_band];
  const intent = {
    label: words.preferences.intent,
    answer: words.options[card.relationship_intent] ?? card.relationship_intent,
  };
  const groups = shownAnswers(card).map((group) => ({
    title: group.title,
    rows: group.answers.map(({ field, label, answer }) => ({
      label,
      answer: field === 'school' && answers.currently_studying ? t.studying(answer) : answer,
    })),
  }));
  const basics = groups.find((g) => g.title === en.privacy.groups.basics);
  if (basics) basics.rows.unshift(intent);
  else groups.unshift({ title: en.privacy.groups.basics, rows: [intent] });

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow profile />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + HERO.top,
          paddingBottom: actions ? BAR.room + barGap - BAR.bottom : insets.bottom + space.xl,
          paddingHorizontal: space.sm,
        }}
      >
        <View style={[styles.hero, { boxShadow: depth(c).hero }]}>
          <FrostedPhoto
            photo={first && !first.review ? { id: first.id, url: links[first.id] } : undefined}
            tile={first?.review && <ReviewTile photo={first.review} />}
            band="profile"
            focus={0.2}
            style={styles.heroPhoto}
          >
            <View style={styles.heroWords}>
              <Text variant="heroName" accessibilityRole="header" style={styles.white}>
                {card.display_name}
                <Text variant="heroAge" style={[styles.white, styles.age]}>{`, ${card.age}`}</Text>
              </Text>
              <View style={styles.heroLine}>
                <LineIcon name="pin" size={PIN} color={onPhotoWhite} />
                <Text variant="heroLine" style={[styles.white, styles.flex]}>
                  {[distance ?? card.area_label, answers.job_title].filter(Boolean).join(' · ')}
                </Text>
              </View>
            </View>
          </FrostedPhoto>
          <Back onPress={onBack} />
        </View>
        <View style={styles.sections}>
          {(bio || interests.length > 0) && (
            <Section title={t.about}>
              {bio && <Text variant="about">{bio}</Text>}
              {interests.length > 0 && (
                <View style={[styles.tags, Boolean(bio) && styles.tagsAfter]}>
                  {interests.map((interest) => (
                    <View
                      key={interest}
                      style={[styles.tag, { backgroundColor: c.raise, boxShadow: depth(c).tag }]}
                    >
                      <Text variant="profileTag" control>
                        {interest}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </Section>
          )}
          {Array.from({ length: Math.max(prompts.length, rest.length) }, (_, i) => (
            <Fragment key={i}>
              {prompts[i] && <PromptCard {...prompts[i]} profile />}
              {rest[i] && <Picture photo={rest[i]} link={links[rest[i].id]} />}
            </Fragment>
          ))}
          <View
            style={[
              styles.section,
              styles.area,
              { backgroundColor: c.glass, boxShadow: depth(c).section },
            ]}
          >
            <LineIcon name="pin" size={icon.sm} color={c.ink} />
            <View style={styles.flex}>
              <Text variant="setting">{card.area_label}</Text>
              {distance && (
                <Text variant="settingNote" color="muted">
                  {en.discover.fromYou(distance)}
                </Text>
              )}
            </View>
          </View>
          {groups.map(({ title, rows }) => (
            <Section key={title} title={title}>
              <View style={styles.rows}>
                {rows.map(({ label, answer }) => (
                  <View key={label} accessible accessibilityLabel={`${label}. ${answer}`}>
                    <Text variant="setting">{answer}</Text>
                    <Text variant="settingNote" color="muted">
                      {label}
                    </Text>
                  </View>
                ))}
              </View>
            </Section>
          ))}
          {actions && <ReportOrBlock name={card.display_name} />}
        </View>
      </ScrollView>
      {actions && (
        <View style={[styles.bar, { bottom: barGap }]} pointerEvents="box-none">
          {actions}
        </View>
      )}
    </View>
  );
}

function Back({ onPress }: { onPress: () => void }) {
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={en.nav.back}
      onPress={onPress}
      hitSlop={space.xxs}
      style={[styles.back, { backgroundColor: onPhoto.tag, boxShadow: photoDepth.round }]}
      {...focusProps}
    >
      <LineIcon name="back" size={icon.sm} color={palette.light.ink} />
      {focused && <FocusRing radius={radius.pill} />}
    </Pressable>
  );
}

// Drawn, but not working yet: Report is FT-049 and Block FT-050.
function ReportOrBlock({ name }: { name: string }) {
  const { c } = useTheme();
  const label = en.discover.reportOrBlock(name);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: true }}
      disabled
      style={styles.report}
    >
      <LineIcon name="flag" size={FLAG} color={c.muted} />
      <Text variant="report" color="muted" control>
        {label}
      </Text>
    </Pressable>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={[styles.section, { backgroundColor: c.glass, boxShadow: depth(c).section }]}>
      <Text variant="sectionLabel" color="muted" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

function Picture({ photo, link }: { photo: CardPhoto; link: string | undefined }) {
  const { c } = useTheme();
  return (
    <View style={[styles.picture, { backgroundColor: c.surf, boxShadow: depth(c).picture }]}>
      {photo.review ? (
        <ReviewTile photo={photo.review} />
      ) : (
        <Image
          source={link ? { uri: link, cacheKey: photo.id } : null}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          contentPosition={{ left: '50%', top: '22%' }}
          accessible={false}
        />
      )}
    </View>
  );
}

const HERO = { top: 2, height: 500, corner: 34, inset: 22 };
const PIN = 14;
const BACK = 44;
const FLAG = 16;
// The bar of buttons: its distance from the bottom, and the space kept under the page for it.
const BAR = { bottom: 26, room: 128 };
const TAG = 34;
const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  white: { color: onPhotoWhite },
  hero: { height: HERO.height, borderRadius: HERO.corner },
  heroPhoto: { flex: 1, borderRadius: HERO.corner },
  heroWords: {
    position: 'absolute',
    left: HERO.inset,
    right: HERO.inset,
    bottom: HERO.inset,
    gap: space.xs,
  },
  heroLine: { flexDirection: 'row', alignItems: 'center', gap: deckSpace.onCard, opacity: 0.92 },
  age: { opacity: 0.8 },
  back: {
    position: 'absolute',
    top: deckSpace.row,
    left: deckSpace.row,
    width: BACK,
    height: BACK,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sections: { gap: space.sm, marginTop: deckSpace.row, paddingHorizontal: space.xxs },
  section: { borderRadius: radius.xl, padding: deckSpace.card, gap: deckSpace.section },
  area: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.md,
    gap: deckSpace.area,
  },
  rows: { gap: deckSpace.row },
  report: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: 44,
    paddingHorizontal: deckSpace.row,
  },
  bar: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  // 16 under the bio.
  tagsAfter: { marginTop: deckSpace.onCard },
  tag: {
    minHeight: TAG,
    justifyContent: 'center',
    paddingHorizontal: deckSpace.row,
    borderRadius: radius.pill,
  },
  picture: { aspectRatio: 4 / 5, borderRadius: 30, overflow: 'hidden' },
});
