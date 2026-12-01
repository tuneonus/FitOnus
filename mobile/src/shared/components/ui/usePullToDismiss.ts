import { useCallback, useMemo } from 'react';
import { Dimensions, Platform, useWindowDimensions } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import {
  Easing,
  runOnJS,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useScreenDismiss } from '@/app/navigation/StackPage';
import { screenDismissDuration, shouldDismissScreen } from '@/app/navigation/screenMotion';

/**
 * TuneStack's pull-down-to-close for pages with a page underneath: drag the page down from the top of its
 * content and it slides away, revealing the previous page; a short drag springs back.
 * With a custom `onClose` (for example a discard prompt) the page returns to place before it runs.
 */
export function usePullToDismiss({
  enabled,
  onClose,
}: {
  enabled: boolean;
  onClose?: (() => void) | undefined;
}) {
  const stack = useScreenDismiss();
  const { height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const offset = useSharedValue(0);
  const dragY = useSharedValue(0);
  const eligible = useSharedValue(false);
  const leaving = useSharedValue(false);
  const active = enabled && Boolean(stack?.enabled) && Platform.OS !== 'web';
  const hasCustomClose = Boolean(onClose);
  const exitY = Math.max(height, Dimensions.get('screen').height);

  const close = useCallback(() => {
    if (onClose) onClose();
    else stack?.dismiss();
  }, [onClose, stack]);

  const onScroll = useAnimatedScrollHandler((event) => {
    offset.set(event.contentOffset.y);
  });

  const scrollGesture = useMemo(() => Gesture.Native(), []);

  const panGesture = Gesture.Pan()
    .enabled(active)
    .activeOffsetY(10)
    .failOffsetX([-12, 12])
    .maxPointers(1)
    .simultaneousWithExternalGesture(scrollGesture)
    .onBegin(() => {
      eligible.set(!leaving.get() && offset.get() <= 1);
    })
    .onUpdate((event) => {
      if (eligible.get() && !leaving.get()) dragY.set(Math.max(0, event.translationY));
    })
    .onEnd((event, success) => {
      if (!eligible.get() || leaving.get()) return;
      if (success && shouldDismissScreen(dragY.get(), event.velocityY, height)) {
        leaving.set(true);
        const destination = hasCustomClose ? 0 : exitY;
        dragY.set(
          withTiming(
            destination,
            {
              duration: reducedMotion
                ? 0
                : screenDismissDuration(exitY - dragY.get(), event.velocityY),
              easing: Easing.linear,
            },
            (finished) => {
              if (finished) runOnJS(close)();
              else dragY.set(0);
              leaving.set(false);
            },
          ),
        );
      } else {
        dragY.set(
          withTiming(0, { duration: reducedMotion ? 0 : 220, easing: Easing.out(Easing.exp) }),
        );
      }
      eligible.set(false);
    })
    .onFinalize(() => {
      if (eligible.get() && !leaving.get()) {
        dragY.set(withTiming(0, { duration: reducedMotion ? 0 : 220 }));
      }
      eligible.set(false);
    });

  const pageStyle = useAnimatedStyle(() => {
    const radius = Math.min(dragY.value / 80, 1) * 24;
    return {
      transform: [{ translateY: dragY.value }],
      borderTopLeftRadius: radius,
      borderTopRightRadius: radius,
    };
  });

  const dimStyle = useAnimatedStyle(() => ({
    opacity: Math.min(dragY.value / 24, 1) * Math.max(0, 1 - dragY.value / height) * 0.25,
  }));

  return { active, panGesture, scrollGesture, onScroll, pageStyle, dimStyle };
}
