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

    // Hero
    identity: { alignItems: 'center', marginTop: u(8) },
    avatar: {
      width: u(92),
      height: u(92),
      borderRadius: u(46),
      borderWidth: u(2.5),
      borderColor: p.orange,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: p.cardTop,
      overflow: 'hidden',
    },
    initials: { fontSize: u(28), fontWeight: '700', color: p.ink },
    camera: {
      position: 'absolute',
      right: -u(2),
      bottom: u(2),
      width: u(28),
      height: u(28),
      borderRadius: u(14),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: p.shade(0.9),
      borderWidth: 1,
      borderColor: p.line,
    },
    name: { fontSize: u(20), lineHeight: u(25), fontWeight: '700', color: p.ink, marginTop: u(10), textAlign: 'center' },
    email: { fontSize: u(11.5), lineHeight: u(15), color: p.muted, marginTop: u(2), textAlign: 'center' },
    goalPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(6),
      minHeight: u(28),
      borderRadius: u(14),
      borderWidth: 1.5,
      borderColor: p.amber,
      paddingHorizontal: u(13),
      marginTop: u(10),
      backgroundColor: p.shade(0.55),
    },
    goalText: { fontSize: u(11.5), fontWeight: '600', color: p.amberText },

    // Stats
    stats: {
      ...glass,
      borderColor: 'rgba(255, 170, 40, 0.65)',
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
