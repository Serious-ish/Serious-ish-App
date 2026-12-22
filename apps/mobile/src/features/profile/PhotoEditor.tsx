import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { Banner, type BannerKind } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Sheet } from '@/components/ui/Sheet';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';

import { PhotoGrid } from './PhotoGrid';
import {
  addPhoto,
  askForReview,
  getUploads,
  beingChecked,
  checkAgain,
  isFor,
  movePhoto,
  photoKeys,
  PHOTOS_MAX,
  readPhotos,
  removePhoto,
  resumeUpload,
  startUpload,
  usePhotoLinks,
  type Photo,
  type Upload,
} from './photos';

// The photo grid with everything that can be done to a photo: the profile step (FT-024) and Edit
// profile (FT-028) share it.
const t = en.profile.photos;

type SheetView =
  | { kind: 'add'; replaces?: string }
  | { kind: 'camera'; replaces?: string; off: boolean }
  | { kind: 'photo'; id: string };

export const messageFor = (thrown: unknown) => {
  if (thrown instanceof ApiError && thrown.code === 'CARD_PHOTO_FACE') return t.cardFace;
  return describeError(thrown instanceof ApiError ? thrown : new ApiError('', null)).message;
};

export function useMyPhotos() {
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
  return { list, photos: list.data ?? [], uploads };
}

export function PhotoEditor({
  mine: { list, photos, uploads },
  edit = false,
}: {
  mine: ReturnType<typeof useMyPhotos>;
  // As Edit profile draws it.
  edit?: boolean;
}) {
  const approvedIds = photos.filter((p) => p.moderation_status === 'approved').map((p) => p.id);
  const links = usePhotoLinks(approvedIds);

  const [removing, setRemoving] = useState<string | null>(null);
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
  const retry = (photo: Photo, replaces: string, upload?: Upload) => {
    if (upload) fromSheet(() => startUpload(upload.key));
    else if (resumeUpload(photo)) close();
    else show({ kind: 'add', replaces });
  };

  const chosen = view.kind === 'photo' ? photos.find((p) => p.id === view.id) : undefined;
  const index = chosen ? photos.indexOf(chosen) : -1;
  // The photo being uploaded or checked: the chosen one, or the new one waiting to replace it.
  const next = chosen?.replacement;
  const latest = next ?? chosen;
  const chosenUpload = chosen && uploads.find((u) => isFor(u, chosen));
  const paused = chosenUpload ? chosenUpload.paused : latest?.lost;
  const isApproved = (id: string) => approvedIds.includes(id);
  const move = (to: number) => fromSheet(() => movePhoto(photos, index, to));
  const titles = { add: t.add, camera: t.cameraTitle, photo: t.title };

  return (
    <>
      {notice && (
        <Banner kind={notice.kind} message={notice.message} onHide={() => setNotice(null)} />
      )}
      {list.data && (
        <PhotoGrid
          photos={photos}
          uploads={uploads}
          links={links.data ?? {}}
          edit={edit}
          onRemove={(photo) => setRemoving(photo.id)}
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
              {view.replaces && !isApproved(view.replaces) && (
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
              {paused && (
                <Button
                  label={en.ui.tryAgain}
                  onPress={() => retry(latest!, chosen.id, chosenUpload)}
                />
              )}
              {next && <Text>{t.replacing}</Text>}
              {!next && beingChecked(chosen) && !chosenUpload && <Text>{en.errors.P06}</Text>}
              {latest!.moderation_status === 'rejected' && (
                <>
                  <Text>{t.reasons[latest!.rejection_reason ?? ''] ?? en.errors.P07}</Text>
                  <Button
                    label={t.replace}
                    onPress={() => show({ kind: 'add', replaces: chosen.id })}
                  />
                  <Button
                    label={t.askReview}
                    variant="secondary"
                    onPress={() =>
                      fromSheet(async () => {
                        await askForReview(latest!.id);
                        setNotice({ kind: 'success', message: t.reviewAsked });
                      })
                    }
                  />
                </>
              )}
              {!next && chosen.moderation_status === 'approved' && (
                <Button
                  label={t.replace}
                  variant="secondary"
                  onPress={() => show({ kind: 'add', replaces: chosen.id })}
                />
              )}
              {next && (
                <Button
                  label={t.keep}
                  variant="secondary"
                  onPress={() => fromSheet(() => removePhoto(next.id))}
                />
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
      <Dialog
        visible={removing !== null}
        title={t.removeTitle}
        body={t.removeBody}
        primary={{
          label: t.remove,
          destructive: true,
          onPress: () => {
            const id = removing!;
            setRemoving(null);
            void act(() => removePhoto(id));
          },
        }}
        secondary={{ label: en.ui.cancel, onPress: () => setRemoving(null) }}
        onDismiss={() => setRemoving(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: space.sm },
});
