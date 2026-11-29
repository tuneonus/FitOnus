import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { subscriptionApi } from '../api/subscription-api';
import { APPROVED_PLAN_CATALOGUE } from '../constants';

export const SUBSCRIPTION_QUERY_KEYS = {
  me: ['subscription', 'me'] as const,
  plans: ['subscription', 'plans'] as const,
  aiUsage: ['subscription', 'ai-usage'] as const,
  billingHistory: ['subscription', 'billing-history'] as const,
};

/** Endpoints that are not deployed are not retried; real failures retry once. */
const retry = (count: number) => count < 1;

export function useMySubscription() {
  const userId = useAuthStore((st) => st.user?.id);
  return useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_KEYS.me, userId],
    queryFn: subscriptionApi.getMySubscription,
    enabled: !!userId,
    staleTime: 5 * 60_000,
    retry,
  });
}

/** Plans from the API, or the approved price catalogue while the plans endpoint is not deployed. */
export function usePlans() {
  const userId = useAuthStore((st) => st.user?.id);
  const query = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_KEYS.plans, userId],
    queryFn: subscriptionApi.getPlans,
    enabled: !!userId,
    staleTime: 60 * 60_000,
    retry,
  });
  const fromApi = query.data?.available ? query.data.data.plans : null;
  const currentPlanCode = query.data?.available ? (query.data.data.currentPlanCode ?? null) : null;
  return { ...query, plans: fromApi ?? APPROVED_PLAN_CATALOGUE, fromApi: fromApi != null, currentPlanCode };
}

export function useAiUsage() {
  const userId = useAuthStore((st) => st.user?.id);
  return useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_KEYS.aiUsage, userId],
    queryFn: subscriptionApi.getAiUsage,
    enabled: !!userId,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry,
  });
}

/** Billing records, paged by cursor. The first page tells whether the endpoint exists. */
export function useBillingHistory() {
  const userId = useAuthStore((st) => st.user?.id);
  return useInfiniteQuery({
    queryKey: [...SUBSCRIPTION_QUERY_KEYS.billingHistory, userId],
    queryFn: ({ pageParam }) => subscriptionApi.getBillingHistory(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.available ? last.data.nextCursor : null),
    enabled: !!userId,
    staleTime: 5 * 60_000,
    retry,
  });
}
