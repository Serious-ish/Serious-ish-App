import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';

import { useRef } from 'react';

import { ErrorState } from '@/components/ui/ErrorState';
import { decide, useMember, type Decision } from '@/features/discovery/feed';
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
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: card, error, refetch } = useMember(id);
  const ids = card?.photos.map((p) => p.photo_id) ?? [];
  const { data: links = {} } = usePhotoLinks(ids);
  const { data: usage } = useQuery({ queryKey: usageKeys.mine, queryFn: readUsage });

  const back = () => (router.canGoBack() ? router.back() : router.replace('/home'));
  // One choice, and one step back, however fast it is tapped.
  const left = useRef(false);
  const choose = (decision: Decision) => {
    if (left.current) return;
    left.current = true;
    decide(id, decision);
    back();
  };
  // Blocked, suspended or left: the server doesn't say which, and neither does this (D07).
  if (card === null) {
    return (
      <ErrorState
        message={en.errors.D07!}
        retryLabel={en.nav.back}
        onRetry={() => choose('gone')}
      />
    );
  }
  if (!card) {
    if (!error) return null;
    const { message } = describeError(error instanceof ApiError ? error : new ApiError('', null));
    return <ErrorState message={message ?? en.errors.G02!} onRetry={() => void refetch()} />;
  }
  return (
    <FullProfile
      card={card}
      photos={ids.map((photo) => ({ id: photo }))}
      links={links}
      onBack={back}
      actions={<ProfileButtons superlike={usage?.superlike} onPress={choose} />}
    />
  );
}
