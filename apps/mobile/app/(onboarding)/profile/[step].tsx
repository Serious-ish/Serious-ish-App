import { Redirect, useLocalSearchParams } from 'expo-router';

import { TheBasics } from '@/features/profile/TheBasics';
import { furthestStep } from '@/features/profile/profileSteps';
import { ProfileStepScreen } from '@/features/profile/steps';
import { useGate } from '@/lib/gate';

// The 11 profile steps (FT-022). Any finished step can be opened again; a later one only once the
// steps before it are saved (the server refuses it too). Anything else goes to the first
// unfinished step.
export default function ProfileStep() {
  const { step } = useLocalSearchParams<{ step: string }>();
  const { place } = useGate();
  const furthest = furthestStep(place);
  const n = Number(step);
  if (!Number.isInteger(n) || n < 1 || n > furthest) {
    return <Redirect href={{ pathname: '/profile/[step]', params: { step: String(furthest) } }} />;
  }
  return n === 1 ? <TheBasics /> : <ProfileStepScreen step={n} />;
}
