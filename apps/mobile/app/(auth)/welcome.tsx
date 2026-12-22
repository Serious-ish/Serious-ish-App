import { artShadow, deckSpace, gutter, screenHalo } from '@serious-ish/design-tokens';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { bottomSpace } from '@/components/patterns/StepScreen';
import { Button } from '@/components/ui/Button';
import { Glow } from '@/components/ui/Glow';
import { Text } from '@/components/ui/Text';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

const phoneArt = require('../../assets/images/welcome-phone.png');
const heartArt = require('../../assets/images/welcome-heart.png');

// The deck's measurements (screen 01). The illustration is drawn for a 349 by 340 box and stands on
// the button; a phone with less room than the deck's 852 shrinks it.
const TOP = 60; // the empty bar above the title
const ART = 340;
const HALO = 300;
const ROOM = 450;

// A02 Welcome (FT-013), as the deck draws it: the headline, the illustration, "Create an account" and
// "I already have an account". Google and Apple are on the next screen, under the number.
export default function Welcome() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const bottom = bottomSpace(insets.bottom);
  // What is left between the tagline and the button: the deck's 852 leaves 450.
  const room = ROOM + (height - 852) - (insets.top - 54) - (bottom - 32);
  const scale = Math.max(0.4, Math.min(1, room / ROOM));

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <Glow />
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingTop: insets.top + TOP, paddingBottom: bottom },
        ]}
      >
        <View style={styles.headline}>
          <Text
            variant="displayL"
            accessibilityRole="header"
            // The component gallery, in development builds only.
            onLongPress={__DEV__ ? () => router.push('/gallery') : undefined}
          >
            {en.auth.headline}
          </Text>
          <Text variant="intro" color="muted">
            {en.auth.tagline}
          </Text>
        </View>
        <View
          style={[styles.art, { minHeight: ART * scale }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <View style={[styles.frame, { transform: [{ scale }] }]}>
            <View
              style={[
                styles.halo,
                { experimental_backgroundImage: screenHalo(c.surf, `${c.surf}00`) },
              ]}
            />
            <View style={[styles.phoneArt, { shadowColor: artShadow.phone }]}>
              <Image source={phoneArt} style={styles.fill} contentFit="contain" />
            </View>
            <View style={[styles.heartArt, { shadowColor: artShadow.heart }]}>
              <Image source={heartArt} style={styles.fill} contentFit="contain" />
            </View>
          </View>
        </View>
        <View style={styles.footer}>
          <Button label={en.auth.createAccount} onPress={() => router.push('/phone')} />
          <Button
            label={en.auth.haveAccount}
            variant="text"
            onPress={() => router.push({ pathname: '/phone', params: { returning: '1' } })}
          />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { flexGrow: 1, paddingHorizontal: gutter },
  headline: { gap: deckSpace.footer.gap },
  art: { flex: 1, justifyContent: 'flex-end' },
  // 6 wider than the text on each side.
  frame: {
    height: ART,
    marginHorizontal: -6,
    marginBottom: deckSpace.inline,
    transformOrigin: 'bottom',
  },
  halo: {
    position: 'absolute',
    alignSelf: 'center',
    top: (ART - HALO) / 2,
    width: HALO,
    height: HALO,
    opacity: 0.9,
  },
  phoneArt: {
    position: 'absolute',
    right: 4,
    top: 28,
    width: 290,
    height: 290,
    transform: [{ rotate: '7deg' }],
    shadowOffset: { width: 0, height: 22 },
    shadowOpacity: 0.22,
    shadowRadius: 30,
  },
  heartArt: {
    position: 'absolute',
    left: 6,
    top: -83,
    width: 200,
    height: 200,
    transform: [{ rotate: '-10deg' }],
    shadowOffset: { width: 0, height: 16 },
    shadowOpacity: 0.25,
    shadowRadius: 22,
  },
  fill: { flex: 1 },
  footer: { paddingTop: deckSpace.footer.top, gap: deckSpace.footer.gap },
});
