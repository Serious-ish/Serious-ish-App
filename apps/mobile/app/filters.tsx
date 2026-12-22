import { border, deckSpace, depth, footerFade, radius, space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SettingsGroup } from '@/components/patterns/SettingsGroup';
import { bottomSpace } from '@/components/patterns/StepScreen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/ErrorState';
import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { Glow } from '@/components/ui/Glow';
import { Header } from '@/components/ui/Header';
import { Slider } from '@/components/ui/Slider';
import { Switch } from '@/components/ui/Switch';
import { Text } from '@/components/ui/Text';
import {
  AGE,
  defaults,
  filtersKey,
  KM,
  readFilters,
  saveFilters,
  type Filters,
} from '@/features/discovery/filters';
import { en } from '@/i18n/en';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errorCatalog';
import { useTheme } from '@/theme/useTheme';

const t = en.filters;
const RESET = 40;
const SEGMENT = 32;
const SEGMENT_GAP = 3;
const FOOTER = 28;
const LIST_END = 130;

// The deck's three. A member can also have chosen other groups on their profile (step 3).
const SHOW = ['women', 'men', 'everyone'] as const;

const words = (error: unknown) =>
  describeError(error instanceof ApiError ? error : new ApiError('', null)).message ??
  en.errors.G02!;

// B03, Filters (FT-032; PRD C5): the deck's Basics and Trust & activity. Nothing is saved until
// Show people; Back leaves the filters as they were.
export default function Page() {
  const { c } = useTheme();
  const saved = useQuery({ queryKey: filtersKey, queryFn: readFilters });
  if (saved.data) return <Form saved={saved.data} />;
  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow />
      <Header title={t.title} onBack={() => router.back()} />
      {saved.isError && (
        <ErrorState message={words(saved.error)} onRetry={() => void saved.refetch()} />
      )}
    </View>
  );
}

function Form({ saved }: { saved: Filters }) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const [edits, setEdits] = useState<Partial<Filters>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = { ...saved, ...edits };
  const change = (next: Partial<Filters>) => setEdits((now) => ({ ...now, ...next }));

  const apply = async () => {
    setError(null);
    setSaving(true);
    try {
      await saveFilters(form);
      router.back();
    } catch (e) {
      setError(words(e));
      setSaving(false);
    }
  };
  const oldest = form.age_max === AGE.max ? t.andOver(AGE.max) : String(form.age_max);

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow />
      <Header
        title={t.title}
        onBack={() => router.back()}
        trailing={
          <Reset
            onPress={() => {
              setEdits(defaults);
              AccessibilityInfo.announceForAccessibility(t.resetDone);
            }}
          />
        }
      />
      {/* Above the list, so it shows wherever the member has scrolled to. */}
      {error && (
        <View style={styles.error}>
          <Banner kind="error" message={error} />
        </View>
      )}
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.first}>
          <SettingsGroup title={t.basics}>
            <ShowMe
              value={form.seeking_genders}
              onChange={(seeking_genders) => change({ seeking_genders })}
            />
            <SliderRow label={t.age} value={t.ages(form.age_min, oldest)}>
              <Slider
                pair="upper"
                name={t.youngest}
                label={`${t.age}, ${t.youngest}`}
                {...AGE}
                value={form.age_min}
                onChange={(n) => change({ age_min: Math.min(n, form.age_max - 1) })}
                text={String(form.age_min)}
              />
              <Slider
                pair="lower"
                name={t.oldest}
                label={`${t.age}, ${t.oldest}`}
                {...AGE}
                value={form.age_max}
                onChange={(n) => change({ age_max: Math.max(n, form.age_min + 1) })}
                text={oldest}
              />
            </SliderRow>
            <SliderRow label={t.distance} value={t.km(form.max_distance_km)}>
              <Slider
                name={t.radius}
                label={t.distance}
                {...KM}
                value={form.max_distance_km}
                onChange={(max_distance_km) => change({ max_distance_km })}
                text={t.km(form.max_distance_km)}
              />
            </SliderRow>
            <Switch
              filter
              label={t.goFurther}
              detail={t.goFurtherNote}
              value={form.go_further}
              onValueChange={(go_further) => change({ go_further })}
            />
          </SettingsGroup>
        </View>
        <SettingsGroup title={t.trust}>
          {/* The deck lays the second row over the first one's line. */}
          <View style={styles.over}>
            <Switch
              filter
              label={t.active}
              detail={t.activeNote}
              value={form.active_this_week}
              onValueChange={(active_this_week) => change({ active_this_week })}
              divider
            />
          </View>
          <Switch
            filter
            label={t.complete}
            detail={t.completeNote}
            value={form.complete_profiles_only}
            onValueChange={(complete_profiles_only) => change({ complete_profiles_only })}
          />
        </SettingsGroup>
      </ScrollView>
      <View
        style={[
          styles.footer,
          {
            paddingBottom: bottomSpace(insets.bottom, FOOTER),
            experimental_backgroundImage: footerFade(c.bg),
          },
        ]}
      >
        <Button label={t.apply} size="save" onPress={() => void apply()} loading={saving} />
      </View>
    </View>
  );
}

function Reset({ onPress }: { onPress: () => void }) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.reset}
      onPress={onPress}
      hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => [
        styles.reset,
        { backgroundColor: pressed ? c.surf : c.raise, boxShadow: depth(c).pill },
      ]}
      {...focusProps}
    >
      <Text variant="label" control>
        {t.reset}
      </Text>
      {focused && <FocusRing radius={radius.pill} />}
    </Pressable>
  );
}

function ShowMe({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
  const { c } = useTheme();
  const chosen = value.length === 1 ? value[0] : undefined;
  const listed = SHOW.some((group) => group === chosen);
  const names = en.profile.options as Record<string, string>;
  return (
    <View style={[styles.show, styles.line, { borderBottomColor: c.line }]}>
      <View style={styles.flex}>
        <Text variant="setting">{t.showMe}</Text>
        {/* Groups chosen on the profile that the deck's three cannot show. They stay until one is tapped. */}
        {!listed && (
          <Text variant="settingNote" color="muted">
            {value.map((group) => names[group]).join(', ')}
          </Text>
        )}
      </View>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={t.showMe}
        style={[styles.segments, { backgroundColor: c.surf }]}
      >
        {SHOW.map((group) => (
          <Segment
            key={group}
            label={names[group]!}
            on={group === chosen}
            onPress={() => onChange([group])}
          />
        ))}
      </View>
    </View>
  );
}

function Segment({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      onPress={onPress}
      hitSlop={{ top: 8, bottom: 8 }}
      style={[styles.segment, on && { backgroundColor: c.brand }]}
      {...focusProps}
    >
      <Text variant="edit" control color={on ? 'onbrand' : 'ink'}>
        {label}
      </Text>
      {focused && <FocusRing radius={radius.pill} />}
    </Pressable>
  );
}

function SliderRow({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <View style={[styles.sliders, styles.line, { borderBottomColor: c.line }]}>
      {/* The sliders read these out themselves. */}
      <View
        style={styles.heading}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text variant="setting">{label}</Text>
        <Text variant="settingValue">{value}</Text>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  body: { paddingHorizontal: space.md, paddingBottom: LIST_END },
  // The first title sits 14 below the header, not the 24 between groups.
  first: { marginTop: deckSpace.row - space.xl },
  error: { paddingHorizontal: space.md, paddingBottom: space.xs },
  line: { borderBottomWidth: border.divider },
  over: { marginBottom: -border.divider },
  reset: {
    height: RESET,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
  },
  show: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: deckSpace.pill,
  },
  segments: {
    flexDirection: 'row',
    borderRadius: radius.pill,
    gap: SEGMENT_GAP,
    padding: SEGMENT_GAP,
  },
  segment: {
    height: SEGMENT,
    justifyContent: 'center',
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
  },
  sliders: { gap: space.sm, padding: deckSpace.pill },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: space.xl,
    paddingHorizontal: space.md,
  },
});
