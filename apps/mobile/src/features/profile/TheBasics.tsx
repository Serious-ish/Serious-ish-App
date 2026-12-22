import { deckSpace, depth, space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';

import { StepScreen } from '@/components/patterns/StepScreen';
import { ErrorState } from '@/components/ui/ErrorState';
import { Text } from '@/components/ui/Text';
import { TextField, ValueField } from '@/components/ui/TextField';
import {
  ageOn,
  dateOfBirthProblem,
  isoDate,
  readSignUpDetails,
  saveDateOfBirth,
  signUpKeys,
} from '@/features/auth/signUpDetails';
import { useLeave } from '@/features/auth/useLeave';
import { en } from '@/i18n/en';
import { checkAgeSignal } from '@/lib/ageSignal';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { PROFILE_STEPS } from '@/lib/gate';
import { useSession } from '@/lib/session';
import { useTheme } from '@/theme/useTheme';

import { LocationField, type Place } from './LocationField';
import {
  feetAndInches,
  HEIGHT_CM,
  HOMETOWN_MAX,
  profileKeys,
  readProfileDraft,
  type ProfileDraft,
} from './profileSteps';
import { StepFrame, useStepSave } from './StepFrame';

// P01 The basics (FT-017, FT-022), the deck's four fields on one screen. The date of birth is typed
// as DD MM YYYY and reads "14 March 1997" with the age in a red pill. Continue saves it first, and it
// locks: from then on the server gives back only the age. Under 18 the server blocks the member and
// the status gate opens the block screen (A09). At 18 or over, the phone's app-store age signal is
// asked once (FT-018); one showing under 18 blocks the same way. Then the rest of the step is saved.
export function TheBasics() {
  const details = useQuery({ queryKey: signUpKeys.details, queryFn: readSignUpDetails });
  const draft = useQuery({ queryKey: profileKeys.draft, queryFn: readProfileDraft });
  const failed = [details, draft].find((q) => q.isError && q.data === undefined);
  if (failed) {
    const error = failed.error instanceof ApiError ? failed.error : new ApiError('', null);
    return (
      <ErrorState
        message={describeError(error).message ?? en.errors.G02!}
        onRetry={() => void Promise.all([details.refetch(), draft.refetch()])}
      />
    );
  }
  if (details.isPending || draft.isPending) {
    return (
      <StepScreen
        title={en.basics.title}
        intro={en.basics.intro}
        step={{ n: 1, of: PROFILE_STEPS, line: true }}
        footer={null}
      />
    );
  }
  return <Form savedAge={details.data?.age ?? null} draft={draft.data ?? null} />;
}

function Form({ savedAge, draft }: { savedAge: number | null; draft: ProfileDraft | null }) {
  const { userId } = useSession();
  const leave = useLeave();
  const { saving, error, save } = useStepSave(1);
  const [date, setDate] = useState(''); // DDMMYYYY
  const [dateRefused, setDateRefused] = useState(false);
  const [dateError, setDateError] = useState<string | null>(null);
  const [savingDate, setSavingDate] = useState(false);
  const [place, setPlace] = useState<Place>(
    draft ? { kind: 'kept', label: draft.area_label } : { kind: 'unset' },
  );
  const [hometown, setHometown] = useState(draft?.hometown ?? '');
  const [height, setHeight] = useState(draft?.height_cm ? String(draft.height_cm) : '');
  const [checked, setChecked] = useState(false);

  const parts = [date.slice(2, 4), date.slice(0, 2), date.slice(4)] as const;
  const [month, day, year] = parts;
  const dateGood = dateOfBirthProblem(...parts) === null;
  const inWords = dateGood
    ? `${Number(day)} ${en.basics.months[Number(month) - 1]} ${year}`
    : undefined;
  const age = savedAge ?? (dateGood ? ageOn(isoDate(...parts)) : null);

  const typeDate = (text: string) => {
    const digits = text.replace(/\D/g, '').slice(0, 8);
    setDate(digits);
    setDateRefused(false);
    // A whole date: put the keyboard away, so it can be read back in words before it is locked.
    if (dateOfBirthProblem(digits.slice(2, 4), digits.slice(0, 2), digits.slice(4)) === null)
      Keyboard.dismiss();
  };

  const cm = height === '' ? null : Number(height);
  const heightBad = cm !== null && (cm < HEIGHT_CM.min || cm > HEIGHT_CM.max);

  // True once the date is saved and the member is 18 or over by it and by the phone's age signal.
  const passAge = async () => {
    if (savedAge !== null) return true;
    setSavingDate(true);
    setDateError(null);
    try {
      if ((await saveDateOfBirth(...parts)) !== 'adult') return false;
      return !userId || (await checkAgeSignal(userId)) !== 'under_18';
    } catch (thrown) {
      const view = describeError(thrown instanceof ApiError ? thrown : new ApiError('', null));
      if (view.id === 'V02') setDateRefused(true);
      else setDateError(view.message);
      return false;
    } finally {
      setSavingDate(false);
    }
  };

  const onContinue = async () => {
    setChecked(true);
    // Everything is checked before the date is saved, because that can't be undone.
    if ((savedAge === null && !dateGood) || place.kind === 'unset' || heightBad) return;
    if (!(await passAge())) return;
    const answers: Record<string, unknown> = { hometown, height_cm: cm };
    if (place.kind === 'point') answers.location = { lat: place.lat, lng: place.lng };
    if (place.kind === 'none') answers.location = null;
    await save(answers);
  };

  const pill = age === null ? undefined : <AgePill age={age} />;
  return (
    <StepFrame
      step={1}
      title={en.basics.title}
      intro={en.basics.intro}
      onBack={leave.ask}
      onContinue={() => void onContinue()}
      saving={saving || savingDate}
      error={dateError ?? error?.message}
    >
      {savedAge !== null ? (
        <ValueField
          label={en.basics.dateOfBirth}
          value={inWords ?? en.basics.dateSaved}
          suffix={pill}
          helper={en.basics.notice}
        />
      ) : (
        <TextField
          label={en.basics.dateOfBirth}
          value={[day, month, year].filter(Boolean).join(' ')}
          display={inWords}
          suffix={pill}
          placeholder={en.basics.dateFormat}
          onChangeText={typeDate}
          keyboardType="number-pad"
          helper={en.basics.notice}
          error={dateRefused || (checked && !dateGood) ? en.errors.V02! : undefined}
        />
      )}
      <LocationField
        place={place}
        onChange={setPlace}
        error={checked && place.kind === 'unset' ? en.errors.P02! : undefined}
      />
      <TextField
        label={en.basics.hometown}
        value={hometown}
        onChangeText={setHometown}
        maxLength={HOMETOWN_MAX}
        autoCapitalize="words"
      />
      <TextField
        label={en.basics.height}
        value={height}
        display={
          cm !== null && !heightBad
            ? en.basics.heightShown(feetAndInches(cm).feet, feetAndInches(cm).inches, cm)
            : undefined
        }
        placeholder={en.basics.heightUnit}
        onChangeText={(text) => setHeight(text.replace(/\D/g, '').slice(0, 3))}
        keyboardType="number-pad"
        error={checked && heightBad ? en.errors.P03! : undefined}
      />
      {leave.dialog}
    </StepFrame>
  );
}

// The deck's red pill at the end of the date: "29 years old".
function AgePill({ age }: { age: number }) {
  const { c } = useTheme();
  return (
    <View style={[styles.pill, { backgroundColor: c.brand, boxShadow: depth(c).small }]}>
      <Text variant="ageNumber" control color="onbrand">
        {age}
      </Text>
      <Text variant="noteL" control color="onbrand">
        {en.basics.yearsOld}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.tight,
    borderRadius: 12,
    paddingHorizontal: space.sm,
    marginRight: -6,
  },
});
