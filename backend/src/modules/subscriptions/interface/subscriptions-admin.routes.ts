import { defineRoute, type AnyRouteSpec, type RouteGroup, type RouteSpec } from '../../../shared/http/route.js';
import type { SubscriptionsAdminController } from './subscriptions-admin.controller.js';
import {
  adjustmentListSchema,
  adjustmentResultSchema,
  catalogueSchema,
  changePlanRequest,
  createAdjustmentRequest,
  extendRequest,
  grantRequest,
  historySchema,
  lookupMemberRequest,
  memberRequest,
  memberSubscriptionSchema,
  memberUsageRequest,
  memberUsageSchema,
  planChangeSchema,
  policyResultSchema,
  removePolicyRequest,
  revokeAdjustmentRequest,
  revokeRequest,
  setPolicyRequest,
  setWeightRequest,
  subscriptionResultSchema,
  weightListSchema,
  weightResultSchema,
} from './subscriptions-admin.schemas.js';

const tags = ['Admin Subscriptions'];
const read = { kind: 'permission', permission: 'subscriptions:read' } as const;
const manage = { kind: 'permission', permission: 'subscriptions:manage' } as const;

type Spec = Omit<RouteSpec<unknown>, 'tags'>;
const route = (spec: Spec): AnyRouteSpec => defineRoute({ ...spec, tags });

/**
 * Administrator subscription API (Monetization M04), mounted at /api/v1/admin/subscriptions.
 * Reads need `subscriptions:read`; writes need `subscriptions:manage` and are audited in admin_audit_logs.
 */
export function createSubscriptionsAdminRoutes(
  basePath: string,
  c: SubscriptionsAdminController,
  /** Access-request review (M07-A), built by `adminAccessRequestRoutes`. */
  extraRoutes: readonly AnyRouteSpec[] = [],
): RouteGroup {
  return {
    basePath,
    routes: [
      // ------------------------------------------------------------ members (lookup must precede /:userId)
      route({
        method: 'get',
        path: '/members/lookup',
        summary: 'Find a member by email',
        description: 'Exact, case-insensitive email match. Returns the member and their server-resolved entitlement.',
        access: read,
        request: lookupMemberRequest,
        response: { status: 200, description: 'Member', message: 'Member found', schema: memberSubscriptionSchema },
        errorStatuses: [401, 403, 404],
        handler: c.lookupMember,
      }),
      route({
        method: 'get',
        path: '/members/:userId',
        summary: "Get a member's subscription",
        description: 'The effective plan (subscription or default), its source and expiry, and the live subscription.',
        access: read,
        request: memberRequest,
        response: {
          status: 200,
          description: 'Member subscription',
          message: 'Member subscription retrieved',
          schema: memberSubscriptionSchema,
        },
        errorStatuses: [401, 403, 404],
        handler: c.getMember,
      }),
      route({
        method: 'get',
        path: '/members/:userId/history',
        summary: "Get a member's subscription and billing history",
        description: 'All subscriptions, the latest 100 subscription events and the latest 100 billing records.',
        access: read,
        request: memberRequest,
        response: { status: 200, description: 'History', message: 'Subscription history retrieved', schema: historySchema },
        errorStatuses: [401, 403, 404],
        handler: c.getHistory,
      }),
      route({
        method: 'get',
        path: '/members/:userId/ai-usage',
        summary: "Get a member's AI usage",
        description:
          'Current allowance windows (UTC) with units used and warnings, plus requests and allowance units (quota ledger) ' +
          'and provider requests, tokens and estimated cost (provider telemetry) per feature and day for a range of ' +
          'UTC days (default: this month so far; at most 92 days).',
        access: read,
        request: memberUsageRequest,
        response: { status: 200, description: 'AI usage', message: 'AI usage retrieved', schema: memberUsageSchema },
        errorStatuses: [401, 403, 404],
        handler: c.getMemberUsage,
      }),
      route({
        method: 'post',
        path: '/members/:userId/grant',
        summary: 'Grant a complimentary subscription',
        description: 'Monthly, yearly, a number of days, or until a date. Refused while the member has a live subscription.',
        access: manage,
        request: grantRequest,
        response: {
          status: 201,
          description: 'Granted subscription',
          message: 'Complimentary subscription granted',
          schema: subscriptionResultSchema,
        },
        errorStatuses: [401, 403, 404, 409, 422],
        handler: c.grant,
      }),
      route({
        method: 'post',
        path: '/members/:userId/extend',
        summary: 'Extend a complimentary subscription',
        description: 'Adds the validity to the current expiry ("until" sets a later expiry directly).',
        access: manage,
        request: extendRequest,
        response: { status: 200, description: 'Extended subscription', message: 'Subscription extended', schema: subscriptionResultSchema },
        errorStatuses: [401, 403, 404, 409, 422],
        handler: c.extend,
      }),
      route({
        method: 'post',
        path: '/members/:userId/change-plan',
        summary: 'Upgrade or downgrade a complimentary subscription',
        description: 'Supersedes the current subscription with one on the target plan; the expiry carries over unless a validity is given.',
        access: manage,
        request: changePlanRequest,
        response: { status: 200, description: 'Plan changed', message: 'Subscription plan changed', schema: planChangeSchema },
        errorStatuses: [401, 403, 404, 409, 422],
        handler: c.changePlan,
      }),
      route({
        method: 'post',
        path: '/members/:userId/revoke',
        summary: 'Revoke a complimentary subscription',
        description: 'Ends access immediately; the member returns to the default plan.',
        access: manage,
        request: revokeRequest,
        response: { status: 200, description: 'Revoked subscription', message: 'Subscription revoked', schema: subscriptionResultSchema },
        errorStatuses: [401, 403, 404, 409, 422],
        handler: c.revoke,
      }),
      route({
        method: 'get',
        path: '/members/:userId/adjustments',
        summary: "List a member's allowance adjustments",
        description: 'Bonus units and overrides, newest first, including revoked ones.',
        access: read,
        request: memberRequest,
        response: { status: 200, description: 'Adjustments', message: 'Allowance adjustments retrieved', schema: adjustmentListSchema },
        errorStatuses: [401, 403, 404],
        handler: c.listAdjustments,
      }),
      route({
        method: 'post',
        path: '/members/:userId/adjustments',
        summary: 'Add bonus units or an allowance override',
        description:
          'A bonus adds units to every window overlapping [startsAt, endsAt) and must end. An override replaces the ' +
          "plan's limit for the period while in force (the newest wins).",
        access: manage,
        request: createAdjustmentRequest,
        response: { status: 201, description: 'Adjustment', message: 'Allowance adjustment created', schema: adjustmentResultSchema },
        errorStatuses: [401, 403, 404, 422],
        handler: c.createAdjustment,
      }),
      route({
        method: 'post',
        path: '/members/:userId/adjustments/:adjustmentId/revoke',
        summary: 'Revoke an allowance adjustment',
        access: manage,
        request: revokeAdjustmentRequest,
        response: { status: 200, description: 'Adjustment', message: 'Allowance adjustment revoked', schema: adjustmentResultSchema },
        errorStatuses: [401, 403, 404, 422],
        handler: c.revokeAdjustment,
      }),

      // ------------------------------------------------------------ plans and allowance policies
      route({
        method: 'get',
        path: '/plans',
        summary: 'List plans with prices and allowance policies',
        access: read,
        response: { status: 200, description: 'Plan catalogue', message: 'Plans retrieved', schema: catalogueSchema },
        errorStatuses: [401, 403],
        handler: c.getCatalogue,
      }),
      route({
        method: 'put',
        path: '/plans/:planCode/allowances/:period',
        summary: "Set a plan's daily, weekly or monthly AI allowance",
        description: 'Replaces the active policy (the previous one is kept as history). Applies from the next AI request.',
        access: manage,
        request: setPolicyRequest,
        response: { status: 200, description: 'Policy', message: 'Allowance policy saved', schema: policyResultSchema },
        errorStatuses: [401, 403, 404, 422],
        handler: c.setPolicy,
      }),
      route({
        method: 'delete',
        path: '/plans/:planCode/allowances/:period',
        summary: "Remove a plan's daily, weekly or monthly AI allowance",
        description: 'Afterwards only the daily abuse limits apply to that plan and period.',
        access: manage,
        request: removePolicyRequest,
        response: { status: 200, description: 'Removed policy', message: 'Allowance policy removed', schema: policyResultSchema },
        errorStatuses: [401, 403, 404],
        handler: c.removePolicy,
      }),

      // ------------------------------------------------------------ feature weights
      route({
        method: 'get',
        path: '/feature-weights',
        summary: 'List AI feature weights',
        description: 'Units per request for each AI feature: the active weight and its history.',
        access: read,
        response: { status: 200, description: 'Weights', message: 'Feature weights retrieved', schema: weightListSchema },
        errorStatuses: [401, 403],
        handler: c.listWeights,
      }),
      route({
        method: 'put',
        path: '/feature-weights/:action',
        summary: "Set an AI feature's weight",
        description: 'Applies from the next request; units already charged keep the weight they were charged at.',
        access: manage,
        request: setWeightRequest,
        response: { status: 200, description: 'Weight', message: 'Feature weight saved', schema: weightResultSchema },
        errorStatuses: [401, 403, 422],
        handler: c.setWeight,
      }),
      ...extraRoutes,
    ],
  };
}
