import React, { useEffect, useId, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

/**
 * TuneStack's live runner border (ported as-is): a 1.5 pt rainbow ring whose colours run around a rounded
 * control, two colour cycles per 6 s lap. It pauses when inactive, when the app is in the background and with
 * reduced motion.
 */
const RING_COLORS = ['#00E676', '#00E5FF', '#2979FF', '#D500F9', '#FF1493', '#FF9100'];
const STRIP_COLORS = [
  ...RING_COLORS,
  ...RING_COLORS,
  ...RING_COLORS,
  ...RING_COLORS,
  RING_COLORS[0]!,
];
export const LIVE_RUNNER_WIDTH = 1.5;
const LAP_MS = 6000;

function RingStrip({
  spin,
  lapWidth,
  offset,
}: {
  spin: SharedValue<number>;
  lapWidth: number;
  offset: number;
}) {
  const gradientId = `runner-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (spin.get() % 1) * lapWidth - lapWidth - offset }],
  }));

  return (
    <Animated.View style={[styles.strip, { width: lapWidth * 2 }, animatedStyle]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={gradientId} x1="0%" y1="50%" x2="100%" y2="50%">
            {STRIP_COLORS.map((color, index) => (
              <Stop
                key={index}
                offset={`${(index / (STRIP_COLORS.length - 1)) * 100}%`}
                stopColor={color}
              />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
      </Svg>
    </Animated.View>
  );
}

/**
 * Render as the first child of the control, then cover the inside with an opaque surface (see
 * `LiveRunnerSurface`) so only the perimeter stays visible. The ring sits over the control's own border.
 * `borderRadius` is the control's inner (padding-box) radius.
 */
export function LiveRunnerBorder({
  active,
  borderRadius,
}: {
  active: boolean;
  borderRadius: number;
}) {
  const [width, setWidth] = useState(0);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const reducedMotion = useReducedMotion();
  const spin = useSharedValue(0);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) =>
      setAppActive(state === 'active'),
    );
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (active && appActive && !reducedMotion && width > 0) {
      spin.set(
        withRepeat(
          withTiming(spin.get() + 1, { duration: LAP_MS, easing: Easing.linear }),
          -1,
          false,
        ),
      );
    }
    return () => cancelAnimation(spin);
  }, [active, appActive, reducedMotion, spin, width]);

  const ringRadius = borderRadius + LIVE_RUNNER_WIDTH;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[styles.ring, { borderRadius: ringRadius }]}
    >
      {width > 0 && (
        <View style={[styles.clip, { borderRadius: ringRadius }]}>
          <View style={styles.topHalf}>
            <RingStrip spin={spin} lapWidth={width * 2} offset={0} />
          </View>
          <View style={styles.bottomHalf}>
            <RingStrip spin={spin} lapWidth={width * 2} offset={width} />
          </View>
        </View>
      )}
    </View>
  );
}

/** The opaque inside that hides the ring's fill, leaving only its edge. Place right after LiveRunnerBorder. */
export function LiveRunnerSurface({
  color,
  borderRadius,
}: {
  color: string;
  borderRadius: number;
}) {
  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: color, borderRadius }]}
    />
  );
}

const styles = StyleSheet.create({
  ring: {
    position: 'absolute',
    top: -LIVE_RUNNER_WIDTH,
    bottom: -LIVE_RUNNER_WIDTH,
    left: -LIVE_RUNNER_WIDTH,
    right: -LIVE_RUNNER_WIDTH,
    boxShadow: '-2px 0px 5px 0px #00E6761A, 2px 0px 5px 0px #FF14931A',
  },
  clip: { flex: 1, overflow: 'hidden' },
  strip: { position: 'absolute', top: 0, bottom: 0 },
  topHalf: { position: 'absolute', top: 0, left: 0, right: 0, height: '50%', overflow: 'hidden' },
  bottomHalf: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: '50%',
    overflow: 'hidden',
    transform: [{ rotate: '180deg' }],
  },
});
