import { space } from '@serious-ish/design-tokens';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Header } from '@/components/ui/Header';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Text } from '@/components/ui/Text';
import { FieldError } from '@/components/ui/TextField';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { PROFILE_STEPS } from '@/lib/gate';
import { useTheme } from '@/theme/useTheme';

import { nextStep, saveStep } from './profileSteps';

// One profile step (Frontend Specification 7.5): back, "n of 11", the deck's title and intro,
// the answers, then Continue, with Skip on the optional steps. Step 1 has no back: the sign-up
// details before it are finished.
export function StepFrame({
  step,
  title,
  intro,
  onContinue,
  onSkip,
  saving = false,
  blocked,
  error,
  children,
}: {
  step: number;
  title: string;
  intro?: string;
  onContinue: () => void;
  onSkip?: () => void;
  saving?: boolean;
  // Why Continue cannot be used yet, shown above it (7.5: a disabled button always says why).
  blocked?: string | null;
  error?: string | null;
  children: ReactNode;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const back =
    step > 1
      ? () => {
          if (router.canGoBack()) router.back();
          else router.replace({ pathname: '/profile/[step]', params: { step: String(step - 1) } });
        }
      : undefined;
  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Header title={title} onBack={back} />
      <View style={styles.progress}>
        <ProgressBar label={en.profile.step(step, PROFILE_STEPS)} progress={step / PROFILE_STEPS} />
        <Text variant="caption" color="muted">
          {en.profile.step(step, PROFILE_STEPS)}
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {error && <Banner kind="error" message={error} />}
        {intro && <Text color="muted">{intro}</Text>}
        {children}
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: space.lg + insets.bottom }]}>
        {blocked && (
          <Text variant="caption" color="muted" accessibilityLiveRegion="polite">
            {blocked}
          </Text>
        )}
        <Button
          label={en.auth.continue}
          onPress={onContinue}
          loading={saving}
          disabled={Boolean(blocked)}
        />
        {onSkip && <Button label={en.profile.skip} variant="text" onPress={onSkip} />}
      </View>
    </View>
  );
}

// Chips for one question: one answer, or several (up to max). Tapping a chosen single answer
// clears it, so an optional question can be left empty again.
export function ChipGroup({
  label,
  options,
  value,
  onChange,
  max,
  error,
}: {
  label: string;
  options: readonly string[];
  value: string | null | string[];
  onChange: (value: string | null | string[]) => void;
  max?: number;
  error?: string;
}) {
  const multi = Array.isArray(value);
  const chosen = multi ? value : value ? [value] : [];
  const toggle = (option: string) => {
    if (!multi) return onChange(value === option ? null : option);
    if (chosen.includes(option)) return onChange(chosen.filter((o) => o !== option));
    if (max !== undefined && chosen.length >= max) return;
    onChange([...chosen, option]);
  };
  return (
    <View style={styles.group} accessibilityRole="none">
      <Text variant="label" accessibilityRole="header">
        {label}
      </Text>
      <View style={styles.chips}>
        {options.map((option) => (
          <Chip
            key={option}
            label={en.profile.options[option] ?? option}
            selected={chosen.includes(option)}
            onPress={() => toggle(option)}
          />
        ))}
      </View>
      {error && <FieldError message={error} />}
    </View>
  );
}

// Saving a step and moving on. A refusal shows above the answers (or under the field the step
// marks as required); the answers stay as typed.
export function useStepSave(step: number) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; id: string } | null>(null);
  const save = async (answers: Record<string, unknown>) => {
    setSaving(true);
    setError(null);
    try {
      await saveStep(step, answers);
      const next = nextStep(step);
      if (next === null) router.replace('/');
      else router.push({ pathname: '/profile/[step]', params: { step: String(next) } });
    } catch (thrown) {
      const view = describeError(thrown instanceof ApiError ? thrown : new ApiError('', null));
      if (view.message) setError({ message: view.message, id: view.id });
    } finally {
      setSaving(false);
    }
  };
  return { saving, error, save };
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  progress: { paddingHorizontal: space.lg, gap: space.xs },
  body: { padding: space.lg, gap: space.lg },
  footer: { paddingHorizontal: space.lg, gap: space.sm },
  group: { gap: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
