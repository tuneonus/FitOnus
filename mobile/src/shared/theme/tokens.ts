// FitOnus Premium Glassmorphism palette for the themed (legacy) components. Values mirror the glass tokens in
// `glass.ts` as 6-digit hex, because screens append alpha suffixes (e.g. `${colors.accent}20`).
export const colorTokens = {
  primary: '#FFB21E', // Amber: primary actions, active states, chart fills
  primaryInk: '#111111', // Text on amber
  primaryStrong: '#8F5600', // Amber readable as text on light surfaces
  highlight: '#FF7A00', // Brand orange: highlights, streaks, AI Coach
  highlightInk: '#1A1200', // Text on orange
  background: '#EEF2F8', // Frosted light canvas
  surface: '#FFFFFF',
  surfaceAlt: '#E9EEF6',
  border: '#D9E0EB',
  text: '#0E1626',
  mutedText: '#5B6578',
  hero: '#121A2A', // Inverse glass surfaces (deep navy card)
  heroInk: '#F5F7FB',
  heroMuted: '#AEB7C6',
  success: '#0B7F47',
  warning: '#A06200',
  error: '#D6293E',
  sleep: '#605AAB',
  move: '#E65F00',
  steps: '#147A91',
} as const;

export const darkColorTokens = {
  primary: '#FFB21E',
  primaryInk: '#111111',
  primaryStrong: '#FFB21E', // Amber reads on deep navy
  highlight: '#FF9414',
  highlightInk: '#1A1200',
  background: '#08101E', // Deep navy canvas
  surface: '#121A2A', // Glass card
  surfaceAlt: '#1B2537', // Raised glass
  border: '#263247',
  text: '#F5F7FB',
  mutedText: '#AEB7C6',
  hero: '#1B2537',
  heroInk: '#F5F7FB',
  heroMuted: '#AEB7C6',
  success: '#3CCF80',
  warning: '#F2A93B',
  error: '#F26D7C',
  sleep: '#818CF8',
  move: '#FF8A33',
  steps: '#38BDF8',
} as const;

export const spacing = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, screenX: 16 } as const;

export const radius = { control: 16, card: 24, sheet: 28, pill: 9999 } as const;

export const motionTokens = {
  fast: 150,
  base: 220,
  sheet: 280,
} as const;
