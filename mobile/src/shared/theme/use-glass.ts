import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import { useTheme } from '@/hooks/use-theme';
import { darkGlassTheme, glassScale, lightGlassTheme, type GlassTheme } from './glass';

/** The glass theme for the user's Appearance setting (light, dark or system). */
export function useGlass(): GlassTheme {
  const { isDark } = useTheme();
  return isDark ? darkGlassTheme : lightGlassTheme;
}

export type DesignUnit = (n: number) => number;

/**
 * Builds a screen's StyleSheet from design units (scaled to the phone width) and the active glass theme.
 * `create` must be a module-level factory: it re-runs only when the scale or the theme changes.
 */
export function useGlassStyles<T>(create: (u: DesignUnit, g: GlassTheme) => T) {
  const { width } = useWindowDimensions();
  const k = glassScale(width);
  const g = useGlass();
  return useMemo(() => {
    const u: DesignUnit = (n) => Math.round(n * k * 2) / 2;
    return { u, g, s: create(u, g) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k, g]);
}
