import { apiClient } from '@/services/api-client';
import { SUBSCRIPTION_ENDPOINTS } from '../constants';
import type {
  AccessRequest,
  AccessRequestList,
  AiUsage,
  Availability,
  BillingHistoryPage,
  MemberSubscription,
  PlansResponse,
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
  getPlans: () => read<PlansResponse>(SUBSCRIPTION_ENDPOINTS.plans),
  getAiUsage: () => read<AiUsage>(SUBSCRIPTION_ENDPOINTS.aiUsage),
  getBillingHistory: (cursor?: string | null) =>
    read<BillingHistoryPage>(
      cursor
        ? `${SUBSCRIPTION_ENDPOINTS.billingHistory}?cursor=${encodeURIComponent(cursor)}`
        : SUBSCRIPTION_ENDPOINTS.billingHistory,
    ),
  /** Latest 50 requests, newest first. */
  getAccessRequests: () => read<AccessRequestList>(SUBSCRIPTION_ENDPOINTS.accessRequests),
  /** One key per submission: a retried POST replays the first response instead of creating a second request. */
  createAccessRequest: async (input: { planCode: string; message?: string }, idempotencyKey: string) => {
    const message = input.message?.trim();
    const res = await apiClient.post<Envelope<AccessRequest>>(
      SUBSCRIPTION_ENDPOINTS.accessRequests,
      message ? { planCode: input.planCode, message } : { planCode: input.planCode },
      { headers: { 'Idempotency-Key': idempotencyKey } },
    );
    return res.data.data;
  },
  cancelAccessRequest: async (requestId: string) => {
    const res = await apiClient.post<Envelope<AccessRequest>>(
      `${SUBSCRIPTION_ENDPOINTS.accessRequests}/${encodeURIComponent(requestId)}/cancel`,
    );
    return res.data.data;
  },
};
