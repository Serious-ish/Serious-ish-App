import {
  deckSpace,
  depth,
  icon,
  maxFontScale,
  space,
  typography,
} from '@serious-ish/design-tokens';
import { use, useEffect, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import { DISABLED_OPACITY } from './constants';
import { WarningCircleIcon } from './icons';
import { LineIcon } from './LineIcon';
import { RaisedSurface } from './surface';
import { Text } from './Text';

// The deck's field: 78 high (the phone number's two boxes are 52), corners 18, a hairline outline
// that turns red on focus.
const FIELD = { height: 78, phone: 52, corner: 18, labelGap: 7 };
// Inside a card, as on Edit profile: 48 high, corners 16. A text area shows four lines.
const CARD = {
  labelGap: 7.5,
  height: 48,
  corner: 16,
  padding: deckSpace.row,
  area: 4 * 22.5 + 2 * 12,
};
// Contact information: 54 high and fully round, tinted, with no outline.
const PILL = { labelGap: 10, height: 54, corner: 27 };
const AREA_MIN = 112;
const AREA_MAX = 220;
const HELPER_GAP = 8;
const BESIDE = 8; // the country code and the number
const CARET = 14;

export type FieldType = 'text' | 'email' | 'phone' | 'multiline';

// Canada and US only (SEC-03): the "+1" is fixed and the field keeps 10 digits. A pasted
// "+1 (416) 555-0123" is cleaned to "4165550123".
export const phoneDigits = (raw: string) => {
  const d = raw.replace(/\D/g, '');
  return (d.length === 11 && d.startsWith('1') ? d.slice(1) : d).slice(0, 10);
};

export const formatPhone = (digits: string) => {
  if (digits.length <= 3) return digits;
  return [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6)].filter(Boolean).join(' ');
};

const keyboard: Record<FieldType, TextInputProps> = {
  text: {},
  email: {
    keyboardType: 'email-address',
    autoCapitalize: 'none',
    autoCorrect: false,
    autoComplete: 'email',
    textContentType: 'emailAddress',
  },
  phone: {
    keyboardType: 'number-pad',
    autoComplete: 'tel-national',
    textContentType: 'telephoneNumber',
  },
  multiline: { multiline: true, textAlignVertical: 'top' },
};

// The error line under a field: --err words on the page, --ink words in a card, sheet or dialog,
// always with the icon. Announced by the screen reader without moving focus (5.3, 6.2).
export function FieldError({ message }: { message: string }) {
  const { c } = useTheme();
  const raised = use(RaisedSurface);
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
  return (
    <View style={styles.message} accessibilityLiveRegion="assertive">
      <WarningCircleIcon size={icon.sm} color={c.err} />
      <Text variant="bodyS" color={raised ? 'ink' : 'err'} style={styles.wrap}>
        {message}
      </Text>
    </View>
  );
}

type Props = Omit<TextInputProps, 'style' | 'editable' | 'multiline' | 'value' | 'onChangeText'> & {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  type?: FieldType;
  helper?: string;
  // true: the error outline only, when one message under a row of fields says what's wrong (the
  // date of birth's Month, Day and Year).
  error?: string | true;
  disabled?: boolean;
  optional?: boolean;
  // What the field shows while it isn't being typed in ("14 March 1997" for 14 03 1997).
  display?: string;
  // Something at the end of the field, such as the age in a red pill.
  suffix?: ReactNode;
  // Drawn inside a card, where a text area's counter sits beside its label.
  card?: boolean;
  pill?: boolean;
  // Limits come from the server. Text areas show the "120 / 500" counter (5.4).
  maxLength?: number;
};

export function TextField({
  label,
  value,
  onChangeText,
  type = 'text',
  helper,
  error,
  disabled = false,
  optional = false,
  display,
  suffix,
  card = false,
  pill = false,
  maxLength,
  ...rest
}: Props) {
  const { c } = useTheme();
  const [focused, setFocused] = useState(false);
  const [country, setCountry] = useState<'CA' | 'US'>('CA');
  const phone = type === 'phone';
  const area = type === 'multiline';
  const counted = area && maxLength !== undefined;
  const name = optional ? `${label} ${en.ui.optional}` : label;

  // Disabled, then error, then focus decide the outline (5.3).
  const shadows = depth(c);
  // The phone number is the only thing on its screen, so the deck always draws it ready to type in.
  const outline = disabled
    ? shadows.field
    : error
      ? shadows.error
      : pill
        ? shadows.pillField
        : focused || phone
          ? shadows.focus
          : shadows.field;
  const shown = phone ? formatPhone(value) : focused ? value : (display ?? value);

  const title = (
    <Text variant="fieldLabel" color="muted" style={pill && styles.pillLabel}>
      {name}
    </Text>
  );

  return (
    <View style={[styles.field, card && styles.inCard, pill && styles.pillGap]}>
      {card && counted ? (
        <View style={styles.labels}>
          {title}
          <Text variant="fieldLabel" color="muted">
            {en.ui.counter(value.length, maxLength!)}
          </Text>
        </View>
      ) : (
        title
      )}
      <View style={styles.beside}>
        {phone && (
          // Canada and the US share +1, so this changes only the letters shown.
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={en.ui.country[country]}
            onPress={() => setCountry(country === 'CA' ? 'US' : 'CA')}
            style={[
              styles.box,
              styles.phone,
              styles.country,
              { backgroundColor: c.raise, boxShadow: shadows.country },
              pill && [
                styles.pill,
                styles.pillCountry,
                { backgroundColor: c.glass, boxShadow: shadows.pillField },
              ],
            ]}
          >
            <Text variant="photoTag" control color="muted" style={styles.letters}>
              {country}
            </Text>
            <Text variant="input" control>
              {en.ui.countryCode}
            </Text>
            <LineIcon name="down" size={CARET} color={c.muted} />
          </Pressable>
        )}
        <View
          style={[
            styles.box,
            styles.main,
            area ? styles.area : phone ? styles.phone : styles.line,
            card && (area ? styles.cardArea : styles.card),
            { backgroundColor: disabled ? c.elev : card ? c.bg : c.raise, boxShadow: outline },
            pill && [styles.pill, styles.pillMain, { backgroundColor: c.glass }],
          ]}
        >
          <TextInput
            accessibilityLabel={name}
            accessibilityHint={typeof error === 'string' ? error : helper}
            accessibilityState={{ disabled }}
            editable={!disabled}
            value={shown}
            onChangeText={(text) => onChangeText(phone ? phoneDigits(text) : text)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            maxLength={maxLength}
            maxFontSizeMultiplier={maxFontScale.body}
            placeholderTextColor={c.muted}
            selectionColor={c.brand}
            scrollEnabled={area}
            style={[
              typography.input,
              // One line sits in the middle of the box by itself; a line height would push it down.
              !area && styles.oneLine,
              card && area && styles.cardLines,
              styles.input,
              { color: c.ink },
              disabled && { opacity: DISABLED_OPACITY },
            ]}
            {...keyboard[type]}
            {...rest}
          />
          {suffix}
        </View>
      </View>
      {(typeof error === 'string' || helper || (counted && !card)) && (
        <View style={styles.below}>
          {typeof error === 'string' ? (
            <FieldError message={error} />
          ) : (
            helper && (
              <Text variant="hint" color="muted" style={styles.grow}>
                {helper}
              </Text>
            )
          )}
          {counted && !card && (
            <Text variant="hint" color="muted" style={styles.counter}>
              {en.ui.counter(value.length, maxLength!)}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

// A field that is read, not typed in: a saved date of birth, or a place chosen on a map.
export function ValueField({
  label,
  value,
  placeholder,
  suffix,
  helper,
  error,
  card = false,
  onPress,
}: Pick<Props, 'label' | 'suffix' | 'helper' | 'card'> & {
  value: string | null;
  placeholder?: string;
  error?: string;
  onPress?: () => void;
}) {
  const { c } = useTheme();
  const shown = value ?? placeholder ?? '';
  return (
    <View style={[styles.field, card && styles.inCard]}>
      <Text variant="fieldLabel" color="muted">
        {label}
      </Text>
      <Pressable
        accessibilityRole={onPress ? 'button' : 'text'}
        accessibilityLabel={`${label}, ${shown}`}
        accessibilityHint={error ?? helper}
        disabled={!onPress}
        onPress={onPress}
        style={[
          styles.box,
          styles.line,
          card && styles.card,
          {
            backgroundColor: card ? c.bg : c.raise,
            boxShadow: error ? depth(c).error : depth(c).field,
          },
        ]}
      >
        <Text variant="input" color={value === null ? 'muted' : 'ink'} style={styles.grow}>
          {shown}
        </Text>
        {suffix}
      </Pressable>
      {(error || helper) && (
        <View style={styles.below}>
          {error ? (
            <FieldError message={error} />
          ) : (
            <Text variant="hint" color="muted" style={styles.grow}>
              {helper}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: FIELD.labelGap },
  beside: { flexDirection: 'row', gap: BESIDE },
  box: { flexDirection: 'row', borderRadius: FIELD.corner, paddingHorizontal: space.md },
  main: { flex: 1 },
  line: { minHeight: FIELD.height, alignItems: 'center' },
  phone: { minHeight: FIELD.phone, alignItems: 'center' },
  area: { minHeight: AREA_MIN, maxHeight: AREA_MAX, paddingVertical: space.sm },
  inCard: { gap: CARD.labelGap },
  labels: { flexDirection: 'row', justifyContent: 'space-between' },
  card: { minHeight: CARD.height, borderRadius: CARD.corner, paddingHorizontal: CARD.padding },
  cardArea: {
    minHeight: CARD.area,
    borderRadius: CARD.corner,
    paddingHorizontal: CARD.padding,
  },
  // iOS starts a text area's first line lower than the deck does.
  cardLines: { lineHeight: 22.5, marginTop: Platform.OS === 'ios' ? -7 : 0 },
  input: { flex: 1, alignSelf: 'stretch' },
  oneLine: { lineHeight: undefined },
  country: { gap: FIELD.labelGap, paddingLeft: space.sm + 2, paddingRight: space.sm },
  pill: { minHeight: PILL.height, borderRadius: PILL.corner },
  pillMain: { paddingHorizontal: space.lg },
  pillCountry: { paddingLeft: deckSpace.card, paddingRight: deckSpace.row },
  pillGap: { gap: PILL.labelGap - 2 },
  pillLabel: { paddingHorizontal: space.xxs },
  letters: { letterSpacing: 0.66 },
  below: { flexDirection: 'row', gap: space.xs, marginTop: HELPER_GAP - FIELD.labelGap },
  // flexShrink, not flex: 1. A flex: 1 text in a column (the code input) is measured at zero
  // width and Yoga stops laying out everything after it.
  message: { flexShrink: 1, flexDirection: 'row', gap: space.xs, alignItems: 'flex-start' },
  wrap: { flexShrink: 1 },
  grow: { flex: 1 },
  counter: { marginLeft: 'auto' },
});
