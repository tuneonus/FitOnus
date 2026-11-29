import { apiClient } from '@/services/api-client';
import { SUBSCRIPTION_ENDPOINTS } from '../constants';
import type {
  AiUsage,
  Availability,
  BillingHistoryPage,
  MemberSubscription,
  SubscriptionPlan,
} from '../types/subscription';

import { isNotDeployed } from '../utils/api-availability';

type Envelope<T> = { success: boolean; data: T };

async function read<T>(path: string): Promise<Availability<T>> {
  try {
    const res = await apiClient.get<Envelope<T>>(path);
    return { available: true, data: res.data.data };
  } catch (error) {
    if (isNotDeployed(error)) return { available: false };
    throw error;
  }
}

export const subscriptionApi = {
  getMySubscription: () => read<MemberSubscription>(SUBSCRIPTION_ENDPOINTS.me),
  getPlans: () => read<{ plans: SubscriptionPlan[] }>(SUBSCRIPTION_ENDPOINTS.plans),
  getAiUsage: () => read<AiUsage>(SUBSCRIPTION_ENDPOINTS.aiUsage),
  getBillingHistory: (cursor?: string | null) =>
    read<BillingHistoryPage>(
      cursor
        ? `${SUBSCRIPTION_ENDPOINTS.billingHistory}?cursor=${encodeURIComponent(cursor)}`
        : SUBSCRIPTION_ENDPOINTS.billingHistory,
    ),
};
