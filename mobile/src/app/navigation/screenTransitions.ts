import { Platform } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { PUSH_KEY_PARAM } from './nativeNavigation';

/**
 * Native stack options: react-native-screens' `ios_from_right` on Android (a new page slides in from the right, moving
 * right to left; going back slides it out to the right, moving left to right; the page underneath shifts 30%), the
 * native push on iOS (same direction), and the back gesture on. TuneStack used `ios_from_left`; the user chose the
 * standard direction instead (2026-12-01).
 * On Android a pushed page is a transparent modal so the previous page stays attached underneath for the
 * pull-down-to-close gesture. Tab roots and the first page of a stack keep the normal presentation.
 */
export function useScreenTransitions() {
  const reducedMotion = useReducedMotion();
  return ({ route }: { route: { name: string; params?: object | undefined } }) => {
    const pushed = Boolean((route.params as Record<string, unknown> | undefined)?.[PUSH_KEY_PARAM]);
    return {
      headerShown: false,
      animation: reducedMotion ? ('none' as const) : ('ios_from_right' as const),
      animationDuration: 300,
      gestureEnabled: true,
      ...(Platform.OS === 'android' && pushed
        ? {
            presentation: 'transparentModal' as const,
            contentStyle: { backgroundColor: 'transparent' },
          }
        : {}),
    };
  };
}
