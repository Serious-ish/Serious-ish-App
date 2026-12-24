import { border, depth, space } from '@serious-ish/design-tokens';
import { Pressable, StyleSheet, View } from 'react-native';

import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { Skeleton } from '@/components/ui/Skeleton';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import type { PlanOption, Term } from '@/lib/purchases';
import { useTheme } from '@/theme/useTheme';

// The three lengths of one plan (FT-057, screen C03): the deck's price rows, then what the store
// will charge for the chosen one. The plans sheet (FT-059) puts them above its purchase button.

const TERMS: readonly Term[] = ['week', 'month', 'quarter'];
const ROW = 52;
const CORNER = 18;
const RADIO = 18;
const RADIO_ON = 5.5;
const TAG = 22;
const PRICE = 74;
const GAP = 8;

// The length chosen at first: the longest on sale, as in the deck.
export const firstTerm = (options: readonly PlanOption[]): Term | null =>
  TERMS.findLast((term) => options.some((o) => o.term === term)) ?? null;

// The same day a week, a month or three months on. A month without that day ends on its last one.
export function renewalDate(term: Term, from: Date): Date {
  const [y, m, d] = [from.getFullYear(), from.getMonth(), from.getDate()];
  if (term === 'week') return new Date(y, m, d + 7);
  const month = m + (term === 'month' ? 1 : 3);
  return new Date(y, month, Math.min(d, new Date(y, month + 1, 0).getDate()));
}

const longDate = (date: Date) =>
  date.toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' });

type Props = {
  // One plan's options from loadPlanOptions(); undefined while they load.
  options: readonly PlanOption[] | undefined;
  chosen: Term | null;
  onChoose: (term: Term) => void;
  today?: Date;
};

export function PlanTerms({ options, chosen, onChoose, today = new Date() }: Props) {
  const t = en.plans;
  const week = options?.find((o) => o.term === 'week');
  const picked = options?.find((o) => o.term === chosen);
  return (
    <View>
      <View accessibilityRole="radiogroup" accessibilityLabel={t.length} style={styles.rows}>
        {TERMS.map((term) => {
          const option = options?.find((o) => o.term === term);
          return (
            <Row
              key={term}
              term={term}
              option={option}
              loading={!options}
              // Against the 1-week price, and only when that is on sale too.
              save={
                option && week ? Math.round((1 - option.weeklyAmount / week.weeklyAmount) * 100) : 0
              }
              on={option !== undefined && term === chosen}
              onPress={() => onChoose(term)}
            />
          );
        })}
      </View>
      {picked && (
        <View style={styles.charge} accessible accessibilityLiveRegion="polite">
          <Text variant="term" style={styles.centred}>
            {t.total(picked.price)}
          </Text>
          <Text variant="note" color="muted" style={styles.centred}>
            {t.renews(
              picked.price,
              t.every[picked.term],
              longDate(renewalDate(picked.term, today)),
            )}
          </Text>
        </View>
      )}
    </View>
  );
}

type RowProps = {
  term: Term;
  option: PlanOption | undefined;
  loading: boolean;
  save: number;
  on: boolean;
  onPress: () => void;
};

function Row({ term, option, loading, save, on, onPress }: RowProps) {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  const t = en.plans;
  // The 1-week price is the total itself, so it has no "/wk".
  const spoken = option
    ? [
        t.term[term],
        term === 'week' ? option.weekly : t.perWeekSpoken(option.weekly),
        ...(save > 0 ? [t.save(save)] : []),
      ]
    : [t.term[term], loading ? en.ui.loading : t.unavailable];

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={spoken.join(', ')}
      accessibilityState={{ checked: on, disabled: !option }}
      disabled={!option}
      onPress={onPress}
      style={[
        styles.row,
        on
          ? {
              backgroundColor: c.bg,
              borderColor: c.ink,
              borderWidth: border.control,
              boxShadow: depth(c).choice,
            }
          : { backgroundColor: c.glass, borderColor: c.glassline, borderWidth: border.divider },
      ]}
      {...focusProps}
    >
      <View
        style={[
          styles.radio,
          on
            ? { borderColor: c.ink, borderWidth: RADIO_ON }
            : { borderColor: option ? c.muted : c.line, borderWidth: border.control },
        ]}
      />
      <Text variant="term" color={option ? 'ink' : 'muted'} style={styles.term}>
        {t.term[term]}
      </Text>
      {save > 0 && (
        <View style={[styles.save, { backgroundColor: c.surf }]}>
          <Text variant="termSave" control color="brandink">
            {t.save(save)}
          </Text>
        </View>
      )}
      {option ? (
        <Text variant="termPrice" style={styles.price}>
          {term === 'week' ? option.weekly : t.perWeek(option.weekly)}
        </Text>
      ) : loading ? (
        <Skeleton width={PRICE} height={space.md} />
      ) : (
        <Text variant="note" color="muted">
          {t.unavailable}
        </Text>
      )}
      {focused && <FocusRing radius={CORNER} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  rows: { gap: GAP },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: ROW,
    paddingHorizontal: space.md,
    borderRadius: CORNER,
  },
  radio: { width: RADIO, height: RADIO, borderRadius: RADIO / 2 },
  term: { flex: 1 },
  save: {
    minHeight: TAG,
    justifyContent: 'center',
    paddingHorizontal: space.xs,
    borderRadius: TAG / 2,
  },
  price: { minWidth: PRICE, textAlign: 'right' },
  charge: { gap: space.xxs, marginTop: space.md },
  centred: { textAlign: 'center' },
});
