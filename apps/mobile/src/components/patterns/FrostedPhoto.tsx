import { photoBand } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { FrostArea } from '@/components/ui/Frost';
import { frostBand } from '@/lib/frostBand';
import { useTheme } from '@/theme/useTheme';

export type ShownPhoto = { id: string; url: string | undefined };

// Blurred this much, a photo needs no more than this.
const SAMPLE = 64;
const WAVES: [number, number] = [9, 9];

async function readColours({ id, url }: ShownPhoto) {
  const small = await Image.loadAsync(
    { uri: url!, cacheKey: id },
    { maxWidth: SAMPLE, maxHeight: SAMPLE },
  );
  const hash = await Image.generateBlurhashAsync(small, WAVES);
  return hash ? { hash, width: small.width, height: small.height } : null;
}

type Props = {
  // Without one, tile is shown in its place.
  photo?: ShownPhoto;
  tile?: ReactNode;
  band: 'card' | 'profile';
  // Where the photo sits, top to bottom (0 to 1), when it is taller than its place.
  focus: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

// A photo with the deck's frosted band under the words at its bottom, the same in both themes. The
// card preview and the full profile use it.
export function FrostedPhoto({ photo, tile, band, focus, style, children }: Props) {
  const { c } = useTheme();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  // Kept with the server data, so it goes on sign-out too.
  const { data: colours = null } = useQuery({
    queryKey: ['photo-colours', photo?.id],
    queryFn: () => readColours(photo!),
    enabled: Boolean(photo?.url),
    staleTime: Infinity,
  });
  const uri =
    size && frostBand(photo ? colours : null, size, focus, photoBand[photo ? band : 'tile']);
  return (
    <View
      style={[styles.clip, { backgroundColor: c.surf }, style]}
      onLayout={(e) => setSize(e.nativeEvent.layout)}
    >
      <FrostArea
        style={styles.fill}
        backdrop={
          <>
            {photo ? (
              <Image
                source={photo.url ? { uri: photo.url, cacheKey: photo.id } : null}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                contentPosition={{ left: '50%', top: `${focus * 100}%` }}
                accessible={false}
              />
            ) : (
              tile
            )}
            {uri && (
              <Image source={{ uri }} style={styles.band} contentFit="fill" accessible={false} />
            )}
          </>
        }
      >
        {children}
      </FrostArea>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  fill: { flex: 1 },
  band: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: `${photoBand.height * 100}%`,
  },
});
