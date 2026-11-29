/**
 * Thin wrapper around `react-native-purchases` for the RevenueCat Test Store (M08-A, development builds only).
 *
 * Identity: RevenueCat's app user ID is always the FitOnus `users.id`. The SDK is configured only after sign-in and
 * never with an anonymous ID, so every purchase is attributed to the signed-in member and the backend webhook (M08-B)
 * can map it without guessing. Results here never change the member's plan: the screens re-read the backend.
 */
import { Linking, Platform } from 'react-native';
import Purchases, {
  LOG_LEVEL,
  type CustomerInfo,
  type PurchasesOfferings,
  type PurchasesPackage,
} from 'react-native-purchases';
import { revenueCatTestStoreKey } from './billing-logic';

const apiKey = revenueCatTestStoreKey(
  process.env.EXPO_PUBLIC_REVENUECAT_TEST_STORE_API_KEY,
  typeof __DEV__ !== 'undefined' && __DEV__,
);

/** False in release builds, without a `test_` key, or on web: the app then keeps the access-request flow. */
export const isBillingEnabled = (): boolean => apiKey != null && Platform.OS !== 'web';

let configured = false;
let identity: { userId: string; ready: Promise<void> } | null = null;

/** Configures the SDK for this member, or switches to them; concurrent callers share one promise. */
export function identifyBillingUser(userId: string): Promise<void> {
  if (!isBillingEnabled())
    return Promise.reject(new Error('Billing is not enabled in this build.'));
  if (identity?.userId === userId) return identity.ready;
  const ready = (async () => {
    if (!configured) {
      if (__DEV__) void Purchases.setLogLevel(LOG_LEVEL.DEBUG);
      Purchases.configure({ apiKey: apiKey as string, appUserID: userId });
      configured = true;
    } else {
      await Purchases.logIn(userId);
    }
  })();
  identity = { userId, ready };
  // A failed identification is retried on the next call instead of being cached.
  ready.catch(() => {
    if (identity?.ready === ready) identity = null;
  });
  return ready;
}

/** On sign-out: drop the member's RevenueCat identity so the next account starts clean. */
export async function resetBillingUser(): Promise<void> {
  if (!configured || !identity) return;
  identity = null;
  try {
    await Purchases.logOut();
  } catch {
    // Logging out an already-anonymous user throws; the next identifyBillingUser call logs in regardless.
  }
}

async function withUser<T>(userId: string, run: () => Promise<T>): Promise<T> {
  await identifyBillingUser(userId);
  return run();
}

export const revenueCatClient = {
  getOfferings: (userId: string): Promise<PurchasesOfferings> =>
    withUser(userId, () => Purchases.getOfferings()),
  purchase: (userId: string, pkg: PurchasesPackage): Promise<CustomerInfo> =>
    withUser(userId, async () => (await Purchases.purchasePackage(pkg)).customerInfo),
  restore: (userId: string): Promise<CustomerInfo> =>
    withUser(userId, () => Purchases.restorePurchases()),
  /**
   * Cancellation happens in the store, not in the app: opens the store's management page. Returns false when the
   * store has none (Test Store purchases are managed from the RevenueCat dashboard).
   */
  manage: (userId: string): Promise<boolean> =>
    withUser(userId, async () => {
      const info = await Purchases.getCustomerInfo();
      if (info.managementURL) {
        await Linking.openURL(info.managementURL);
        return true;
      }
      if (Platform.OS === 'ios') {
        await Purchases.showManageSubscriptions();
        return true;
      }
      return false;
    }),
};
