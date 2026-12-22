import { deckSpace } from '@serious-ish/design-tokens';
import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { HintCard } from '@/components/patterns/HintCard';
import { StepScreen } from '@/components/patterns/StepScreen';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/ErrorState';
import { LineIcon } from '@/components/ui/LineIcon';
import { Spinner } from '@/components/ui/Spinner';
import { useMyCard } from '@/features/profile/myCard';
import { PreviewCard } from '@/features/profile/PreviewCard';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { PROFILE_STEPS } from '@/lib/gate';
import { useTheme } from '@/theme/useTheme';

const t = en.card;
const INFO = 18;

// P12, This is your card (FT-027): after the last profile step and before the age check. Tapping the
// card opens the full profile, as in the deck.
export default function Preview() {
  const { c } = useTheme();
  const { data, error, refetch, links } = useMyCard();
  if (error && !data) {
    const { message } = describeError(error instanceof ApiError ? error : new ApiError('', null));
    return <ErrorState message={message ?? en.errors.G02!} onRetry={() => void refetch()} />;
  }
  // In place of this screen, so the steps' own back arrows still lead through the steps.
  const edit = () =>
    router.replace({ pathname: '/profile/[step]', params: { step: String(PROFILE_STEPS) } });
  return (
    <StepScreen
      title={t.title}
      onBack={edit}
      fill
      footer={
        <>
          <Button label={t.looksRight} onPress={() => router.push('/age-check')} disabled={!data} />
          <Button label={t.goBack} variant="text" onPress={edit} />
        </>
      }
    >
      <View style={styles.body}>
        {data ? (
          <PreviewCard
            card={data.card}
            photo={data.photos[0]}
            links={links}
            onPress={() => router.push('/full-profile')}
          />
        ) : (
          <View style={styles.loading}>
            <Spinner />
          </View>
        )}
        <HintCard icon={<LineIcon name="info" size={INFO} color={c.ink} />} text={t.note} wide />
      </View>
    </StepScreen>
  );
}

const styles = StyleSheet.create({
  body: { flex: 1, gap: deckSpace.row },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
