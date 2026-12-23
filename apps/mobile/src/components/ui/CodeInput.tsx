import { border, depth, space } from '@serious-ish/design-tokens';
import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { FieldError } from './TextField';
import { Text } from './Text';

// Six boxes (FE-12) across the whole width, drawn as the deck's: 62 high, corners 18, 10 apart,
// raised with no outline whether or not the digit is in. A red cursor marks the box being filled.
const LENGTH = 6;
const BOX = { flex: 1, height: 62, borderRadius: 18 };
const GAP = 10;
// Changing the phone or email: 71 high, corners 22, tinted, with an outline on the box being filled.
const OUTLINED = { height: 71, borderRadius: 22 };

type Props = {
  // Read by the screen reader; the screen's title says what the code is for.
  label: string;
  value: string;
  onChangeText: (code: string) => void;
  onComplete?: (code: string) => void;
  error?: string;
  autoFocus?: boolean;
  outlined?: boolean;
};

// One hidden input sits over the boxes, so typing advances, backspace goes back, a pasted
// code fills all six and the phone's "code from text message" suggestion works.
export function CodeInput({
  label,
  value,
  onChangeText,
  onComplete,
  error,
  autoFocus,
  outlined = false,
}: Props) {
  const { c } = useTheme();
  const [focused, setFocused] = useState(false);
  const shadows = depth(c);

  const update = (raw: string) => {
    const code = raw.replace(/\D/g, '').slice(0, LENGTH);
    onChangeText(code);
    if (code.length === LENGTH) onComplete?.(code);
  };

  return (
    <View style={styles.field}>
      <View>
        <View
          style={styles.boxes}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {Array.from({ length: LENGTH }, (_, i) => {
            const active = focused && i === value.length;
            // The deck outlines the last box once all are in.
            const next = outlined && i === Math.min(value.length, LENGTH - 1);
            return (
              <View
                key={i}
                style={[
                  styles.box,
                  {
                    backgroundColor: c.raise,
                    boxShadow: error ? shadows.error : shadows.digit,
                  },
                  outlined && [
                    OUTLINED,
                    styles.outline,
                    {
                      backgroundColor: c.glass,
                      borderColor: next && !error ? c.ink : 'transparent',
                    },
                    !error && { boxShadow: shadows.pillField },
                  ],
                ]}
              >
                {active && !outlined ? (
                  <View style={[styles.cursor, { backgroundColor: c.brand }]} />
                ) : (
                  <Text variant={outlined ? 'codeDigitL' : 'codeDigit'} control>
                    {value[i] ?? ''}
                  </Text>
                )}
              </View>
            );
          })}
        </View>
        <TextInput
          accessibilityLabel={label}
          accessibilityHint={error}
          value={value}
          onChangeText={update}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          autoFocus={autoFocus}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="sms-otp"
          caretHidden
          selectionColor="transparent"
          style={[StyleSheet.absoluteFill, styles.hidden]}
        />
      </View>
      {error && <FieldError message={error} />}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.xs },
  boxes: { flexDirection: 'row', gap: GAP },
  box: { ...BOX, alignItems: 'center', justifyContent: 'center' },
  outline: { borderWidth: border.control },
  cursor: { width: 2, height: 24, borderRadius: 1 },
  hidden: { color: 'transparent', backgroundColor: 'transparent' },
});
