import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import {
  useIsFocused,
  useNavigation as useNativeNavigation,
  useRoute,
} from 'expo-router/react-navigation';
import { ScreenRouteProvider } from './NavigationContext';
import { PUSH_KEY_PARAM } from './nativeNavigation';
import { tabRoots, type RouteName, type TabKey } from './routes';
import { useScreenTransitions } from './screenTransitions';
import { registry, RouteScreen } from '../routes/screenRegistry';

const TabGroupContext = createContext<TabKey | null>(null);

/** Lets a pushed page close itself with the pull-down gesture (Screen's `usePullToDismiss`). */
export interface ScreenDismiss {
  /** False while the keyboard is open. */
  enabled: boolean;
  /** Goes back without the slide: the page has already left the screen. */
  dismiss: () => void;
}

const ScreenDismissContext = createContext<ScreenDismiss | null>(null);

/** Only pushed pages (not tab roots or the first page of a flow) get a value. */
export function useScreenDismiss(): ScreenDismiss | null {
  return useContext(ScreenDismissContext);
}

/** True while this page is the one in front. */
export function useIsScreenFocused(): boolean {
  return useIsFocused();
}

function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const show = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hide = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(show, () => setVisible(true));
    const hideSub = Keyboard.addListener(hide, () => setVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);
  return visible;
}

/** One native stack per tab; its first page is the tab root. */
export function TabStack({ tab }: { tab: TabKey }) {
  const screenOptions = useScreenTransitions();
  return (
    <TabGroupContext.Provider value={tab}>
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="[screen]" />
      </Stack>
    </TabGroupContext.Provider>
  );
}

/**
 * A native page that draws one FitOnus screen from the registry: `name` when fixed (splash), otherwise the
 * `screen` param, or the tab root for the first page of a tab stack.
 */
export function StackPage({ name: fixedName }: { name?: RouteName }) {
  const params = useLocalSearchParams<{ screen?: string; [PUSH_KEY_PARAM]?: string }>();
  const tab = useContext(TabGroupContext);
  const route = useRoute();
  const navigation = useNativeNavigation();
  const keyboardVisible = useKeyboardVisible();
  const requested = fixedName ?? params.screen ?? (tab ? tabRoots[tab] : 'splash');
  // An unknown path (an old deep link, a dev-client URL) opens the splash, which routes to sign-in or the tabs.
  const name = (requested in registry ? requested : 'splash') as RouteName;
  const pushed = Boolean(params[PUSH_KEY_PARAM]);

  const dismiss = useMemo<ScreenDismiss | null>(
    () =>
      pushed
        ? {
            enabled: !keyboardVisible,
            dismiss: () => {
              // The page has already left; skip the second slide, as TuneStack does.
              navigation.setOptions({ animation: 'none' });
              navigation.goBack();
            },
          }
        : null,
    [pushed, keyboardVisible, navigation],
  );

  return (
    <ScreenRouteProvider routeKey={route.key}>
      <ScreenDismissContext.Provider value={dismiss}>
        <RouteScreen name={name} />
      </ScreenDismissContext.Provider>
    </ScreenRouteProvider>
  );
}
