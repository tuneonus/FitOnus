import { useEffect, useRef } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/features/auth/stores/auth-store';
import { subscriptionApi } from '../api/subscription-api';
import { APPROVED_PLAN_CATALOGUE } from '../constants';
import { approvedSince, newIdempotencyKey } from '../utils/access-requests';
import { refreshEntitlement } from './entitlement-refresh';

export const SUBSCRIPTION_QUERY_KEYS = {
  me: ['subscription', 'me'] as const,
  plans: ['subscription', 'plans'] as const,
  aiUsage: ['subscription', 'ai-usage'] as const,
  billingHistory: ['subscription', 'billing-history'] as const,
  accessRequests: ['subscription', 'access-requests'] as const,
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
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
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
    refetchOnMount: 'always',
    refetchInterval: 60_000,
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

/**
 * The member's access requests (latest 50). An approval decided after the entitlement was last read refreshes the
 * plan and allowance, so the app picks up the new plan even when the push was missed.
 */
export function useAccessRequests() {
  const userId = useAuthStore((st) => st.user?.id);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_KEYS.accessRequests, userId],
    queryFn: subscriptionApi.getAccessRequests,
    enabled: !!userId,
    staleTime: 60_000,
    retry,
  });
  const items = query.data?.available ? query.data.data.items : null;
  // Each approval triggers at most one refresh per mount, so a failing entitlement read cannot loop.
  const handled = useRef(new Set<string>());
  useEffect(() => {
    const since = client.getQueryState([...SUBSCRIPTION_QUERY_KEYS.me, userId])?.dataUpdatedAt;
    const fresh = (items ?? []).filter((r) => !handled.current.has(r.id) && approvedSince([r], since));
    if (!fresh.length) return;
    for (const r of fresh) handled.current.add(r.id);
    void refreshEntitlement();
  }, [client, items, userId]);
  return { ...query, items, available: query.data?.available ?? null };
}

/**
 * Submits an access request. The idempotency key is kept until the submission settles, so a retry after a lost
 * response replays the first answer instead of creating a duplicate.
 */
export function useCreateAccessRequest() {
  const keyRef = useRef<string | null>(null);
  return useMutation({
    mutationFn: (input: { planCode: string; message?: string }) => {
      keyRef.current ??= newIdempotencyKey();
      return subscriptionApi.createAccessRequest(input, keyRef.current);
    },
    onSuccess: () => {
      keyRef.current = null;
    },
    onError: (error) => {
      // A definite answer from the server ends this submission; only a lost response keeps the key for a retry.
      if ((error as { response?: unknown }).response) keyRef.current = null;
    },
    onSettled: () => refreshEntitlement(),
  });
}

export function useCancelAccessRequest() {
  return useMutation({
    mutationFn: (requestId: string) => subscriptionApi.cancelAccessRequest(requestId),
    onSettled: () => refreshEntitlement(),
  });
}
