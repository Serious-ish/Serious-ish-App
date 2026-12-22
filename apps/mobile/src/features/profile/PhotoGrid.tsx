import {
  deckSpace,
  depth,
  gutter,
  palette,
  photo as onPhoto,
  radius,
  space,
} from '@serious-ish/design-tokens';
import { Image } from 'expo-image';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { StatusBadge } from '@/components/ui/Badge';
import { TOUCH } from '@/components/ui/constants';
import { Frost } from '@/components/ui/Frost';
import { LineIcon } from '@/components/ui/LineIcon';
import { PlusBadge } from '@/components/ui/PlusBadge';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import { isFor, PHOTOS_MAX, type Photo, type Upload } from './photos';

// The photo grid, as the deck draws it: 3 columns, 10 apart, 3:4 tiles with corners of 20. Hold a photo to
// lift it and drop it on another place; tapping it offers the same moves as buttons.
const COLUMNS = 3;
const GAP = deckSpace.inline;
// Edit profile (edit) draws them 8 apart and 16 from the sides, with a remove button on each photo.
const EDIT_GAP = 8;
const REMOVE = 28;
const CORNER = 20;
const TAG = 7; // from the tile's edges to a tag on it
const LIFT_MS = 250;

const t = en.profile.photos;
const kinds = {
  uploaded: 'warning',
  scanning: 'warning',
  approved: 'success',
  rejected: 'error',
} as const;

type Size = { width: number; height: number };

// The place (1 to 6) a photo lands on when dropped this far from where it was, or null outside.
export function placeAt(
  from: number,
  dx: number,
  dy: number,
  { width, height }: Size,
  gap: number = GAP,
) {
  const column = ((from - 1) % COLUMNS) + Math.round(dx / (width + gap));
  const line = Math.floor((from - 1) / COLUMNS) + Math.round(dy / (height + gap));
  const place = line * COLUMNS + column + 1;
  return column < 0 || column >= COLUMNS || place < 1 || place > PHOTOS_MAX ? null : place;
}

export function PhotoGrid({
  photos,
  uploads,
  links,
  onAdd,
  onOpen,
  onRetry,
  onDrop,
  onRemove,
  edit = false,
}: {
  photos: Photo[];
  uploads: Upload[];
  links: Record<string, string>;
  onAdd: () => void;
  onOpen: (photo: Photo) => void;
  onRetry: (upload: Upload) => void;
  onDrop: (photo: Photo, place: number) => void;
  onRemove: (photo: Photo) => void;
  edit?: boolean;
}) {
  const { width: screen } = useWindowDimensions();
  // Rounded down a hair, so three always fit on a line.
  const gap = edit ? EDIT_GAP : GAP;
  const side = edit ? space.md : gutter;
  const width = Math.floor(((screen - 2 * side - (COLUMNS - 1) * gap) / COLUMNS) * 100) / 100;
  const size = { width, height: (width * 4) / 3 };
  // Uploads that have no place yet take the free ones, in the order they were chosen.
  const unplaced = uploads.filter((u) => !photos.some((p) => isFor(u, p)));
  return (
    <View style={[styles.grid, { gap }]}>
      {Array.from({ length: PHOTOS_MAX }, (_, i) => {
        const photo = photos.find((p) => p.position === i + 1);
        if (photo) {
          return (
            <PhotoTile
              key={photo.id}
              photo={photo}
              count={photos.length}
              upload={uploads.find((u) => isFor(u, photo))}
              link={links[photo.id]}
              size={size}
              onOpen={onOpen}
              onDrop={onDrop}
              onRemove={edit ? onRemove : undefined}
              gap={gap}
            />
          );
        }
        const upload = unplaced.shift();
        if (upload) {
          return (
            <Tile
              key={upload.key}
              size={size}
              edit={edit}
              label={upload.paused ? en.errors.P05 : t.uploading}
              onPress={upload.paused ? () => onRetry(upload) : undefined}
            >
              <Progress upload={upload} />
            </Tile>
          );
        }
        return <AddTile key={`empty-${i}`} size={size} edit={edit} onPress={onAdd} />;
      })}
    </View>
  );
}

function PhotoTile({
  photo,
  count,
  upload,
  link,
  size,
  onOpen,
  onDrop,
  onRemove,
  gap,
}: {
  photo: Photo;
  count: number;
  upload?: Upload;
  link?: string;
  size: Size;
  onOpen: (photo: Photo) => void;
  onDrop: (photo: Photo, place: number) => void;
  onRemove?: (photo: Photo) => void;
  gap: number;
}) {
  const edit = onRemove !== undefined;
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const lifted = useSharedValue(false);
  const [dragging, setDragging] = useState(false);
  const drop = (dx: number, dy: number) => {
    const place = placeAt(photo.position, dx, dy, size, gap);
    if (place !== null && place !== photo.position) onDrop(photo, place);
  };
  const pan = usePanGesture({
    activateAfterLongPress: LIFT_MS,
    onActivate: () => {
      'worklet';
      lifted.set(true);
      runOnJS(setDragging)(true);
    },
    onUpdate: (e) => {
      'worklet';
      x.set(e.translationX);
      y.set(e.translationY);
    },
    onDeactivate: (e) => {
      'worklet';
      // The gesture can report its end twice; one lift is one drop.
      if (!lifted.get()) return;
      lifted.set(false);
      runOnJS(drop)(e.translationX, e.translationY);
    },
    onFinalize: () => {
      'worklet';
      x.set(0);
      y.set(0);
      lifted.set(false);
      runOnJS(setDragging)(false);
    },
  });
  const lift = useAnimatedStyle(() => ({
    zIndex: lifted.value ? 1 : 0,
    transform: [
      { translateX: x.value },
      { translateY: y.value },
      { rotate: lifted.value ? '3deg' : '0deg' },
      { scale: lifted.value ? 1.04 : 1 },
    ],
  }));

  // An approved photo stays on show while the one replacing it uploads and is checked.
  const latest = photo.replacement ?? photo;
  const paused = upload ? upload.paused : latest.lost;
  const words = paused ? t.paused : upload ? t.uploading : t.status[latest.moderation_status];
  const status = latest === photo && !upload?.replaces ? words : t.newPhoto(words);
  const isCard = photo.position === 1;
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={lift}>
        <Tile
          size={size}
          edit={edit}
          lifted={dragging}
          label={t.describe(photo.position, count, isCard ? `${t.card}, ${status}` : status)}
          onPress={() => onOpen(photo)}
        >
          {/* A photo still being checked, or refused, is never shown. */}
          {photo.moderation_status === 'approved' && link && (
            <Image
              source={{ uri: link, cacheKey: photo.id }}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              accessible={false}
            />
          )}
          {isCard && (
            <View
              style={[
                styles.main,
                edit ? styles.mainBelow : styles.mainAbove,
                { backgroundColor: onPhoto.tag },
              ]}
            >
              {/* Tags on a photo look the same in both themes. */}
              <Text variant="photoTag" control style={{ color: palette.light.ink }}>
                {t.card}
              </Text>
            </View>
          )}
          {/* An approved photo speaks for itself, as in the deck. */}
          {photo.moderation_status === 'approved' && (paused || upload) ? (
            <StatusBadge kind="warning" label={words} />
          ) : paused || upload ? (
            <Progress upload={upload ?? { progress: 0, paused: true }} />
          ) : (
            latest.moderation_status !== 'approved' && (
              <StatusBadge kind={kinds[latest.moderation_status]} label={words} />
            )
          )}
          {onRemove && !dragging && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.remove}
              accessibilityHint={t.describe(photo.position, count, status)}
              onPress={() => onRemove(photo)}
              hitSlop={(TOUCH - REMOVE) / 2}
              style={[styles.remove, { backgroundColor: onPhoto.remove }]}
            >
              <LineIcon name="remove" size={13} color={palette.light.ink} />
            </Pressable>
          )}
          {dragging && (
            <View style={styles.dragging}>
              <Frost kind="chip" style={styles.round} />
              <Text variant="dragTag" control style={{ color: onPhoto.offWhite }}>
                {t.dragging}
              </Text>
            </View>
          )}
        </Tile>
      </Animated.View>
    </GestureDetector>
  );
}

function Progress({ upload }: { upload: Pick<Upload, 'progress' | 'paused'> }) {
  return upload.paused ? (
    <Text variant="hint">{en.errors.P05}</Text>
  ) : (
    <View style={styles.progress}>
      <Text variant="hint">{t.uploading}</Text>
      <ProgressBar label={t.uploading} progress={upload.progress} />
    </View>
  );
}

function Tile({
  size,
  edit,
  lifted = false,
  label,
  onPress,
  children,
}: {
  size: Size;
  edit: boolean;
  lifted?: boolean;
  label: string;
  onPress?: () => void;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={label}
      onPress={onPress}
      style={[
        styles.tile,
        size,
        {
          backgroundColor: c.surf,
          boxShadow: depth(c)[lifted ? 'lifted' : edit ? 'tile' : 'photo'],
        },
      ]}
    >
      {children}
    </Pressable>
  );
}

function AddTile({ size, edit, onPress }: { size: Size; edit: boolean; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.add}
      onPress={onPress}
      style={[
        styles.tile,
        styles.empty,
        size,
        { backgroundColor: c.glass, boxShadow: depth(c)[edit ? 'tile' : 'glass'] },
      ]}
    >
      <PlusBadge bold={edit} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: {
    borderRadius: CORNER,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    gap: space.xxs,
    padding: TAG,
  },
  empty: { alignItems: 'center', justifyContent: 'center' },
  main: {
    height: 24,
    justifyContent: 'center',
    paddingHorizontal: deckSpace.inline,
    borderRadius: radius.pill,
  },
  mainAbove: { position: 'absolute', top: TAG, left: TAG },
  mainBelow: { alignSelf: 'flex-start' },
  remove: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: REMOVE,
    height: REMOVE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  dragging: { height: 22, alignItems: 'center', justifyContent: 'center' },
  round: { borderRadius: radius.pill },
  progress: { gap: space.xxs },
});
