import { StyleSheet, View } from 'react-native';

import { HintCard } from '@/components/patterns/HintCard';
import { ErrorState } from '@/components/ui/ErrorState';
import { LineIcon } from '@/components/ui/LineIcon';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import { messageFor, PhotoEditor, useMyPhotos } from './PhotoEditor';
import { beingChecked, PHOTOS_MIN, type Photo, type Upload } from './photos';
import { StepFrame, useStepSave } from './StepFrame';

// P10 (FT-024): two to six photos, the first is the card. Continue opens once two are approved.
const t = en.profile.photos;

// Why Continue is closed, or null when the photos are enough. Photos that are still uploading,
// waiting or refused never hold back a member who has two approved ones.
export function photosBlocked(photos: Photo[], uploads: Upload[]): string | null {
  const approved = photos.filter((p) => p.moderation_status === 'approved');
  const coming = photos.filter(
    (p) => beingChecked(p) && !uploads.some((u) => u.paused && u.photo?.id === p.id),
  );
  if (approved.length < PHOTOS_MIN) {
    return approved.length + coming.length >= PHOTOS_MIN ? en.errors.P06 : t.needTwo;
  }
  const first = photos.find((p) => p.position === 1);
  if (first?.moderation_status === 'approved') return null;
  return first && coming.includes(first) ? en.errors.P06 : t.needCard;
}

export function PhotosStep() {
  const { c } = useTheme();
  const { saving, error, save } = useStepSave(10);
  const mine = useMyPhotos();
  const { list, photos, uploads } = mine;

  if (list.isError && !list.data) {
    return (
      <ErrorState
        message={messageFor(list.error) ?? en.errors.G02}
        onRetry={() => void list.refetch()}
      />
    );
  }

  return (
    <StepFrame
      step={10}
      title={t.title}
      intro={t.intro}
      onContinue={() => void save({})}
      saving={saving || list.isPending}
      blocked={list.data && photosBlocked(photos, uploads)}
      error={error?.message}
    >
      <PhotoEditor mine={mine} />
      <View style={styles.hint}>
        <HintCard icon={<LineIcon name="lines" size={17} color={c.ink} />} text={t.hint} />
      </View>
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  hint: { marginTop: -1 }, // 14 under the grid, where fields are 15 apart
});
