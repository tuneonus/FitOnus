import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import { glassSurface } from '@/shared/components/glass/glass.styles';

/** Styles in glass design units, built for the active light/dark glass theme. */
export function useActivityStyles() {
  return useGlassStyles(createActivityStyles);
}

function createActivityStyles(u: DesignUnit, p: GlassTheme) {
  const glass = glassSurface(u, p);
  const linkCard = {
    ...glass,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    paddingLeft: u(12),
    paddingRight: u(12),
  };
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    pressed: { opacity: 0.75 },
    fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    flex: { flex: 1 },

    // Hero (Home: logo 26, wordmark 19, bell 32.5, headline 24)
    title: { flex: 1, fontSize: u(26), lineHeight: u(31), fontWeight: '700', color: p.ink },
    date: { fontSize: u(11.5), lineHeight: u(15), color: p.muted, marginTop: u(1) },


    // Today summary (Home progress card: ring 102, ring value 20, caption 9, padding 15)
    summary: { ...glass, paddingTop: u(10), paddingBottom: u(10), paddingHorizontal: u(15) },
    summaryTop: { flexDirection: 'row', alignItems: 'center' },
    ringInner: {
      position: 'absolute',
      width: u(82),
      height: u(82),
      borderRadius: u(41),
      borderWidth: u(3.5),
      borderColor: p.track,
    },
    // The text stack (~55) must stay inside the 82 inner circle, so it is width-capped and ignores font scaling.
    ringCenter: { width: u(64), alignItems: 'center' },
    ringValue: { fontSize: u(18), lineHeight: u(21), fontWeight: '700', color: p.ink, textAlign: 'center', includeFontPadding: false },
    ringLabel: { fontSize: u(9.5), lineHeight: u(11), color: p.ink, textAlign: 'center', includeFontPadding: false },
    ringGoal: { fontSize: u(8.5), lineHeight: u(10), color: p.ink, opacity: 0.85, textAlign: 'center', includeFontPadding: false },
    metrics: { flex: 1, marginLeft: u(14), borderLeftWidth: 1, borderLeftColor: p.line, paddingLeft: u(12) },
    metric: { flexDirection: 'row', alignItems: 'center', minHeight: u(32) },
    metricDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.line, marginLeft: u(26) },
    metricLabel: { flex: 1, fontSize: u(10), color: p.ink, marginLeft: u(9) },
    metricValue: { minWidth: u(50), fontSize: u(15), fontWeight: '600', color: p.ink, textAlign: 'right' },
    metricUnit: { fontSize: u(9.5), fontWeight: '400' },
    statsDivider: { borderTopWidth: 1, borderTopColor: p.line, marginTop: u(10) },
    miniStats: { flexDirection: 'row', alignItems: 'center', paddingTop: u(10) },
    miniStat: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: u(7) },
    miniDivider: { width: 1, height: u(26), backgroundColor: p.line },
    miniLabel: { fontSize: u(9), lineHeight: u(11), color: p.muted },
    miniValue: { fontSize: u(14), lineHeight: u(17), fontWeight: '600', color: p.ink, marginTop: u(1) },
    miniUnit: { fontSize: u(9.5), fontWeight: '400' },

    // Steps by hour
    hourly: { ...glass, minHeight: u(96), paddingTop: u(9), paddingLeft: u(15), paddingRight: u(12), paddingBottom: u(10) },
    hourlyRow: { flexDirection: 'row', alignItems: 'center', gap: u(10) },
    cardTitle: { fontSize: u(12.5), lineHeight: u(16), fontWeight: '500', color: p.ink },
    chart: { marginTop: u(10) },
    bars: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', height: u(34), paddingHorizontal: u(4) },
    bar: { width: u(8), borderTopLeftRadius: u(4), borderTopRightRadius: u(4) },
    axis: { height: 1, backgroundColor: p.line, marginTop: u(1) },
    axisLabels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: u(4) },
    axisLabel: { fontSize: u(8.5), color: p.muted },
    callout: {
      width: '46%',
      minHeight: u(54),
      borderRadius: u(10),
      borderWidth: 1,
      borderColor: 'rgba(61, 169, 245, 0.32)',
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(8),
      paddingHorizontal: u(9),
      paddingVertical: u(7),
      overflow: 'hidden',
    },
    calloutTitle: { fontSize: u(10), lineHeight: u(13), fontWeight: '700', color: p.ink },
    calloutBody: { fontSize: u(9), lineHeight: u(11.5), color: p.ink, opacity: 0.88, marginTop: u(1) },
    weekTotal: { fontSize: u(24), fontWeight: '700', color: p.ink, marginTop: u(4) },
    emptyText: { fontSize: u(10), color: p.muted, textAlign: 'center', paddingVertical: u(14) },

    // By activity (Home quick actions: label 10.5, radius 12, gap 10)
    sectionHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: u(2) },
    sectionTitle: { flex: 1, fontSize: u(12.5), fontWeight: '600', color: p.ink },
    viewAll: { flexDirection: 'row', alignItems: 'center', gap: u(4), minHeight: u(28) },
    viewAllText: { fontSize: u(11), color: p.muted },
    types: { flexDirection: 'row', gap: u(7), marginTop: u(4) },
    type: {
      ...glass,
      borderRadius: u(12),
      flex: 1,
      minHeight: u(70),
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: u(7),
      paddingHorizontal: u(2),
    },
    typeIcon: { width: u(26), height: u(26), borderRadius: u(7), alignItems: 'center', justifyContent: 'center' },
    typeLabel: { fontSize: u(10.5), lineHeight: u(13), fontWeight: '600', color: p.ink, marginTop: u(6) },
    typeValue: { fontSize: u(9), lineHeight: u(11), color: p.muted, marginTop: u(1) },

    // Link cards (Home coach card: min 66, title 15, body 10)
    workoutsCard: { ...linkCard, minHeight: u(70) },
    recoveryCard: { ...linkCard, minHeight: u(60) },
    halfRow: { flexDirection: 'row', gap: u(10) },
    halfCard: {
      ...glass,
      flex: 1,
      minHeight: u(96),
      paddingTop: u(12),
      paddingBottom: u(12),
      paddingHorizontal: u(12),
    },
    halfChevron: { position: 'absolute', top: u(14), right: u(10) },
    linkPhoto: { position: 'absolute', top: 0, right: 0, bottom: 0 },
    linkIcon: { width: u(38), height: u(38), borderRadius: u(9), alignItems: 'center', justifyContent: 'center' },
    halfIcon: { width: u(32), height: u(32), borderRadius: u(8), alignItems: 'center', justifyContent: 'center' },
    linkCopy: { flex: 1, marginLeft: u(12), paddingVertical: u(6) },
    halfCopy: { marginTop: u(9), paddingRight: u(4) },
    linkTitle: { fontSize: u(15), lineHeight: u(19), fontWeight: '600', color: p.ink },
    linkBody: { fontSize: u(10), lineHeight: u(13.5), color: p.ink, opacity: 0.85, marginTop: u(2) },
    chevronCenter: { alignSelf: 'center' },
  });
}
