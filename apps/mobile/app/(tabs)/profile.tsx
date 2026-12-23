import { deckSpace, depth, icon, radius, space, typography } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Screen } from '@/components/patterns/Screen';
import { SettingsGroup } from '@/components/patterns/SettingsGroup';
import { FocusRing, useFocusRing } from '@/components/ui/focus';
import { LineIcon } from '@/components/ui/LineIcon';
import { ListRow } from '@/components/ui/ListRow';
import { Text } from '@/components/ui/Text';
import { useMyCard } from '@/features/profile/myCard';
import { en } from '@/i18n/en';
import { readUsage, usageKeys } from '@/lib/usage';
import { useTheme } from '@/theme/useTheme';

// C05, as the deck draws it: the member's own photo and name with Edit profile (FT-028), then the
// settings. The rest of the tab (counts, plan, other settings) arrives with its own features.
const PORTRAIT = 112;
const RING = 4;
const LINE_GAP = 6;
const EDIT = 44;
const EDIT_ICON = 32;
const TAB_BAR = 120;
const GROUP = 26 - space.xl; // the deck's titles here sit 26 below

const openEdit = () => router.push('/edit-profile');

export default function Page() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { data, links } = useMyCard();
  const usage = useQuery({ queryKey: usageKeys.mine, queryFn: readUsage });
  const main = data?.card.photos[0]?.photo_id;
  return (
    <Screen title={en.nav.profile}>
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: TAB_BAR + insets.bottom }]}>
        <View style={styles.member}>
          <View
            style={[styles.portrait, { backgroundColor: c.raise, boxShadow: depth(c).portrait }]}
          >
            <View style={[styles.photo, { backgroundColor: c.surf }]}>
              {main && links[main] && (
                <Image
                  source={{ uri: links[main], cacheKey: main }}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  contentPosition={{ left: '50%', top: '22%' }}
                  accessible={false}
                />
              )}
            </View>
          </View>
          {data && (
            <>
              <Text variant="memberName" accessibilityRole="header" style={styles.name}>
                {data.card.display_name}
                <Text variant="memberName" color="muted" style={typography.heroAge}>
                  {`, ${data.card.age}`}
                </Text>
              </Text>
              <Text variant="heroLine" color="muted" style={styles.line}>
                {usage.data
                  ? en.edit.member(data.card.area_label, en.edit.plan[usage.data.tier])
                  : data.card.area_label}
              </Text>
            </>
          )}
          <EditButton />
        </View>
        <View style={styles.group}>
          <SettingsGroup title={en.edit.yourProfile}>
            <ListRow
              leading={<LineIcon name="edit" size={icon.sm} color={c.ink} />}
              label={en.edit.row}
              onPress={openEdit}
              divider
            />
            <ListRow
              leading={<LineIcon name="mail" size={icon.sm} color={c.ink} />}
              label={en.contact.row}
              note={en.contact.rowNote}
              onPress={() => router.push('/contact-info')}
              divider
            />
            <ListRow
              leading={<LineIcon name="filters" size={icon.sm} color={c.ink} />}
              label={en.filters.row}
              onPress={() => router.push('/filters')}
            />
          </SettingsGroup>
        </View>
        <View style={styles.group}>
          <SettingsGroup title={en.privacy.appSettings}>
            <ListRow
              leading={<LineIcon name="lock" size={icon.sm} color={c.ink} />}
              label={en.privacy.title}
              onPress={() => router.push('/privacy')}
            />
          </SettingsGroup>
        </View>
      </ScrollView>
    </Screen>
  );
}

// The deck's red pill with a white pencil at its start.
function EditButton() {
  const { c } = useTheme();
  const { focused, focusProps } = useFocusRing();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={en.edit.title}
      onPress={openEdit}
      hitSlop={{ top: 2, bottom: 2 }}
      style={({ pressed }) => [
        styles.edit,
        { backgroundColor: pressed ? c.brandh : c.brand, boxShadow: depth(c).edit },
      ]}
      {...focusProps}
    >
      <View style={[styles.pencil, { backgroundColor: c.bg }]}>
        <LineIcon name="editBold" size={15} color={c.ink} />
      </View>
      <Text variant="buttonText" control color="onbrand">
        {en.edit.title}
      </Text>
      {focused && <FocusRing radius={radius.pill} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: space.md },
  // The deck's measurements.
  member: { alignItems: 'center', marginTop: space.sm },
  portrait: { width: PORTRAIT, height: PORTRAIT, padding: RING, borderRadius: radius.pill },
  photo: { flex: 1, borderRadius: radius.pill, overflow: 'hidden' },
  name: { marginTop: space.md, textAlign: 'center' },
  line: { marginTop: LINE_GAP, textAlign: 'center' },
  edit: {
    height: EDIT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: deckSpace.section,
    marginTop: space.md,
    paddingLeft: (EDIT - EDIT_ICON) / 2,
    paddingRight: space.lg,
    borderRadius: radius.pill,
  },
  pencil: {
    width: EDIT_ICON,
    height: EDIT_ICON,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
  },
  group: { marginTop: GROUP },
});
