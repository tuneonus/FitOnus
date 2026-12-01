import React from 'react';
import { Tabs } from 'expo-router';
import { TAB_GROUPS, TAB_ORDER } from '../navigation/nativeNavigation';

/**
 * The tabs, each with its own native stack. The bar itself is FitOnus's BottomNav, drawn by AppShell over the
 * tabs (scroll hide/show, sliding highlight), so the navigator's own bar is off.
 */
export default function AppTabsLayout() {
  return (
    // Android back: a tab's pushed pages first, then from another tab's root to Home, then out of the app.
    <Tabs tabBar={() => null} backBehavior="firstRoute" screenOptions={{ headerShown: false }}>
      {TAB_ORDER.map((tab) => (
        <Tabs.Screen key={tab} name={TAB_GROUPS[tab]} />
      ))}
    </Tabs>
  );
}
