import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, darkGlassTheme, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import { glassSurface } from '@/shared/components/glass/glass.styles';

/** Styles in glass design units, built for the active light/dark glass theme. */
export function useHomeStyles() {
  return useGlassStyles(createHomeStyles);
}

function createHomeStyles(u: DesignUnit, p: GlassTheme) {
  const glass = glassSurface(u, p);
  // Today's Workout is a dark photo card in both themes: a light card's fade over the dark gym photo reads as a grey
  // haze, so the card, its fade and its text always use the dark palette.
  const d = darkGlassTheme;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    pressed: { opacity: 0.75 },
    fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },

    // Hero
    hero: { marginHorizontal: -u(12), paddingLeft: u(18), paddingRight: u(16), paddingBottom: u(13) },
    topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    topActions: { flexDirection: 'row', alignItems: 'center', gap: u(10) },
    avatar: {
      width: u(34),
      height: u(34),
      borderRadius: u(17),
      borderWidth: u(1.5),
      borderColor: p.glassWhite(0.9),
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      backgroundColor: p.cardTop,
    },
    initials: { fontSize: u(12), fontWeight: '700', color: p.ink },
    streak: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(5),
      minHeight: u(32),
      paddingLeft: u(10),
      paddingRight: u(8),
      borderRadius: u(16),
      borderWidth: 1,
      borderColor: p.orange,
      backgroundColor: p.field(0.9),
    },
    streakText: { fontSize: u(10.5), lineHeight: u(13), fontWeight: '700', color: p.ink },
    greetTitle: { fontSize: u(22), lineHeight: u(28), fontWeight: '500', color: p.inkSoft, marginTop: u(18) },
    greetName: { fontWeight: '800', color: p.ink },
    statusRow: { flexDirection: 'row', alignItems: 'center', gap: u(8), marginTop: u(10) },
    statusChip: {
      flexDirection: 'row',
      alignItems: 'center',
      flexShrink: 1,
      gap: u(8),
      minHeight: u(32),
      paddingVertical: u(4),
      paddingLeft: u(4),
      paddingRight: u(13),
      borderRadius: u(16),
      borderWidth: 1,
      borderColor: p.line,
      backgroundColor: p.field(0.9),
    },
    statusIcon: { width: u(24), height: u(24), borderRadius: u(12), alignItems: 'center', justifyContent: 'center' },
    statusText: { flexShrink: 1, fontSize: u(11.5), lineHeight: u(15), fontWeight: '500', color: p.ink },

    // Shared card header
    card: { ...glass, paddingTop: u(7), paddingHorizontal: u(15), paddingBottom: u(6.5) },
    cardHeader: { flexDirection: 'row', alignItems: 'center', minHeight: u(16), gap: u(8) },
    cardTitle: { fontSize: u(12.5), fontWeight: '500', color: p.ink, flex: 1 },
    link: { flexDirection: 'row', alignItems: 'center', gap: u(6) },
    linkText: { fontSize: u(11), color: p.muted },

    // Today's progress
    progressBody: { flexDirection: 'row', alignItems: 'center', marginTop: u(8.5), marginLeft: u(13) },
    ringValue: { fontSize: u(20), lineHeight: u(24), fontWeight: '700', color: p.ink },
    ringCaption: { fontSize: u(9), lineHeight: u(12), color: p.ink, opacity: 0.88 },
    divider: {
      width: 1,
      height: u(88),
      marginHorizontal: u(17.5),
      marginLeft: u(22.5),
      backgroundColor: p.line,
    },
    macros: { flex: 1, gap: u(10), paddingRight: u(1) },
    macro: { flexDirection: 'row', alignItems: 'flex-start', gap: u(11) },
    macroCopy: { flex: 1, gap: u(5) },
    macroTop: { flexDirection: 'row', justifyContent: 'space-between', gap: u(4) },
    macroLabel: { fontSize: u(9), lineHeight: u(12), color: p.ink },
    macroValue: { fontSize: u(9), lineHeight: u(12), color: p.ink },
    bar: { height: u(4), borderRadius: u(2), backgroundColor: p.track, overflow: 'hidden' },

    // Quick actions
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: u(10) },
    action: {
      flex: 1,
      minWidth: u(64),
      minHeight: u(58),
      paddingVertical: u(8),
      borderRadius: u(12),
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: u(6.5),
      overflow: 'hidden',
    },
    actionCompact: { flexBasis: '46%' },
    actionLabel: { fontSize: u(10.5), lineHeight: u(13), fontWeight: '500', color: p.ink },
    weightIcon: { borderRadius: u(3), padding: u(2), backgroundColor: p.purple },

    // Today's workout
    workout: { ...glassSurface(u, d), minHeight: u(236), padding: u(14), justifyContent: 'space-between' },
    workoutPhoto: { position: 'absolute', top: 0, right: 0, bottom: 0, width: '72%' },
    workoutTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: u(8) },
    eyebrowPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(5),
      minHeight: u(24),
      paddingHorizontal: u(10),
      borderRadius: u(12),
      backgroundColor: d.orange,
    },
    eyebrow: { fontSize: u(10), lineHeight: u(13), fontWeight: '700', color: d.onAccent, letterSpacing: u(0.2) },
    chevron: {
      width: u(28),
      height: u(28),
      borderRadius: u(14),
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: d.glassWhite(0.18),
      backgroundColor: d.shade(0.55),
    },
    // Copy keeps to the darkened left of the photo.
    workoutCopy: { width: '58%', marginTop: u(14) },
    workoutTitle: {
      fontSize: u(26),
      lineHeight: u(30),
      fontWeight: '800',
      letterSpacing: -u(0.4),
      color: d.ink,
    },
    workoutMeta: { fontSize: u(11), lineHeight: u(15), color: d.inkSoft, marginTop: u(6) },
    workoutStats: { flexDirection: 'row', gap: u(8), marginTop: u(16) },
    workoutStat: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(6),
      minHeight: u(40),
      paddingHorizontal: u(8),
      paddingVertical: u(5),
      borderRadius: u(11),
      borderWidth: 1,
      borderColor: d.glassWhite(0.14),
      backgroundColor: d.shade(0.6),
    },
    workoutStatCopy: { flex: 1 },
    workoutStatValue: { fontSize: u(12), lineHeight: u(15), fontWeight: '700', color: d.ink },
    workoutStatLabel: { fontSize: u(9), lineHeight: u(11), color: d.muted },
    startButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: u(8),
      minHeight: u(42),
      paddingHorizontal: u(14),
      borderRadius: u(21),
      marginTop: u(12),
    },
    startText: { fontSize: u(13.5), fontWeight: '700', color: d.onAccent },

    // Daily stats
    stats: { flexDirection: 'row', flexWrap: 'wrap', gap: u(9.5) },
    stat: {
      ...glass,
      borderRadius: u(12),
      flex: 1,
      minWidth: u(92),
      minHeight: u(82.5),
      paddingTop: u(7.5),
      paddingBottom: u(6),
      paddingHorizontal: u(12),
    },
    statHeader: { flexDirection: 'row', alignItems: 'center', minHeight: u(12), marginRight: -u(4) },
    statTitle: { fontSize: u(10.5), fontWeight: '500', color: p.ink, flex: 1, marginLeft: u(6) },
    statValue: { fontSize: u(20), lineHeight: u(22), fontWeight: '700', color: p.ink, marginTop: u(4.5) },
    statUnit: { fontSize: u(9.5), lineHeight: u(12), color: p.muted },
    statCaption: { fontSize: u(9.5), lineHeight: u(12), color: p.muted, marginTop: u(1) },
    statBar: { marginTop: u(3) },
    sleepCaption: { fontSize: u(9.5), lineHeight: u(12), color: p.muted, marginTop: u(6) },

    // AI coach
    coach: {
      ...glass,
      minHeight: u(66),
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: u(12),
      paddingRight: u(12),
      paddingVertical: u(8),
    },
    bot: { width: u(54), height: u(58) },
    coachCopy: { flex: 1, marginLeft: u(10), paddingRight: u(8) },
    coachTitle: { fontSize: u(15), lineHeight: u(19), fontWeight: '600', color: p.ink },
    coachBody: { fontSize: u(10), lineHeight: u(14), color: p.muted, marginTop: u(3) },
    askButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: u(6),
      minHeight: u(28.5),
      paddingHorizontal: u(13),
      borderRadius: u(14.25),
      borderWidth: u(1.5),
      borderColor: p.amber,
    },
    askText: { fontSize: u(11), fontWeight: '600', color: p.amberText },
  });
}
