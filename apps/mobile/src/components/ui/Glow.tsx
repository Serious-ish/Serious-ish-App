import { screenGlow } from '@serious-ish/design-tokens';
import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/useTheme';

// The blush glow at the top of every screen (Frontend Specification 2.5 and 04). First child of
// the screen, so everything else draws over it.
export function Glow() {
  const { c } = useTheme();
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        // Fades to the same colour with no alpha: the phone blends the colours it is given, so
        // fading to the light theme's blush would leave a pale ring in dark.
        { experimental_backgroundImage: screenGlow(c.surf, `${c.surf}00`), opacity: 0.9 },
      ]}
    />
  );
}
