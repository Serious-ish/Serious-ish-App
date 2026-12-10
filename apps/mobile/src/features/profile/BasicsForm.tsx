import { space } from '@serious-ish/design-tokens';
import { useQuery } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { useState } from 'react';
import { Linking, Modal, Platform, StyleSheet, View } from 'react-native';
import MapView, { type Region } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Dialog } from '@/components/ui/Dialog';
import { Header } from '@/components/ui/Header';
import { MapPinIcon } from '@/components/ui/icons';
import { Text } from '@/components/ui/Text';
import { FieldError, TextField } from '@/components/ui/TextField';
import { en } from '@/i18n/en';
import { useTheme } from '@/theme/useTheme';

import {
  feetAndInches,
  HEIGHT_CM,
  HOMETOWN_MAX,
  profileKeys,
  readProfileDraft,
  type ProfileDraft,
} from './profileSteps';
import { StepFrame, useStepSave } from './StepFrame';

// 'kept': saved before and not changed (the stored point is never readable, only its name);
// 'point': chosen on the map; 'none': no location access, so the wider Toronto area (10.2b).
type Place =
  | { kind: 'unset' }
  | { kind: 'kept'; label: string }
  | { kind: 'point'; lat: number; lng: number }
  | { kind: 'none' };

// Two decimal places, about 1 km, before anything leaves the phone. The server rounds again.
const round = (n: number) => Math.round(n * 100) / 100;

export function BasicsForm({ age }: { age: number }) {
  const draft = useQuery({ queryKey: profileKeys.draft, queryFn: readProfileDraft });
  if (draft.isPending) return null;
  return <Form age={age} draft={draft.data ?? null} />;
}

function Form({ age, draft }: { age: number; draft: ProfileDraft | null }) {
  const { saving, error, save } = useStepSave(1);
  const [place, setPlace] = useState<Place>(
    draft ? { kind: 'kept', label: draft.area_label } : { kind: 'unset' },
  );
  const [hometown, setHometown] = useState(draft?.hometown ?? '');
  const [height, setHeight] = useState(draft?.height_cm ? String(draft.height_cm) : '');
  const [checked, setChecked] = useState(false);

  const cm = height === '' ? null : Number(height);
  const heightBad = cm !== null && (cm < HEIGHT_CM.min || cm > HEIGHT_CM.max);
  const heightHelper =
    cm !== null && !heightBad
      ? en.basics.heightHelper(feetAndInches(cm).feet, feetAndInches(cm).inches)
      : undefined;

  const onContinue = () => {
    setChecked(true);
    if (place.kind === 'unset' || heightBad) return;
    const answers: Record<string, unknown> = { hometown, height_cm: cm };
    if (place.kind === 'point') answers.location = { lat: place.lat, lng: place.lng };
    if (place.kind === 'none') answers.location = null;
    void save(answers);
  };

  return (
    <StepFrame
      step={1}
      title={en.basics.title}
      intro={en.basics.intro}
      onContinue={onContinue}
      saving={saving}
      error={error?.message}
    >
      <View style={styles.group}>
        <Text variant="label">{en.basics.dateOfBirth}</Text>
        <View style={styles.row}>
          <Chip label={en.basics.age(age)} selected />
        </View>
        <Text variant="caption" color="muted">
          {en.basics.saved}
        </Text>
      </View>
      <LocationField
        place={place}
        onChange={setPlace}
        error={checked && place.kind === 'unset' ? en.errors.P02! : undefined}
      />
      <TextField
        label={en.basics.hometown}
        value={hometown}
        onChangeText={setHometown}
        maxLength={HOMETOWN_MAX}
        optional
        autoCapitalize="words"
      />
      <TextField
        label={en.basics.height}
        value={height}
        onChangeText={(text) => setHeight(text.replace(/\D/g, '').slice(0, 3))}
        keyboardType="number-pad"
        optional
        helper={heightHelper}
        error={checked && heightBad ? en.errors.P03! : undefined}
      />
    </StepFrame>
  );
}

// Location (10.2b): why we ask, the phone's own prompt, then a small map to zoom to the
// neighbourhood. Denied: an alert that results may be less relevant, with Settings or Continue.
function LocationField({
  place,
  onChange,
  error,
}: {
  place: Place;
  onChange: (place: Place) => void;
  error?: string;
}) {
  const [denied, setDenied] = useState(false);
  const [map, setMap] = useState<Region | null>(null);
  const [asking, setAsking] = useState(false);

  const choose = async () => {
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
    <View style={styles.group}>
      <Text variant="label">{en.basics.location}</Text>
      {status ? <Text>{status}</Text> : <Text color="muted">{en.basics.locationWhy}</Text>}
      <Button
        label={status ? en.basics.changeLocation : en.basics.useLocation}
        variant="secondary"
        onPress={() => void choose()}
        loading={asking}
      />
      {error && <FieldError message={error} />}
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
    </View>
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
  group: { gap: space.sm },
  row: { flexDirection: 'row' },
  sheet: { flex: 1 },
  hint: { paddingHorizontal: space.lg, paddingBottom: space.md },
  map: { flex: 1 },
  pin: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  confirm: { padding: space.lg },
});
