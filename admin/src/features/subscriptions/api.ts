import { apiClient } from '@/lib/api-client';
import type {
  AccessRequestDecision,
  AccessRequestFilter,
  AccessRequestPage,
  AiAction,
  ApproveAccessRequestInput,
  AllowanceAdjustment,
  AllowancePeriod,
  AllowancePolicy,
  ChangePlanInput,
  CreateAdjustmentInput,
  ExtendInput,
  FeatureWeight,
  GrantInput,
  MemberAiUsage,
  MemberSubscription,
  PlanCatalogueEntry,
  PlanChange,
  SetPolicyInput,
  Subscription,
  SubscriptionHistory,
} from './types';

const BASE = '/subscriptions';
const member = (userId: string) => `${BASE}/members/${encodeURIComponent(userId)}`;
const accessRequest = (requestId: string) => `${BASE}/access-requests/${encodeURIComponent(requestId)}`;

async function get<T>(path: string): Promise<T> {
  return (await apiClient<T>(path, { method: 'GET' })).data;
}

async function send<T>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) init.body = JSON.stringify(body);
  if (idempotencyKey) init.headers = { 'Idempotency-Key': idempotencyKey };
  return (await apiClient<T>(path, init)).data;
}

/** Drops empty optional strings: request bodies are strict and an empty note is meaningless. */
function compact<T extends object>(body: T): T {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined && value !== ''),
  ) as T;
}

/** Client for the admin subscription API (`/api/v1/admin/subscriptions`, backend phase M04). */
export const subscriptionsApi = {
  lookupMember: (email: string) =>
    get<MemberSubscription>(`${BASE}/members/lookup?${new URLSearchParams({ email: email.trim() })}`),
  getMember: (userId: string) => get<MemberSubscription>(member(userId)),
  getHistory: (userId: string) => get<SubscriptionHistory>(`${member(userId)}/history`),
  getMemberUsage: (userId: string, range: { from?: string; to?: string } = {}) => {
    const params = new URLSearchParams(compact(range) as Record<string, string>).toString();
    return get<MemberAiUsage>(`${member(userId)}/ai-usage${params ? `?${params}` : ''}`);
  },

  grant: (userId: string, input: GrantInput) => send<Subscription>('POST', `${member(userId)}/grant`, compact(input)),
  extend: (userId: string, input: ExtendInput) =>
    send<Subscription>('POST', `${member(userId)}/extend`, compact(input)),
  changePlan: (userId: string, input: ChangePlanInput) =>
    send<PlanChange>('POST', `${member(userId)}/change-plan`, compact(input)),
  revoke: (userId: string, reason: string) =>
    send<Subscription>('POST', `${member(userId)}/revoke`, { reason: reason.trim() }),

  listAdjustments: (userId: string) => get<AllowanceAdjustment[]>(`${member(userId)}/adjustments`),
  createAdjustment: (userId: string, input: CreateAdjustmentInput) =>
    send<AllowanceAdjustment>('POST', `${member(userId)}/adjustments`, compact(input)),
  revokeAdjustment: (userId: string, adjustmentId: string, reason?: string) =>
    send<AllowanceAdjustment>(
      'POST',
      `${member(userId)}/adjustments/${encodeURIComponent(adjustmentId)}/revoke`,
      compact({ reason: reason?.trim() }),
    ),

  getPlans: () => get<PlanCatalogueEntry[]>(`${BASE}/plans`),
  setAllowancePolicy: (planCode: string, period: AllowancePeriod, input: SetPolicyInput) =>
    send<AllowancePolicy>('PUT', `${BASE}/plans/${encodeURIComponent(planCode)}/allowances/${period}`, input),
  removeAllowancePolicy: (planCode: string, period: AllowancePeriod) =>
    send<AllowancePolicy>('DELETE', `${BASE}/plans/${encodeURIComponent(planCode)}/allowances/${period}`),

  getFeatureWeights: () => get<FeatureWeight[]>(`${BASE}/feature-weights`),
  setFeatureWeight: (action: AiAction, units: number) =>
    send<FeatureWeight>('PUT', `${BASE}/feature-weights/${action}`, { units }),

  listAccessRequests: (query: { status?: AccessRequestFilter; cursor?: string | null; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    const search = params.toString();
    return get<AccessRequestPage>(`${BASE}/access-requests${search ? `?${search}` : ''}`);
  },
  /** `idempotencyKey` is reused when the same decision is retried, so a lost response cannot approve twice. */
  approveAccessRequest: (requestId: string, input: ApproveAccessRequestInput, idempotencyKey?: string) =>
    send<AccessRequestDecision>(
      'POST',
      `${accessRequest(requestId)}/approve`,
      compact({ ...input, note: input.note?.trim() }),
      idempotencyKey,
    ),
  rejectAccessRequest: (requestId: string, reason: string, idempotencyKey?: string) =>
    send<AccessRequestDecision>('POST', `${accessRequest(requestId)}/reject`, { reason: reason.trim() }, idempotencyKey),
};
