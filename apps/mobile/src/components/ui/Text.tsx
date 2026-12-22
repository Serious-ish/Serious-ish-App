import { maxFontScale, typography, type Theme } from '@serious-ish/design-tokens';
import { Platform, Text as NativeText, type TextProps } from 'react-native';

import { useTheme } from '@/theme/useTheme';

export type Colour = Exclude<keyof Theme, 'shc' | 'shk' | 'raiseline'>;

type Props = TextProps & {
  variant?: keyof typeof typography;
  color?: Colour;
  // Labels on buttons, chips and tabs grow to 120%; other text to 140% (3.3).
  control?: boolean;
};

// iOS sets a line tighter than the font's own height (Sora's is 1.26) against its top, where the deck
// centres it. Half the difference puts the words back where the deck has them.
const SORA_LINE = 1.26;
type Face = { fontFamily: string; fontSize: number; lineHeight: number };
const settle = Object.fromEntries(
  Object.entries(typography).map(([name, style]) => {
    const { fontFamily, fontSize, lineHeight } = style as Face;
    const down = fontFamily.startsWith('Sora') ? (SORA_LINE * fontSize - lineHeight) / 2 : 0;
    return [
      name,
      Platform.OS === 'ios' && down > 0 ? { transform: [{ translateY: down }] } : undefined,
    ];
  }),
);

// Every word on screen goes through this, so no component names a font or a colour.
export function Text({ variant = 'body', color = 'ink', control = false, style, ...rest }: Props) {
  const { c } = useTheme();
  return (
    <NativeText
      // As the deck wraps: no single word left on the last line, but for
      // step titles.
      lineBreakStrategyIOS={variant === 'h1' ? 'none' : 'push-out'}
      maxFontSizeMultiplier={control ? maxFontScale.control : maxFontScale.body}
      style={[typography[variant], settle[variant], { color: c[color] }, style]}
      {...rest}
    />
  );
}
