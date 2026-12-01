import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeNavigation,
  pageParams,
  rootResetState,
  rootStackState,
  stackForRouteKey,
  toRoute,
  PUSH_KEY_PARAM,
  ROOT_SLOT_ROUTE,
  SCREEN_ROUTE,
  SPLASH_ROUTE,
  TABS_ROUTE,
  type NavState,
} from '../src/app/navigation/nativeNavigation';
import { shouldDismissScreen, screenDismissDuration } from '../src/app/navigation/screenMotion';

/** Root stack showing the tabs: Home has pushed Weight; Activity is at its root; Train never opened. */
const tabsState: NavState = {
  key: 'root',
  index: 0,
  routes: [
    {
      key: 'app-1',
      name: TABS_ROUTE,
      state: {
        key: 'tabs',
        index: 0,
        routes: [
          {
            key: 'home-tab',
            name: '(home)',
            state: {
              key: 'home-stack',
              index: 1,
              routes: [
                { key: 'home-root', name: SCREEN_ROUTE },
                {
                  key: 'weight-page',
                  name: SCREEN_ROUTE,
                  params: { screen: 'weight', tab: 'log', [PUSH_KEY_PARAM]: 'a1' },
                },
              ],
            },
          },
          {
            key: 'activity-tab',
            name: '(activity)',
            state: {
              key: 'activity-stack',
              index: 0,
              routes: [{ key: 'activity-root', name: SCREEN_ROUTE }],
            },
          },
          { key: 'train-tab', name: '(train)' },
        ],
      },
    },
  ],
};

describe('Native navigation (Expo Router stack + tabs) mapped to FitOnus routes', () => {
  it('starts on the splash before the navigator has state', () => {
    const snapshot = describeNavigation(undefined);
    assert.equal(snapshot.focused.routes[0]?.name, 'splash');
    assert.equal(snapshot.activeTab, null);
  });

  it('reads the focused tab stack: tab root first, pushed pages by their screen param', () => {
    const snapshot = describeNavigation(tabsState);
    assert.equal(snapshot.activeTab, 'home');
    assert.equal(snapshot.tabsKey, 'tabs');
    assert.equal(snapshot.focused.key, 'home-stack');
    assert.deepEqual(
      snapshot.focused.routes.map((route) => route.name),
      ['home', 'weight'],
    );
    // The internal screen and push-key params are not exposed to screens.
    assert.deepEqual(snapshot.focused.routes[1]?.params, { tab: 'log' });
  });

  it('gives a mounted, unfocused page its own stack', () => {
    const snapshot = describeNavigation(tabsState);
    const home = stackForRouteKey(snapshot, 'home-root');
    assert.deepEqual(
      home?.routes.map((route) => route.name),
      ['home'],
    );
    const activity = stackForRouteKey(snapshot, 'activity-root');
    assert.equal(activity?.tab, 'activity');
    assert.equal(activity?.routes.length, 1);
    // A tab that never opened starts on its root page.
    assert.ok(
      snapshot.stacks.some(
        (stack) => stack.tab === 'train' && stack.routes[0]?.name === 'workouts',
      ),
    );
  });

  it('reads pages outside the tabs on the root stack', () => {
    const snapshot = describeNavigation({
      key: 'root',
      index: 1,
      routes: [
        { key: 's', name: SPLASH_ROUTE },
        { key: 'w', name: SCREEN_ROUTE, params: { screen: 'welcome' } },
      ],
    });
    assert.equal(snapshot.activeTab, null);
    assert.deepEqual(
      snapshot.focused.routes.map((route) => route.name),
      ['splash', 'welcome'],
    );
    assert.equal(
      toRoute({ key: 'x', name: SCREEN_ROUTE, params: { screen: 'login' } }, null).name,
      'login',
    );
  });

  it("looks through Expo Router's hidden __root route to the root layout's stack", () => {
    // The container's root state, as Expo Router 58 builds it: our stack is the state of `__root`.
    const stack = {
      key: 'stack-k',
      index: 0,
      routeNames: [SPLASH_ROUTE, SCREEN_ROUTE, TABS_ROUTE],
      stale: false as const,
      routes: [{ key: 'index-1', name: SPLASH_ROUTE }],
    };
    const container = {
      key: 'navigator:root',
      index: 0,
      routeNames: [ROOT_SLOT_ROUTE, '+not-found', '_sitemap'],
      stale: false as const,
      routes: [{ key: '__root-1', name: ROOT_SLOT_ROUTE, state: stack }],
    };
    assert.equal(rootStackState(container), stack);
    // Not rendered yet: no stack to reset.
    assert.equal(
      rootStackState({ ...container, routes: [{ key: '__root-1', name: ROOT_SLOT_ROUTE }] }),
      undefined,
    );
    // Already the stack: unchanged.
    assert.equal(rootStackState(stack), stack);

    // The reset is built from the stack (so its route names include `[screen]`), not the container.
    const reset = rootResetState(rootStackState(container)!, 'welcome', undefined);
    assert.equal(reset.key, 'stack-k');
    assert.ok(reset.routeNames.includes(SCREEN_ROUTE));

    // Screens read the stack, not the wrapper.
    const snapshot = describeNavigation({
      ...container,
      routes: [
        {
          key: '__root-1',
          name: ROOT_SLOT_ROUTE,
          state: {
            key: 'stack-k',
            index: 1,
            routes: [
              { key: 's', name: SPLASH_ROUTE },
              { key: 'w', name: SCREEN_ROUTE, params: { screen: 'welcome' } },
            ],
          },
        },
      ],
    });
    assert.equal(snapshot.focused.key, 'stack-k');
    assert.deepEqual(
      snapshot.focused.routes.map((route) => route.name),
      ['splash', 'welcome'],
    );
  });

  it('pushes a new entry every time', () => {
    const first = pageParams('exerciseDetail', { id: '7' }, 'k1');
    const second = pageParams('exerciseDetail', { id: '7' }, 'k2');
    assert.equal(first.screen, 'exerciseDetail');
    assert.equal(first.id, '7');
    assert.notEqual(first[PUSH_KEY_PARAM], second[PUSH_KEY_PARAM]);
  });

  it('resets with a complete root state: a tab root opens the tabs, other pages open alone', () => {
    // Expo Router 58 ignores partial RESET payloads, so the live root state is the template.
    const root = {
      key: 'root-k',
      index: 1,
      routeNames: [SPLASH_ROUTE, SCREEN_ROUTE, TABS_ROUTE],
      routeKeySeq: 4,
      stale: false as const,
      routes: [
        { key: 'index-1', name: SPLASH_ROUTE },
        { key: '[screen]-2', name: SCREEN_ROUTE, params: { screen: 'login' } },
      ],
    };
    const toHome = rootResetState(root, 'home', undefined);
    assert.equal(toHome.stale, false);
    assert.equal(toHome.key, 'root-k');
    assert.deepEqual(toHome.routeNames, root.routeNames);
    assert.equal(toHome.index, 0);
    assert.deepEqual(toHome.routes, [{ name: TABS_ROUTE }]);
    // No key: the router mints a fresh one.
    assert.equal('key' in toHome.routes[0]!, false);

    assert.deepEqual(rootResetState(root, 'welcome', { from: 'x' }).routes, [
      { name: SCREEN_ROUTE, params: { from: 'x', screen: 'welcome' } },
    ]);
    assert.deepEqual(rootResetState(root, 'splash', undefined).routes, [{ name: SPLASH_ROUTE }]);
  });

  it('closes a pulled-down page past a quarter of the screen or on a flick', () => {
    assert.equal(shouldDismissScreen(250, 0, 800), true);
    assert.equal(shouldDismissScreen(150, 200, 800), false);
    assert.equal(shouldDismissScreen(60, 1500, 800), true);
    assert.ok(screenDismissDuration(600, 500) <= 250);
  });
});
