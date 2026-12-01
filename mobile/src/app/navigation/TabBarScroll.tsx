import { createContext, useContext, useMemo } from 'react';
import {
  cancelAnimation,
  Easing,
  useAnimatedScrollHandler,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import {
  clampScrollOffset,
  followTabBarHidden,
  nextDirectionRun,
  shouldLockTabBarShown,
  tabBarSettleTarget,
  TAB_BAR_DEFAULT_TRAVEL,
  TAB_BAR_DIRECTION_MIN_TRAVEL,
  TAB_BAR_SETTLE_DURATION,
} from './tabBarScrollMotion';

export interface TabBarMotion {
  /** 0 shown, 1 hidden. The scroll handler and the bar share this progress. */
  hidden: SharedValue<number>;
  /** How far the bar moves down when fully hidden; AppShell sets it from the measured bar height. */
  travelDistance: SharedValue<number>;
}

const NO_TARGET = -1;
export const TAB_BAR_SETTLE_EASING = Easing.bezier(0.4, 0, 0.2, 1);

export const TabBarScrollContext = createContext<TabBarMotion | null>(null);

/** Creates the shared bar motion values. AppShell owns them and provides them through TabBarScrollContext. */
export function useTabBarMotionState(): TabBarMotion {
  const hidden = useSharedValue(0);
  const travelDistance = useSharedValue(TAB_BAR_DEFAULT_TRAVEL);
  return useMemo(() => ({ hidden, travelDistance }), [hidden, travelDistance]);
}

export function useTabBarMotion(): TabBarMotion | null {
  return useContext(TabBarScrollContext);
}

/**
 * Scroll handler for a tab-root screen's `Animated.ScrollView`: scrolling down slides the bottom tab bar away,
 * scrolling up brings it back, and releasing settles it fully shown or hidden. Same behaviour as TuneStack.
 */
export function useTabBarScroll() {
  const motion = useTabBarMotion();
  const hidden = motion?.hidden;
  const travelDistance = motion?.travelDistance;
  const reducedMotion = useReducedMotion();
  const previousY = useSharedValue(0);
  const lastContentHeight = useSharedValue(0);
  const snapTarget = useSharedValue(0);
  const directionRun = useSharedValue(0);
  const settleTarget = useSharedValue(NO_TARGET);

  // AppShell reveals the bar on every route change, so a newly shown screen starts with it visible.
  const animateTo = (target: number) => {
    'worklet';
    if (!hidden || settleTarget.get() === target) return;
    if (settleTarget.get() === NO_TARGET && hidden.get() === target) return;
    settleTarget.set(target);
    hidden.set(
      withTiming(
        target,
        { duration: reducedMotion ? 0 : TAB_BAR_SETTLE_DURATION, easing: TAB_BAR_SETTLE_EASING },
        () => {
          if (settleTarget.get() === target) settleTarget.set(NO_TARGET);
        },
      ),
    );
  };

  const showLocked = () => {
    'worklet';
    snapTarget.set(0);
    directionRun.set(0);
    animateTo(0);
  };

  const settle = () => {
    'worklet';
    animateTo(tabBarSettleTarget(previousY.get(), snapTarget.get(), reducedMotion));
  };

  return useAnimatedScrollHandler({
    onBeginDrag: (event) => {
      previousY.set(Math.max(0, event.contentOffset.y));
      directionRun.set(0);
    },
    onScroll: (event) => {
      const contentHeight = event.contentSize.height;
      const { y, maxY } = clampScrollOffset(
        event.contentOffset.y,
        contentHeight,
        event.layoutMeasurement.height,
      );
      const delta = y - previousY.get();
      const contentStable = contentHeight === lastContentHeight.get();
      previousY.set(y);
      lastContentHeight.set(contentHeight);
      if (!hidden || !travelDistance) return;

      if (shouldLockTabBarShown({ y, delta, maxY, contentStable, reducedMotion })) {
        showLocked();
        return;
      }
      if (Math.abs(delta) < 0.5) return;

      directionRun.set(nextDirectionRun(directionRun.get(), delta));
      if (Math.abs(directionRun.get()) >= TAB_BAR_DIRECTION_MIN_TRAVEL)
        snapTarget.set(delta > 0 ? 1 : 0);

      // Do not restart a settle on each momentum frame going the same way.
      const heading = settleTarget.get();
      if ((heading === 1 && delta > 0) || (heading === 0 && delta < 0)) return;
      settleTarget.set(NO_TARGET);
      cancelAnimation(hidden);
      hidden.set(followTabBarHidden(hidden.get(), delta, travelDistance.get()));
    },
    onEndDrag: settle,
    onMomentumEnd: settle,
  });
}
