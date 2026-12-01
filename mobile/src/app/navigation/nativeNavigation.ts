/**
 * Maps Expo Router's native navigation state (the same native stack and tabs TuneStack uses) to FitOnus's
 * navigation model: tab stacks of named routes with string params.
 *
 * Route files (src/app):
 *   index.tsx                      → splash (root stack)
 *   [screen].tsx                   → any page outside the tabs: auth, onboarding (root stack)
 *   (app)/_layout.tsx              → the tabs
 *   (app)/(home)/[screen].tsx …    → one native stack per tab; its first page is the tab root
 */
import { tabRoots, type Route, type RouteName, type RouteParams, type TabKey } from './routes';

export const TABS_ROUTE = '(app)';
export const SCREEN_ROUTE = '[screen]';
export const SPLASH_ROUTE = 'index';
/**
 * Expo Router nests the root layout's navigator under this hidden route of the container's own navigator (whose
 * routes are `__root`, `+not-found` and `_sitemap`). The container's root state is that wrapper, not our stack.
 */
export const ROOT_SLOT_ROUTE = '__root';
/** Param that makes every pushed page a new entry, even with the same name and params. */
export const PUSH_KEY_PARAM = '__k';

export const TAB_ORDER: readonly TabKey[] = [
  'home',
  'activity',
  'train',
  'coach',
  'progress',
  'profile',
];
export const TAB_GROUPS: Record<TabKey, string> = {
  home: '(home)',
  activity: '(activity)',
  train: '(train)',
  coach: '(coach)',
  progress: '(progress)',
  profile: '(profile)',
};

/** The minimal shape of React Navigation state this module reads. */
export type NavRoute = {
  key: string;
  name: string;
  params?: object | undefined;
  state?: NavState | undefined;
};
export type NavState = {
  key?: string | undefined;
  index?: number | undefined;
  routes: NavRoute[];
};

export type StackInfo = {
  /** Navigator state key to target actions at; undefined until the navigator has rendered. */
  key: string | undefined;
  /** null for the root stack (pages outside the tabs). */
  tab: TabKey | null;
  routes: Route[];
};

export type NavigationSnapshot = {
  /** The stack the user is looking at. */
  focused: StackInfo;
  /** Key of the tab navigator, when the tabs are on screen. */
  tabsKey: string | undefined;
  activeTab: TabKey | null;
  /** Every stack in the state, for pages that are mounted but not focused. */
  stacks: StackInfo[];
};

export function tabForGroup(name: string): TabKey | null {
  return TAB_ORDER.find((tab) => TAB_GROUPS[tab] === name) ?? null;
}

function stringParams(params: object | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!params) return out;
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value);
  }
  return out;
}

/** A native route as a FitOnus route. A tab stack's first page carries no params: it is the tab root. */
export function toRoute(route: NavRoute, tab: TabKey | null): Route {
  const raw = stringParams(route.params);
  const { screen, [PUSH_KEY_PARAM]: _pushKey, ...rest } = raw;
  const name = (
    route.name === SPLASH_ROUTE ? 'splash' : (screen ?? (tab ? tabRoots[tab] : 'splash'))
  ) as RouteName;
  const params: RouteParams = rest;
  return Object.keys(params).length > 0
    ? { key: route.key, name, params }
    : { key: route.key, name };
}

function focusedIndex(state: NavState): number {
  return Math.min(Math.max(state.index ?? state.routes.length - 1, 0), state.routes.length - 1);
}

function tabStack(tabRoute: NavRoute, tab: TabKey): StackInfo {
  const state = tabRoute.state;
  if (!state || state.routes.length === 0) {
    // The tab has not rendered yet; it will open on its root page.
    return { key: undefined, tab, routes: [{ key: `${tabRoute.key}-root`, name: tabRoots[tab] }] };
  }
  const routes = state.routes.slice(0, focusedIndex(state) + 1).map((route) => toRoute(route, tab));
  return { key: state.key, tab, routes };
}

const BOOT_ROUTE: Route = { key: 'splash-boot', name: 'splash' };

/**
 * The root layout's stack (splash, `[screen]`, `(app)`) inside the container state: the state of the hidden
 * `__root` route, undefined until it has rendered. A state that is already that stack is returned as is.
 */
export function rootStackState<T extends NavState>(containerState: T | undefined): T | undefined {
  const slot = containerState?.routes.find((route) => route.name === ROOT_SLOT_ROUTE);
  if (!slot) return containerState;
  return slot.state as T | undefined;
}

/** Accepts the container's root state (with the `__root` wrapper) or the root stack's own state. */
export function describeNavigation(containerState: NavState | undefined): NavigationSnapshot {
  const rootState = rootStackState(containerState);
  if (!rootState || rootState.routes.length === 0) {
    const focused: StackInfo = { key: undefined, tab: null, routes: [BOOT_ROUTE] };
    return { focused, tabsKey: undefined, activeTab: null, stacks: [focused] };
  }
  const rootIndex = focusedIndex(rootState);
  const rootRoutes = rootState.routes.slice(0, rootIndex + 1);
  const pages = rootRoutes.filter(
    (route) => route.name === SPLASH_ROUTE || route.name === SCREEN_ROUTE,
  );
  const rootStack: StackInfo = {
    key: rootState.key,
    tab: null,
    routes: pages.map((route) => toRoute(route, null)),
  };
  const stacks: StackInfo[] = [rootStack];

  const tabsRoute = rootState.routes.find((route) => route.name === TABS_ROUTE);
  let tabsKey: string | undefined;
  let activeTab: TabKey | null = null;
  let focusedTabStack: StackInfo | null = null;
  if (tabsRoute) {
    const tabsState = tabsRoute.state;
    tabsKey = tabsState?.key;
    const tabRoutes = tabsState?.routes ?? [];
    const activeTabRoute = tabsState ? tabRoutes[focusedIndex(tabsState)] : undefined;
    for (const tabRoute of tabRoutes) {
      const tab = tabForGroup(tabRoute.name);
      if (!tab) continue;
      const info = tabStack(tabRoute, tab);
      stacks.push(info);
      if (tabRoute === activeTabRoute) focusedTabStack = info;
    }
    if (!tabsState) {
      // Tabs requested but not rendered yet: they open on Home.
      focusedTabStack = {
        key: undefined,
        tab: 'home',
        routes: [{ key: `${tabsRoute.key}-home`, name: 'home' }],
      };
      stacks.push(focusedTabStack);
    }
  }

  const rootFocused = rootState.routes[rootIndex];
  if (rootFocused?.name === TABS_ROUTE && focusedTabStack) {
    activeTab = focusedTabStack.tab;
    return { focused: focusedTabStack, tabsKey, activeTab, stacks };
  }
  const focused = rootStack.routes.length > 0 ? rootStack : { ...rootStack, routes: [BOOT_ROUTE] };
  return { focused, tabsKey, activeTab, stacks };
}

/** The stack holding `routeKey`, cut at that page (what the page saw while it was on top). */
export function stackForRouteKey(snapshot: NavigationSnapshot, routeKey: string): StackInfo | null {
  for (const stack of snapshot.stacks) {
    const index = stack.routes.findIndex((route) => route.key === routeKey);
    if (index >= 0) return { ...stack, routes: stack.routes.slice(0, index + 1) };
  }
  return null;
}

/** Params for pushing `name` as a new native page. */
export function pageParams(
  name: RouteName,
  params: RouteParams | undefined,
  pushKey: string,
): Record<string, string> {
  return { ...params, screen: name, [PUSH_KEY_PARAM]: pushKey };
}

/** The root stack's live state (inside `__root`): complete, so it can be the template for a reset. */
export type RootNavState = NavState & {
  key: string;
  routeNames: string[];
  stale?: boolean;
};

/**
 * Root state that starts over on `name`: a tab root opens the tabs (on Home; the caller switches to another tab
 * once they mount), anything else opens alone.
 *
 * Expo Router 58 ignores a RESET whose payload is a partial state, so the payload is the live root stack state with
 * its routes swapped, dispatched at that stack's key (see `rootStackState`): sent to the container instead, it
 * reaches the `__root` wrapper navigator, which has no `[screen]` route. Routes without a key get fresh ones from
 * the router; the tabs and their stacks build their own initial state when they mount.
 */
export function rootResetState<T extends RootNavState>(
  root: T,
  name: RouteName,
  params: RouteParams | undefined,
): T & { stale: false } {
  const route: Omit<NavRoute, 'key'> = TAB_ORDER.some((tab) => tabRoots[tab] === name)
    ? { name: TABS_ROUTE }
    : name === 'splash'
      ? { name: SPLASH_ROUTE }
      : { name: SCREEN_ROUTE, params: { ...params, screen: name } };
  return { ...root, stale: false, index: 0, routes: [route as NavRoute] };
}
