import { border, icon, radius, space } from '@serious-ish/design-tokens';
import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { StatusBadge } from '@/components/ui/Badge';
import { PlusIcon } from '@/components/ui/icons';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import { PHOTOS_MAX, type Photo, type Upload } from './photos';

// The photo grid (Frontend Specification 7.5): 3 columns, 8 apart, 3:4 tiles. Hold a photo to
// lift it and drop it on another place; tapping it offers the same moves as buttons.
const COLUMNS = 3;
const GAP = space.xs;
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
export function placeAt(from: number, dx: number, dy: number, { width, height }: Size) {
  const column = ((from - 1) % COLUMNS) + Math.round(dx / (width + GAP));
  const line = Math.floor((from - 1) / COLUMNS) + Math.round(dy / (height + GAP));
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
}: {
  photos: Photo[];
  uploads: Upload[];
  links: Record<string, string>;
  onAdd: () => void;
  onOpen: (photo: Photo) => void;
  onRetry: (upload: Upload) => void;
  onDrop: (photo: Photo, place: number) => void;
}) {
  const { width: screen } = useWindowDimensions();
  const width = Math.floor((screen - 2 * space.lg - (COLUMNS - 1) * GAP) / COLUMNS);
  const size = { width, height: Math.round((width * 4) / 3) };
  // Uploads that have no place yet take the free ones, in the order they were chosen.
  const unplaced = uploads.filter((u) => !photos.some((p) => p.id === u.photo?.id));
  return (
    <View style={styles.grid}>
      {Array.from({ length: PHOTOS_MAX }, (_, i) => {
        const photo = photos.find((p) => p.position === i + 1);
        if (photo) {
          return (
            <PhotoTile
              key={photo.id}
              photo={photo}
              count={photos.length}
              upload={uploads.find((u) => u.photo?.id === photo.id)}
              link={links[photo.id]}
              size={size}
              onOpen={onOpen}
              onDrop={onDrop}
            />
          );
        }
        const upload = unplaced.shift();
        if (upload) {
          return (
            <Tile
              key={upload.key}
              size={size}
              label={upload.paused ? en.errors.P05 : t.uploading}
              onPress={upload.paused ? () => onRetry(upload) : undefined}
            >
              <Progress upload={upload} />
            </Tile>
          );
        }
        return <AddTile key={`empty-${i}`} size={size} onPress={onAdd} />;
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
}: {
  photo: Photo;
  count: number;
  upload?: Upload;
  link?: string;
  size: Size;
  onOpen: (photo: Photo) => void;
  onDrop: (photo: Photo, place: number) => void;
}) {
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const lifted = useSharedValue(false);
  const drop = (dx: number, dy: number) => {
    const place = placeAt(photo.position, dx, dy, size);
    if (place !== null && place !== photo.position) onDrop(photo, place);
  };
  const pan = usePanGesture({
    activateAfterLongPress: LIFT_MS,
    onActivate: () => {
      'worklet';
      lifted.set(true);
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
    },
  });
  const lift = useAnimatedStyle(() => ({
    zIndex: lifted.value ? 1 : 0,
    transform: [
      { translateX: x.value },
      { translateY: y.value },
      { scale: lifted.value ? 1.05 : 1 },
    ],
  }));

  const paused = upload ? upload.paused : photo.lost;
  const status = paused ? t.paused : upload ? t.uploading : t.status[photo.moderation_status];
  const isCard = photo.position === 1;
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={lift}>
        <Tile
          size={size}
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
            <View style={styles.card}>
              <StatusBadge label={t.card} />
            </View>
          )}
          {paused || upload ? (
            <Progress upload={upload ?? { progress: 0, paused: true }} />
          ) : (
            <StatusBadge kind={kinds[photo.moderation_status]} label={status} />
          )}
        </Tile>
      </Animated.View>
    </GestureDetector>
  );
}

function Progress({ upload }: { upload: Pick<Upload, 'progress' | 'paused'> }) {
  return upload.paused ? (
    <Text variant="caption">{en.errors.P05}</Text>
  ) : (
    <View style={styles.progress}>
      <Text variant="caption">{t.uploading}</Text>
      <ProgressBar label={t.uploading} progress={upload.progress} />
    </View>
  );
}

function Tile({
  size,
  label,
  onPress,
  children,
}: {
  size: Size;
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
      style={[styles.tile, size, { backgroundColor: c.surf }]}
    >
      {children}
    </Pressable>
  );
}

function AddTile({ size, onPress }: { size: Size; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.add}
      onPress={onPress}
      style={[styles.tile, styles.empty, size, { borderColor: c.muted }]}
    >
      <PlusIcon size={icon.md} color={c.ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  tile: {
    borderRadius: radius.md,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    padding: space.xxs,
  },
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: border.divider,
    borderStyle: 'dashed',
  },
  card: { position: 'absolute', top: space.xxs, left: space.xxs },
  progress: { gap: space.xxs },
});
