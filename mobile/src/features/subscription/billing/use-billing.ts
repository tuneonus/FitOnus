import { useMutation, useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { subscriptionApi } from '../api/subscription-api';
import { refreshEntitlement } from '../hooks/entitlement-refresh';
import type { BillingPeriod } from '../types/subscription';
import {
  activeStorePlan,
  findPackage,
  isPaidPlan,
  missingPackages,
  pickOffering,
  waitForBackendEntitlement,
  type ConfirmationOutcome,
  type PaidPlanCode,
} from './billing-logic';
import { isBillingEnabled, revenueCatClient } from './revenuecat-client';

/**
 * After any store action the plan is re-read from the backend; the store's own answer never changes access. Until the
 * RevenueCat webhook (M08-B) is live, purchases resolve as `awaiting_backend`.
 */
async function confirmWithBackend(plan: PaidPlanCode): Promise<ConfirmationOutcome> {
  const outcome = await waitForBackendEntitlement({
    plan,
    read: subscriptionApi.getMySubscription,
  });
  await refreshEntitlement();
  return outcome;
}

/** The FitOnus RevenueCat offering, or null when billing is off in this build. */
export function useBillingOffering() {
  const userId = useAuthStore((st) => st.user?.id);
  const enabled = isBillingEnabled() && !!userId;
  const query = useQuery({
    queryKey: ['billing', 'offerings', userId],
    queryFn: async () => {
      const offerings = await revenueCatClient.getOfferings(userId as string);
      const missing = missingPackages(offerings);
      if (__DEV__ && missing.length)
        console.warn(`[billing] RevenueCat offering is missing packages: ${missing.join(', ')}`);
      return pickOffering(offerings);
    },
    enabled,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  return { ...query, enabled, offering: query.data ?? null };
}

export function usePlanPackage(plan: string | null | undefined, period: BillingPeriod) {
  const billing = useBillingOffering();
  return { ...billing, pkg: findPackage(billing.offering, plan, period) };
}

export function usePurchasePlan() {
  const userId = useAuthStore((st) => st.user?.id);
  const billing = useBillingOffering();
  return useMutation({
    mutationKey: ['billing', 'purchase'],
    mutationFn: async ({ plan, period }: { plan: PaidPlanCode; period: BillingPeriod }) => {
      const pkg = findPackage(billing.offering, plan, period);
      if (!userId || !pkg) throw Object.assign(new Error('Package not available'), { code: '5' });
      await revenueCatClient.purchase(userId, pkg, { plan, period });
      return confirmWithBackend(plan);
    },
  });
}

export type RestoreOutcome = ConfirmationOutcome | 'nothing_to_restore';

export function useRestorePurchases() {
  const userId = useAuthStore((st) => st.user?.id);
  return useMutation({
    mutationKey: ['billing', 'restore'],
    mutationFn: async (): Promise<RestoreOutcome> => {
      if (!userId) throw new Error('Not signed in');
      const info = await revenueCatClient.restore(userId);
      const plan = activeStorePlan(info);
      if (!isPaidPlan(plan)) {
        await refreshEntitlement();
        return 'nothing_to_restore';
      }
      return confirmWithBackend(plan);
    },
  });
}

export function useManageSubscription() {
  const userId = useAuthStore((st) => st.user?.id);
  return useMutation({
    mutationKey: ['billing', 'manage'],
    mutationFn: () => {
      if (!userId) throw new Error('Not signed in');
      return revenueCatClient.manage(userId);
    },
    onSettled: () => refreshEntitlement(),
  });
}
