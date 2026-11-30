import { useEffect } from 'react';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { identifyBillingUser, isBillingEnabled, resetBillingUser } from './revenuecat-client';

/**
 * Keeps RevenueCat's app user ID equal to the signed-in member's FitOnus user ID, and clears it on sign-out.
 * Renders nothing; a no-op in builds without billing.
 */
export function BillingIdentityHost() {
  const userId = useAuthStore((st) => (st.isAuthenticated ? (st.user?.id ?? null) : null));
  useEffect(() => {
    if (!isBillingEnabled()) return;
    if (userId) {
      identifyBillingUser(userId).catch((error) => {
        if (__DEV__) console.warn('[billing] RevenueCat identification failed', error);
      });
    } else {
      void resetBillingUser();
    }
  }, [userId]);
  return null;
}
