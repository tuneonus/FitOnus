import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import { glassSurface } from '@/shared/components/glass/glass.styles';

/** Styles in glass design units, built for the active light/dark glass theme. */
export function useTrainingStyles() {
  return useGlassStyles(createTrainingStyles);
}

function createTrainingStyles(u: DesignUnit, p: GlassTheme) {
  const glass = glassSurface(u, p);
  const pillButton = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: u(8),
    minHeight: u(36),
    borderRadius: u(18),
    paddingHorizontal: u(12),
  };
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    flex: { flex: 1 },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    pressed: { opacity: 0.75 },
    fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    sectionHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: u(2), marginTop: u(2) },
    sectionTitle: { flex: 1, fontSize: u(14), lineHeight: u(18), fontWeight: '600', color: p.ink },
    link: { flexDirection: 'row', alignItems: 'center', gap: u(5), minHeight: u(28) },
    linkText: { fontSize: u(11), color: p.muted },
    caption: { fontSize: u(9.5), color: p.muted, paddingHorizontal: u(2) },

    subtitle: { maxWidth: '60%' },

    // Plan card
    plan: { ...glass, padding: u(14) },
    planArt: { position: 'absolute', top: 0, right: 0, width: '46%', height: u(132) },
    planCopy: { maxWidth: '66%' },
    status: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: u(5),
      borderRadius: u(12),
      borderWidth: 1,
      paddingHorizontal: u(9),
      paddingVertical: u(4),
    },
    statusText: { fontSize: u(9.5), fontWeight: '700', letterSpacing: u(0.6) },
    planTitle: { fontSize: u(18), lineHeight: u(23), fontWeight: '700', color: p.ink, marginTop: u(9) },
    planMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: u(6), marginTop: u(6) },
    planMetaText: { fontSize: u(10.5), color: p.ink, opacity: 0.88 },
    metaDivider: { width: 1, height: u(12), backgroundColor: p.line, marginHorizontal: u(2) },
    exercise: { marginTop: u(12), paddingTop: u(10), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.line, maxWidth: '72%' },
    exerciseRow: { flexDirection: 'row', alignItems: 'center', gap: u(8) },
    exerciseName: { flex: 1, fontSize: u(12), fontWeight: '600', color: p.ink },
    exerciseSets: { fontSize: u(10.5), color: p.muted },
    progress: { marginTop: u(8) },
    planActions: { flexDirection: 'row', gap: u(10), marginTop: u(14) },
    primary: { ...pillButton, flex: 1.6, overflow: 'hidden' },
    primaryText: { fontSize: u(12.5), fontWeight: '700', color: p.onAccent },
    secondary: { ...pillButton, flex: 1, borderWidth: 1.5, borderColor: p.glassWhite(0.6) },
    secondaryText: { fontSize: u(12), fontWeight: '600', color: p.ink },
    cover: { borderRadius: u(10), marginBottom: u(12) },

    // Build your next session
    build: {
      ...glass,
      borderColor: 'rgba(170, 130, 255, 0.4)',
      padding: u(14),
      gap: u(12),
    },
    buildTop: { flexDirection: 'row', alignItems: 'flex-start', gap: u(12) },
    buildIcon: {
      width: u(44),
      height: u(44),
      borderRadius: u(12),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(46, 140, 240, 0.14)',
    },
    buildTitle: { fontSize: u(15), lineHeight: u(19), fontWeight: '700', color: p.ink },
    buildBody: { fontSize: u(10.5), lineHeight: u(14.5), color: p.ink, opacity: 0.85, marginTop: u(3) },
    buildButton: { ...pillButton, alignSelf: 'flex-end', paddingHorizontal: u(18), overflow: 'hidden' },

    // Training log
    log: { ...glass, flexDirection: 'row', alignItems: 'stretch', paddingVertical: u(12) },
    logItem: { flex: 1, alignItems: 'center', paddingHorizontal: u(3) },
    logDivider: { width: 1, backgroundColor: p.line, marginVertical: u(4) },
    logValue: { fontSize: u(17), lineHeight: u(22), fontWeight: '700', color: p.ink, marginTop: u(6) },
    logUnit: { fontSize: u(10.5), fontWeight: '500' },
    logLabel: { fontSize: u(9.5), lineHeight: u(12), color: p.muted, textAlign: 'center', marginTop: u(2) },

    // Keep progressing (half-width cards: icon on top, chevron in the corner, text below)
    grid: { gap: u(10) },
    gridRow: { flexDirection: 'row', gap: u(10) },
    tile: { ...glass, flex: 1, minHeight: u(104), padding: u(12) },
    tileArt: { position: 'absolute', top: 0, right: 0, bottom: 0, width: '48%' },
    tileIcon: { width: u(34), height: u(34), borderRadius: u(10), alignItems: 'center', justifyContent: 'center' },
    tileChevron: { position: 'absolute', top: u(14), right: u(10) },
    tileTitle: { fontSize: u(13), lineHeight: u(17), fontWeight: '600', color: p.ink, marginTop: u(9) },
    tileBody: { fontSize: u(10), lineHeight: u(13.5), color: p.ink, opacity: 0.8, marginTop: u(2) },
  });
}
