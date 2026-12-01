import React, { useEffect, useId, useState, useCallback } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import * as Haptics from 'expo-haptics';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { House, ChartNoAxesColumnIncreasing, Dumbbell, Sparkles, UserRound } from 'lucide-react-native';
import { useNavigation } from '../../../app/navigation/NavigationContext';
import type { TabKey } from '../../../app/navigation/routes';
import {
  ICON_PULSE_SPRING,
  SNAP_SPRING,
  TAB_SPRING,
  TRAIL_SPRING,
  getWeightedTabPosition,
  nearestTabSlot,
  weightedSlotEdges,
} from '../../../app/navigation/screenMotion';
import { useTheme } from '@/hooks/use-theme';
import { GlassGradient } from '@/shared/components/glass/artwork';


const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type TabIcon = React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

/** Bar order. `train` is the raised centre hexagon; Progress is reached from Profile (its tab stack still exists). */
const barTabs: { key: TabKey; label: string; icon: TabIcon }[] = [
  { key: 'home', label: 'Home', icon: House },
  { key: 'activity', label: 'Activity', icon: ChartNoAxesColumnIncreasing },
  { key: 'train', label: 'Train', icon: Dumbbell },
  { key: 'coach', label: 'AI Coach', icon: Sparkles },
  { key: 'profile', label: 'Profile', icon: UserRound },
];
const CENTER_KEY: TabKey = 'train';
const CENTER_INDEX = barTabs.findIndex((t) => t.key === CENTER_KEY);
/** The centre slot is slightly wider; the sliding highlight and finger tracking use the same weights. */
const CENTER_FLEX = 1.15;
const TAB_WEIGHTS = barTabs.map((t) => (t.key === CENTER_KEY ? CENTER_FLEX : 1));
const SLOT_INDICES = barTabs.map((_, i) => i);

/** Glass tab bar palette: frosted white in light mode, deep navy glass with a blue edge in dark mode. */
export function tabBarPalette(isDark: boolean) {
  return isDark
    ? {
        bar: 'rgba(14, 24, 44, 0.94)',
        border: 'rgba(90, 130, 255, 0.4)',
        edge: 'rgba(150, 180, 255, 0.22)',
        // Gradient stops are [hex, opacity]: Android's SVG renderer can ignore the alpha inside rgba() stop colours.
        sheen: [['#FFFFFF', 0.07], ['#FFFFFF', 0]] as const,
        // Sky-blue icon; slightly lighter blue text for small-size legibility on the blue glass tile.
        active: '#7CC8FF',
        activeIcon: '#3DA9F5',
        // Active tab icon and label: white, the brightest contrast on the blue glass tile.
        activeTabIcon: '#FFFFFF',
        activeLabel: '#FFFFFF',
        inactive: '#F5F7FB',
        highlight: [['#4FB3FF', 0.32], ['#1E7BF0', 0.1]] as const,
        tileSheen: [['#FFFFFF', 0.2], ['#FFFFFF', 0]] as const,
        tileEdge: 'rgba(200, 230, 255, 0.55)',
        tileGlow: '0px 0px 14px rgba(46, 140, 240, 0.35)',
        highlightBorder: 'rgba(79, 179, 255, 0.5)',
        halo: 'rgba(61, 169, 245, 0.12)',
        haloBorder: 'rgba(124, 200, 255, 0.35)',
        wave: ['#7A5CFF', '#3DA9F5', '#1E7BF0', '#3D7BFF'] as const,
        // Glow rim around the capsule: bright sky-blue top edge fading toward the bottom.
        rim: [['#9FD8FF', 0.95], ['#3DA9F5', 0.55], ['#1E7BF0', 0.3]] as const,
        shadow: '0px 0px 14px rgba(61, 169, 245, 0.35), 0px 8px 24px rgba(0, 0, 0, 0.45)',
      }
    : {
        bar: 'rgba(255, 255, 255, 0.92)',
        border: 'rgba(255, 255, 255, 0.95)',
        edge: 'rgba(20, 40, 80, 0.08)',
        sheen: [['#FFFFFF', 0.4], ['#FFFFFF', 0]] as const,
        // Vivid blue for the icon (icons need ~3:1); a deeper blue for the small label text (~4.5:1).
        active: '#0862C4',
        activeIcon: '#1E7BF0',
        // White would vanish on the pale light-mode tile, so the icon and label stay blue here.
        activeTabIcon: '#1E7BF0',
        activeLabel: '#0862C4',
        inactive: '#1F2A3D',
        highlight: [['#BFE0FF', 0.75], ['#E6F3FF', 0.55]] as const,
        tileSheen: [['#FFFFFF', 0.7], ['#FFFFFF', 0]] as const,
        tileEdge: 'rgba(255, 255, 255, 1)',
        tileGlow: '0px 4px 14px rgba(61, 169, 245, 0.28)',
        highlightBorder: 'rgba(255, 255, 255, 0.95)',
        halo: 'rgba(255, 255, 255, 0.4)',
        haloBorder: 'rgba(120, 190, 255, 0.6)',
        wave: ['#9FD8FF', '#3DA9F5', '#2E8CF0', '#9FD8FF'] as const,
        rim: [['#3DA9F5', 0.85], ['#7CC8FF', 0.5], ['#3DA9F5', 0.35]] as const,
        shadow: '0px 0px 12px rgba(61, 169, 245, 0.28), 0px 8px 24px rgba(14, 23, 38, 0.14)',
      };
}
type TabPalette = ReturnType<typeof tabBarPalette>;

// Proportions measured from the approved tab bar mockup at phone width.
const BAR_HEIGHT = 56;
const HEX_WIDTH = 56;
const HEX_HEIGHT = 60;
const HALO = 5;
/** Inset of the frosted halo's outline inside the hexagon's box. */
const HALO_INSET = 3;
/** Even gap between the active-tab tile and its slot / the bar edge. */
const TILE_GAP = 5;
/** Offset of the halo's top from the bar's top: the amber hexagon peaks about 10 pt above the bar. */
const HEX_RAISE = -14;

/**
 * How far the bar must slide down to leave the screen: its offset above the bottom edge, the bar, the raised
 * centre hexagon and room for the glow and shadow. AppShell uses it to hide the bar on scroll.
 */
export function bottomNavHideDistance(bottomInset: number) {
  return Math.max(bottomInset, 12) + BAR_HEIGHT - HEX_RAISE + 28;
}

function triggerTickHaptic() {
  try {
    Haptics.selectionAsync().catch(() => {});
  } catch {}
}

/** Pointy-top hexagon path; a same-colour stroke with round joins rounds its corners. */
function hexagonPath(w: number, h: number, inset: number) {
  const x0 = inset;
  const x1 = w - inset;
  const y0 = inset;
  const y1 = h - inset;
  const cx = w / 2;
  const q = (y1 - y0) * 0.25;
  return `M${cx} ${y0} L${x1} ${y0 + q} L${x1} ${y1 - q} L${cx} ${y1} L${x0} ${y1 - q} L${x0} ${y0 + q} Z`;
}

function TabButton({
  tab,
  slotIndex,
  isActive,
  dragSlot,
  isDragging,
  onPress,
  palette,
}: {
  tab: (typeof barTabs)[number];
  slotIndex: number;
  isActive: boolean;
  dragSlot: SharedValue<number>;
  isDragging: SharedValue<boolean>;
  onPress: () => void;
  palette: TabPalette;
}) {
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const iconBounce = useSharedValue(1);
  const Icon = tab.icon;

  const isHighlighted = useDerivedValue(() => {
    return isDragging.value ? dragSlot.value === slotIndex : isActive;
  });

  useAnimatedReaction(
    () => isHighlighted.value,
    (current, previous) => {
      if (current !== previous && current && !reducedMotion) {
        iconBounce.set(withSequence(withTiming(1.18, { duration: 110 }), withSpring(1, ICON_PULSE_SPRING)));
      }
    },
  );

  useEffect(() => {
    if (isActive && !reducedMotion) {
      iconBounce.set(withSequence(withTiming(1.18, { duration: 120 }), withSpring(1, ICON_PULSE_SPRING)));
    }
  }, [isActive, reducedMotion, iconBounce]);

  const buttonAnimatedStyle = useAnimatedStyle(() => {
    const isHovered = isDragging.value ? dragSlot.value === slotIndex : false;
    return { transform: [{ scale: scale.value * (isHovered ? 1.06 : 1.0) }] };
  });

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconBounce.value }],
  }));

  const color = isActive ? palette.active : palette.inactive;
  const labelColor = isActive ? palette.activeLabel : palette.inactive;

  return (
    <AnimatedPressable
      accessibilityRole="tab"
      accessibilityLabel={tab.label}
      accessibilityState={{ selected: isActive }}
      onPressIn={() => scale.set(withTiming(0.92, { duration: reducedMotion ? 0 : 80 }))}
      onPressOut={() => scale.set(withSpring(1, TAB_SPRING))}
      onPress={() => {
        try {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        } catch {}
        onPress();
      }}
      style={[styles.tabButton, buttonAnimatedStyle]}
    >
      <Animated.View style={iconAnimatedStyle}>
        <Icon size={19} color={isActive ? palette.activeTabIcon : color} strokeWidth={isActive ? 2.9 : 1.9} />
      </Animated.View>
      <Text style={[
          styles.tabLabel,
          { color: labelColor },
          // The system font tops out near 800, so a same-colour hairline shadow thickens the active label's strokes.
          isActive && [styles.tabLabelActive, { textShadowColor: labelColor }],
        ]} numberOfLines={1}>
        {tab.label}
      </Text>
    </AnimatedPressable>
  );
}

/**
 * The active-tab highlight: one glass tile that slides between tabs (TuneStack's sliding pill). Its leading edge
 * snaps ahead and the trailing edge follows on a softer spring, so it stretches while moving. It fades out under
 * the centre hexagon, which is its own indicator.
 */
function SlidingPill({
  leader,
  follower,
  opacity,
  width,
  palette,
}: {
  leader: SharedValue<number>;
  follower: SharedValue<number>;
  opacity: SharedValue<number>;
  width: number;
  palette: TabPalette;
}) {
  const { lefts, rights } = weightedSlotEdges(width, TAB_WEIGHTS);
  const animatedStyle = useAnimatedStyle(() => {
    const start = Math.min(leader.value, follower.value);
    const end = Math.max(leader.value, follower.value);
    const left = interpolate(start, SLOT_INDICES, lefts) + TILE_GAP;
    const right = interpolate(end, SLOT_INDICES, rights) - TILE_GAP;
    const centerFade = Math.min(1, Math.abs((start + end) / 2 - CENTER_INDEX) * 1.5);
    return {
      opacity: opacity.value * centerFade,
      width: Math.max(0, right - left),
      transform: [{ translateX: left }],
    };
  });
  if (width <= 0) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.pillFill, { borderColor: palette.highlightBorder, boxShadow: palette.tileGlow }, animatedStyle]}
    >
      {/* Glass tile: blue tint, a glossy light catch over the top half and a bright top edge. */}
      <View style={styles.tileClip}>
        <GlassGradient
          direction="diagonal"
          stops={[
            [0, palette.highlight[0][0], palette.highlight[0][1]],
            [1, palette.highlight[1][0], palette.highlight[1][1]],
          ]}
        />
        <View style={styles.tileSheen}>
          <GlassGradient
            stops={[
              [0, palette.tileSheen[0][0], palette.tileSheen[0][1]],
              [1, palette.tileSheen[1][0], palette.tileSheen[1][1]],
            ]}
          />
        </View>
        <View style={[styles.tileEdge, { borderTopColor: palette.tileEdge }]} />
      </View>
    </Animated.View>
  );
}

/** The raised amber hexagon in the middle of the bar (Train). */
function CenterButton({
  tab,
  slotIndex,
  isActive,
  dragSlot,
  isDragging,
  onPress,
  palette,
}: {
  tab: (typeof barTabs)[number];
  slotIndex: number;
  isActive: boolean;
  dragSlot: SharedValue<number>;
  isDragging: SharedValue<boolean>;
  onPress: () => void;
  palette: TabPalette;
}) {
  const id = `hex-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const iconPulse = useSharedValue(1);
  const Icon = tab.icon;

  const isHighlighted = useDerivedValue(() => {
    return isDragging.value ? dragSlot.value === slotIndex : isActive;
  });

  useAnimatedReaction(
    () => isHighlighted.value,
    (current, previous) => {
      if (current !== previous && current && !reducedMotion) {
        iconPulse.set(withSequence(withTiming(1.15, { duration: 120 }), withSpring(1, ICON_PULSE_SPRING)));
      }
    },
  );

  useEffect(() => {
    if (isActive && !reducedMotion) {
      iconPulse.set(withSequence(withTiming(1.15, { duration: 130 }), withSpring(1, ICON_PULSE_SPRING)));
    }
  }, [isActive, reducedMotion, iconPulse]);

  const buttonAnimatedStyle = useAnimatedStyle(() => {
    const isHovered = isDragging.value ? dragSlot.value === slotIndex : false;
    return { transform: [{ scale: scale.value * (isHovered ? 1.08 : 1.0) }] };
  });

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconPulse.value }],
  }));

  // Slow breathing glow behind the hexagon; off when the system asks for reduced motion.
  const breath = useSharedValue(0);
  useEffect(() => {
    if (reducedMotion) {
      cancelAnimation(breath);
      breath.set(0);
      return;
    }
    breath.set(withRepeat(withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.sin) }), -1, true));
    return () => cancelAnimation(breath);
  }, [reducedMotion, breath]);

  const glowAnimatedStyle = useAnimatedStyle(() => ({
    opacity: 0.45 + 0.55 * breath.value,
    transform: [{ scale: 0.95 + 0.25 * breath.value }],
  }));

  const outerW = HEX_WIDTH + HALO * 2;
  const outerH = HEX_HEIGHT + HALO * 2;

  return (
    <View style={styles.centerSlot}>
      <AnimatedPressable
        accessibilityRole="tab"
        accessibilityLabel={tab.label}
        accessibilityState={{ selected: isActive }}
        onPressIn={() => scale.set(withTiming(0.92, { duration: reducedMotion ? 0 : 80 }))}
        onPressOut={() => scale.set(withSpring(1, TAB_SPRING))}
        onPress={() => {
          try {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
          } catch {}
          onPress();
        }}
        style={[
          styles.centerButton,
          // Pinned in its slot: the hexagon rises above the bar without changing the bar's height.
          { width: outerW, height: outerH, top: HEX_RAISE, marginLeft: -outerW / 2 },
          buttonAnimatedStyle,
        ]}
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.centerGlow,
            { width: HEX_WIDTH, height: HEX_WIDTH, borderRadius: HEX_WIDTH / 2 },
            glowAnimatedStyle,
          ]}
        />
        <Svg width={outerW} height={outerH} style={StyleSheet.absoluteFill} aria-hidden>
          <Defs>
            {/* Deep enough behind the icon and label for white content to read (≈3:1 mid-hexagon). */}
            <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#4FB3FF" />
              <Stop offset="0.5" stopColor="#2E8CF0" />
              <Stop offset="1" stopColor="#0862C4" />
            </LinearGradient>
            {/* A light catch on the top tip only, so it doesn't wash out the icon. */}
            <LinearGradient id={`${id}-gloss`} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.28} />
              <Stop offset="0.3" stopColor="#FFFFFF" stopOpacity={0.04} />
              <Stop offset="0.4" stopColor="#FFFFFF" stopOpacity={0} />
            </LinearGradient>
          </Defs>
          {/* Frosted halo */}
          <Path
            d={hexagonPath(outerW, outerH, HALO_INSET)}
            fill={palette.halo}
            stroke={palette.haloBorder}
            strokeWidth={1.5}
            strokeLinejoin="round"
          />
          {/* Blue hexagon, corners rounded by the matching stroke */}
          <Path
            d={hexagonPath(outerW, outerH, HALO + 3)}
            fill={`url(#${id})`}
            stroke={`url(#${id})`}
            strokeWidth={7}
            strokeLinejoin="round"
          />
          {/* Glossy highlight over the upper half */}
          <Path d={hexagonPath(outerW, outerH, HALO + 5)} fill={`url(#${id}-gloss)`} />
          <Path
            d={hexagonPath(outerW, outerH, HALO + 3)}
            fill="none"
            stroke="rgba(200, 230, 255, 0.5)"
            strokeWidth={1.2}
            strokeLinejoin="round"
          />
        </Svg>
        <Animated.View style={[styles.centerContent, iconAnimatedStyle]}>
          <Icon size={20} color="#FFFFFF" strokeWidth={2.4} />
          <Text style={styles.centerLabel}>{tab.label}</Text>
        </Animated.View>
      </AnimatedPressable>
    </View>
  );
}

/** Glowing amber wave along the bottom edge of the bar, rising into the centre hexagon. */
function BarWave({ width, palette }: { width: number; palette: TabPalette }) {
  const id = `wave-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  if (width <= 0) return null;
  const h = BAR_HEIGHT;
  const cx = width / 2;
  // Each side ends on the halo's lower slanted edge (bar coordinates), 1 pt inside its outline, so the line
  // runs into the hexagon instead of stopping short of it. Mirrors hexagonPath() for the halo.
  const haloHalfW = (HEX_WIDTH + HALO * 2) / 2 - HALO_INSET;
  const haloBottom = HEX_RAISE + HEX_HEIGHT + HALO * 2 - HALO_INSET;
  const haloCorner = haloBottom - (HEX_HEIGHT + HALO * 2 - HALO_INSET * 2) * 0.25;
  const joinY = haloCorner + 2;
  const joinX = haloHalfW * (1 - (joinY - haloCorner) / (haloBottom - haloCorner)) - 1;
  const d = [
    `M ${width * 0.12} ${h - 3}`,
    `C ${width * 0.28} ${h - 2}, ${cx - joinX - 30} ${joinY + 5}, ${cx - joinX} ${joinY}`,
    `M ${cx + joinX} ${joinY}`,
    `C ${cx + joinX + 30} ${joinY + 5}, ${width * 0.66} ${h - 2}, ${width * 0.78} ${h - 5}`,
    `S ${width * 0.86} ${h - 10}, ${width * 0.94} ${h - 4}`,
  ].join(' ');
  const [a, b, c, e] = palette.wave;
  return (
    <Svg width={width} height={h} style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={a} stopOpacity={0} />
          <Stop offset="0.3" stopColor={b} stopOpacity={0.95} />
          <Stop offset="0.7" stopColor={c} stopOpacity={0.95} />
          <Stop offset="1" stopColor={e} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Path d={d} fill="none" stroke={`url(#${id})`} strokeWidth={6} strokeOpacity={0.22} strokeLinecap="round" />
      <Path d={d} fill="none" stroke={`url(#${id})`} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

/** Highlighted border: a vertical gradient stroke over the capsule's own 1 pt border, drawn under the hexagon. */
const RIM_STROKE = 1.4;
function BarRim({ width, height, palette }: { width: number; height: number; palette: TabPalette }) {
  const id = `rim-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  if (width <= 0 || height <= 0) return null;
  // Covers the border box (the container's 1 pt border on each side).
  const w = width + 2;
  const h = height + 2;
  const inset = RIM_STROKE / 2;
  const [top, mid, bottom] = palette.rim;
  return (
    <Svg width={w} height={h} style={styles.rim} pointerEvents="none" aria-hidden>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={top[0]} stopOpacity={top[1]} />
          <Stop offset="0.45" stopColor={mid[0]} stopOpacity={mid[1]} />
          <Stop offset="1" stopColor={bottom[0]} stopOpacity={bottom[1]} />
        </LinearGradient>
      </Defs>
      <Rect
        x={inset}
        y={inset}
        width={w - RIM_STROKE}
        height={h - RIM_STROKE}
        rx={(h - RIM_STROKE) / 2}
        fill="none"
        stroke={`url(#${id})`}
        strokeWidth={RIM_STROKE}
      />
    </Svg>
  );
}

export function BottomNav() {
  const insets = useSafeAreaInsets();
  const { isDark } = useTheme();
  const palette = tabBarPalette(isDark);
  const { activeTab, switchTab } = useNavigation();
  const reducedMotion = useReducedMotion();
  const [barWidth, setBarWidth] = useState(0);
  const [barHeight, setBarHeight] = useState(0);

  // Progress has no bar slot: while it is the active tab nothing is highlighted.
  const activeIndex = barTabs.findIndex((t) => t.key === activeTab);
  const currentSlot = activeIndex >= 0 ? activeIndex : 0;

  const dragSlot = useSharedValue(currentSlot);
  const isDragging = useSharedValue(false);
  const leader = useSharedValue(currentSlot);
  const follower = useSharedValue(currentSlot);
  // Hidden while the active tab has no slot (Progress).
  const restingOpacity = activeIndex >= 0 ? 1 : 0;
  const pillOpacity = useSharedValue(restingOpacity);

  useEffect(() => {
    dragSlot.set(currentSlot);
    leader.set(reducedMotion ? currentSlot : withSpring(currentSlot, SNAP_SPRING));
    follower.set(reducedMotion ? currentSlot : withSpring(currentSlot, TRAIL_SPRING));
    pillOpacity.set(withTiming(restingOpacity, { duration: reducedMotion ? 0 : 150 }));
  }, [currentSlot, restingOpacity, reducedMotion, dragSlot, leader, follower, pillOpacity]);

  const handleSelectSlot = useCallback(
    (slot: number) => {
      const target = barTabs[slot]?.key;
      if (target) switchTab(target);
    },
    [switchTab],
  );

  const dragGesture = Gesture.Pan()
    .activeOffsetX([-6, 6])
    .failOffsetY([-14, 14])
    .maxPointers(1)
    .cancelsTouchesInView(true)
    .onBegin(() => {
      isDragging.set(true);
    })
    .onUpdate((event) => {
      if (barWidth <= 0) return;
      const pos = getWeightedTabPosition(event.x, barWidth, TAB_WEIGHTS);
      leader.set(pos);
      follower.set(reducedMotion ? pos : withSpring(pos, TRAIL_SPRING));
      pillOpacity.set(1);
      const target = nearestTabSlot(pos, barTabs.length - 1);
      if (target !== dragSlot.get()) {
        dragSlot.set(target);
        runOnJS(triggerTickHaptic)();
      }
    })
    .onEnd((event) => {
      isDragging.set(false);
      if (barWidth <= 0) return;
      const pos = getWeightedTabPosition(event.x, barWidth, TAB_WEIGHTS);
      const target = nearestTabSlot(pos, barTabs.length - 1);
      dragSlot.set(target);
      leader.set(reducedMotion ? target : withSpring(target, SNAP_SPRING));
      follower.set(reducedMotion ? target : withSpring(target, SNAP_SPRING));
      runOnJS(handleSelectSlot)(target);
    })
    .onFinalize(() => {
      if (isDragging.get()) {
        isDragging.set(false);
        dragSlot.set(currentSlot);
        leader.set(reducedMotion ? currentSlot : withSpring(currentSlot, SNAP_SPRING));
        follower.set(reducedMotion ? currentSlot : withSpring(currentSlot, TRAIL_SPRING));
        pillOpacity.set(withTiming(restingOpacity, { duration: reducedMotion ? 0 : 150 }));
      }
    });

  return (
    <View
      style={[
        styles.container,
        {
          borderColor: palette.border,
          boxShadow: palette.shadow,
          bottom: Math.max(insets.bottom, 12),
        },
      ]}
    >
      {/*
        Frosted glass without a live blur (Android drew the blur over only part of the bar): an even frosted tint,
        a thin top sheen and a bright inner edge.
      */}
      <View pointerEvents="none" style={[styles.glassClip, { borderColor: palette.edge }]}>
        <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.bar }]} />
        <View style={styles.sheen}>
          <GlassGradient
            stops={[
              [0, palette.sheen[0][0], palette.sheen[0][1]],
              [1, palette.sheen[1][0], palette.sheen[1][1]],
            ]}
          />
        </View>
        <BarWave width={barWidth} palette={palette} />
      </View>
      <BarRim width={barWidth} height={barHeight} palette={palette} />
      <GestureDetector gesture={dragGesture}>
        <View collapsable={false} onLayout={(e) => {
            setBarWidth(e.nativeEvent.layout.width);
            setBarHeight(e.nativeEvent.layout.height);
          }} style={styles.tabsRow}>
          <SlidingPill leader={leader} follower={follower} opacity={pillOpacity} width={barWidth} palette={palette} />
          {barTabs.map((tab, index) => {
            const props = {
              tab,
              slotIndex: index,
              isActive: tab.key === activeTab,
              dragSlot,
              isDragging,
              onPress: () => switchTab(tab.key),
              palette,
            };
            return tab.key === CENTER_KEY ? (
              <CenterButton key={tab.key} {...props} />
            ) : (
              <TabButton key={tab.key} {...props} />
            );
          })}
        </View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  // Floating glass capsule: 8 pt side gutter, fully rounded, 56 pt tall.
  container: {
    position: 'absolute',
    left: 8,
    right: 8,
    borderRadius: 9999,
    borderWidth: 1,
    zIndex: 50,
  },
  glassClip: {
    ...StyleSheet.absoluteFill,
    borderRadius: 9999,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  rim: {
    position: 'absolute',
    top: -1,
    left: -1,
  },
  // A thin top highlight only: a tall bright sheen made the bar read as half white.
  sheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '35%',
  },
  tabsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: BAR_HEIGHT,
  },
  tabButton: {
    flex: 1,
    minHeight: BAR_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  tabLabel: {
    fontSize: 10,
    // Fixed so the active label's larger size does not shift the icon.
    lineHeight: 13,
    fontWeight: '600',
    letterSpacing: -0.1,
    textAlign: 'center',
  },
  // Sized and thickened to carry the same visual weight as the active icon's heavier stroke.
  tabLabelActive: {
    fontSize: 11,
    fontWeight: '900',
    textShadowOffset: { width: 0.5, height: 0 },
    textShadowRadius: 0.8,
  },
  // Active highlight: a blue-tinted rounded tile behind the icon and label.
  // Same gap on every side, and corners concentric with the bar's rounded ends (bar radius − gap).
  pillFill: {
    position: 'absolute',
    top: TILE_GAP,
    bottom: TILE_GAP,
    left: 0,
    borderRadius: BAR_HEIGHT / 2 - TILE_GAP,
    borderWidth: 1,
  },
  tileClip: {
    ...StyleSheet.absoluteFill,
    borderRadius: BAR_HEIGHT / 2 - TILE_GAP - 1,
    overflow: 'hidden',
  },
  tileSheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '52%',
  },
  tileEdge: {
    ...StyleSheet.absoluteFill,
    borderRadius: BAR_HEIGHT / 2 - TILE_GAP - 1,
    borderTopWidth: 1.2,
  },
  centerSlot: {
    flex: CENTER_FLEX,
    height: BAR_HEIGHT,
  },
  centerButton: {
    position: 'absolute',
    left: '50%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerGlow: {
    position: 'absolute',
    backgroundColor: 'rgba(79, 179, 255, 0.45)',
    boxShadow: '0px 0px 24px rgba(79, 179, 255, 0.9)',
  },
  centerContent: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  centerLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: 0.2,
    // Lifts the small label off the blue fill.
    textShadowColor: 'rgba(0, 30, 80, 0.55)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
});
