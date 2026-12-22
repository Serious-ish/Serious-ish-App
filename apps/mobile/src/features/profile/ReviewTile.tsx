import { deckSpace, space } from '@serious-ish/design-tokens';
import { StyleSheet, View } from 'react-native';

import { StatusBadge } from '@/components/ui/Badge';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';

import type { Photo } from './photos';

const t = en.profile.photos;

// Where the photo stands, and what to do about it.
export function reviewWords(photo: Photo): { label: string; words: string } {
  if (photo.moderation_status === 'rejected')
    return { label: t.status.rejected, words: en.errors.P07 };
  if (photo.lost) return { label: t.paused, words: t.lost };
  return { label: t.status.uploaded, words: en.errors.P06 };
}

// In place of the member's own photo while it is checked or once it is refused (FT-027): never the
// photo itself, always what to do next.
export function ReviewTile({ photo }: { photo: Photo }) {
  const { label, words } = reviewWords(photo);
  const kind = photo.moderation_status === 'rejected' ? 'error' : 'warning';
  return (
    <View style={styles.tile}>
      <View>
        <StatusBadge kind={kind} label={label} />
      </View>
      <Text variant="intro" style={styles.words}>
        {words}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // Above the words at the bottom of a card.
  tile: {
    ...StyleSheet.absoluteFill,
    bottom: '34%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: deckSpace.inline,
    padding: space.xl,
  },
  words: { textAlign: 'center' },
});
