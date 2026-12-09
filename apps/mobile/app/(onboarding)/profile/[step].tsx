import { useLocalSearchParams } from 'expo-router';

import { Screen } from '@/components/patterns/Screen';
import { TheBasics } from '@/features/profile/TheBasics';
import { en } from '@/i18n/en';
import { PROFILE_STEPS } from '@/lib/gate';

// Step 1, The basics, starts with the date of birth (FT-017). The rest are placeholders until
// FT-022 builds the 11 profile steps.
export default function ProfileStep() {
  const { step } = useLocalSearchParams<{ step: string }>();
  if (step === '1') return <TheBasics />;
  return <Screen title={en.screens.profileStep(Number(step), PROFILE_STEPS)} />;
}
