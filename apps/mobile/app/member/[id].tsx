import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';

import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner } from '@/components/ui/Banner';
import { ErrorState } from '@/components/ui/ErrorState';
import { decide, failure, matchRoute, useMember, type Decision } from '@/features/discovery/feed';
import { LimitDialog, type Limit } from '@/features/discovery/LimitDialog';
import { ProfileButtons } from '@/features/discovery/SwipeButtons';
import { FullProfile } from '@/features/profile/FullProfile';
import { usePhotoLinks } from '@/features/profile/photos';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { readUsage, usageKeys } from '@/lib/usage';

// B02, another member's full profile, over the stack (FT-031). Back leaves the stack as it was. Pass,
// Super like and Like close this, and the card under it then goes the same way as a swipe.
export default function Member() {
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: card, error, refetch } = useMember(id);
  const ids = card?.photos.map((p) => p.photo_id) ?? [];
  const { data: links = {} } = usePhotoLinks(ids);
  const { data: usage } = useQuery({ queryKey: usageKeys.mine, queryFn: readUsage });

  const back = () => (router.canGoBack() ? router.back() : router.replace('/home'));
  // One choice, and one step back, however fast it is tapped.
  const left = useRef(false);
  const [limit, setLimit] = useState<Limit | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const choose = async (decision: Decision) => {
    if (left.current) return;
    left.current = true;
    setProblem(null);
    // The card under this shows how it went. Without one, this stays until the choice is saved.
    const saving = decide(id, decision);
    const outcome = saving && (await saving);
    if (outcome?.kind === 'done' && outcome.matchId)
      return router.replace(matchRoute(outcome.matchId, id));
    if (!outcome || outcome.kind === 'done' || outcome.kind === 'gone') return back();
    left.current = false;
    if (outcome.kind === 'failed') setProblem(failure(outcome.error));
    else setLimit(decision === 'superlike' ? 'superlike' : 'like');
  };
  // Blocked, suspended or left: the server doesn't say which, and neither does this (D07).
  if (card === null) {
    return (
      <ErrorState
        message={en.errors.D07!}
        retryLabel={en.nav.back}
        onRetry={() => void choose('gone')}
      />
    );
  }
  if (!card) {
    if (!error) return null;
    const { message } = describeError(error instanceof ApiError ? error : new ApiError('', null));
    return <ErrorState message={message ?? en.errors.G02!} onRetry={() => void refetch()} />;
  }
  return (
    <>
      <FullProfile
        card={card}
        photos={ids.map((photo) => ({ id: photo }))}
        links={links}
        onBack={back}
        actions={<ProfileButtons superlike={usage?.superlike} onPress={(a) => void choose(a)} />}
      />
      {problem && (
        <View style={[styles.problem, { top: insets.top }]}>
          <Banner kind="error" message={problem} onHide={() => setProblem(null)} />
        </View>
      )}
      <LimitDialog limit={limit} tier={usage?.tier} onClose={() => setLimit(null)} />
    </>
  );
}

const styles = StyleSheet.create({
  problem: { position: 'absolute', left: space.md, right: space.md },
});
