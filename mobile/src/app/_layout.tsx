import React, { useMemo } from 'react';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as NativeSplash from 'expo-splash-screen';
import { AppProviders } from '../providers/app-providers';
import { registerPrivateImageCacheReset } from '../shared/media/private-image-cache';
import { useTheme } from '@/hooks/use-theme';
import { AppShell } from './AppShell';
import { NavigationProvider } from './navigation/NavigationContext';
import { useScreenTransitions } from './navigation/screenTransitions';

// App-wide render-error recovery: Expo Router wraps this layout (providers and every screen) in it.
export { AppErrorFallback as ErrorBoundary } from '../shared/components/common/AppErrorFallback';

// Keep the native splash visible until ThemeProvider has hydrated the saved
// theme (it calls hideAsync), so the first visible frame is already themed.
NativeSplash.preventAutoHideAsync().catch(() => {});

// Member photos are private: empty the on-device image cache on sign-out, on a different account, and at app start when
// nobody is signed in. Registered here, at app start, so it is listening before any sign-out can happen.
registerPrivateImageCacheReset();

export default function RootLayout() {
  return (
    <AppProviders>
      <NavigationTheme>
        <NavigationProvider>
          <AppShell>
            <RootStack />
          </AppShell>
        </NavigationProvider>
      </NavigationTheme>
    </AppProviders>
  );
}

/** The native root stack (TuneStack's): splash, pages outside the tabs, and the tabs. */
function RootStack() {
  const screenOptions = useScreenTransitions();
  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="index" />
      <Stack.Screen name="[screen]" />
      <Stack.Screen name="(app)" />
    </Stack>
  );
}

/** Without this the navigators paint their default white behind pages during transitions in dark mode. */
function NavigationTheme({ children }: { children: React.ReactNode }) {
  const { colors, isDark } = useTheme();
  const theme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.bg,
        card: colors.surface,
        border: colors.line,
        text: colors.ink,
      },
    };
  }, [isDark, colors]);
  return <ThemeProvider value={theme}>{children}</ThemeProvider>;
}
