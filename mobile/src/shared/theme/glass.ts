/**
 * FitOnus Premium Glassmorphism design tokens.
 *
 * Accent colours are the same in both themes. The brand accent is sky blue; the `amber`/`orange` token names
 * are kept from the earlier orange accent. Warnings use the separate amber `warn*` tokens.
 * Neutral surfaces, text and lines have a dark (deep navy) and a
 * light (frosted white) set. Hue-specific tints (icon tiles, tinted card fills) are written once as their dark
 * values; `tint()` and `fg()` return them unchanged in dark mode and derive a matching pastel / deep variant of
 * the same hue in light mode, so dark mode keeps the approved look exactly.
 */

/** Accent colours: identical in light and dark. */
export const glassAccents = {
  amber: '#3DA9F5',
  amberLight: '#60C2FF',
  orange: '#2E8CF0',
  orangeDeep: '#1E7BF0',
  blue: '#3DA9F5',
  green: '#2ED47A',
  purple: '#A98BFA',
  good: '#2ED47A',
  peach: '#CFE6FF',
  peachInk: '#06182E',
  /** Text and icons drawn on an accent (blue) fill. */
  onAccent: '#111111',
} as const;

type Neutrals = {
  /** Screen background. */
  bg: string;
  /** Primary text and icons. */
  ink: string;
  /** Secondary emphasis text. */
  inkSoft: string;
  /** Tertiary / caption text. */
  muted: string;
  /** Card body and the bottom of a card's sheen. */
  card: string;
  /** Top of a card's sheen. */
  cardTop: string;
  /** Card borders and dividers. */
  line: string;
  /** Progress-bar and ring tracks. */
  track: string;
  /** Accent (blue) used as text, readable on this theme's surfaces. */
  amberText: string;
  /** Amber warning text, readable on this theme's surfaces. */
  warnText: string;
  goodText: string;
  goodSoft: string;
  warnSoft: string;
  statusBar: 'light-content' | 'dark-content';
};

const darkNeutrals: Neutrals = {
  bg: '#08101E',
  ink: '#F5F7FB',
  inkSoft: '#B9C2D3',
  muted: '#AEB7C6',
  card: '#121A2A',
  cardTop: '#1B2537',
  line: 'rgba(150, 172, 210, 0.22)',
  track: 'rgba(160, 175, 200, 0.24)',
  amberText: glassAccents.amber,
  warnText: '#FFB21E',
  goodText: glassAccents.good,
  goodSoft: 'rgba(46, 212, 122, 0.16)',
  warnSoft: 'rgba(255, 178, 30, 0.16)',
  statusBar: 'light-content',
};

const lightNeutrals: Neutrals = {
  bg: '#EEF2F8',
  ink: '#0E1626',
  inkSoft: '#3B4558',
  muted: '#5B6578',
  card: '#FFFFFF',
  cardTop: '#F7F9FC',
  line: 'rgba(20, 40, 80, 0.12)',
  track: 'rgba(20, 40, 80, 0.10)',
  amberText: '#0862C4',
  warnText: '#8F5600',
  goodText: '#12884A',
  goodSoft: 'rgba(22, 163, 90, 0.12)',
  warnSoft: 'rgba(217, 138, 0, 0.14)',
  statusBar: 'dark-content',
};

// --- colour maths --------------------------------------------------------------------------------

type Hsl = { h: number; s: number; l: number };

function hexToHsl(hex: string): Hsl | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let v = m[1]!;
  if (v.length === 3) v = v.split('').map((c) => c + c).join('');
  const r = parseInt(v.slice(0, 2), 16) / 255;
  const g = parseInt(v.slice(2, 4), 16) / 255;
  const b = parseInt(v.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r ? ((g - b) / d + (g < b ? 6 : 0)) / 6 : max === g ? ((b - r) / d + 2) / 6 : ((r - g) / d + 4) / 6;
  return { h, s, l };
}

function hslToHex({ h, s, l }: Hsl): string {
  const hue = (p: number, q: number, t: number) => {
    const tt = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  let r = l;
  let g = l;
  let b = l;
  if (s !== 0) {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue(p, q, h + 1 / 3);
    g = hue(p, q, h);
    b = hue(p, q, h - 1 / 3);
  }
  const to = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

/** Light-mode counterpart of a dark surface tint: the same hue as a soft pastel. Darker tints stay a touch deeper. */
export function lightTint(hex: string): string {
  const c = hexToHsl(hex);
  if (!c) return hex;
  return hslToHex({ h: c.h, s: Math.min(c.s, 0.6), l: Math.min(0.97, Math.max(0.86, 0.97 - c.l * 0.35)) });
}

/** Light-mode counterpart of a bright foreground accent: the same hue, deep enough to read on white. */
export function lightForeground(hex: string): string {
  const c = hexToHsl(hex);
  if (!c) return hex;
  return hslToHex({ h: c.h, s: Math.max(c.s, 0.5), l: Math.min(c.l, 0.42) });
}

// --- theme ---------------------------------------------------------------------------------------

export type GlassTheme = Neutrals &
  typeof glassAccents & {
    isDark: boolean;
    /** A dark-designed surface tint (icon tile, tinted card fill) adapted to this theme. */
    tint: (darkHex: string) => string;
    /** A bright accent used as a foreground (icon, label) adapted to this theme. */
    fg: (hex: string) => string;
    /** Translucent "glass" overlay over a card: white on dark, ink on light. */
    glassWhite: (alpha: number) => string;
    /** Frosted control background (round buttons, badges over photos). */
    shade: (alpha: number) => string;
    /** Inset field background (segmented controls, chips, inputs). */
    field: (alpha: number) => string;
  };

export function createGlassTheme(isDark: boolean): GlassTheme {
  const n = isDark ? darkNeutrals : lightNeutrals;
  return {
    ...glassAccents,
    ...n,
    isDark,
    tint: (hex) => (isDark ? hex : lightTint(hex)),
    fg: (hex) => (isDark ? hex : lightForeground(hex)),
    glassWhite: (a) => (isDark ? `rgba(255, 255, 255, ${a})` : `rgba(14, 22, 38, ${Math.round(a * 80) / 100})`),
    shade: (a) => (isDark ? `rgba(8, 16, 30, ${a})` : `rgba(255, 255, 255, ${Math.min(0.95, a + 0.15)})`),
    field: (a) => (isDark ? `rgba(20, 29, 45, ${a})` : `rgba(255, 255, 255, ${a})`),
  };
}

export const darkGlassTheme = createGlassTheme(true);
export const lightGlassTheme = createGlassTheme(false);

// --- layout scale ----------------------------------------------------------------------------------

/**
 * Glass screens are drawn in design units: sizes come from the approved mockups and scale with the phone
 * width (340 units = 1:1) within readable bounds. Widths stay fluid and heights are minimums.
 */
export const GLASS_DESIGN_WIDTH = 340;
export const GLASS_MAX_LAYOUT_WIDTH = 520;
export const GLASS_MIN_SCALE = 0.9;
export const GLASS_MAX_SCALE = 1.35;

export function glassScale(width: number) {
  return Math.min(
    GLASS_MAX_SCALE,
    Math.max(GLASS_MIN_SCALE, Math.min(width, GLASS_MAX_LAYOUT_WIDTH) / GLASS_DESIGN_WIDTH),
  );
}

/** Shared type scale, spacing and radii in design units (pass through `u()`). */
export const glassType = {
  display: { fontSize: 26, lineHeight: 31, fontWeight: '700' as const },
  headline: { fontSize: 22, lineHeight: 27, fontWeight: '700' as const },
  title: { fontSize: 15, lineHeight: 19, fontWeight: '600' as const },
  section: { fontSize: 14, lineHeight: 18, fontWeight: '600' as const },
  cardTitle: { fontSize: 12.5, lineHeight: 16, fontWeight: '600' as const },
  body: { fontSize: 11.5, lineHeight: 15, fontWeight: '400' as const },
  small: { fontSize: 10, lineHeight: 13.5, fontWeight: '400' as const },
  caption: { fontSize: 9, lineHeight: 11.5, fontWeight: '400' as const },
};

export const glassSpace = { xs: 4, sm: 6, md: 8, lg: 12, xl: 15, gutter: 12, section: 12 };
export const glassRadius = { card: 14, tile: 12, control: 10, pill: 999 };
