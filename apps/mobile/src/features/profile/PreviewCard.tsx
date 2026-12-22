import { deckSpace, onPhotoWhite, photoDepth, radius, space } from '@serious-ish/design-tokens';
import { Pressable, StyleSheet, View } from 'react-native';

import { FrostedPhoto } from '@/components/patterns/FrostedPhoto';
import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { Frost } from '@/components/ui/Frost';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';

import type { CardPhoto, MemberCard } from './myCard';
import { ReviewTile, reviewWords } from './ReviewTile';

// The deck's card (19): the first photo, then name and age, area and job, and up to three interests.
const CORNER = 32;
const TAGS = 3;
const white = { color: onPhotoWhite };

type Props = {
  card: MemberCard;
  photo: CardPhoto | undefined;
  links: Record<string, string>;
  onPress: () => void;
};

export function PreviewCard({ card, photo, links, onPress }: Props) {
  const { focused, focusProps } = useFocusRing();
  const line = [card.area_label, card.answers.job_title].filter(Boolean).join(' · ');
  const tags = card.interests.slice(0, TAGS);
  const review = photo?.review;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        `${card.display_name}, ${card.age}`,
        line,
        ...tags,
        ...(review ? [reviewWords(review).words] : []),
      ].join('. ')}
      accessibilityHint={en.card.openProfile}
      onPress={onPress}
      style={styles.card}
      {...focusProps}
    >
      <FrostedPhoto
        photo={photo && !review ? { id: photo.id, url: links[photo.id] } : undefined}
        tile={review && <ReviewTile photo={review} />}
        band="card"
        focus={0.18}
        style={styles.photo}
      >
        <View style={styles.words}>
          <View style={styles.name}>
            <Text variant="cardTitle" numberOfLines={1} style={[white, styles.shrink]}>
              {card.display_name}
            </Text>
            <Text variant="cardAge" style={[white, styles.age]}>
              {card.age}
            </Text>
          </View>
          <Text variant="cardLine" numberOfLines={2} style={[white, styles.line]}>
            {line}
          </Text>
          {tags.length > 0 && (
            <View style={styles.tags}>
              {tags.map((tag) => (
                <View key={tag} style={[styles.tag, { boxShadow: photoDepth.tag }]}>
                  <Frost kind="chip" style={styles.round} />
                  <Text variant="cardTag" control style={white}>
                    {tag}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>
      </FrostedPhoto>
      {focused && <FocusRing radius={CORNER} />}
    </Pressable>
  );
}

const TAG = 28;
const styles = StyleSheet.create({
  // Tall enough on a small phone, where the screen scrolls.
  card: { flex: 1, minHeight: 320, borderRadius: CORNER, boxShadow: photoDepth.card },
  photo: { flex: 1, borderRadius: CORNER },
  words: { position: 'absolute', left: space.lg, right: space.lg, bottom: space.lg },
  name: { flexDirection: 'row', alignItems: 'baseline', gap: space.xs },
  shrink: { flexShrink: 1 },
  age: { opacity: 0.78 },
  line: { opacity: 0.92, marginTop: deckSpace.onCard },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: deckSpace.onCard,
    marginTop: deckSpace.cards,
  },
  tag: {
    minHeight: TAG,
    justifyContent: 'center',
    paddingHorizontal: deckSpace.cards,
    borderRadius: radius.pill,
  },
  round: { borderRadius: radius.pill },
});
