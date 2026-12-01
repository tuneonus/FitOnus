import { useCallback, useEffect, useState } from 'react';
import { useIsFocused, useNavigation } from 'expo-router/react-navigation';

type TransitionEndEvent = { data?: { closing?: boolean } };
type TransitionListener = {
  addListener: (type: 'transitionEnd', listener: (event: TransitionEndEvent) => void) => () => void;
};

/**
 * Keeps showing `value` as it was when `hold()` ran until this page has slid fully out of view, so a change made
 * on the way out (starting a workout turns "Start Workout" into "Resume Workout") is not seen during the push.
 * Call `hold()` before the change, in the same press handler that navigates away.
 *
 * The native stack sends the covered page `transitionEnd` with `closing: true` once it is hidden. If that never
 * arrives (no animation, or the page was pushed on another stack), the hold ends when this page is focused again.
 */
export function useHoldWhileLeaving<T>(value: T): [shown: T, hold: () => void] {
  const navigation = useNavigation() as unknown as TransitionListener;
  const isFocused = useIsFocused();
  const [held, setHeld] = useState<{ value: T } | null>(null);

  useEffect(() => {
    if (!held) return;
    return navigation.addListener('transitionEnd', (event) => {
      if (event.data?.closing) setHeld(null);
    });
  }, [held, navigation]);

  // Runs only when focus changes, so a hold made while this page is in front survives until it is left and
  // revisited.
  useEffect(() => {
    if (isFocused) setHeld(null);
  }, [isFocused]);

  const hold = useCallback(() => setHeld({ value }), [value]);
  return [held ? held.value : value, hold];
}
