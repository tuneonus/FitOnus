import { StyleSheet } from 'react-native';
import { premium } from '@/shared/theme/premium';
import { useTheme } from '@/hooks/use-theme';

/** Login artwork palette: the approved dark look and its frosted light counterpart. */
const darkLogin = {
  navy: '#070F20', // canvas
  white: '#F7F9FD', // primary text and icons
  muted: '#BBC3D1',
  amber: '#3DA9F5',
  amberText: '#3DA9F5',
  orange: '#1E7BF0',
  error: '#FFADB0',
  onAccent: '#070F20',
  backFill: 'rgba(217, 230, 255, 0.06)',
  inputBorder: '#62738D',
  inputFill: '#101A2C', // navy glass (the gray-blue wash read as gray)
  inputFillFocused: '#142238',
  glass: '#C7DBF8',
  statusBar: 'light-content' as 'light-content' | 'dark-content',
};
export type LoginPalette = typeof darkLogin;
const lightLogin: LoginPalette = {
  navy: '#EEF2F8',
  white: '#0E1626',
  muted: '#5B6578',
  amber: '#3DA9F5',
  amberText: '#0862C4',
  orange: '#1E7BF0',
  error: '#C62828',
  onAccent: '#111111',
  backFill: 'rgba(255, 255, 255, 0.85)',
  inputBorder: '#C5CEDB',
  inputFill: '#FFFFFF',
  inputFillFocused: '#FFFFFF',
  glass: '#FFFFFF',
  statusBar: 'dark-content',
};

/** Styles used only by the Login screen and its decorative components. */
function createLoginStyles(loginPalette: LoginPalette) {
  return StyleSheet.create({
  root: { flex: 1, backgroundColor: loginPalette.navy },
  scroll: { flexGrow: 1 },
  stage: { flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' },
  content: { width: '100%', maxWidth: 520, alignSelf: 'center', zIndex: 1 },
  back: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: loginPalette.backFill,
    zIndex: 2,
  },
  pressed: { opacity: 0.65 },
  hero: { position: 'relative', justifyContent: 'center' },
  photo: { position: 'absolute', top: -44, bottom: -48, left: -24, right: -24 },
  brand: { width: '53%', alignItems: 'center', paddingVertical: 12, zIndex: 1 },
  wordmark: {
    fontSize: 30,
    lineHeight: 37,
    fontWeight: '800',
    fontStyle: 'italic',
    letterSpacing: -1,
    color: loginPalette.white,
    marginTop: 6,
    textAlign: 'center',
  },
  wordmarkSmall: { fontSize: 24, lineHeight: 30, marginTop: 2 },
  brandAccent: { color: loginPalette.amberText },
  tagline: {
    fontSize: 9,
    lineHeight: 14,
    letterSpacing: 0.1,
    color: loginPalette.muted,
    textAlign: 'center',
    marginTop: 2,
  },
  introduction: { zIndex: 1 },
  title: {
    ...premium.type.display,
    fontSize: 34,
    lineHeight: 42,
    fontWeight: '800',
    color: loginPalette.white,
  },
  titleCompact: { fontSize: 29, lineHeight: 37 },
  // Register's longer form: one-line title and subtitle and tighter spacing between fields. The inputs themselves
  // (label, height, padding, text size) are exactly Login's.
  titleSmall: { fontSize: 28, lineHeight: 34 },
  subtitleSmall: { fontSize: 14.5, lineHeight: 20, marginTop: 4 },
  fieldsCompact: { marginTop: 18, gap: 14 },
  loginButtonWrapCompact: { marginTop: 18 },
  signupCompact: { marginTop: 6, marginBottom: 0 },
  subtitle: {
    ...premium.type.body,
    fontSize: 16,
    lineHeight: 23,
    color: loginPalette.muted,
    marginTop: 8,
    maxWidth: 390,
  },
  fields: { marginTop: 26, gap: 20 },
  fieldLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginBottom: 9 },
  fieldLabel: {
    ...premium.type.label,
    fontSize: 15,
    lineHeight: 22,
    color: loginPalette.white,
    flexShrink: 1,
  },
  inputSurface: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 15,
    borderWidth: 1.5,
    borderColor: loginPalette.inputBorder,
    paddingLeft: 16,
    paddingRight: 6,
    backgroundColor: loginPalette.inputFill,
    overflow: 'hidden',
  },
  inputFocused: { borderColor: loginPalette.amber, backgroundColor: loginPalette.inputFillFocused },
  inputInvalid: { borderColor: loginPalette.error },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    color: loginPalette.white,
    paddingVertical: 14,
    paddingRight: 8,
    zIndex: 1,
  },
  eye: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  fieldError: { ...premium.type.caption, color: loginPalette.error, marginTop: 6 },
  banner: { marginTop: 18 },
  forgotLink: { alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center', marginTop: 6 },
  linkText: { ...premium.type.label, color: loginPalette.amberText, textAlign: 'center' },
  loginButtonWrap: {
    marginTop: 20,
    borderRadius: premium.radius.pill,
    backgroundColor: loginPalette.orange,
    boxShadow: '0 5px 28px rgba(30, 123, 240, 0.2)',
  },
  buttonFill: { ...StyleSheet.absoluteFill, borderRadius: premium.radius.pill, overflow: 'hidden' },
  loginButton: { backgroundColor: 'transparent', minHeight: 50, borderRadius: premium.radius.pill },
  loginButtonText: { fontSize: 17, lineHeight: 24, color: loginPalette.onAccent },
  signup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 20,
    marginBottom: 8,
  },
  signupText: { ...premium.type.bodySm, color: loginPalette.muted, textAlign: 'center' },
  signupLink: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 5 },
  underlined: { textDecorationLine: 'underline' },
  // Consent is a light row (small checkbox + small text), not a card; the touch target stays 44 pt tall.
  consent: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginTop: 14,
    minHeight: 44,
    paddingVertical: 4,
  },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: loginPalette.muted,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkboxInvalid: { borderColor: loginPalette.error },
  checkboxOn: { borderColor: loginPalette.amber, backgroundColor: loginPalette.amber },
  consentText: { flex: 1, fontSize: 12, lineHeight: 17, color: loginPalette.muted },
  sweep: { position: 'absolute', left: 0, right: 0, bottom: 0, opacity: 0.7 },
});
}

const loginThemes = {
  dark: { palette: darkLogin, styles: createLoginStyles(darkLogin) },
  light: { palette: lightLogin, styles: createLoginStyles(lightLogin) },
};

/** The Login palette and styles for the user's Appearance setting. */
export function useLoginTheme() {
  const { isDark } = useTheme();
  return isDark ? loginThemes.dark : loginThemes.light;
}
