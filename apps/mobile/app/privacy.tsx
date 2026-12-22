import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SettingsGroup } from '@/components/patterns/SettingsGroup';
import { Banner } from '@/components/ui/Banner';
import { ErrorState } from '@/components/ui/ErrorState';
import { Glow } from '@/components/ui/Glow';
import { Header } from '@/components/ui/Header';
import { Switch } from '@/components/ui/Switch';
import { Text } from '@/components/ui/Text';
import { hideableAnswers, setFieldHidden } from '@/features/profile/privacy';
import { profileKeys, readProfileDraft } from '@/features/profile/profileSteps';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { useTheme } from '@/theme/useTheme';

const t = en.privacy;
const words = (error: unknown) =>
  describeError(error instanceof ApiError ? error : new ApiError('', null)).message ??
  en.errors.G02!;

// Hide or show each answer (FT-026; PRD B6 and C08). A switch changes at once and goes back, with the
// reason, if the server doesn't save it. The consents join this screen in FT-068.
export default function Privacy() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const draft = useQuery({ queryKey: profileKeys.draft, queryFn: readProfileDraft });
  const [error, setError] = useState<string | null>(null);

  if (draft.isError && !draft.data) {
    return <ErrorState message={words(draft.error)} onRetry={() => void draft.refetch()} />;
  }

  const change = async (field: string, hidden: boolean) => {
    setError(null);
    try {
      await setFieldHidden(field, hidden);
    } catch (e) {
      setError(words(e));
    }
  };
  const groups = draft.data ? hideableAnswers(draft.data) : null;

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow />
      <Header title={t.title} onBack={() => router.back()} />
      {/* Above the list, so it shows wherever the member has scrolled to. */}
      {error && (
        <View style={styles.error}>
          <Banner kind="error" message={error} />
        </View>
      )}
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space.xl }]}
      >
        <Text variant="intro" color="muted" style={styles.intro}>
          {t.intro}
        </Text>
        {groups?.length === 0 && (
          <Text variant="intro" style={[styles.intro, styles.empty]}>
            {t.empty}
          </Text>
        )}
        {groups?.map(({ title, answers }) => (
          <SettingsGroup key={title} title={title}>
            {answers.map(({ field, label, answer, hidden }, i) => (
              <Switch
                key={field}
                label={label}
                detail={answer}
                hint={t.hint}
                value={!hidden}
                onValueChange={(show) => void change(field, !show)}
                divider={i < answers.length - 1}
              />
            ))}
          </SettingsGroup>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { paddingHorizontal: space.md, paddingTop: space.sm },
  intro: { paddingHorizontal: space.xxs },
  error: { paddingHorizontal: space.md, paddingTop: space.xs },
  empty: { marginTop: space.md },
});
