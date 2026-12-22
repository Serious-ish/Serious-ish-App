import { deckSpace, depth, space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { PromptCard } from '@/components/patterns/PromptCard';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { LineIcon } from '@/components/ui/LineIcon';
import { ListRow } from '@/components/ui/ListRow';
import { PlusBadge } from '@/components/ui/PlusBadge';
import { Sheet } from '@/components/ui/Sheet';
import { Text } from '@/components/ui/Text';
import { TextField } from '@/components/ui/TextField';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { useTheme } from '@/theme/useTheme';

import type { ProfileDraft } from './profileSteps';
import {
  ANSWER_MAX,
  BIO_MAX,
  PROMPTS_MAX,
  promptsKey,
  readPrompts,
  savePrompts,
  tidy,
  type PromptAnswer,
} from './prompts';
import { StepFrame, useStepSave } from './StepFrame';

const t = en.profile.prompts;
const SUGGESTED = 2; // the deck shows two questions under the picker

// P11 (Frontend Specification 7.5): up to three prompts and a short bio, all optional. Each answer
// is saved as it is written, so a refusal shows under the words it is about.
export function PromptsStep({ draft }: { draft: ProfileDraft }) {
  const { saving: moving, error: stepError, save: finish } = useStepSave(11);
  const library = useQuery({ queryKey: promptsKey, queryFn: readPrompts });
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [bio, setBio] = useState(draft.bio ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ at: 'answer' | 'bio'; message: string } | null>(null);

  const { c } = useTheme();
  const answers = draft.prompts;
  const savedBio = draft.bio ?? '';
  const questions = library.data ?? [];
  const questionOf = (id: string) => questions.find((q) => q.id === id)?.question ?? '';
  const left = questions.filter(
    (q) => q.id !== editing?.id && !answers.some((a) => a.prompt_id === q.id),
  );

  const suggested = [...left].sort(
    (a, b) => Number(t.suggested.includes(b.question)) - Number(t.suggested.includes(a.question)),
  );

  const store = async (at: 'answer' | 'bio', next: PromptAnswer[], nextBio: string) => {
    setSaving(true);
    setError(null);
    try {
      await savePrompts(next, nextBio);
      return true;
    } catch (thrown) {
      const { message } = describeError(
        thrown instanceof ApiError ? thrown : new ApiError('', null),
      );
      if (message) setError({ at, message });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const open = (id: string, text = '') => {
    setPicking(false);
    setError(null);
    setEditing({ id, text });
  };
  const close = () => {
    setError(null);
    setEditing(null);
  };
  // The list with the open answer in it: in its old place, or last. Emptied, it is left out.
  const withEdit = (): PromptAnswer[] => {
    if (!editing) return answers;
    const answer = tidy(editing.text);
    const edited = { prompt_id: editing.id, answer };
    if (!answer) return answers.filter((a) => a.prompt_id !== editing.id);
    return answers.some((a) => a.prompt_id === editing.id)
      ? answers.map((a) => (a.prompt_id === editing.id ? edited : a))
      : [...answers, edited];
  };
  const saveAnswer = async () => {
    const ok = await store('answer', withEdit(), savedBio);
    if (ok) setEditing(null);
    return ok;
  };
  const remove = async (id: string) => {
    const rest = answers.filter((a) => a.prompt_id !== id);
    if (await store('answer', rest, savedBio)) setEditing(null);
  };

  // Finish waits for three prompts, as in the deck; Skip moves on with fewer. Both keep whatever is
  // still open or typed.
  const leave = async () => {
    const next = withEdit();
    const changed = JSON.stringify(next) !== JSON.stringify(answers);
    if (changed && !(await saveAnswer())) return;
    if (tidy(bio) !== savedBio && !(await store('bio', next, bio))) return;
    await finish({});
  };

  const answered = withEdit().length;
  const editor = editing && (
    <Card key="editor">
      <View style={styles.editor}>
        <TextField
          label={questionOf(editing.id)}
          type="multiline"
          value={editing.text}
          onChangeText={(text) => setEditing({ ...editing, text })}
          maxLength={ANSWER_MAX}
          error={error?.at === 'answer' ? error.message : undefined}
          autoFocus
        />
        <Button
          label={t.save}
          size="medium"
          onPress={() => void saveAnswer()}
          loading={saving}
          disabled={!tidy(editing.text)}
        />
        {answers.some((a) => a.prompt_id === editing.id) && (
          <Button
            label={t.remove}
            variant="text"
            size="medium"
            onPress={() => void remove(editing.id)}
            disabled={saving}
          />
        )}
        <Button
          label={en.ui.cancel}
          variant="text"
          size="medium"
          onPress={close}
          disabled={saving}
        />
      </View>
    </Card>
  );
  const isNew = editing && !answers.some((a) => a.prompt_id === editing.id);

  return (
    <StepFrame
      step={11}
      title={t.title}
      intro={t.intro[answers.length]}
      onContinue={() => void leave()}
      onSkip={() => void leave()}
      cta={t.finish[answered]}
      ctaOff={answered < PROMPTS_MAX}
      saving={saving || moving}
      error={stepError?.message}
    >
      {library.isError && (
        <>
          <Banner kind="error" message={t.loadFailed} />
          <Button
            label={en.ui.tryAgain}
            variant="secondary"
            size="medium"
            onPress={() => void library.refetch()}
          />
        </>
      )}
      {library.data && (
        <View style={styles.cards}>
          {answers.map((a) =>
            a.prompt_id === editing?.id ? (
              editor
            ) : (
              <PromptCard
                key={a.prompt_id}
                question={questionOf(a.prompt_id)}
                answer={a.answer}
                onEdit={editing ? undefined : () => open(a.prompt_id, a.answer)}
              />
            ),
          )}
          {isNew && editor}
          {!editing && answers.length < PROMPTS_MAX && left.length > 0 && (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.pick[answers.length]}
                onPress={() => setPicking(true)}
                style={[styles.pick, { backgroundColor: c.bg, boxShadow: depth(c).field }]}
              >
                <PlusBadge size={34} />
                <Text variant="rowStrong" style={styles.words}>
                  {t.pick[answers.length]}
                </Text>
              </Pressable>
              <Text variant="h3" accessibilityRole="header" style={styles.library}>
                {t.library}
              </Text>
              <View style={styles.suggested}>
                {suggested.slice(0, SUGGESTED).map((q) => (
                  <Pressable
                    key={q.id}
                    accessibilityRole="button"
                    accessibilityLabel={q.question}
                    onPress={() => open(q.id)}
                    style={[
                      styles.question,
                      { backgroundColor: c.glass, boxShadow: depth(c).glass },
                    ]}
                  >
                    <Text variant="row" style={styles.words}>
                      {q.question}
                    </Text>
                    <LineIcon name="next" size={16} color={c.muted} />
                  </Pressable>
                ))}
              </View>
            </>
          )}
        </View>
      )}
      <TextField
        label={t.bio}
        type="multiline"
        value={bio}
        onChangeText={setBio}
        maxLength={BIO_MAX}
        helper={t.bioHelper}
        error={error?.at === 'bio' ? error.message : undefined}
      />
      <Sheet visible={picking} onClose={() => setPicking(false)} title={t.library}>
        <ScrollView style={styles.list}>
          {left.map((q) => (
            <ListRow key={q.id} label={q.question} onPress={() => open(q.id)} />
          ))}
        </ScrollView>
      </Sheet>
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  editor: { gap: space.sm },
  // The deck's measurements.
  cards: { gap: deckSpace.cards },
  pick: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderRadius: 22,
    paddingVertical: deckSpace.row,
    paddingHorizontal: deckSpace.card,
  },
  words: { flex: 1 },
  library: { marginTop: space.xs },
  suggested: { gap: space.xs },
  question: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.inline,
    borderRadius: 20,
    paddingVertical: deckSpace.row,
    paddingHorizontal: space.md,
  },
  list: { flexShrink: 1 },
});
