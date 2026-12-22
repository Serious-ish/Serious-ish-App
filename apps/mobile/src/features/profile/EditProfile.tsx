import {
  border,
  deckSpace,
  depth,
  footerFade,
  gutter,
  maxFontScale,
  radius,
  space,
  typography,
} from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { router, usePreventRemove } from 'expo-router';
import { useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
import Animated, { FadeIn, useReducedMotion, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { bottomSpace } from '@/components/patterns/StepScreen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Chip } from '@/components/ui/Chip';
import { motion, TOUCH } from '@/components/ui/constants';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorState } from '@/components/ui/ErrorState';
import { Glow } from '@/components/ui/Glow';
import { Header } from '@/components/ui/Header';
import { LineIcon } from '@/components/ui/LineIcon';
import { LinkText } from '@/components/ui/LinkText';
import { ListRow } from '@/components/ui/ListRow';
import { PlusBadge } from '@/components/ui/PlusBadge';
import { Sheet } from '@/components/ui/Sheet';
import { RaisedSurface } from '@/components/ui/surface';
import { Text } from '@/components/ui/Text';
import { FieldError, TextField } from '@/components/ui/TextField';
import { NAME_MAX, readSignUpDetails, signUpKeys } from '@/features/auth/signUpDetails';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { useTheme } from '@/theme/useTheme';

import {
  changesIn,
  formFrom,
  problemsIn,
  refusedField,
  saveEdits,
  type EditErrors,
  type EditField,
  type EditForm,
} from './profileEdits';
import { LocationField } from './LocationField';
import { PhotoEditor, useMyPhotos } from './PhotoEditor';
import { PHOTOS_MAX } from './photos';
import {
  chooseSeeking,
  choices,
  feetAndInches,
  HEIGHT_CM,
  HOMETOWN_MAX,
  INTERESTS_MAX,
  profileKeys,
  readInterests,
  readProfileDraft,
  TEXT_MAX,
  type ProfileDraft,
} from './profileSteps';
import { ANSWER_MAX, BIO_MAX, PROMPTS_MAX, promptsKey, readPrompts } from './prompts';
import { ChipGroup } from './StepFrame';

// C06 Edit profile (FT-028; PRD B5), section by section as the deck draws it. Answers wait for Save
// changes; photos are uploaded and removed as they are tapped, because each is checked on its own.
// Answers the deck doesn't draw come after the ones it does, in the section they belong to.
const t = en.edit;
const p = en.profile;

const CORNER = 22;
const ROW_SIDE = deckSpace.pill;
const FOOTER = 28;

const view = (error: unknown) =>
  describeError(error instanceof ApiError ? error : new ApiError('', null));

export function EditProfile() {
  const draft = useQuery({ queryKey: profileKeys.draft, queryFn: readProfileDraft });
  if (draft.isError && !draft.data) {
    return (
      <ErrorState
        message={view(draft.error).message ?? en.errors.G02!}
        onRetry={() => void draft.refetch()}
      />
    );
  }
  return draft.data ? <Editor draft={draft.data} /> : null;
}

function Editor({ draft }: { draft: ProfileDraft }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const details = useQuery({ queryKey: signUpKeys.details, queryFn: readSignUpDetails });
  const interests = useQuery({ queryKey: profileKeys.interests, queryFn: readInterests });
  const photos = useMyPhotos();

  // Only what was touched, over the saved profile, so a refresh never undoes typing.
  const [edits, setEdits] = useState<Partial<EditForm>>({});
  const form: EditForm = { ...formFrom(draft), ...edits };
  const dirty = changesIn(form, draft) !== null;
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errors, setErrors] = useState<EditErrors>({});
  const [failure, setFailure] = useState<string | null>(null);

  // Leaving, by the arrow, a swipe or Android's back, asks first while something is unsaved.
  const [leave, setLeave] = useState<{ go: () => void } | null>(null);
  usePreventRemove(dirty, ({ repeat }) => setLeave({ go: repeat }));

  const scroll = useRef<ScrollViewInstance>(null);
  const tops = useRef<Partial<Record<EditField, number>>>({});
  const placed = (fields: EditField[], y: number) => {
    for (const field of fields) tops.current[field] = y;
  };
  const showErrors = (found: EditErrors) => {
    setErrors(found);
    const [first] = Object.keys(found) as EditField[];
    if (first) scroll.current?.scrollTo({ y: tops.current[first] ?? 0 });
  };

  const change = (next: Partial<EditForm>) => {
    setEdits((now) => ({ ...now, ...next }));
    setSaved(false);
  };
  const save = async () => {
    setFailure(null);
    const found = problemsIn(form);
    showErrors(found);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    try {
      await saveEdits(form, draft);
      // Anything typed meanwhile is still unsaved, and stays.
      setEdits((now) =>
        Object.fromEntries(
          Object.entries(now).filter(([key, value]) => value !== edits[key as keyof EditForm]),
        ),
      );
      setSaved(true);
      AccessibilityInfo.announceForAccessibility(t.saved);
    } catch (thrown) {
      const field = thrown instanceof ApiError ? refusedField[thrown.code] : undefined;
      const message = view(thrown).message ?? en.errors.G02!;
      if (field) showErrors({ [field]: message });
      else setFailure(message);
    } finally {
      setSaving(false);
    }
  };

  const text = (key: 'name' | 'hometown' | 'jobTitle' | 'employer' | 'school') => ({
    card: true,
    value: form[key],
    onChangeText: (value: string) => change({ [key]: value }),
  });
  const one = (
    key:
      | 'gender'
      | 'sexuality'
      | 'ethnicity'
      | 'education'
      | 'drinking'
      | 'smoking'
      | 'cannabis'
      | 'hasChildren'
      | 'wantsChildren'
      | 'religion'
      | 'politics'
      | 'intent',
  ) => ({
    small: true,
    value: form[key],
    onChange: (value: string | null | string[]) => change({ [key]: value }),
  });
  const cm = form.height === '' ? null : Number(form.height);
  const heightGood = cm !== null && cm >= HEIGHT_CM.min && cm <= HEIGHT_CM.max;
  const listed = interests.data ?? [];

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow edit />
      <Header title={t.title} onBack={() => router.back()} trailing={saved && <SavedTag />} />
      {/* Above the list, so it shows wherever the member has scrolled to. */}
      {failure && (
        <View style={styles.failure}>
          <Banner kind="error" message={failure} onHide={() => setFailure(null)} />
        </View>
      )}
      <ScrollView
        ref={scroll}
        contentContainerStyle={[styles.body, { paddingBottom: SCROLL_END + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
      >
        <Section title={t.photos} count={t.of(photos.photos.length, PHOTOS_MAX)}>
          <View style={styles.photos}>
            {photos.list.isError && !photos.list.data ? (
              <>
                <Banner kind="error" message={view(photos.list.error).message ?? en.errors.G02!} />
                <Button
                  label={en.ui.tryAgain}
                  variant="secondary"
                  size="medium"
                  onPress={() => void photos.list.refetch()}
                />
              </>
            ) : (
              <PhotoEditor mine={photos} edit />
            )}
            <Text variant="hint" color="muted">
              {t.photosNote}
            </Text>
          </View>
        </Section>

        <Section title={t.about} fields={['bio']} onPlaced={placed}>
          <Card>
            <View style={[styles.field, styles.bio]}>
              <TextField
                card
                label={t.bio}
                type="multiline"
                value={form.bio}
                onChangeText={(bio) => change({ bio })}
                maxLength={BIO_MAX}
                error={errors.bio}
              />
            </View>
          </Card>
        </Section>

        <Section title={t.prompts} fields={['prompts']} onPlaced={placed}>
          <Prompts
            answers={form.prompts}
            onChange={(prompts) => change({ prompts })}
            error={errors.prompts}
          />
        </Section>

        <Section
          title={en.privacy.groups.basics}
          fields={['name', 'place', 'height']}
          onPlaced={placed}
        >
          <Card>
            <Row>
              <TextField
                {...text('name')}
                label={t.firstName}
                maxLength={NAME_MAX}
                autoCapitalize="words"
                error={errors.name}
              />
            </Row>
            <DateOfBirth age={details.data?.age ?? null} />
            <Row>
              <LocationField
                card
                place={form.place}
                onChange={(place) => change({ place })}
                error={errors.place}
              />
            </Row>
            <Row>
              <TextField
                {...text('hometown')}
                label={en.basics.hometown}
                maxLength={HOMETOWN_MAX}
                autoCapitalize="words"
              />
            </Row>
            <Row>
              <TextField
                card
                label={en.basics.height}
                value={form.height}
                display={
                  heightGood
                    ? en.basics.heightShown(feetAndInches(cm).feet, feetAndInches(cm).inches, cm)
                    : undefined
                }
                placeholder={en.basics.heightUnit}
                onChangeText={(value) => change({ height: value.replace(/\D/g, '').slice(0, 3) })}
                keyboardType="number-pad"
                error={errors.height}
              />
            </Row>
          </Card>
        </Section>

        <Section
          title={en.privacy.groups.identity}
          fields={['gender', 'pronouns']}
          onPlaced={placed}
        >
          <Card>
            <Row chips>
              <ChipGroup
                {...one('gender')}
                label={p.identity.gender}
                options={choices.gender}
                extra={choices.moreGenders}
                error={errors.gender}
              />
            </Row>
            <Row chips>
              <Pronouns
                value={form.pronouns}
                onChange={(pronouns) => change({ pronouns })}
                error={errors.pronouns}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('sexuality')}
                label={p.identity.sexuality}
                options={choices.editSexuality}
                extra={choices.editMoreSexualities}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('ethnicity')}
                label={p.identity.ethnicity}
                options={choices.ethnicity}
                extra={choices.moreEthnicities}
              />
            </Row>
          </Card>
        </Section>

        <Section title={en.privacy.groups.work}>
          <Card>
            <Row>
              <TextField {...text('jobTitle')} label={p.work.jobTitle} maxLength={TEXT_MAX} />
            </Row>
            <Row>
              <TextField {...text('employer')} label={p.work.employer} maxLength={TEXT_MAX} />
            </Row>
            <Row>
              <TextField {...text('school')} label={p.work.school} maxLength={TEXT_MAX} />
            </Row>
            <Checkbox
              card
              label={p.work.studying}
              value={form.studying}
              onValueChange={(studying) => change({ studying })}
            />
            <Row chips above>
              <ChipGroup
                {...one('education')}
                label={p.work.education}
                options={choices.education}
              />
            </Row>
          </Card>
        </Section>

        <Section title={en.privacy.groups.lifestyle}>
          <Card>
            <Row chips>
              <ChipGroup
                {...one('drinking')}
                label={p.lifestyle.drinking}
                options={choices.editDrinking}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('smoking')}
                label={p.lifestyle.smoking}
                options={choices.smoking}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('cannabis')}
                label={p.lifestyle.cannabis}
                options={choices.editCannabis}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('hasChildren')}
                label={p.children.has}
                options={choices.has_children}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('wantsChildren')}
                label={p.children.wants}
                options={choices.wants_children}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('religion')}
                label={en.privacy.religion}
                options={choices.religion}
              />
            </Row>
            <Row chips>
              <ChipGroup
                {...one('politics')}
                label={en.privacy.politics}
                options={choices.politics}
              />
            </Row>
          </Card>
        </Section>

        <Section title={t.lookingFor} fields={['seeking']} onPlaced={placed}>
          <Card>
            <Row chips>
              <ChipGroup {...one('intent')} label={p.preferences.intent} options={choices.intent} />
            </Row>
            <Row chips>
              <ChipGroup
                small
                label={p.preferences.seeking}
                options={choices.seeking}
                value={form.seeking}
                onChange={(next) =>
                  change({ seeking: chooseSeeking(form.seeking, next as string[]) })
                }
                error={errors.seeking}
              />
            </Row>
          </Card>
        </Section>

        <Section title={t.interests} count={t.of(form.interests.length, INTERESTS_MAX)}>
          <View style={styles.chips}>
            {listed.map(({ id, name }) => (
              <Chip
                key={id}
                small
                label={name}
                selected={form.interests.includes(id)}
                onPress={() => change({ interests: toggleInterest(form.interests, id) })}
              />
            ))}
          </View>
        </Section>
      </ScrollView>

      <View
        pointerEvents="box-none"
        style={[
          styles.footer,
          {
            paddingBottom: bottomSpace(insets.bottom, FOOTER),
            experimental_backgroundImage: footerFade(c.bg),
          },
        ]}
      >
        <Button
          label={t.save}
          size="save"
          onPress={() => void save()}
          loading={saving}
          disabled={!dirty}
        />
      </View>

      <Dialog
        visible={leave !== null}
        title={t.unsavedTitle}
        body={t.unsavedBody}
        primary={{ label: t.keepEditing, onPress: () => setLeave(null) }}
        secondary={{
          label: t.discard,
          onPress: () => {
            setLeave(null);
            setEdits({});
            leave?.go();
          },
        }}
        onDismiss={() => setLeave(null)}
      />
    </View>
  );
}

// Parts ---------------------------------------------------------------------------------------------
function Section({
  title,
  count,
  fields = [],
  onPlaced,
  children,
}: {
  title: string;
  count?: string;
  // The answers in it that can be refused, and where to say how far down it is.
  fields?: EditField[];
  onPlaced?: (fields: EditField[], y: number) => void;
  children: ReactNode;
}) {
  return (
    <View onLayout={({ nativeEvent }) => onPlaced?.(fields, nativeEvent.layout.y)}>
      <View style={[styles.title, count !== undefined && styles.counted]}>
        <Text variant="h3" accessibilityRole="header">
          {title}
        </Text>
        {count !== undefined && (
          <Text variant="sectionLabel" color="muted">
            {count}
          </Text>
        )}
      </View>
      {children}
    </View>
  );
}

function Card({ children }: { children: ReactNode }) {
  const { c } = useTheme();
  // The shadow sits outside the part that clips the rows to the corners.
  return (
    <View style={[styles.card, { backgroundColor: c.glass, boxShadow: depth(c).section }]}>
      <RaisedSurface value>
        <View style={styles.rows}>{children}</View>
      </RaisedSurface>
    </View>
  );
}

// The deck has a line under every row, the last one too. above: one over it as well, after a row
// that has none.
function Row({
  chips = false,
  above = false,
  children,
}: {
  chips?: boolean;
  above?: boolean;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <View
      style={[
        styles.field,
        chips && styles.chipRow,
        styles.line,
        above && styles.lineAbove,
        { borderColor: c.line },
      ]}
    >
      {children}
    </View>
  );
}

// The deck's white tag beside the title, once everything is saved.
function SavedTag() {
  const { c } = useTheme();
  const reduce = useReducedMotion();
  return (
    <Animated.View
      entering={reduce ? FadeIn.duration(motion.reduced) : ZoomIn.duration(motion.pop)}
      style={[styles.saved, { backgroundColor: c.raise, boxShadow: depth(c).counter }]}
    >
      <Text variant="edit" control>
        {t.saved}
      </Text>
    </Animated.View>
  );
}

// The date itself never comes back from the server, only the age (FT-017). It changes through support.
function DateOfBirth({ age }: { age: number | null }) {
  const { c } = useTheme();
  return (
    <View style={[styles.field, styles.chipRow, styles.line, { borderColor: c.line }]}>
      <View style={styles.date}>
        <View style={styles.dateWords}>
          <Text variant="fieldLabel" color="muted">
            {en.basics.dateOfBirth}
          </Text>
          <Text variant="setting">{age === null ? en.basics.dateSaved : t.age(age)}</Text>
        </View>
        <View style={styles.locked}>
          <LineIcon name="lockBold" size={14} color={c.muted} />
          <Text variant="counter" color="muted">
            {t.locked}
          </Text>
        </View>
      </View>
      <View style={styles.dateNote}>
        <Text variant="hint" color="muted">
          {t.dateNote}
        </Text>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={t.dateSupport}
          hitSlop={(TOUCH - LINK) / 2}
          onPress={() => router.push({ pathname: '/support', params: { about: 'date-of-birth' } })}
        >
          <LinkText small>{t.dateSupport}</LinkText>
        </Pressable>
      </View>
    </View>
  );
}

function Pronouns({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const listed = (choices.pronouns as readonly string[]).includes(value);
  const [writing, setWriting] = useState(value !== '' && !listed);
  return (
    <View style={styles.pronouns}>
      <ChipGroup
        small
        label={p.identity.pronouns}
        options={choices.pronouns}
        value={writing ? null : value || null}
        onChange={(next) => {
          setWriting(false);
          onChange((next as string | null) ?? '');
        }}
        more={{
          label: p.identity.addPronouns,
          selected: writing,
          onPress: () => {
            setWriting(!writing);
            onChange('');
          },
        }}
      />
      {writing && (
        <TextField
          card
          label={p.identity.ownPronouns}
          value={value}
          onChangeText={onChange}
          maxLength={20}
          autoCapitalize="none"
          error={error}
        />
      )}
    </View>
  );
}

// Each prompt is typed in place. Change picks another question, which starts empty; one left empty
// is taken off when the changes are saved.
function Prompts({
  answers,
  onChange,
  error,
}: {
  answers: EditForm['prompts'];
  onChange: (answers: EditForm['prompts']) => void;
  error?: string;
}) {
  const { c } = useTheme();
  const library = useQuery({ queryKey: promptsKey, queryFn: readPrompts });
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState(0); // which prompt the list is for
  const questions = library.data ?? [];
  const left = questions.filter((q) => !answers.some((a) => a.prompt_id === q.id));
  const pickFor = (index: number) => {
    setPlace(index);
    setOpen(true);
  };
  const pick = (id: string) => {
    setOpen(false);
    const next = [...answers];
    next[place] = { prompt_id: id, answer: '' };
    onChange(next);
  };
  const add = p.prompts.pick[answers.length];

  return (
    <View style={styles.prompts}>
      {library.isError && !library.data && (
        <Button
          label={en.ui.tryAgain}
          variant="secondary"
          size="medium"
          onPress={() => void library.refetch()}
        />
      )}
      {answers.map(({ prompt_id, answer }, index) => {
        const question = questions.find((q) => q.id === prompt_id)?.question ?? '';
        return (
          <View
            key={prompt_id}
            style={[styles.prompt, { backgroundColor: c.glass, boxShadow: depth(c).section }]}
          >
            <View style={styles.question}>
              <Text variant="edit" color="muted" style={styles.grow}>
                {question}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.change}
                accessibilityHint={question}
                hitSlop={(TOUCH - LINK) / 2}
                onPress={() => pickFor(index)}
                style={styles.change}
              >
                <LinkText small>{t.change}</LinkText>
              </Pressable>
            </View>
            <TextInput
              multiline
              scrollEnabled={false}
              accessibilityLabel={question}
              value={answer}
              onChangeText={(words) =>
                onChange(answers.map((a, i) => (i === index ? { ...a, answer: words } : a)))
              }
              maxLength={ANSWER_MAX}
              maxFontSizeMultiplier={maxFontScale.body}
              placeholder={t.answer}
              placeholderTextColor={c.muted}
              selectionColor={c.brand}
              style={[typography.promptField, styles.answer, { color: c.ink }]}
            />
          </View>
        );
      })}
      {error && <FieldError message={error} />}
      {answers.length < PROMPTS_MAX && left.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={add}
          onPress={() => pickFor(answers.length)}
          style={[styles.add, { backgroundColor: c.bg, boxShadow: depth(c).field }]}
        >
          <PlusBadge size={34} />
          <Text variant="rowStrong" style={styles.grow}>
            {add}
          </Text>
        </Pressable>
      )}
      <Sheet visible={open} onClose={() => setOpen(false)} title={p.prompts.library}>
        <ScrollView style={styles.list}>
          {left.map((q) => (
            <ListRow key={q.id} label={q.question} onPress={() => pick(q.id)} />
          ))}
        </ScrollView>
      </Sheet>
    </View>
  );
}

const toggleInterest = (now: string[], id: string) =>
  now.includes(id) ? now.filter((v) => v !== id) : now.length < INTERESTS_MAX ? [...now, id] : now;

const LINK = 20; // the height of an underlined word, padded to a full touch area
const SCROLL_END = 96; // the deck's 130, less the home bar

const styles = StyleSheet.create({
  screen: { flex: 1 },
  failure: { paddingHorizontal: space.md, paddingBottom: space.xs },
  body: { paddingHorizontal: space.md },
  // The deck's measurements.
  title: { paddingTop: space.xl, paddingBottom: deckSpace.inline, paddingHorizontal: space.xxs },
  counted: {
    paddingTop: gutter,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  photos: { gap: space.xs },
  card: { borderRadius: CORNER },
  rows: { borderRadius: CORNER, overflow: 'hidden' },
  field: { paddingVertical: space.sm, paddingHorizontal: ROW_SIDE },
  bio: { paddingBottom: space.md },
  chipRow: { paddingVertical: deckSpace.row },
  line: { borderBottomWidth: border.divider },
  lineAbove: { borderTopWidth: border.divider },
  date: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  dateWords: { flex: 1, gap: deckSpace.onCard },
  dateNote: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xxs, marginTop: space.xxs },
  locked: { flexDirection: 'row', alignItems: 'center', gap: deckSpace.tight },
  pronouns: { gap: deckSpace.inline },
  prompts: { gap: deckSpace.inline },
  prompt: { borderRadius: CORNER, padding: deckSpace.card },
  question: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  change: { height: 30, justifyContent: 'center', paddingHorizontal: space.xxs },
  answer: {
    marginTop: space.xs,
    marginBottom: space.xxs,
    minHeight: 2 * 25.65,
    padding: 0,
    textAlignVertical: 'top',
  },
  add: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderRadius: CORNER,
    paddingVertical: deckSpace.row,
    paddingHorizontal: deckSpace.card,
  },
  grow: { flex: 1 },
  list: { flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  saved: {
    height: 32,
    justifyContent: 'center',
    borderRadius: radius.pill,
    paddingHorizontal: deckSpace.area,
  },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: space.xl,
    paddingHorizontal: space.md,
  },
});
