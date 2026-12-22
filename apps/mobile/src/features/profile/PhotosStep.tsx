import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { HintCard } from '@/components/patterns/HintCard';
import { Banner, type BannerKind } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/ErrorState';
import { LineIcon } from '@/components/ui/LineIcon';
import { Sheet } from '@/components/ui/Sheet';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { useTheme } from '@/theme/useTheme';
import { serverNow } from '@/lib/serverClock';

import { PhotoGrid } from './PhotoGrid';
import {
  addPhoto,
  askForReview,
  getUploads,
  LINK_REFRESH_MS,
  movePhoto,
  photoKeys,
  PHOTOS_MAX,
  PHOTOS_MIN,
  readPhotoLinks,
  readPhotos,
  removePhoto,
  resumeUpload,
  startUpload,
  type Photo,
  type Upload,
} from './photos';
import { StepFrame, useStepSave } from './StepFrame';

// P10 (FT-024): two to six photos, the first is the card. Continue opens once two are approved.
const t = en.profile.photos;

// A photo is normally checked within seconds: look every 3 seconds for the first minute, then
// less often (9.5).
const CHECK_MS = 3_000;
const SLOW_CHECK_MS = 15_000;
const beingChecked = (p: Photo) =>
  p.moderation_status === 'scanning' || (p.moderation_status === 'uploaded' && !p.lost);
const checkAgain = (photos: Photo[] | undefined) => {
  const waiting = photos?.filter(beingChecked) ?? [];
  if (waiting.length === 0) return false;
  const newest = Math.max(...waiting.map((p) => Date.parse(p.created_at)));
  return serverNow() - newest < 60_000 ? CHECK_MS : SLOW_CHECK_MS;
};

type SheetView =
  | { kind: 'add'; replaces?: string }
  | { kind: 'camera'; replaces?: string; off: boolean }
  | { kind: 'photo'; id: string };

const messageFor = (thrown: unknown) => {
  if (thrown instanceof ApiError && thrown.code === 'CARD_PHOTO_FACE') return t.cardFace;
  return describeError(thrown instanceof ApiError ? thrown : new ApiError('', null)).message;
};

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
  const list = useQuery({
    queryKey: photoKeys.all,
    queryFn: readPhotos,
    refetchInterval: (query) => checkAgain(query.state.data),
  });
  const { data: uploads = [] } = useQuery({
    queryKey: photoKeys.uploads,
    queryFn: getUploads,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const photos = list.data ?? [];
  const approvedIds = photos.filter((p) => p.moderation_status === 'approved').map((p) => p.id);
  const links = useQuery({
    queryKey: photoKeys.links([...approvedIds].sort()),
    queryFn: () => readPhotoLinks(approvedIds),
    enabled: approvedIds.length > 0,
    staleTime: LINK_REFRESH_MS,
    refetchInterval: LINK_REFRESH_MS,
    placeholderData: (previous) => previous,
  });

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<SheetView>({ kind: 'add' });
  const [notice, setNotice] = useState<{ kind: BannerKind; message: string } | null>(null);
  const show = (next: SheetView) => {
    setView(next);
    setOpen(true);
  };
  const close = () => setOpen(false);

  // Runs one action and says so if the server or the photo refuses it.
  const act = async (action: () => Promise<unknown>) => {
    setNotice(null);
    try {
      await action();
    } catch (thrown) {
      const message = messageFor(thrown);
      if (message) setNotice({ kind: 'error', message });
    }
  };
  const fromSheet = (action: () => Promise<unknown>) => {
    close();
    void act(action);
  };

  // The sheet stays up under the phone's own picker, which cannot open while a sheet is closing.
  const pick = (
    replaces: string | undefined,
    launch: () => Promise<ImagePicker.ImagePickerResult>,
  ) =>
    act(async () => {
      const result = await launch().finally(close);
      for (const asset of result.assets ?? []) await act(() => addPhoto(asset, replaces));
    });
  const room = PHOTOS_MAX - photos.length - uploads.filter((u) => !u.photo).length;
  const fromLibrary = (replaces?: string) => {
    const limit = replaces ? 1 : Math.max(1, room);
    return pick(replaces, () =>
      ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: limit > 1,
        selectionLimit: limit,
        orderedSelection: true,
        exif: false,
      }),
    );
  };
  const takePhoto = (replaces?: string) =>
    pick(replaces, () => ImagePicker.launchCameraAsync({ mediaTypes: ['images'], exif: false }));
  // Says why before the phone asks (7.4), and offers Settings when it no longer will.
  const fromCamera = async (replaces?: string) => {
    const permission = await ImagePicker.getCameraPermissionsAsync();
    if (permission.granted) return takePhoto(replaces);
    show({ kind: 'camera', replaces, off: !permission.canAskAgain });
  };
  const askForCamera = async (replaces?: string) => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (permission.granted) return takePhoto(replaces);
    show({ kind: 'camera', replaces, off: true });
  };

  // A paused photo goes again; one left from before the app restarted may have to be chosen again.
  const retry = (photo: Photo) => {
    const upload = uploads.find((u) => u.photo?.id === photo.id);
    if (upload) fromSheet(() => startUpload(upload.key));
    else if (resumeUpload(photo)) close();
    else show({ kind: 'add', replaces: photo.id });
  };

  if (list.isError && !list.data) {
    return (
      <ErrorState
        message={messageFor(list.error) ?? en.errors.G02}
        onRetry={() => void list.refetch()}
      />
    );
  }

  const chosen = view.kind === 'photo' ? photos.find((p) => p.id === view.id) : undefined;
  const index = chosen ? photos.indexOf(chosen) : -1;
  const chosenUpload = uploads.find((u) => u.photo && u.photo.id === chosen?.id);
  const paused = chosenUpload ? chosenUpload.paused : chosen?.lost;
  const move = (to: number) => fromSheet(() => movePhoto(photos, index, to));
  const titles = { add: t.add, camera: t.cameraTitle, photo: t.title };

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
      {notice && (
        <Banner kind={notice.kind} message={notice.message} onHide={() => setNotice(null)} />
      )}
      {list.data && (
        <PhotoGrid
          photos={photos}
          uploads={uploads}
          links={links.data ?? {}}
          onAdd={() => show({ kind: 'add' })}
          onOpen={(photo) => show({ kind: 'photo', id: photo.id })}
          onRetry={(upload) => void act(() => startUpload(upload.key))}
          onDrop={(photo, place) =>
            void act(() =>
              movePhoto(photos, photos.indexOf(photo), Math.min(place, photos.length) - 1),
            )
          }
        />
      )}
      <View style={styles.hint}>
        <HintCard icon={<LineIcon name="lines" size={17} color={c.ink} />} text={t.hint} />
      </View>

      <Sheet visible={open} onClose={close} title={titles[view.kind]}>
        <View style={styles.sheet}>
          {view.kind === 'add' && (
            <>
              <Button label={t.library} onPress={() => void fromLibrary(view.replaces)} />
              <Button
                label={t.camera}
                variant="secondary"
                onPress={() => void act(() => fromCamera(view.replaces))}
              />
              {view.replaces && (
                <Button
                  label={t.remove}
                  variant="destructive"
                  onPress={() => fromSheet(() => removePhoto(view.replaces!))}
                />
              )}
            </>
          )}
          {view.kind === 'camera' && (
            <>
              <Text>{view.off ? t.cameraOff : t.cameraWhy}</Text>
              {view.off ? (
                <Button
                  label={en.basics.openSettings}
                  onPress={() => {
                    close();
                    void Linking.openSettings();
                  }}
                />
              ) : (
                <Button
                  label={en.auth.continue}
                  onPress={() => void act(() => askForCamera(view.replaces))}
                />
              )}
              <Button
                label={t.library}
                variant="text"
                onPress={() => void fromLibrary(view.replaces)}
              />
            </>
          )}
          {chosen && (
            <>
              {paused && <Button label={en.ui.tryAgain} onPress={() => retry(chosen)} />}
              {beingChecked(chosen) && !chosenUpload && <Text>{en.errors.P06}</Text>}
              {chosen.moderation_status === 'rejected' && (
                <>
                  <Text>{t.reasons[chosen.rejection_reason ?? ''] ?? en.errors.P07}</Text>
                  <Button
                    label={t.replace}
                    onPress={() => show({ kind: 'add', replaces: chosen.id })}
                  />
                  <Button
                    label={t.askReview}
                    variant="secondary"
                    onPress={() =>
                      fromSheet(async () => {
                        await askForReview(chosen.id);
                        setNotice({ kind: 'success', message: t.reviewAsked });
                      })
                    }
                  />
                </>
              )}
              {chosen.position > 1 && chosen.moderation_status !== 'rejected' && (
                <Button label={t.makeCard} variant="secondary" onPress={() => move(0)} />
              )}
              {index > 0 && (
                <Button label={t.earlier} variant="text" onPress={() => move(index - 1)} />
              )}
              {index < photos.length - 1 && (
                <Button label={t.later} variant="text" onPress={() => move(index + 1)} />
              )}
              <Button
                label={t.remove}
                variant="destructive"
                onPress={() => fromSheet(() => removePhoto(chosen.id))}
              />
            </>
          )}
        </View>
      </Sheet>
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  hint: { marginTop: -1 }, // 14 under the grid, where fields are 15 apart
  sheet: { gap: space.sm },
});
