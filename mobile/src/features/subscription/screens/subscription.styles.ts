import { StyleSheet } from 'react-native';
import { glassType, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import type { WarningLevel } from '../utils/subscription-format';

/** Styles for the monetization screens, in glass design units for the active light/dark theme. */
export function useSubscriptionStyles() {
  return useGlassStyles(createSubscriptionStyles);
}

/** Usage colour by warning level: amber normally, deeper orange at 90%, coral when exhausted (theme-adapted). */
export function usageColor(g: GlassTheme, level: WarningLevel | null, thresholds: readonly number[] = []): string {
  if (level === 100) return g.fg('#FF7A8A');
  const warnings = thresholds.filter((t) => t < 100).sort((a, b) => a - b);
  // Approaching the limit is a warning (amber / deep orange); normal usage uses the blue accent.
  if (level != null && warnings.length > 1 && level >= warnings[warnings.length - 1]!) return g.fg('#FF7A00');
  if (level != null) return g.warnText;
  return g.amber;
}

function createSubscriptionStyles(u: DesignUnit, g: GlassTheme) {
  const t = (k: keyof typeof glassType) => ({
    fontSize: u(glassType[k].fontSize),
    lineHeight: u(glassType[k].lineHeight),
    fontWeight: glassType[k].fontWeight,
  });
  return StyleSheet.create({
    flex: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center' },
    gapSm: { gap: u(6) },
    gapMd: { gap: u(10) },

    // Tier tile (crown / bolt / leaf)
    tile: {
      width: u(40),
      height: u(40),
      borderRadius: u(12),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: g.tint('#16335E'),
    },

    // Profile plan card
    planName: { ...t('headline'), color: g.ink },
    caption: { ...t('small'), color: g.muted },
    body: { ...t('body'), color: g.inkSoft },
    usageValue: { fontSize: u(17), lineHeight: u(21), fontWeight: '700', color: g.ink, textAlign: 'right' },
    usageUnit: { ...t('small'), color: g.muted, textAlign: 'right' },
    meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: u(14), marginTop: u(10) },
    metaItem: { flexDirection: 'row', alignItems: 'center', gap: u(5) },
    metaText: { ...t('small'), color: g.inkSoft },
    bar: { height: u(6), borderRadius: u(3), backgroundColor: g.track, overflow: 'hidden', marginTop: u(12) },
    barThin: { height: u(4), borderRadius: u(2), backgroundColor: g.track, overflow: 'hidden', marginTop: u(6) },
    barFill: { height: '100%', borderRadius: u(3) },
    cta: { marginTop: u(14) },

    // Plans
    planCard: { borderRadius: u(16), overflow: 'hidden', padding: u(16), gap: u(12), backgroundColor: g.card },
    planDivider: { height: StyleSheet.hairlineWidth },
    planIncludes: { fontSize: u(12), lineHeight: u(16), fontWeight: '600', letterSpacing: 0.2 },
    tierBadge: { borderRadius: u(999), paddingHorizontal: u(8), paddingVertical: u(2.5) },
    tierBadgeText: { fontSize: u(10.5), lineHeight: u(14), fontWeight: '700', letterSpacing: 0.3 },
    plansHero: { gap: u(6), paddingHorizontal: u(2), paddingTop: u(2), paddingBottom: u(4) },
    plansHeroTitle: { ...t('display'), color: g.ink },
    plansHeroBody: { ...t('body'), color: g.inkSoft },
    footerLinks: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      flexWrap: 'wrap',
      marginTop: u(4),
    },
    footerLinkHit: {
      minHeight: u(44),
      minWidth: u(44),
      paddingHorizontal: u(10),
      alignItems: 'center',
      justifyContent: 'center',
    },
    footerLinkPressed: { opacity: 0.55 },
    footerLink: { fontSize: u(12), lineHeight: u(16), color: g.inkSoft, fontWeight: '600' },
    footerDot: { fontSize: u(12), lineHeight: u(16), color: g.muted },
    planHead: { flexDirection: 'row', alignItems: 'flex-start', gap: u(11) },
    planTitle: { ...t('title'), fontSize: u(17), lineHeight: u(22), color: g.ink },
    price: { fontSize: u(20), lineHeight: u(25), fontWeight: '700', color: g.ink },
    priceUnit: { ...t('body'), color: g.muted, fontWeight: '400' },
    radio: {
      width: u(20),
      height: u(20),
      borderRadius: u(10),
      borderWidth: 1.5,
      borderColor: g.muted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    radioDot: { width: u(10), height: u(10), borderRadius: u(5), backgroundColor: g.amber },
    feature: { flexDirection: 'row', alignItems: 'center', gap: u(8) },
    featureText: { ...t('body'), color: g.inkSoft, flex: 1 },
    footerNote: { ...t('small'), color: g.muted, textAlign: 'center', marginTop: u(6) },

    // AI usage
    ringCard: { flexDirection: 'row', alignItems: 'center', gap: u(14) },
    ringPct: { fontSize: u(26), lineHeight: u(31), fontWeight: '700', color: g.ink },
    ringLabel: { ...t('small'), color: g.muted },
    statLabel: { ...t('small'), color: g.muted },
    statBig: { fontSize: u(19), lineHeight: u(24), fontWeight: '700', color: g.ink },
    statSmall: { fontSize: u(15), lineHeight: u(19), fontWeight: '700', color: g.ink },
    statUnit: { ...t('small'), color: g.muted, fontWeight: '400' },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: g.line, marginVertical: u(10) },
    featureRow: { paddingVertical: u(9) },
    featureTile: { width: u(32), height: u(32), borderRadius: u(10), alignItems: 'center', justifyContent: 'center' },
    featureName: { ...t('cardTitle'), color: g.ink, flex: 1 },
    hero: { alignItems: 'center', gap: u(8), paddingVertical: u(8) },
    heroIcon: {
      width: u(64),
      height: u(64),
      borderRadius: u(32),
      alignItems: 'center',
      justifyContent: 'center',
    },
    heroTitle: { ...t('headline'), color: g.ink, textAlign: 'center' },
    heroBody: { ...t('body'), color: g.inkSoft, textAlign: 'center' },
    detailRow: { flexDirection: 'row', alignItems: 'center', minHeight: u(36), gap: u(10) },
    detailLabel: { ...t('body'), color: g.muted, flex: 1 },
    detailValue: { ...t('cardTitle'), color: g.ink, textAlign: 'right', flexShrink: 1 },
    actions: { gap: u(8) },
    featureUnits: { ...t('small'), color: g.inkSoft },
    note: { ...t('small'), color: g.muted, paddingHorizontal: u(2) },

    // Compact plan row (Profile)
    planRow: { flexDirection: 'row', alignItems: 'center', gap: u(11) },
    planRowTile: {
      width: u(34),
      height: u(34),
      borderRadius: u(10),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: g.tint('#16335E'),
    },
    planRowName: { ...t('cardTitle'), color: g.ink },

    // Plan usage limits (AI Usage)
    limitHead: { flexDirection: 'row', alignItems: 'baseline', gap: u(10) },
    limitTitle: { ...t('cardTitle'), color: g.ink, flex: 1 },
    limitPct: { ...t('small'), color: g.inkSoft, fontWeight: '600' },
    limitSub: { ...t('small'), color: g.muted, marginTop: u(6) },

    // One-line limit notice above the Coach composer
    notice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(8),
      minHeight: u(34),
      borderRadius: u(12),
      borderWidth: 1,
      paddingLeft: u(11),
      paddingRight: u(6),
      paddingVertical: u(6),
      marginBottom: u(8),
    },
    noticeText: { ...t('small'), flex: 1 },
    noticeAction: { ...t('small'), fontWeight: '700', color: g.amberText, paddingHorizontal: u(4) },
    noticeClose: { padding: u(4) },
  });
}
