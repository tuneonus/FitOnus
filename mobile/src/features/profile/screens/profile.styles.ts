import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import { glassSurface } from '@/shared/components/glass/glass.styles';

/** Styles in glass design units, built for the active light/dark glass theme. */
export function useProfileStyles() {
  return useGlassStyles(createProfileStyles);
}

function createProfileStyles(u: DesignUnit, p: GlassTheme) {
  const glass = glassSurface(u, p);
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    pressed: { opacity: 0.75 },

    // Identity card: same glass surface as the stats card, with faint accent rings
    identityCard: { ...glass, borderColor: 'rgba(61, 169, 245, 0.65)' },
    ring: { position: 'absolute', borderWidth: 1.5, borderColor: 'rgba(61, 169, 245, 0.18)' },
    ringLarge: { width: u(200), height: u(200), borderRadius: u(100), top: -u(80), right: -u(60) },
    ringSmall: { width: u(130), height: u(130), borderRadius: u(65), bottom: -u(60), left: -u(40) },
    coverDot: {
      position: 'absolute',
      width: u(10),
      height: u(10),
      borderRadius: u(5),
      top: u(18),
      left: u(56),
      backgroundColor: 'rgba(61, 169, 245, 0.35)',
    },
    identity: { alignItems: 'center', paddingHorizontal: u(16), paddingTop: u(20), paddingBottom: u(18) },
    avatar: {
      width: u(96),
      height: u(96),
      borderRadius: u(48),
      borderWidth: u(3),
      borderColor: p.orange,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: p.cardTop,
      overflow: 'hidden',
    },
    initials: { fontSize: u(28), fontWeight: '700', color: p.ink },
    camera: {
      position: 'absolute',
      right: u(1),
      bottom: u(4),
      width: u(28),
      height: u(28),
      borderRadius: u(14),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: p.amber,
      borderWidth: u(2),
      borderColor: p.card,
    },
    name: {
      fontSize: u(22),
      lineHeight: u(28),
      fontWeight: '800',
      color: p.ink,
      marginTop: u(10),
      textAlign: 'center',
    },
    email: { fontSize: u(12.5), lineHeight: u(17), fontWeight: '500', color: p.inkSoft, marginTop: u(3), textAlign: 'center' },
    goalPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(6),
      minHeight: u(28),
      borderRadius: u(14),
      borderWidth: 1.5,
      borderColor: p.amber,
      paddingHorizontal: u(13),
      marginTop: u(12),
      backgroundColor: p.shade(0.55),
    },
    goalText: { fontSize: u(12.5), fontWeight: '700', color: p.amberText },

    // Stats
    stats: {
      ...glass,
      borderColor: 'rgba(61, 169, 245, 0.65)',
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: u(14),
    },
    stat: { flex: 1, alignItems: 'center', paddingHorizontal: u(4) },
    statHead: { flexDirection: 'row', alignItems: 'center', gap: u(6) },
    statLabel: { fontSize: u(11), color: p.ink },
    statValue: { fontSize: u(22), lineHeight: u(27), fontWeight: '700', color: p.ink, marginTop: u(5) },
    statUnit: { fontSize: u(11), fontWeight: '400', color: p.muted },
    statDivider: { width: 1, height: u(38), backgroundColor: p.line },

    // Lists
    row: { flexDirection: 'row', alignItems: 'center', gap: u(11), minHeight: u(54), paddingHorizontal: u(12), paddingVertical: u(7) },
  });
}
