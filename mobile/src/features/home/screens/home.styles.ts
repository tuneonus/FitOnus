import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import { glassSurface } from '@/shared/components/glass/glass.styles';

/** Styles in glass design units, built for the active light/dark glass theme. */
export function useHomeStyles() {
  return useGlassStyles(createHomeStyles);
}

function createHomeStyles(u: DesignUnit, p: GlassTheme) {
  const glass = glassSurface(u, p);
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    pressed: { opacity: 0.75 },
    fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },

    // Hero
    hero: { marginHorizontal: -u(12), paddingLeft: u(18), paddingRight: u(16), paddingBottom: u(13) },
    heroPhoto: { position: 'absolute', right: 0, bottom: 0, width: '61%' },
    // Centred on the screen itself: the header's padding is 18 left / 16 right, and the italic wordmark carries
    // 3 units of trailing room, so both are balanced here to put the mark + word visually dead centre.
    brandRow: {
      minHeight: u(30),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: -u(2),
      paddingLeft: u(3),
    },
    userRow: { flexDirection: 'row', alignItems: 'center', marginTop: u(5) },
    avatar: {
      width: u(40),
      height: u(40),
      borderRadius: u(20),
      borderWidth: u(1.5),
      borderColor: p.glassWhite(0.9),
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      backgroundColor: p.cardTop,
    },
    initials: { fontSize: u(13), fontWeight: '700', color: p.ink },
    userCopy: { flexShrink: 1, marginLeft: u(12) },
    greeting: { fontSize: u(10), lineHeight: u(13), color: p.ink, opacity: 0.92 },
    name: {
      fontSize: u(14.5),
      lineHeight: u(18),
      fontWeight: '600',
      color: p.ink,
      marginTop: u(2),
    },
    bell: { marginLeft: 'auto' },
    headline: {
      fontSize: u(24),
      lineHeight: u(26),
      fontWeight: '800',
      fontStyle: 'italic',
      letterSpacing: -u(0.3),
      color: p.ink,
      marginTop: u(9),
      marginLeft: u(7),
    },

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
    workout: { ...glass, minHeight: u(112), paddingBottom: u(10) },
    workoutPhoto: { position: 'absolute', top: 0, right: 0, bottom: 0, width: '45%' },
    workoutCopy: { paddingTop: u(11.5), paddingLeft: u(19), width: '58%' },
    eyebrowRow: { flexDirection: 'row', alignItems: 'center', gap: u(8.5) },
    eyebrow: { fontSize: u(10), lineHeight: u(13), fontWeight: '500', color: p.amberText },
    workoutTitle: {
      fontSize: u(18),
      lineHeight: u(22),
      fontWeight: '600',
      color: p.ink,
      marginTop: u(5),
    },
    workoutMeta: { fontSize: u(10), lineHeight: u(13), color: p.ink, opacity: 0.92, marginTop: u(2) },
    startButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: u(8),
      alignSelf: 'stretch',
      minHeight: u(30),
      paddingHorizontal: u(12),
      borderRadius: u(15),
      marginTop: u(6),
    },
    startText: { fontSize: u(11), fontWeight: '600', color: p.onAccent },
    chevron: {
      position: 'absolute',
      top: u(10),
      right: u(9.5),
      width: u(20),
      height: u(20),
      borderRadius: u(10),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: p.shade(0.6),
    },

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
      paddingVertical: u(4),
    },
    bot: { width: u(54), height: u(58) },
    coachCopy: { flex: 1, marginLeft: u(10), paddingRight: u(8) },
    coachTitle: { fontSize: u(15), lineHeight: u(18), fontWeight: '500', color: p.ink },
    coachBody: { fontSize: u(10), lineHeight: u(13.5), color: p.muted, marginTop: u(2) },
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
