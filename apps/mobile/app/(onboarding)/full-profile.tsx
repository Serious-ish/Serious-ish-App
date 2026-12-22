import { router } from 'expo-router';

import { ErrorState } from '@/components/ui/ErrorState';
import { FullProfile } from '@/features/profile/FullProfile';
import { useMyCard } from '@/features/profile/myCard';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';

// The member's own full profile, as others will see it (FT-027).
export default function MyFullProfile() {
  const { data, error, refetch, links } = useMyCard();
  if (error && !data) {
    const { message } = describeError(error instanceof ApiError ? error : new ApiError('', null));
    return <ErrorState message={message ?? en.errors.G02!} onRetry={() => void refetch()} />;
  }
  const back = () => (router.canGoBack() ? router.back() : router.replace('/preview'));
  return data && <FullProfile {...data} links={links} onBack={back} />;
}
