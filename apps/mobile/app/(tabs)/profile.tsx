import { icon, space } from '@serious-ish/design-tokens';
import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Screen } from '@/components/patterns/Screen';
import { SettingsGroup } from '@/components/patterns/SettingsGroup';
import { LineIcon } from '@/components/ui/LineIcon';
import { ListRow } from '@/components/ui/ListRow';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// The rest of the tab arrives with its own features. Account & privacy is the deck's row (FT-026).
export default function Page() {
  const { c } = useTheme();
  return (
    <Screen title={en.nav.profile}>
      <View style={styles.body}>
        <SettingsGroup title={en.privacy.appSettings}>
          <ListRow
            leading={<LineIcon name="lock" size={icon.sm} color={c.ink} />}
            label={en.privacy.title}
            onPress={() => router.push('/privacy')}
          />
        </SettingsGroup>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ body: { paddingHorizontal: space.md } });
