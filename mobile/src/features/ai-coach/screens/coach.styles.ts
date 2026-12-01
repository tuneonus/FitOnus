import { StyleSheet } from 'react-native';
import { GLASS_MAX_LAYOUT_WIDTH, glassAccents, type GlassTheme } from '@/shared/theme/glass';
import { useGlassStyles, type DesignUnit } from '@/shared/theme/use-glass';
import { glassSurface } from '@/shared/components/glass/glass.styles';

/** Styles in glass design units, built for the active light/dark glass theme. */
export function useCoachStyles() {
  return useGlassStyles(createCoachStyles);
}

function createCoachStyles(u: DesignUnit, p: GlassTheme) {
  const glass = glassSurface(u, p);
  const pill = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderRadius: u(14),
    borderWidth: 1,
    borderColor: p.line,
    backgroundColor: p.shade(0.5),
  };
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: p.bg },
    flex: { flex: 1 },
    content: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH, alignSelf: 'center', paddingHorizontal: u(12) },
    sections: { gap: u(12) },
    pressed: { opacity: 0.75 },
    fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },

    // Header extras (the header itself is the shared GlassHeader)
    sparkle: {
      width: u(24),
      height: u(24),
      borderRadius: u(12),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(61, 169, 245, 0.14)',
    },
    subtitle: { maxWidth: '58%' },
    greeting: { fontSize: u(22), lineHeight: u(27), fontWeight: '700', color: p.ink, marginTop: u(16) },
    question: { fontSize: u(14), lineHeight: u(19), color: p.inkSoft, marginTop: u(2), maxWidth: '62%' },

    // "Your coach can see"
    access: { ...glass, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: u(6), padding: u(10) },
    accessLabel: { flexDirection: 'row', alignItems: 'center', gap: u(5), marginRight: u(2) },
    accessLabelText: { fontSize: u(10), color: p.muted },
    chip: { ...pill, minHeight: u(26), gap: u(5), paddingHorizontal: u(9) },
    chipText: { fontSize: u(10), color: p.ink },
    accessHint: { width: '100%', fontSize: u(9.5), color: p.muted, marginTop: u(2) },

    // Quick questions
    sectionTitle: { fontSize: u(14), lineHeight: u(18), fontWeight: '600', color: p.ink, paddingHorizontal: u(2) },
    grid: { gap: u(10) },
    gridRow: { flexDirection: 'row', gap: u(10) },
    topic: {
      flex: 1,
      borderRadius: u(14),
      borderWidth: 1,
      overflow: 'hidden',
      paddingTop: u(10),
      paddingHorizontal: u(9),
      paddingBottom: u(9),
    },
    topicArt: { position: 'absolute', top: 0, right: 0, width: '62%', height: u(44) },
    topicHeader: { flexDirection: 'row', alignItems: 'center', gap: u(7), minHeight: u(26), paddingHorizontal: u(3) },
    topicTitle: { fontSize: u(13), lineHeight: u(17), fontWeight: '600', color: p.ink },
    topicList: {
      flex: 1,
      marginTop: u(8),
      borderRadius: u(10),
      borderWidth: 1,
      borderColor: p.glassWhite(0.08),
      backgroundColor: p.glassWhite(0.04),
    },
    topicRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(6),
      minHeight: u(38),
      paddingVertical: u(7),
      paddingHorizontal: u(9),
    },
    topicDivider: { height: StyleSheet.hairlineWidth, backgroundColor: p.glassWhite(0.14), marginHorizontal: u(9) },
    topicQuestion: { flex: 1, fontSize: u(10), lineHeight: u(13.5), color: p.ink },

    // Try asking
    tryCard: { ...glass, padding: u(12) },
    tryHeader: { flexDirection: 'row', alignItems: 'center', gap: u(8) },
    tryTitle: { fontSize: u(13), lineHeight: u(17), fontWeight: '600', color: p.ink },
    tryChips: { flexDirection: 'row', flexWrap: 'wrap', gap: u(7), marginTop: u(10) },
    tryChip: { ...pill, minHeight: u(30), gap: u(6), paddingHorizontal: u(10) },

    // Conversation
    messages: { paddingTop: u(4), gap: u(16) },

    // Composer
    footer: { paddingTop: u(8), paddingHorizontal: u(12), backgroundColor: p.bg },
    composer: { flexDirection: 'row', alignItems: 'center', gap: u(10), width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH - u(24), alignSelf: 'center' },
    composerNotice: { width: '100%', maxWidth: GLASS_MAX_LAYOUT_WIDTH - u(24), alignSelf: 'center' },
    inputPill: {
      flex: 1,
      minHeight: u(44),
      flexDirection: 'row',
      alignItems: 'center',
      gap: u(8),
      borderRadius: u(22),
      borderWidth: 1,
      borderColor: p.line,
      backgroundColor: p.field(0.9),
      paddingLeft: u(14),
      paddingRight: u(5),
    },
    input: { flex: 1, minHeight: u(40), fontSize: u(12), color: p.ink, paddingVertical: u(6) },
    mic: { width: u(34), height: u(34), borderRadius: u(17), alignItems: 'center', justifyContent: 'center' },
    send: { width: u(38), height: u(38), alignItems: 'center', justifyContent: 'center' },
    // Dictation (recording / transcribing) state inside the input pill
    recCancel: { marginLeft: -u(9), backgroundColor: p.shade(0.5) },
    recBody: { flex: 1, minHeight: u(40), flexDirection: 'row', alignItems: 'center', gap: u(8) },
    recLabel: { flex: 1, fontSize: u(12), color: p.muted },
    recClock: { fontSize: u(12), fontWeight: '600', color: p.ink, fontVariant: ['tabular-nums'] },
    recDone: { backgroundColor: `${glassAccents.amber}2E` },
  });
}
