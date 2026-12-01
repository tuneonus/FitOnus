import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, glassType, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';

export function useGlassKit() {
  return useGlassStyles(createGlassKitStyles);
}

/** The glass surface every card shares. */
export const glassSurface = (u: DesignUnit, g: GlassTheme) => ({
  borderRadius: u(14),
  borderWidth: 1,
  borderColor: g.line,
  backgroundColor: g.card,
  overflow: 'hidden' as const,
});

function createGlassKitStyles(u: DesignUnit, g: GlassTheme) {
  const t = (k: keyof typeof glassType) => ({
    fontSize: u(glassType[k].fontSize),
    lineHeight: u(glassType[k].lineHeight),
    fontWeight: glassType[k].fontWeight,
  });
  return StyleSheet.create({
    flex: { flex: 1 },
    fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    pressed: { opacity: 0.75 },
    disabled: { opacity: 0.45 },

    // Screen frame
    root: { flex: 1, backgroundColor: g.bg },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    footer: { paddingTop: u(8), paddingHorizontal: u(12), backgroundColor: g.bg },

    // Header
    hero: { marginHorizontal: -u(12), paddingLeft: u(18), paddingRight: u(16), paddingBottom: u(13) },
    heroPhoto: { position: 'absolute', right: 0, bottom: 0 },
    topRow: { flexDirection: 'row', alignItems: 'center', gap: u(10), minHeight: u(34) },
    actions: { flexDirection: 'row', gap: u(7), marginLeft: 'auto' },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: u(8), marginTop: u(6) },
    title: { ...t('display'), color: g.ink },
    subtitle: { ...t('body'), color: g.muted, marginTop: u(1) },

    // Brand
    brandRow: { flexDirection: 'row', alignItems: 'center', gap: u(5) },
    // Italic glyphs overhang their box; the right padding stops Android clipping the final letter.
    wordmark: {
      fontSize: u(19),
      lineHeight: u(24),
      fontWeight: '800',
      fontStyle: 'italic',
      color: g.ink,
      paddingRight: u(3),
      includeFontPadding: false,
    },
    brandAccent: { color: g.orange },

    // Round icon button
    round: {
      width: u(32.5),
      height: u(32.5),
      borderRadius: u(16.25),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: g.shade(0.75),
      borderWidth: 1,
      borderColor: g.line,
    },
    dot: {
      position: 'absolute',
      top: 0,
      right: 0,
      width: u(9),
      height: u(9),
      borderRadius: u(4.5),
      backgroundColor: g.orangeDeep,
    },

    // Cards
    card: { ...glassSurface(u, g), padding: u(15) },
    cardAccent: { borderColor: 'rgba(61, 169, 245, 0.5)' },
    sectionHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: u(2) },
    sectionTitle: { ...t('section'), flex: 1, color: g.ink },
    link: { flexDirection: 'row', alignItems: 'center', gap: u(4), minHeight: u(28) },
    linkText: { fontSize: u(11), color: g.muted },
    cardTitle: { ...t('cardTitle'), color: g.ink },

    // Buttons
    button: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: u(8),
      minHeight: u(36),
      borderRadius: u(18),
      paddingHorizontal: u(16),
    },
    buttonSmall: { minHeight: u(30), borderRadius: u(15), paddingHorizontal: u(12), gap: u(6) },
    buttonOutline: { borderWidth: 1.5, borderColor: g.amber, backgroundColor: g.shade(0.35) },
    buttonGhost: { borderWidth: 1.5, borderColor: g.glassWhite(0.6) },
    buttonText: { fontSize: u(12.5), fontWeight: '700', color: g.onAccent },
    buttonTextOutline: { color: g.amberText, fontWeight: '600' },
    buttonTextGhost: { color: g.ink, fontWeight: '600' },

    // Segmented control
    segment: {
      flexDirection: 'row',
      minHeight: u(34),
      borderRadius: u(17),
      borderWidth: 1,
      borderColor: g.line,
      backgroundColor: g.field(0.8),
      padding: u(2.5),
    },
    segmentItem: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: u(28) },
    segmentText: { fontSize: u(12), fontWeight: '500', color: g.ink, opacity: 0.9 },
    segmentTextActive: { fontWeight: '700', color: g.onAccent, opacity: 1 },

    // Chips and pills
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(6),
      minHeight: u(32),
      borderRadius: u(16),
      borderWidth: 1,
      borderColor: g.line,
      backgroundColor: g.field(0.8),
      paddingHorizontal: u(13),
    },
    chipActive: { backgroundColor: g.peach, borderColor: g.peach },
    chipText: { fontSize: u(11.5), fontWeight: '500', color: g.ink },
    chipTextActive: { color: g.peachInk, fontWeight: '700' },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: u(4),
      borderRadius: u(11),
      paddingHorizontal: u(9),
      paddingVertical: u(4),
      backgroundColor: g.glassWhite(0.08),
    },
    pillText: { fontSize: u(10.5), fontWeight: '500', color: g.ink },

    // List rows
    list: { ...glassSurface(u, g), paddingVertical: u(3) },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(11),
      minHeight: u(54),
      paddingHorizontal: u(12),
      paddingVertical: u(7),
    },
    rowDivider: { height: StyleSheet.hairlineWidth, backgroundColor: g.line, marginHorizontal: u(12) },
    rowIcon: { width: u(34), height: u(34), borderRadius: u(10), alignItems: 'center', justifyContent: 'center' },
    rowTitle: { fontSize: u(13), lineHeight: u(17), fontWeight: '600', color: g.ink },
    rowSubtitle: { fontSize: u(10.5), lineHeight: u(14), color: g.muted, marginTop: u(1) },
    // Pills default to alignSelf flex-start; in a row they must sit on the title/chevron centre line.
    rowBadge: { alignSelf: 'center' },

    // Text field
    fieldLabel: { fontSize: u(10.5), fontWeight: '600', color: g.muted, marginBottom: u(5) },
    fieldBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(8),
      minHeight: u(44),
      borderRadius: u(12),
      borderWidth: 1,
      borderColor: g.line,
      backgroundColor: g.field(0.9),
      paddingHorizontal: u(12),
    },
    fieldBoxFocused: { borderColor: g.amber },
    fieldBoxError: { borderColor: '#FF6B6B' },
    fieldInput: { flex: 1, minHeight: u(40), fontSize: u(12), color: g.ink, paddingVertical: u(6) },
    fieldError: { fontSize: u(10), color: g.isDark ? '#FFADB0' : '#C62828', marginTop: u(4) },

    // States
    state: { alignItems: 'center', paddingVertical: u(18), paddingHorizontal: u(12), gap: u(6) },
    stateIcon: {
      width: u(44),
      height: u(44),
      borderRadius: u(22),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: g.glassWhite(0.06),
      marginBottom: u(2),
    },
    stateTitle: { fontSize: u(12.5), fontWeight: '600', color: g.ink, textAlign: 'center' },
    stateBody: { fontSize: u(10.5), lineHeight: u(14.5), color: g.muted, textAlign: 'center' },
    stateAction: { marginTop: u(6) },
    skeleton: { backgroundColor: g.glassWhite(0.08), borderRadius: u(8) },

    // Progress bar
    bar: { height: u(4), borderRadius: u(2), backgroundColor: g.track, overflow: 'hidden' },
    barFill: { height: '100%', borderRadius: u(2) },
  });
}
