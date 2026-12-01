import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

// Whole seconds left until a fixed moment, for the resend countdowns on the code screens (FT-006:
// countdowns don't tick on their own). The end is a time on the phone's monotonic clock, and the
// seconds left are worked out from it on every draw. iOS pauses timers while the app is in the
// background, which is exactly when someone opens Messages or their mail for the code, so coming
// back shows the true time left instead of where the timer stopped.
const now = () => performance.now();

export function useCountdown(seconds: number): [left: number, restart: (seconds: number) => void] {
  const [endsAt, setEndsAt] = useState(() => now() + seconds * 1000);
  const [drawnAt, setDrawnAt] = useState(now);
  const msLeft = Math.max(0, endsAt - drawnAt);
  const left = Math.ceil(msLeft / 1000);

  // Draw again when the shown second changes.
  useEffect(() => {
    if (msLeft <= 0) return;
    const timer = setTimeout(() => setDrawnAt(now()), msLeft % 1000 || 1000);
    return () => clearTimeout(timer);
  }, [msLeft]);

  // And straight away on coming back to the app.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') setDrawnAt(now());
    });
    return () => subscription.remove();
  }, []);

  const restart = (next: number) => {
    const t = now();
    setEndsAt(t + next * 1000);
    setDrawnAt(t);
  };
  return [left, restart];
}
