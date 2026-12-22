import { space } from '@serious-ish/design-tokens';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { StepScreen } from '@/components/patterns/StepScreen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Text } from '@/components/ui/Text';
import { FieldError } from '@/components/ui/TextField';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { PROFILE_STEPS } from '@/lib/gate';

import { nextStep, saveStep } from './profileSteps';

// One profile step (Frontend Specification 7.5): back, the red line and "n of 11", Skip on the
// optional steps, the deck's title and intro, the answers, then Continue.
export function StepFrame({
  step,
  title,
  intro,
  onBack,
  onContinue,
  onSkip,
  cta = en.auth.continue,
  ctaOff = false,
  saving = false,
  blocked,
  error,
  children,
}: {
  step: number;
  title: string;
  intro?: string;
  // Instead of the step before.
  onBack?: () => void;
  onContinue: () => void;
  cta?: string;
  // Closed, with the reason in its own words ("Finish — one prompt left").
  ctaOff?: boolean;
  onSkip?: () => void;
  saving?: boolean;
  // Why Continue cannot be used yet, shown above it (7.5: a disabled button always says why).
  blocked?: string | null;
  error?: string | null;
  children: ReactNode;
}) {
  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/profile/[step]', params: { step: String(step - 1) } });
  };
  return (
    <StepScreen
      title={title}
      intro={intro}
      onBack={onBack ?? back}
      step={{ n: step, of: PROFILE_STEPS, line: true }}
      onSkip={onSkip}
      footer={
        <>
          {blocked && (
            <Text variant="hint" color="muted" accessibilityLiveRegion="polite">
              {blocked}
            </Text>
          )}
          <Button
            label={cta}
            onPress={onContinue}
            loading={saving}
            disabled={ctaOff || Boolean(blocked)}
          />
        </>
      }
    >
      {error && <Banner kind="error" message={error} />}
      {children}
    </StepScreen>
  );
}

// Chips for one question: one answer, or several. Tapping a chosen single answer
// clears it, so an optional question can be left empty again. `extra` answers wait behind a last chip,
// "More options"; `more` is a last chip that opens something else ("Add your own"); `helper` is the
// grey line under the chips; `small` is how Edit profile draws them.
export function ChipGroup({
  label,
  options,
  value,
  onChange,
  extra = [],
  more,
  helper,
  error,
  small = false,
}: {
  label: string;
  options: readonly string[];
  value: string | null | string[];
  onChange: (value: string | null | string[]) => void;
  extra?: readonly string[];
  more?: { label: string; selected?: boolean; onPress: () => void };
  helper?: string;
  error?: string;
  small?: boolean;
}) {
  const multi = Array.isArray(value);
  const chosen = multi ? value : value ? [value] : [];
  const [open, setOpen] = useState(chosen.some((o) => extra.includes(o)));
  const toggle = (option: string) => {
    if (!multi) return onChange(value === option ? null : option);
    if (chosen.includes(option)) return onChange(chosen.filter((o) => o !== option));
    onChange([...chosen, option]);
  };
  return (
    <View style={[styles.group, small && styles.small]} accessibilityRole="none">
      <Text variant="fieldLabel" color="muted" accessibilityRole="header">
        {label}
      </Text>
      <View style={styles.chips}>
        {[...options, ...(open ? extra : [])].map((option) => (
          <Chip
            key={option}
            label={en.profile.options[option] ?? option}
            selected={chosen.includes(option)}
            small={small}
            onPress={() => toggle(option)}
          />
        ))}
        {extra.length > 0 && !open && (
          <Chip small={small} label={en.profile.moreOptions} onPress={() => setOpen(true)} />
        )}
        {more && <Chip small={small} {...more} />}
      </View>
      {helper && (
        <Text variant="hint" color="muted" style={styles.helper}>
          {helper}
        </Text>
      )}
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

// The deck: 9 from a label to its chips, 8 from the chips to the grey line.
export const GROUP_GAP = 9;
const SMALL_GAP = 10.5;

const styles = StyleSheet.create({
  group: { gap: GROUP_GAP },
  small: { gap: SMALL_GAP },
  helper: { marginTop: space.xs - GROUP_GAP },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
});
