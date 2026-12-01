import React, { createContext, useCallback, useContext, useMemo } from 'react';
import { useNavigationContainerRef, useRootNavigationState } from 'expo-router';
import { StackActions, TabActions } from 'expo-router/react-navigation';
import { Route, RouteName, RouteParams, TabKey, tabForRoute, tabRoots } from './routes';
import {
  describeNavigation,
  pageParams,
  rootResetState,
  rootStackState,
  SCREEN_ROUTE,
  stackForRouteKey,
  TAB_GROUPS,
  type RootNavState,
  type NavigationSnapshot,
  type NavState,
  type StackInfo,
} from './nativeNavigation';
import { isRouteFeatureEnabled } from '@/shared/constants/featureFlags';

/**
 * FitOnus's navigation API (`navigate`, `goBack`, `switchTab`, …) on top of Expo Router's native stack and tabs,
 * the same navigators TuneStack uses. Screens keep calling these functions; the native navigators do the
 * transitions, gestures and back handling.
 */
export type NavigationValue = {
  route: Route;
  stack: Route[];
  /** Kept for compatibility; native transitions do not need it. */
  direction: number;
  canGoBack: boolean;
  isTabRoot: boolean;
  activeTab: TabKey | null;
  navigate: (name: RouteName, params?: RouteParams) => void;
  replace: (name: RouteName, params?: RouteParams) => void;
  goBack: () => void;
  popTo: (name: RouteName) => void;
  reset: (name: RouteName, params?: RouteParams) => void;
  switchTab: (tab: TabKey) => void;
};

type NavigationActions = Pick<
  NavigationValue,
  'navigate' | 'replace' | 'goBack' | 'popTo' | 'reset' | 'switchTab'
>;

type NavigationInternal = { snapshot: NavigationSnapshot; actions: NavigationActions };

const NavigationContext = createContext<NavigationInternal | null>(null);
/** The native route key of the page a component belongs to; null outside pages (app chrome). */
const ScreenRouteContext = createContext<string | null>(null);

export function ScreenRouteProvider({
  routeKey,
  children,
}: {
  routeKey: string;
  children: React.ReactNode;
}) {
  return <ScreenRouteContext.Provider value={routeKey}>{children}</ScreenRouteContext.Provider>;
}

let pushCounter = 0;
const nextPushKey = () => `${Date.now().toString(36)}${(++pushCounter).toString(36)}`;

type Action = { type: string; payload?: object; source?: string; target?: string };
function targeted<T extends Action>(action: T, key: string | undefined): T {
  return key ? { ...action, target: key } : action;
}

export function NavigationProvider({ children }: { children: React.ReactNode }) {
  const rootState = useRootNavigationState();
  const navRef = useNavigationContainerRef();
  const snapshot = useMemo(
    () => describeNavigation(rootState as NavState | undefined),
    [rootState],
  );

  // Actions read the latest state, not the last render's.
  const current = useCallback(
    () =>
      describeNavigation(
        (navRef.isReady() ? navRef.getRootState() : undefined) as NavState | undefined,
      ),
    [navRef],
  );

  const reset = useCallback(
    (name: RouteName, params?: RouteParams) => {
      if (!navRef.isReady()) return;
      const tab = tabForRoute(name);
      const state = current();
      if (tab && state.tabsKey && state.activeTab) {
        // The tabs are on screen: empty the current and target tab stacks and show that tab's root.
        for (const stack of state.stacks) {
          if (stack.key && stack.routes.length > 1 && (stack.tab === state.activeTab || stack.tab === tab)) {
            navRef.dispatch(targeted(StackActions.popToTop(), stack.key));
          }
        }
        if (state.activeTab !== tab) {
          navRef.dispatch(targeted(TabActions.jumpTo(TAB_GROUPS[tab]), state.tabsKey));
        }
        return;
      }
      // Reset the root layout's stack itself, not the container (whose only route is Expo Router's `__root`).
      const stack = rootStackState(navRef.getRootState() as unknown as RootNavState);
      if (!stack?.key) return;
      // CommonActions.reset's RESET, written out: its typed payload may be undefined, which dispatch rejects.
      navRef.dispatch(
        targeted({ type: 'RESET', payload: rootResetState(stack, name, params) }, stack.key),
      );
      if (tab && tab !== 'home') {
        // The tabs open on Home; move to the requested tab once they have mounted.
        requestAnimationFrame(() => {
          const { tabsKey } = current();
          if (tabsKey) navRef.dispatch(targeted(TabActions.jumpTo(TAB_GROUPS[tab]), tabsKey));
        });
      }
    },
    [current, navRef],
  );

  const navigate = useCallback(
    (name: RouteName, params?: RouteParams) => {
      if (!isRouteFeatureEnabled(name) || !navRef.isReady()) return;
      const { focused } = current();
      if (!focused.tab && tabForRoute(name)) {
        // From sign-in or onboarding, a tab root opens the tabs.
        reset(name, params);
        return;
      }
      navRef.dispatch(
        targeted(
          StackActions.push(SCREEN_ROUTE, pageParams(name, params, nextPushKey())),
          focused.key,
        ),
      );
    },
    [current, navRef, reset],
  );

  const replace = useCallback(
    (name: RouteName, params?: RouteParams) => {
      if (!isRouteFeatureEnabled(name) || !navRef.isReady()) return;
      const { focused } = current();
      if (!focused.tab && tabForRoute(name)) {
        reset(name, params);
        return;
      }
      navRef.dispatch(
        targeted(
          StackActions.replace(SCREEN_ROUTE, pageParams(name, params, nextPushKey())),
          focused.key,
        ),
      );
    },
    [current, navRef, reset],
  );

  const goBack = useCallback(() => {
    if (!navRef.isReady()) return;
    const { focused } = current();
    if (focused.routes.length <= 1) return;
    navRef.dispatch(targeted(StackActions.pop(1), focused.key));
  }, [current, navRef]);

  const popTo = useCallback(
    (name: RouteName) => {
      if (!navRef.isReady()) return;
      const { focused } = current();
      const index = focused.routes.map((route) => route.name).lastIndexOf(name);
      if (index < 0) {
        replace(name);
        return;
      }
      const count = focused.routes.length - 1 - index;
      if (count > 0) navRef.dispatch(targeted(StackActions.pop(count), focused.key));
    },
    [current, navRef, replace],
  );

  const switchTab = useCallback(
    (tab: TabKey) => {
      if (!navRef.isReady()) return;
      const state = current();
      if (state.activeTab === tab) {
        // Reselecting the active tab returns to its root page.
        if (state.focused.routes.length > 1) {
          navRef.dispatch(targeted(StackActions.popToTop(), state.focused.key));
        }
        return;
      }
      if (state.tabsKey) {
        navRef.dispatch(targeted(TabActions.jumpTo(TAB_GROUPS[tab]), state.tabsKey));
        return;
      }
      reset(tabRoots[tab]);
    },
    [current, navRef, reset],
  );

  const actions = useMemo<NavigationActions>(
    () => ({ navigate, replace, goBack, popTo, reset, switchTab }),
    [navigate, replace, goBack, popTo, reset, switchTab],
  );
  const value = useMemo<NavigationInternal>(() => ({ snapshot, actions }), [snapshot, actions]);

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

function toValue(
  stack: StackInfo,
  actions: NavigationActions,
  activeTab: TabKey | null,
): NavigationValue {
  const route = stack.routes[stack.routes.length - 1] ?? { key: 'home-0', name: 'home' };
  return {
    route,
    stack: stack.routes,
    direction: 0,
    canGoBack: stack.routes.length > 1,
    isTabRoot: stack.routes.length === 1 && stack.tab !== null,
    activeTab,
    ...actions,
  };
}

const noop = () => {};
const FALLBACK: NavigationValue = {
  route: { key: 'home-0', name: 'home' },
  stack: [{ key: 'home-0', name: 'home' }],
  direction: 0,
  canGoBack: false,
  isTabRoot: true,
  activeTab: 'home',
  navigate: noop,
  replace: noop,
  goBack: noop,
  popTo: noop,
  reset: noop,
  switchTab: noop,
};

/**
 * Inside a page: that page's own route, params and back state. Elsewhere (tab bar, app chrome): the page in front.
 */
export function useNavigation(): NavigationValue {
  const internal = useContext(NavigationContext);
  const screenKey = useContext(ScreenRouteContext);
  return useMemo(() => {
    if (!internal) return FALLBACK;
    const { snapshot, actions } = internal;
    const own = screenKey ? stackForRouteKey(snapshot, screenKey) : null;
    return own
      ? toValue(own, actions, own.tab)
      : toValue(snapshot.focused, actions, snapshot.activeTab);
  }, [internal, screenKey]);
}

export function useRouteParams<T extends RouteParams = RouteParams>(): T {
  return (useNavigation().route.params ?? {}) as T;
}
