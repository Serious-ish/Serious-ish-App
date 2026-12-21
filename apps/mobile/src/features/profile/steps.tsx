import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Switch } from '@/components/ui/Switch';
import { Text } from '@/components/ui/Text';
import { TextField } from '@/components/ui/TextField';
import { en } from '@/i18n/en';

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
import { ChipGroup, StepFrame, useStepSave } from './StepFrame';

// P02 to P11 (PRD 4.2; Frontend Specification 7.5). Each reads the member's saved answers, so
// coming back to a step shows what was chosen. Hide choices go to the server with the step.

type StepProps = { draft: ProfileDraft };
const t = en.profile;

// Shows a step once the saved answers have loaded. Step 1 (The basics) has created the profile by
// now; without it, the route guard sends the member back there.
export function ProfileStepScreen({ step }: { step: number }) {
  const draft = useQuery({ queryKey: profileKeys.draft, queryFn: readProfileDraft });
  if (!draft.data) return null;
  const Step = STEPS[step];
  return Step ? <Step draft={draft.data} /> : null;
}

const hidden = (draft: ProfileDraft, field: string) => draft.hidden_fields.includes(field);
const hiddenList = (fields: Record<string, boolean>) =>
  Object.entries(fields)
    .filter(([, on]) => on)
    .map(([field]) => field);

function Identity({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(2);
  const listed = (choices.pronouns as readonly string[]).includes(draft.pronouns ?? '');
  const [gender, setGender] = useState(draft.gender);
  const [more, setMore] = useState(
    (choices.moreGenders as readonly string[]).includes(draft.gender ?? ''),
  );
  const [pronouns, setPronouns] = useState(listed ? draft.pronouns : null);
  const [own, setOwn] = useState(listed ? '' : (draft.pronouns ?? ''));
  const [sexuality, setSexuality] = useState(draft.sexual_orientation);
  const [ethnicity, setEthnicity] = useState(draft.ethnicity);
  const [hidePronouns, setHidePronouns] = useState(hidden(draft, 'pronouns'));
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
      hidden: hiddenList({ pronouns: hidePronouns, ethnicity: hideEthnicity }),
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
        options={more ? [...choices.gender, ...choices.moreGenders] : choices.gender}
        value={gender}
        onChange={(v) => setGender(v as string | null)}
        error={checked && !gender ? en.errors.P02! : undefined}
      />
      {!more && (
        <Button label={t.identity.moreOptions} variant="text" onPress={() => setMore(true)} />
      )}
      <ChipGroup
        label={`${t.identity.pronouns} ${en.ui.optional}`}
        options={choices.pronouns}
        value={pronouns}
        onChange={(v) => {
          setPronouns(v as string | null);
          setOwn('');
        }}
      />
      <TextField
        label={t.identity.ownPronouns}
        value={own}
        onChangeText={(v) => {
          setOwn(v);
          if (v) setPronouns(null);
        }}
        maxLength={20}
        optional
        autoCapitalize="none"
        error={error?.id === 'P03' && own ? en.errors.P03! : undefined}
      />
      <Switch
        label={t.identity.hidePronouns}
        value={hidePronouns}
        onValueChange={setHidePronouns}
      />
      <ChipGroup
        label={`${t.identity.sexuality} ${en.ui.optional}`}
        options={choices.sexuality}
        value={sexuality}
        onChange={(v) => setSexuality(v as string | null)}
      />
      <ChipGroup
        label={`${t.identity.ethnicity} ${en.ui.optional}`}
        options={choices.ethnicity}
        value={ethnicity}
        onChange={(v) => setEthnicity(v as string | null)}
      />
      <Switch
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
        error={checked && seeking.length === 0 ? en.errors.P02! : undefined}
      />
      <Text variant="caption" color="muted">
        {t.preferences.seekingHelper}
      </Text>
      <ChipGroup
        label={`${t.preferences.intent} ${en.ui.optional}`}
        options={choices.intent}
        value={intent}
        onChange={(v) => setIntent(v as string | null)}
      />
    </StepFrame>
  );
}

// The deck's two frames, education then workplace, as one step. All optional.
function Work({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(4);
  const [education, setEducation] = useState(draft.education_level);
  const [school, setSchool] = useState(draft.school ?? '');
  const [studying, setStudying] = useState(draft.currently_studying ?? false);
  const [employer, setEmployer] = useState(draft.employer ?? '');
  const [jobTitle, setJobTitle] = useState(draft.job_title ?? '');
  const answers = () => ({ education, school, studying, employer, job_title: jobTitle });
  return (
    <StepFrame
      step={4}
      title={t.work.title}
      intro={t.work.intro}
      onContinue={() => void save(answers())}
      onSkip={() => void save({})}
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
        optional
      />
      <Switch label={t.work.studying} value={studying} onValueChange={setStudying} />
      <TextField
        label={t.work.employer}
        value={employer}
        onChangeText={setEmployer}
        maxLength={TEXT_MAX}
        optional
      />
      <TextField
        label={t.work.jobTitle}
        value={jobTitle}
        onChangeText={setJobTitle}
        maxLength={TEXT_MAX}
        optional
      />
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
      <Switch label={t.hideFromProfile} value={hide} onValueChange={setHide} />
    </StepFrame>
  );
}

// P06 and P07: one answer, hideable. A hidden answer never reaches the public card.
function oneAnswerStep(
  step: number,
  field: 'religion' | 'politics',
  copy: { title: string; intro: string; label: string },
) {
  return function OneAnswer({ draft }: StepProps) {
    const { saving, error, save } = useStepSave(step);
    const [answer, setAnswer] = useState(draft[field]);
    const [hide, setHide] = useState(hidden(draft, field));
    return (
      <StepFrame
        step={step}
        title={copy.title}
        intro={copy.intro}
        onContinue={() => void save({ [field]: answer, hidden: hide ? [field] : [] })}
        onSkip={() => void save({})}
        saving={saving}
        error={error?.message}
      >
        <ChipGroup
          label={copy.label}
          options={choices[field]}
          value={answer}
          onChange={(v) => setAnswer(v as string | null)}
        />
        <Switch label={t.hideFromProfile} value={hide} onValueChange={setHide} />
      </StepFrame>
    );
  };
}

function Lifestyle({ draft }: StepProps) {
  const { saving, error, save } = useStepSave(8);
  const [drinking, setDrinking] = useState(draft.drinking);
  const [smoking, setSmoking] = useState(draft.smoking);
  const [cannabis, setCannabis] = useState(draft.other_habits?.cannabis ?? null);
  return (
    <StepFrame
      step={8}
      title={t.lifestyle.title}
      intro={t.lifestyle.intro}
      onContinue={() => void save({ drinking, smoking, cannabis })}
      saving={saving}
      error={error?.message}
    >
      <ChipGroup
        label={`${t.lifestyle.drinking} ${en.ui.optional}`}
        options={choices.drinking}
        value={drinking}
        onChange={(v) => setDrinking(v as string | null)}
      />
      <ChipGroup
        label={`${t.lifestyle.smoking} ${en.ui.optional}`}
        options={choices.smoking}
        value={smoking}
        onChange={(v) => setSmoking(v as string | null)}
      />
      <ChipGroup
        label={`${t.lifestyle.cannabis} ${en.ui.optional}`}
        options={choices.cannabis}
        value={cannabis}
        onChange={(v) => setCannabis(v as string | null)}
      />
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
      <Text variant="caption" color="muted" accessibilityLiveRegion="polite">
        {t.choose(chosen.length, INTERESTS_MAX)}
      </Text>
      {categories.map((category) => (
        <View key={category} style={styles.group}>
          <Text variant="label" accessibilityRole="header">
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

// P11 is built in FT-025; until then the member moves straight through.
function comingSoon(step: number, copy: { title: string; soon: string }) {
  return function ComingSoon() {
    const { saving, error, save } = useStepSave(step);
    return (
      <StepFrame
        step={step}
        title={copy.title}
        onContinue={() => void save({})}
        saving={saving}
        error={error?.message}
      >
        <Text color="muted">{copy.soon}</Text>
      </StepFrame>
    );
  };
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
  11: comingSoon(11, t.prompts),
};

const styles = StyleSheet.create({
  group: { gap: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
