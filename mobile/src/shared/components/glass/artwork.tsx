import React, { useId, useState } from 'react';
import { StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useGlass } from '@/shared/theme/use-glass';
import { useGlassKit } from './glass.styles';

export type GradientStop = readonly [offset: number, color: string, opacity?: number];

/**
 * Decorative full-bleed linear gradient for cards, photos and buttons. Drawn at the container's measured pixel
 * size (and redrawn when the container grows): a %-sized SVG does not reliably fill a card whose height changes
 * with its content on Android.
 */
export function GlassGradient({
  stops,
  direction = 'down',
}: {
  stops: readonly GradientStop[];
  direction?: 'down' | 'right' | 'diagonal';
}) {
  const id = `glass-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { width, height } = size;
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      onLayout={(e) => {
        const next = e.nativeEvent.layout;
        if (next.width !== width || next.height !== height) setSize({ width: next.width, height: next.height });
      }}
    >
      {width > 0 && height > 0 ? (
        <Svg width={width} height={height} aria-hidden>
          <Defs>
            <LinearGradient
              id={id}
              x1="0"
              y1="0"
              x2={direction === 'down' ? '0' : '1'}
              y2={direction === 'right' ? '0' : '1'}
            >
              {stops.map(([offset, color, opacity = 1]) => (
                <Stop key={offset} offset={String(offset)} stopColor={color} stopOpacity={opacity} />
              ))}
            </LinearGradient>
          </Defs>
          <Rect width={width} height={height} fill={`url(#${id})`} />
        </Svg>
      ) : null}
    </View>
  );
}

/** The top-lit frosted surface shared by every glass card. */
export function CardSheen() {
  const g = useGlass();
  return (
    <GlassGradient
      stops={[
        [0, g.cardTop, 1],
        [1, g.card, 1],
      ]}
    />
  );
}

/** Fades a photo into the screen background on its left (and bottom) edges. */
export function PhotoFade({
  bottom = true,
  left = true,
  color,
}: {
  bottom?: boolean;
  /** Full-width backdrops keep their left side; right-anchored photos fade it out. */
  left?: boolean;
  color?: string;
}) {
  const g = useGlass();
  const c = color ?? g.bg;
  return (
    <>
      {left ? (
        <GlassGradient
          direction="right"
          stops={[
            [0, c, 1],
            [0.4, c, 0],
          ]}
        />
      ) : null}
      {bottom ? (
        <GlassGradient
          stops={[
            [0.6, c, 0],
            [1, c, 1],
          ]}
        />
      ) : null}
    </>
  );
}

/** Thin rounded progress bar on the theme's track colour. */
export function GlassBar({ value, color, style }: { value: number; color: string; style?: StyleProp<ViewStyle> }) {
  const { s } = useGlassKit();
  const width: DimensionValue = `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`;
  return (
    <View style={[s.bar, style]}>
      <View style={[s.barFill, { width, backgroundColor: color }]} />
    </View>
  );
}

/**
 * A fully rounded gradient pill drawn at the button's measured size, so both ends stay round on Android, where
 * an SVG is not reliably clipped by its parent's border radius.
 */
export function PillGradient({ from, to }: { from: string; to: string }) {
  const id = `pill-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { width, height } = size;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" onLayout={(e) => setSize(e.nativeEvent.layout)}>
      {width > 0 ? (
        <Svg width={width} height={height} aria-hidden>
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0" stopColor={from} />
              <Stop offset="1" stopColor={to} />
            </LinearGradient>
          </Defs>
          <Rect width={width} height={height} rx={height / 2} ry={height / 2} fill={`url(#${id})`} />
        </Svg>
      ) : null}
    </View>
  );
}
