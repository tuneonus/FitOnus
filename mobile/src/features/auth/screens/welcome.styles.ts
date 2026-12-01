import { StyleSheet } from 'react-native';

import { premium } from '@/shared/theme/premium';
import { useTheme } from '@/hooks/use-theme';

/** The Welcome artwork palette: the approved dark cinematic look, and its frosted light counterpart. */
const darkWelcome = {
  navy: '#03131F', // canvas
  amber: '#3DA9F5', // fills
  amberText: '#3DA9F5',
  white: '#F8FAFC', // primary text
  muted: '#C4CDD5',
  onAccent: '#03131F',
  cardBorder: 'rgba(232, 241, 250, 0.22)',
  cardFill: 'rgba(16, 26, 44, 0.78)', // deep navy glass (the dark blur tint read as gray)
  ghostBorder: 'rgba(240, 245, 250, 0.5)',
  glassTop: '#E7F3FF',
  glassMid: '#D4E5F5',
  statusBar: 'light-content' as 'light-content' | 'dark-content',
};
export type WelcomePalette = typeof darkWelcome;
const lightWelcome: WelcomePalette = {
  navy: '#EEF2F8',
  amber: '#3DA9F5',
  amberText: '#0862C4',
  white: '#0E1626',
  muted: '#5B6578',
  onAccent: '#111111',
  cardBorder: 'rgba(20, 40, 80, 0.14)',
  cardFill: 'rgba(255, 255, 255, 0.92)',
  ghostBorder: 'rgba(14, 22, 38, 0.35)',
  glassTop: '#FFFFFF',
  glassMid: '#F2F5FA',
  statusBar: 'dark-content',
};

function createWelcomeStyles(welcomePalette: WelcomePalette) {
  return StyleSheet.create({
  container: { flex: 1, backgroundColor: welcomePalette.navy },
  scrollContent: { flexGrow: 1 },
  stage: { flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' },
  content: { flex: 1, width: '100%', maxWidth: 520, alignSelf: 'center', zIndex: 1 },
  photoWrap: { position: 'absolute', left: 0, right: 0 },
  brand: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  wordmarkGroup: { flexShrink: 1 },
  wordmark: {
    fontSize: 36,
    lineHeight: 41,
    fontWeight: '800',
    fontStyle: 'italic',
    letterSpacing: -1.5,
    color: welcomePalette.white,
  },
  wordmarkAccent: { color: welcomePalette.amberText },
  tagline: { fontSize: 12, lineHeight: 18, color: welcomePalette.white, letterSpacing: 0.4 },
  introduction: { alignItems: 'center' },
  headline: {
    ...premium.type.display,
    fontSize: 34,
    lineHeight: 40,
    fontWeight: '800',
    fontStyle: 'italic',
    textAlign: 'center',
    color: welcomePalette.white,
  },
  headlineCompact: { fontSize: 28, lineHeight: 34 },
  headlineAccent: { color: welcomePalette.amberText },
  divider: {
    width: 34,
    height: 3,
    borderRadius: 2,
    backgroundColor: welcomePalette.amber,
    marginTop: 12,
    marginBottom: 12,
  },
  subheadline: {
    ...premium.type.body,
    color: welcomePalette.muted,
    textAlign: 'center',
    maxWidth: 390,
  },
  pillars: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 22 },
  pillar: {
    flex: 1,
    minWidth: 0,
    minHeight: 82,
    paddingVertical: 14,
    paddingHorizontal: 2,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: welcomePalette.cardBorder,
    backgroundColor: welcomePalette.cardFill,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
  },
  pillarExpanded: { flexBasis: '44%', paddingHorizontal: 8 },
  pillarContent: { alignItems: 'center', gap: 9, width: '100%', zIndex: 1 },
  pillarText: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '500',
    color: welcomePalette.white,
    textAlign: 'center',
    alignSelf: 'stretch',
  },
  actions: { marginTop: 26, gap: 12 },
  primaryGlow: {
    borderRadius: premium.radius.pill,
    backgroundColor: welcomePalette.amber,
    boxShadow: '0 0 24px 2px rgba(61, 169, 245, 0.35)',
  },
  primaryFill: {
    ...StyleSheet.absoluteFill,
    borderRadius: premium.radius.pill,
    overflow: 'hidden',
  },
  primaryButton: {
    minHeight: 56,
    borderRadius: premium.radius.pill,
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: '#9FD8FF',
    paddingHorizontal: 48,
  },
  primaryButtonText: { fontSize: 18, lineHeight: 26, color: welcomePalette.onAccent },
  secondaryButton: {
    minHeight: 54,
    borderRadius: premium.radius.pill,
    borderColor: welcomePalette.ghostBorder,
    backgroundColor: 'transparent',
  },
  secondaryButtonText: {
    ...premium.type.label,
    fontSize: 15,
    lineHeight: 22,
    color: welcomePalette.white,
  },
  legal: { marginTop: 18, alignItems: 'center', paddingBottom: 24 },
  legalText: {
    ...premium.type.caption,
    fontWeight: '400',
    color: welcomePalette.muted,
    textAlign: 'center',
  },
  legalLinks: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
  },
  legalLinkTarget: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 5 },
  legalLink: {
    ...premium.type.caption,
    fontWeight: '400',
    color: welcomePalette.amberText,
    textDecorationLine: 'underline',
    textAlign: 'center',
  },
  sweep: { position: 'absolute', bottom: 0, left: 0, opacity: 0.55 },
});
}

const welcomeThemes = {
  dark: { palette: darkWelcome, styles: createWelcomeStyles(darkWelcome) },
  light: { palette: lightWelcome, styles: createWelcomeStyles(lightWelcome) },
};

/** The Welcome palette and styles for the user's Appearance setting. */
export function useWelcomeTheme() {
  const { isDark } = useTheme();
  return isDark ? welcomeThemes.dark : welcomeThemes.light;
}
