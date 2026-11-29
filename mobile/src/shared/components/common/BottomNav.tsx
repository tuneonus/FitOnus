import React, { useEffect, useId, useState, useCallback } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import * as Haptics from 'expo-haptics';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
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
  getTabDragPosition,
  nearestTabSlot,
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

/** Glass tab bar palette: frosted white in light mode, deep navy glass with a blue edge in dark mode. */
export function tabBarPalette(isDark: boolean) {
  return isDark
    ? {
        bar: 'rgba(14, 24, 44, 0.94)',
        border: 'rgba(90, 130, 255, 0.4)',
        edge: 'rgba(150, 180, 255, 0.22)',
        // Gradient stops are [hex, opacity]: Android's SVG renderer can ignore the alpha inside rgba() stop colours.
        sheen: [['#FFFFFF', 0.07], ['#FFFFFF', 0]] as const,
        // Mockup amber icon; slightly brighter amber text for small-size legibility on the amber glass tile.
        active: '#FFC14D',
        activeIcon: '#FFB21E',
        inactive: '#F5F7FB',
        highlight: [['#FFA028', 0.32], ['#FF7A00', 0.1]] as const,
        tileSheen: [['#FFFFFF', 0.2], ['#FFFFFF', 0]] as const,
        tileEdge: 'rgba(255, 235, 200, 0.55)',
        tileGlow: '0px 0px 14px rgba(255, 148, 20, 0.35)',
        highlightBorder: 'rgba(255, 170, 60, 0.5)',
        halo: 'rgba(255, 178, 30, 0.12)',
        haloBorder: 'rgba(255, 190, 90, 0.35)',
        wave: ['#7A5CFF', '#FFB21E', '#FF7A00', '#3D7BFF'] as const,
        shadow: '0px 8px 24px rgba(0, 0, 0, 0.45)',
      }
    : {
        bar: 'rgba(255, 255, 255, 0.92)',
        border: 'rgba(255, 255, 255, 0.95)',
        edge: 'rgba(20, 40, 80, 0.08)',
        sheen: [['#FFFFFF', 0.4], ['#FFFFFF', 0]] as const,
        // Vivid mockup orange for the icon (icons need ~3:1); a deeper orange for the small label text (~4.5:1).
        active: '#C25A00',
        activeIcon: '#F07800',
        inactive: '#1F2A3D',
        highlight: [['#FFD796', 0.75], ['#FFF0D6', 0.55]] as const,
        tileSheen: [['#FFFFFF', 0.7], ['#FFFFFF', 0]] as const,
        tileEdge: 'rgba(255, 255, 255, 1)',
        tileGlow: '0px 4px 14px rgba(255, 150, 40, 0.28)',
        highlightBorder: 'rgba(255, 255, 255, 0.95)',
        halo: 'rgba(255, 255, 255, 0.4)',
        haloBorder: 'rgba(255, 200, 120, 0.6)',
        wave: ['#FFD27A', '#FFB21E', '#FF9414', '#FFD27A'] as const,
        shadow: '0px 8px 24px rgba(14, 23, 38, 0.14)',
      };
}
type TabPalette = ReturnType<typeof tabBarPalette>;

// Proportions measured from the approved tab bar mockup at phone width.
const BAR_HEIGHT = 56;
const HEX_WIDTH = 56;
const HEX_HEIGHT = 60;
const HALO = 5;
/** Even gap between the active-tab tile and its slot / the bar edge. */
const TILE_GAP = 5;
/** Offset of the halo's top from the bar's top: the amber hexagon peaks about 10 pt above the bar. */
const HEX_RAISE = -14;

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
  const pillProgress = useSharedValue(isActive ? 1 : 0);
  const iconBounce = useSharedValue(1);
  const Icon = tab.icon;

  const isHighlighted = useDerivedValue(() => {
    return isDragging.value ? dragSlot.value === slotIndex : isActive;
  });

  useAnimatedReaction(
    () => isHighlighted.value,
    (current, previous) => {
      if (current !== previous) {
        pillProgress.set(withTiming(current ? 1 : 0, { duration: reducedMotion ? 0 : 160 }));
        if (current && !reducedMotion) {
          iconBounce.set(withSequence(withTiming(1.18, { duration: 110 }), withSpring(1, ICON_PULSE_SPRING)));
        }
      }
    },
  );

  useEffect(() => {
    pillProgress.set(withTiming(isActive ? 1 : 0, { duration: reducedMotion ? 0 : 180 }));
    if (isActive && !reducedMotion) {
      iconBounce.set(withSequence(withTiming(1.18, { duration: 120 }), withSpring(1, ICON_PULSE_SPRING)));
    }
  }, [isActive, reducedMotion, pillProgress, iconBounce]);

  const buttonAnimatedStyle = useAnimatedStyle(() => {
    const isHovered = isDragging.value ? dragSlot.value === slotIndex : false;
    return { transform: [{ scale: scale.value * (isHovered ? 1.06 : 1.0) }] };
  });

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconBounce.value }],
  }));

  const pillAnimatedStyle = useAnimatedStyle(() => {
    const isHovered = isDragging.value ? dragSlot.value === slotIndex : false;
    const effectivePill = isHovered ? 1 : pillProgress.value;
    return {
      opacity: effectivePill,
      transform: [{ scale: 0.88 + 0.12 * effectivePill }],
    };
  });

  const color = isActive ? palette.active : palette.inactive;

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
      <Animated.View
        pointerEvents="none"
        style={[
          styles.pillFill,
          { borderColor: palette.highlightBorder, boxShadow: palette.tileGlow },
          pillAnimatedStyle,
        ]}
      >
        {/* Glass tile: amber tint, a glossy light catch over the top half and a bright top edge. */}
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
      <Animated.View style={iconAnimatedStyle}>
        <Icon size={19} color={isActive ? palette.activeIcon : color} strokeWidth={isActive ? 2.5 : 1.9} />
      </Animated.View>
      <Text style={[styles.tabLabel, { color }, isActive && styles.tabLabelActive]} numberOfLines={1}>
        {tab.label}
      </Text>
    </AnimatedPressable>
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
        <View pointerEvents="none" style={[styles.centerGlow, { width: HEX_WIDTH, height: HEX_WIDTH, borderRadius: HEX_WIDTH / 2 }]} />
        <Svg width={outerW} height={outerH} style={StyleSheet.absoluteFill} aria-hidden>
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#FFC23A" />
              <Stop offset="0.55" stopColor="#FF9414" />
              <Stop offset="1" stopColor="#FF7A00" />
            </LinearGradient>
            <LinearGradient id={`${id}-gloss`} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0.5} />
              <Stop offset="0.45" stopColor="#FFFFFF" stopOpacity={0.08} />
              <Stop offset="0.55" stopColor="#FFFFFF" stopOpacity={0} />
            </LinearGradient>
          </Defs>
          {/* Frosted halo */}
          <Path
            d={hexagonPath(outerW, outerH, 3)}
            fill={palette.halo}
            stroke={palette.haloBorder}
            strokeWidth={1.5}
            strokeLinejoin="round"
          />
          {/* Amber hexagon, corners rounded by the matching stroke */}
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
            stroke="rgba(255, 236, 190, 0.75)"
            strokeWidth={1.2}
            strokeLinejoin="round"
          />
        </Svg>
        <Animated.View style={[styles.centerContent, iconAnimatedStyle]}>
          <Icon size={20} color="#FFF6E6" strokeWidth={2.4} />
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
  const d = [
    `M ${width * 0.12} ${h - 3}`,
    `C ${width * 0.28} ${h - 2}, ${cx - 60} ${h - 13}, ${cx - 29} ${h - 11}`,
    `M ${cx + 29} ${h - 11}`,
    `C ${cx + 60} ${h - 13}, ${width * 0.66} ${h - 2}, ${width * 0.78} ${h - 5}`,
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

export function BottomNav() {
  const insets = useSafeAreaInsets();
  const { isDark } = useTheme();
  const palette = tabBarPalette(isDark);
  const { activeTab, switchTab } = useNavigation();
  const reducedMotion = useReducedMotion();
  const [barWidth, setBarWidth] = useState(0);

  // Progress has no bar slot: while it is the active tab nothing is highlighted.
  const activeIndex = barTabs.findIndex((t) => t.key === activeTab);
  const currentSlot = activeIndex >= 0 ? activeIndex : 0;

  const dragSlot = useSharedValue(currentSlot);
  const isDragging = useSharedValue(false);
  const leader = useSharedValue(currentSlot);
  const follower = useSharedValue(currentSlot);

  useEffect(() => {
    dragSlot.set(currentSlot);
    leader.set(currentSlot);
    follower.set(reducedMotion ? currentSlot : withSpring(currentSlot, TRAIL_SPRING));
  }, [currentSlot, reducedMotion, dragSlot, leader, follower]);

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
      const pos = getTabDragPosition(event.x, barWidth, barTabs.length);
      leader.set(pos);
      follower.set(reducedMotion ? pos : withSpring(pos, TRAIL_SPRING));
      const target = nearestTabSlot(pos, barTabs.length - 1);
      if (target !== dragSlot.get()) {
        dragSlot.set(target);
        runOnJS(triggerTickHaptic)();
      }
    })
    .onEnd((event) => {
      isDragging.set(false);
      if (barWidth <= 0) return;
      const pos = getTabDragPosition(event.x, barWidth, barTabs.length);
      const target = nearestTabSlot(pos, barTabs.length - 1);
      dragSlot.set(target);
      leader.set(target);
      follower.set(reducedMotion ? target : withSpring(target, SNAP_SPRING));
      runOnJS(handleSelectSlot)(target);
    })
    .onFinalize(() => {
      if (isDragging.get()) {
        isDragging.set(false);
        dragSlot.set(currentSlot);
        leader.set(currentSlot);
        follower.set(currentSlot);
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
      <GestureDetector gesture={dragGesture}>
        <View collapsable={false} onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)} style={styles.tabsRow}>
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
    fontWeight: '600',
    letterSpacing: -0.1,
    textAlign: 'center',
  },
  tabLabelActive: { fontWeight: '800' },
  // Active highlight: an amber-tinted rounded tile behind the icon and label.
  // Same gap on every side, and corners concentric with the bar's rounded ends (bar radius − gap).
  pillFill: {
    position: 'absolute',
    top: TILE_GAP,
    bottom: TILE_GAP,
    left: TILE_GAP,
    right: TILE_GAP,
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
    flex: 1.15,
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
    backgroundColor: 'rgba(255, 148, 20, 0.35)',
    boxShadow: '0px 0px 16px rgba(255, 148, 20, 0.65)',
  },
  centerContent: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  centerLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#FFF6E6',
    letterSpacing: 0.2,
  },
});
