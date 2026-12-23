import { deckSpace, depth, matchGlow, shadow, space } from '@serious-ish/design-tokens';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/ErrorState';
import { LineIcon } from '@/components/ui/LineIcon';
import { Text } from '@/components/ui/Text';
import { useMember } from '@/features/discovery/feed';
import { Hearts } from '@/features/discovery/Hearts';
import { quoteFor, timeLeft, useMatch } from '@/features/discovery/match';
import { Cast } from '@/features/discovery/SwipeButtons';
import { useMyPhoto, usePhotoLinks } from '@/features/profile/photos';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { useTheme } from '@/theme/useTheme';

const t = en.match;
const WIDTH = 300;
const QUOTE_CORNER = 22;

const back = () => (router.canGoBack() ? router.back() : router.replace('/home'));

// B06, the match moment (FT-035; PRD C8), as the deck draws it. The match exists by now: this only
// says so. It opens over whatever is on screen, and Keep swiping goes back there.
// The link holds only the match's ID, and nothing is said until the server has shown the match: anyone
// can write a link.
export default function Page() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: match, error, refetch } = useMatch(id);
  if (!match) return <Waiting gone={match === null} error={error} retry={refetch} />;
  return <Moment id={id} other={match.other} left={timeLeft(match.expiresAt)} />;
}

function Waiting(props: { gone: boolean; error: Error | null; retry: () => unknown }) {
  const { c } = useTheme();
  // The server doesn't say why, and neither does this (D07).
  if (props.gone)
    return <ErrorState message={en.errors.D07!} retryLabel={en.nav.back} onRetry={back} />;
  if (!props.error) return <View style={[styles.screen, { backgroundColor: c.bg }]} />;
  const message = props.error instanceof ApiError ? describeError(props.error).message : undefined;
  return <ErrorState message={message ?? en.errors.G02!} onRetry={() => void props.retry()} />;
}

function Moment({ id, other, left }: { id: string; other: string; left: string | null }) {
  const { c } = useTheme();
  const { data: them, error, refetch } = useMember(other);
  const { data: links = {} } = usePhotoLinks(them?.photos.map((p) => p.photo_id) ?? []);
  const mine = useMyPhoto();

  if (!them) return <Waiting gone={them === null} error={error} retry={refetch} />;
  const photo = them.photos[0]?.photo_id;
  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { experimental_backgroundImage: matchGlow(c.surf, `${c.surf}00`) },
        ]}
      />
      {/* It scrolls only when large text makes it taller than the screen. */}
      <ScrollView alwaysBounceVertical={false} contentContainerStyle={styles.body}>
        <View style={styles.hearts}>
          <Cast colour={shadow(c, 0.16)} y={16} blur={26}>
            <Hearts mine={mine} theirs={photo ? { id: photo, url: links[photo] } : undefined} />
          </Cast>
        </View>
        <Text variant="matchTitle" accessibilityRole="header" style={styles.centred}>
          <Text variant="matchLead" color="muted">
            {t.its}
          </Text>{' '}
          <Text variant="matchTitle" color="brand">
            {t.match}
          </Text>
        </Text>
        <Text variant="matchLine" color="muted" style={[styles.centred, styles.line]}>
          {t.both(them.display_name)}
        </Text>
        <View style={[styles.quote, { backgroundColor: c.glass, boxShadow: depth(c).glass }]}>
          <Text variant="matchQuote" style={styles.centred}>
            {quoteFor(id)}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button
            label={t.sayHello}
            onPress={() => router.dismissTo({ pathname: '/chat', params: { match: id } })}
          />
          <Button label={t.keepSwiping} variant="secondary" onPress={back} />
        </View>
        {/* Its place is kept when there is no time left to show. */}
        <View style={styles.window}>
          {left && (
            <>
              <LineIcon name="clock" size={14} color={c.muted} />
              <Text variant="matchWindow" color="muted" style={styles.centred}>
                {t.window(left)}
              </Text>
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: space['3xl'],
    paddingHorizontal: space.lg + space.xs,
  },
  hearts: { marginBottom: deckSpace.match.hearts },
  centred: { textAlign: 'center' },
  line: { marginTop: deckSpace.inline },
  quote: {
    maxWidth: WIDTH + 2 * deckSpace.card,
    marginTop: deckSpace.match.quote,
    paddingVertical: space.md,
    paddingHorizontal: deckSpace.card,
    borderRadius: QUOTE_CORNER,
  },
  actions: { width: '100%', maxWidth: WIDTH, marginTop: deckSpace.match.actions, gap: space.sm },
  window: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.onCard,
    minHeight: 18,
    marginTop: space.lg,
  },
});
