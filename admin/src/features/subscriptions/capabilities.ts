/**
 * Backend availability of each admin monetization capability.
 *
 * Member subscriptions, allowances, feature weights, per-member AI usage and history use the admin subscription API
 * (backend phase M04, `backend/docs/subscriptions.md`) through `api.ts`; access requests use its M07-A routes. Capabilities without a backend API stay
 * unavailable: their actions render disabled with the reason beside them, and their data renders an explicit
 * "not available yet" state, never placeholder values.
 *
 * When an API is released: add its client to `api.ts`, wire the action, and mark the capability available here.
 */
export type MonetizationCapability =
  | 'memberSubscription'
  | 'grantComplimentary'
  | 'extendSubscription'
  | 'changePlan'
  | 'revokeSubscription'
  | 'allowanceBonus'
  | 'allowanceOverride'
  | 'memberAiUsage'
  | 'planCatalogue'
  | 'editPrices'
  | 'allowancePolicies'
  | 'editAllowancePolicies'
  | 'featureWeights'
  | 'editFeatureWeights'
  | 'accessRequests'
  | 'subscriptionHistory'
  | 'billingRecords'
  | 'subscriptionAnalytics';

export interface CapabilityStatus {
  readonly available: boolean;
  /** Shown beside a disabled action, or in the empty state, while the capability is unavailable. */
  readonly reason: string;
}

const pending = (reason: string): CapabilityStatus => ({ available: false, reason });

const M04 = { available: true, reason: 'Provided by the admin subscription API.' } as const satisfies CapabilityStatus;
const PRICE_API = pending('Price editing needs a backend price API, which is not built yet.');
const M07A = { available: true, reason: 'Provided by the admin access-request API.' } as const satisfies CapabilityStatus;
const ANALYTICS_API = pending('Needs a backend subscription analytics API, which is not built yet.');

export const MONETIZATION_CAPABILITIES: Readonly<Record<MonetizationCapability, CapabilityStatus>> = {
  memberSubscription: M04,
  grantComplimentary: M04,
  extendSubscription: M04,
  changePlan: M04,
  revokeSubscription: M04,
  allowanceBonus: M04,
  allowanceOverride: M04,
  memberAiUsage: M04,
  planCatalogue: M04,
  editPrices: PRICE_API,
  allowancePolicies: M04,
  editAllowancePolicies: M04,
  featureWeights: M04,
  editFeatureWeights: M04,
  accessRequests: M07A,
  subscriptionHistory: M04,
  billingRecords: M04,
  subscriptionAnalytics: ANALYTICS_API,
};
