import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Checkbox } from '@/components/ui/Checkbox';
import { Chip } from '@/components/ui/Chip';
import { ErrorState } from '@/components/ui/ErrorState';
import { Text } from '@/components/ui/Text';
import { TextField } from '@/components/ui/TextField';
import { ToggleCard } from '@/components/ui/ToggleCard';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';

import { PhotosStep } from './PhotosStep';
import {
  choices,
  INTERESTS_MAX,
  profileKeys,
  readInterests,
  readProfileDraft,
  TEXT_MAX,
  type ProfileDraft,
} from './profileSteps';
import { PromptsStep } from './PromptsStep';
import { ChipGroup, GROUP_GAP, StepFrame, useStepSave } from './StepFrame';

// P02 to P11 (PRD 4.2; Frontend Specification 7.5). Each reads the member's saved answers, so
// coming back to a step shows what was chosen. Hide choices go to the server with the step.

type StepProps = { draft: ProfileDraft };
const t = en.profile;

// Shows a step once the saved answers have loaded. Step 1 (The basics) has created the profile by
// now; without it, the route guard sends the member back there.
export function ProfileStepScreen({ step }: { step: number }) {
  const draft = useQuery({ queryKey: profileKeys.draft, queryFn: readProfileDraft });
  if (draft.isError && !draft.data) {
    const error = draft.error instanceof ApiError ? draft.error : new ApiError('', null);
    return (
      <ErrorState
        message={describeError(error).message ?? en.errors.G02!}
        onRetry={() => void draft.refetch()}
      />
    );
  }
  if (!draft.data) return null;
  const Step = STEPS[step];
  return Step ? <Step draft={draft.data} /> : null;
}

const Hide = (props: { label: string; value: boolean; onValueChange: (on: boolean) => void }) => (
  <ToggleCard {...props} words={t.hideWords} />
);

const hidden = (draft: ProfileDraft, field: string) => draft.hidden_fields.includes(field);
const hiddenList = (fields: Record<string, boolean>) =>
  Object.entries(fields)
    .filter(([, on]) => on)
    .map(([field]) => field);

function Identity({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(2);
  const listed = (choices.pronouns as readonly string[]).includes(draft.pronouns ?? '');
  const [gender, setGender] = useState(draft.gender);
  const [pronouns, setPronouns] = useState(listed ? draft.pronouns : null);
  const [own, setOwn] = useState(listed ? '' : (draft.pronouns ?? ''));
  const [writing, setWriting] = useState(own !== '');
  const [sexuality, setSexuality] = useState(draft.sexual_orientation);
  const [ethnicity, setEthnicity] = useState(draft.ethnicity);
  const [hidePronouns, setHidePronouns] = useState(hidden(draft, 'pronouns'));
  const [hideSexuality, setHideSexuality] = useState(hidden(draft, 'sexual_orientation'));
  const [hideEthnicity, setHideEthnicity] = useState(hidden(draft, 'ethnicity'));
  const [checked, setChecked] = useState(false);

  const onContinue = () => {
    setChecked(true);
    if (!gender) return;
    void save({
      gender,
      pronouns: own.trim() || pronouns,
      sexuality,
      ethnicity,
      hidden: hiddenList({
        pronouns: hidePronouns,
        sexual_orientation: hideSexuality,
        ethnicity: hideEthnicity,
      }),
    });
  };

  return (
    <StepFrame
      step={2}
      title={t.identity.title}
      intro={t.identity.intro}
      onContinue={onContinue}
      saving={saving}
      error={error?.message}
    >
      <ChipGroup
        label={t.identity.gender}
        options={choices.gender}
        extra={choices.moreGenders}
        value={gender}
        onChange={(v) => setGender(v as string | null)}
        error={checked && !gender ? en.errors.P02! : undefined}
      />
      <ChipGroup
        label={`${t.identity.pronouns} ${en.ui.optional}`}
        options={choices.pronouns}
        value={pronouns}
        onChange={(v) => {
          setPronouns(v as string | null);
          setOwn('');
          setWriting(false);
        }}
        more={{
          label: t.identity.addPronouns,
          selected: writing,
          onPress: () => {
            setWriting(!writing);
            setPronouns(null);
            setOwn('');
          },
        }}
      />
      {writing && (
        <TextField
          label={t.identity.ownPronouns}
          value={own}
          onChangeText={setOwn}
          maxLength={20}
          autoCapitalize="none"
          error={error?.id === 'P03' && own ? en.errors.P03! : undefined}
        />
      )}
      <ChipGroup
        label={t.identity.sexuality}
        options={choices.sexuality}
        extra={choices.moreSexualities}
        value={sexuality}
        onChange={(v) => setSexuality(v as string | null)}
      />
      <ChipGroup
        label={`${t.identity.ethnicity} ${en.ui.optional}`}
        options={choices.ethnicity}
        extra={choices.moreEthnicities}
        value={ethnicity}
        onChange={(v) => setEthnicity(v as string | null)}
      />
      {/* Not in the deck, so after everything it draws. */}
      <Hide label={t.identity.hidePronouns} value={hidePronouns} onValueChange={setHidePronouns} />
      <Hide
        label={t.identity.hideSexuality}
        value={hideSexuality}
        onValueChange={setHideSexuality}
      />
      <Hide
        label={t.identity.hideEthnicity}
        value={hideEthnicity}
        onValueChange={setHideEthnicity}
      />
    </StepFrame>
  );
}

// Who to date is required (it is the feed's first filter); the intent can be skipped and is then
// saved as Still figuring out (DEC-12).
function Preferences({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(3);
  const [seeking, setSeeking] = useState<string[]>(
    draft.seeking.length ? draft.seeking : ['everyone'],
  );
  const [intent, setIntent] = useState<string | null>(
    draft.onboarding_step >= 3 ? draft.relationship_intent : null,
  );
  const [checked, setChecked] = useState(false);

  // Everyone is on by default; choosing specific people turns it off, and the other way round.
  const chooseSeeking = (next: string[]) => {
    const added = next.find((v) => !seeking.includes(v));
    if (added === 'everyone') return setSeeking(['everyone']);
    setSeeking(next.filter((v) => v !== 'everyone'));
  };
  const onContinue = () => {
    setChecked(true);
    if (seeking.length === 0) return;
    void save({ seeking, intent });
  };

  return (
    <StepFrame
      step={3}
      title={t.preferences.title}
      onContinue={onContinue}
      saving={saving}
      error={error?.message}
    >
      <ChipGroup
        label={t.preferences.seeking}
        options={choices.seeking}
        value={seeking}
        onChange={(v) => chooseSeeking(v as string[])}
        helper={t.preferences.seekingHelper}
        error={checked && seeking.length === 0 ? en.errors.P02! : undefined}
      />
      <ChipGroup
        label={t.preferences.intent}
        options={choices.intent}
        value={intent}
        onChange={(v) => setIntent(v as string | null)}
      />
    </StepFrame>
  );
}

// The deck's two frames, education then workplace, saved together as one step. All optional: Skip on
// the first leaves what was saved before and opens the second.
// ponytail: the second frame is state, not a route, so an edge swipe on it goes back two frames.
function Work({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(4);
  const [education, setEducation] = useState(draft.education_level);
  const [school, setSchool] = useState(draft.school ?? '');
  const [studying, setStudying] = useState(draft.currently_studying ?? false);
  const [employer, setEmployer] = useState(draft.employer ?? '');
  const [jobTitle, setJobTitle] = useState(draft.job_title ?? '');
  const [atWork, setAtWork] = useState(false);
  const learnt = { education, school, studying };

  if (atWork) {
    return (
      <StepFrame
        key="work"
        step={4}
        title={t.work.workTitle}
        onBack={() => setAtWork(false)}
        onContinue={() => void save({ ...learnt, employer, job_title: jobTitle })}
        onSkip={() => void save(learnt)}
        saving={saving}
        error={error?.message}
      >
        <TextField
          label={t.work.employer}
          value={employer}
          onChangeText={setEmployer}
          maxLength={TEXT_MAX}
        />
        <TextField
          label={t.work.jobTitle}
          value={jobTitle}
          onChangeText={setJobTitle}
          maxLength={TEXT_MAX}
        />
      </StepFrame>
    );
  }
  return (
    <StepFrame
      key="education"
      step={4}
      title={t.work.title}
      intro={t.work.intro}
      onContinue={() => setAtWork(true)}
      onSkip={() => {
        setEducation(draft.education_level);
        setSchool(draft.school ?? '');
        setStudying(draft.currently_studying ?? false);
        setAtWork(true);
      }}
      saving={saving}
      error={error?.message}
    >
      <ChipGroup
        label={t.work.education}
        options={choices.education}
        value={education}
        onChange={(v) => setEducation(v as string | null)}
      />
      <TextField
        label={t.work.school}
        value={school}
        onChangeText={setSchool}
        helper={t.work.schoolHelper}
        maxLength={TEXT_MAX}
      />
      <Checkbox label={t.work.studying} value={studying} onValueChange={setStudying} />
    </StepFrame>
  );
}

function Children({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(5);
  const [has, setHas] = useState(draft.has_children);
  const [wants, setWants] = useState(draft.wants_children);
  const [hide, setHide] = useState(
    hidden(draft, 'has_children') || hidden(draft, 'wants_children'),
  );
  const hide2 = { has_children: hide, wants_children: hide };
  return (
    <StepFrame
      step={5}
      title={t.children.title}
      intro={t.children.intro}
      onContinue={() =>
        void save({ has_children: has, wants_children: wants, hidden: hiddenList(hide2) })
      }
      onSkip={() => void save({})}
      saving={saving}
      error={error?.message}
    >
      <ChipGroup
        label={t.children.has}
        options={choices.has_children}
        value={has}
        onChange={(v) => setHas(v as string | null)}
      />
      <ChipGroup
        label={t.children.wants}
        options={choices.wants_children}
        value={wants}
        onChange={(v) => setWants(v as string | null)}
      />
      <Hide label={t.hideFromProfile} value={hide} onValueChange={setHide} />
    </StepFrame>
  );
}

// P06 and P07: one answer, hideable. A hidden answer never reaches the public card.
function oneAnswerStep(
  step: number,
  field: 'religion' | 'politics',
  copy: { title: string; helper: string; label: string },
) {
  return function OneAnswer({ draft }: StepProps) {
    const { saving, error, save } = useStepSave(step);
    const [answer, setAnswer] = useState(draft[field]);
    const [hide, setHide] = useState(hidden(draft, field));
    return (
      <StepFrame
        step={step}
        title={copy.title}
        onContinue={() => void save({ [field]: answer, hidden: hide ? [field] : [] })}
        onSkip={() => void save({})}
        saving={saving}
        error={error?.message}
      >
        <ChipGroup
          label={copy.label}
          helper={copy.helper}
          options={choices[field]}
          value={answer}
          onChange={(v) => setAnswer(v as string | null)}
        />
        <Hide label={t.hideFromProfile} value={hide} onValueChange={setHide} />
      </StepFrame>
    );
  };
}

function Lifestyle({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(8);
  const [drinking, setDrinking] = useState(draft.drinking);
  const [smoking, setSmoking] = useState(draft.smoking);
  const [cannabis, setCannabis] = useState(draft.other_habits?.cannabis ?? null);
  const fields = ['drinking', 'smoking', 'cannabis'];
  const [hide, setHide] = useState(fields.some((field) => hidden(draft, field)));
  return (
    <StepFrame
      step={8}
      title={t.lifestyle.title}
      intro={t.lifestyle.intro}
      onContinue={() => void save({ drinking, smoking, cannabis, hidden: hide ? fields : [] })}
      saving={saving}
      error={error?.message}
    >
      <ChipGroup
        label={t.lifestyle.drinking}
        options={choices.drinking}
        value={drinking}
        onChange={(v) => setDrinking(v as string | null)}
      />
      <ChipGroup
        label={t.lifestyle.smoking}
        options={choices.smoking}
        value={smoking}
        onChange={(v) => setSmoking(v as string | null)}
      />
      <ChipGroup
        label={t.lifestyle.cannabis}
        options={choices.cannabis}
        value={cannabis}
        onChange={(v) => setCannabis(v as string | null)}
      />
      {/* Not in the deck, so after everything it draws. */}
      <Hide label={t.hideFromProfile} value={hide} onValueChange={setHide} />
    </StepFrame>
  );
}

// Up to five, grouped by category. A sixth tap does nothing; the count says why.
function Interests({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(9);
  const list = useQuery({ queryKey: profileKeys.interests, queryFn: readInterests });
  const [chosen, setChosen] = useState(draft.interests);
  const toggle = (id: string) =>
    setChosen((now) =>
      now.includes(id)
        ? now.filter((v) => v !== id)
        : now.length < INTERESTS_MAX
          ? [...now, id]
          : now,
    );
  const categories = [...new Set((list.data ?? []).map((i) => i.category))];
  return (
    <StepFrame
      step={9}
      title={t.interests.title}
      intro={t.interests.intro}
      onContinue={() => void save({ interests: chosen })}
      saving={saving}
      error={error?.message}
    >
      <Text variant="hint" color="muted" accessibilityLiveRegion="polite">
        {t.choose(chosen.length, INTERESTS_MAX)}
      </Text>
      {categories.map((category) => (
        <View key={category} style={styles.group}>
          <Text variant="fieldLabel" color="muted" accessibilityRole="header">
            {category}
          </Text>
          <View style={styles.chips}>
            {(list.data ?? [])
              .filter((i) => i.category === category)
              .map((i) => (
                <Chip
                  key={i.id}
                  label={i.name}
                  selected={chosen.includes(i.id)}
                  onPress={() => toggle(i.id)}
                />
              ))}
          </View>
        </View>
      ))}
    </StepFrame>
  );
}

const STEPS: Record<number, (props: StepProps) => ReactNode> = {
  2: Identity,
  3: Preferences,
  4: Work,
  5: Children,
  6: oneAnswerStep(6, 'religion', t.religion),
  7: oneAnswerStep(7, 'politics', t.politics),
  8: Lifestyle,
  9: Interests,
  10: PhotosStep,
  11: PromptsStep,
};

const styles = StyleSheet.create({
  group: { gap: GROUP_GAP },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
});
