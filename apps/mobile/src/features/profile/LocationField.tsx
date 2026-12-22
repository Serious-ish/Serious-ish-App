import { space } from '@serious-ish/design-tokens';
import * as Location from 'expo-location';
import { useState } from 'react';
import { ActivityIndicator, Linking, Modal, Platform, StyleSheet, View } from 'react-native';
import MapView, { type Region } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Header } from '@/components/ui/Header';
import { MapPinIcon } from '@/components/ui/icons';
import { Text } from '@/components/ui/Text';
import { ValueField } from '@/components/ui/TextField';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

// 'kept': saved before and not changed (the stored point is never readable, only its name);
// 'point': chosen on the map; 'none': no location access, so the wider Toronto area (10.2b).
export type Place =
  | { kind: 'unset' }
  | { kind: 'kept'; label: string }
  | { kind: 'point'; lat: number; lng: number }
  | { kind: 'none' };

// Two decimal places, about 1 km, before anything leaves the phone. The server rounds again.
const round = (n: number) => Math.round(n * 100) / 100;

// Location (10.2b): why we ask, the phone's own prompt, then a small map to zoom to the
// neighbourhood. Denied: an alert that results may be less relevant, with Settings or Continue.
export function LocationField({
  place,
  onChange,
  error,
  card,
}: {
  place: Place;
  onChange: (place: Place) => void;
  error?: string;
  // Drawn inside a card, as on Edit profile.
  card?: boolean;
}) {
  const { c } = useTheme();
  const [denied, setDenied] = useState(false);
  const [map, setMap] = useState<Region | null>(null);
  const [asking, setAsking] = useState(false);

  const choose = async () => {
    if (asking) return;
    setAsking(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) return setDenied(true);
      const here = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const { latitude, longitude } = here.coords;
      // Android has no map until it has its key: the approximate area is used as it is.
      if (Platform.OS !== 'ios')
        return onChange({ kind: 'point', lat: round(latitude), lng: round(longitude) });
      setMap({ latitude, longitude, latitudeDelta: 0.05, longitudeDelta: 0.05 });
    } catch {
      setDenied(true);
    } finally {
      setAsking(false);
    }
  };

  const status =
    place.kind === 'kept'
      ? place.label
      : place.kind === 'point'
        ? en.basics.locationChosen
        : place.kind === 'none'
          ? en.basics.locationWider
          : null;

  return (
    <>
      <ValueField
        label={en.basics.location}
        card={card}
        value={status}
        placeholder={en.basics.useLocation}
        helper={status ? undefined : en.basics.locationWhy}
        error={error}
        suffix={asking && <ActivityIndicator color={c.ink} />}
        onPress={() => void choose()}
      />
      <Dialog
        visible={denied}
        title={en.basics.deniedTitle}
        body={en.basics.deniedBody}
        primary={{
          label: en.basics.openSettings,
          onPress: () => {
            setDenied(false);
            void Linking.openSettings();
          },
        }}
        secondary={{
          label: en.basics.continueWithout,
          onPress: () => {
            setDenied(false);
            onChange({ kind: 'none' });
          },
        }}
        onDismiss={() => setDenied(false)}
      />
      {map && (
        <NeighbourhoodMap
          start={map}
          onClose={() => setMap(null)}
          onConfirm={(lat, lng) => {
            setMap(null);
            onChange({ kind: 'point', lat: round(lat), lng: round(lng) });
          }}
        />
      )}
    </>
  );
}

// Apple Maps on iPhone. The pin stays in the middle; the member moves the map under it. Nothing
// is sent to the map service but the area being looked at; the chosen point goes only to us.
function NeighbourhoodMap({
  start,
  onClose,
  onConfirm,
}: {
  start: Region;
  onClose: () => void;
  onConfirm: (lat: number, lng: number) => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const [centre, setCentre] = useState(start);
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { backgroundColor: c.bg }]}>
        <Header title={en.basics.mapTitle} onBack={onClose} />
        <Text color="muted" style={styles.hint}>
          {en.basics.mapHint}
        </Text>
        <View style={styles.map}>
          <MapView
            style={StyleSheet.absoluteFill}
            initialRegion={start}
            onRegionChangeComplete={setCentre}
            pitchEnabled={false}
            rotateEnabled={false}
            showsPointsOfInterests={false}
            toolbarEnabled={false}
            accessibilityLabel={en.basics.mapTitle}
          />
          <View pointerEvents="none" style={styles.pin}>
            <MapPinIcon size={36} color={c.brand} weight="fill" />
          </View>
        </View>
        <View style={[styles.confirm, { paddingBottom: space.lg + insets.bottom }]}>
          <Button
            label={en.basics.mapConfirm}
            onPress={() => onConfirm(centre.latitude, centre.longitude)}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  hint: { paddingHorizontal: space.lg, paddingBottom: space.md },
  map: { flex: 1 },
  pin: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  confirm: { padding: space.lg },
});
