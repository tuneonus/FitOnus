import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import { glassSurface } from '@/shared/components/glass/glass.styles';

/** Styles in glass design units, built for the active light/dark glass theme. */
export function useProgressStyles() {
  return useGlassStyles(createProgressStyles);
}

function createProgressStyles(u: DesignUnit, p: GlassTheme) {
  const glass = glassSurface(u, p);
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    flex: { flex: 1 },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    pressed: { opacity: 0.75 },
    card: { ...glass, padding: u(15) },
    cardHeader: { flexDirection: 'row', alignItems: 'center', gap: u(8), minHeight: u(26) },
    cardTitle: { fontSize: u(12.5), lineHeight: u(16), fontWeight: '600', color: p.ink },
    cardMeta: { fontSize: u(10.5), color: p.muted, flexShrink: 1 },
    link: { flexDirection: 'row', alignItems: 'center', gap: u(4), minHeight: u(28), marginLeft: 'auto' },
    linkText: { fontSize: u(11), color: p.muted },
    body: { fontSize: u(10), lineHeight: u(13.5), color: p.muted },
    footnote: { fontSize: u(9), color: p.muted, textAlign: 'center' },

    // Hero
    title: { fontSize: u(26), lineHeight: u(31), fontWeight: '700', color: p.ink, marginTop: u(6) },


    // Metric chips
    chipsBleed: { marginHorizontal: -u(12), flexGrow: 0 },
    chips: { gap: u(8), paddingHorizontal: u(12) },

    // Metric card
    gear: {
      width: u(30),
      height: u(30),
      borderRadius: u(9),
      marginLeft: 'auto',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: p.shade(0.6),
      borderWidth: 1,
      borderColor: p.line,
    },
    current: {
      marginTop: u(10),
      borderRadius: u(12),
      borderWidth: 1,
      borderColor: p.line,
      backgroundColor: p.glassWhite(0.03),
      padding: u(12),
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      gap: u(8),
    },
    currentLabel: { fontSize: u(10), color: p.muted },
    currentValue: { fontSize: u(24), lineHeight: u(29), fontWeight: '700', color: p.ink, marginTop: u(2) },
    currentUnit: { fontSize: u(14), fontWeight: '600' },
    deltaRow: { flexDirection: 'row', alignItems: 'center', gap: u(6) },
    deltaPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(3),
      borderRadius: u(8),
      paddingHorizontal: u(8),
      paddingVertical: u(4),
    },
    deltaText: { fontSize: u(11), fontWeight: '700' },
    deltaSince: { fontSize: u(10), color: p.ink, opacity: 0.85 },
    chart: { marginTop: u(12) },
    empty: { alignItems: 'center', paddingVertical: u(18), paddingHorizontal: u(10), gap: u(6) },
    emptyTitle: { fontSize: u(12), fontWeight: '600', color: p.ink, textAlign: 'center' },
    emptyBody: { fontSize: u(10), lineHeight: u(13.5), color: p.muted, textAlign: 'center' },
    emptyAction: {
      marginTop: u(4),
      minHeight: u(30),
      borderRadius: u(15),
      borderWidth: 1.5,
      borderColor: p.amber,
      paddingHorizontal: u(14),
      justifyContent: 'center',
    },
    emptyActionText: { fontSize: u(11), fontWeight: '600', color: p.amberText },
    summaryRow: {
      flexDirection: 'row',
      marginTop: u(12),
      paddingTop: u(10),
      borderTopWidth: 1,
      borderTopColor: p.line,
    },
    summaryItem: { flex: 1, alignItems: 'center' },
    summaryLabel: { fontSize: u(9), color: p.muted },
    summaryValue: { fontSize: u(12.5), fontWeight: '600', color: p.ink, marginTop: u(2) },

    // Comparison
    compareRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: u(32),
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: p.line,
      gap: u(8),
    },
    compareLabel: { flex: 1, fontSize: u(11), color: p.ink },
    compareCurrent: { minWidth: u(70), textAlign: 'right', fontSize: u(11), fontWeight: '600' },
    comparePrevious: { minWidth: u(62), textAlign: 'right', fontSize: u(10.5), color: p.muted },

    // AI insights
    insights: { ...glass, padding: u(12), borderColor: 'rgba(255, 170, 40, 0.5)', gap: u(9) },
    insight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(10),
      borderRadius: u(12),
      borderWidth: 1,
      borderColor: p.glassWhite(0.1),
      backgroundColor: p.shade(0.45),
      padding: u(11),
    },
    insightTitle: { fontSize: u(12), lineHeight: u(16), fontWeight: '600', color: p.ink },
    confidence: { alignSelf: 'flex-start', borderRadius: u(9), paddingHorizontal: u(8), paddingVertical: u(3), marginTop: u(6) },
    confidenceText: { fontSize: u(9.5), fontWeight: '500' },

    // Achievements
    achievements: { ...glass, paddingTop: u(12), paddingBottom: u(12) },
    achievementsHeader: { paddingHorizontal: u(15) },
    tilesBleed: { marginTop: u(10), flexGrow: 0 },
    tiles: { gap: u(8), paddingHorizontal: u(12) },
    tile: {
      width: u(96),
      minHeight: u(84),
      borderRadius: u(12),
      borderWidth: 1,
      borderColor: p.line,
      backgroundColor: p.glassWhite(0.03),
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: u(6),
      paddingVertical: u(10),
      overflow: 'hidden',
    },
    tileEarned: { width: u(120), borderColor: p.amber, borderWidth: 1.5 },
    tileLock: { position: 'absolute', top: u(7), right: u(7) },
    tileTitle: { fontSize: u(10.5), lineHeight: u(13), fontWeight: '600', color: p.ink, textAlign: 'center', marginTop: u(7) },
    tileLocked: { color: p.muted, fontWeight: '500' },
    tileDetail: { fontSize: u(9), lineHeight: u(11.5), color: p.muted, textAlign: 'center', marginTop: u(2) },

    // Links
    links: { ...glass, paddingVertical: u(4) },
    linkRow: { flexDirection: 'row', alignItems: 'center', gap: u(11), minHeight: u(52), paddingHorizontal: u(12) },
    linkDivider: { height: StyleSheet.hairlineWidth, backgroundColor: p.line, marginLeft: u(56) },
    linkIcon: {
      width: u(32),
      height: u(32),
      borderRadius: u(9),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: p.glassWhite(0.06),
    },
    linkTitle: { fontSize: u(12.5), lineHeight: u(16), fontWeight: '600', color: p.ink },
    linkSubtitle: { fontSize: u(10), lineHeight: u(13), color: p.muted, marginTop: u(1) },
  });
}
