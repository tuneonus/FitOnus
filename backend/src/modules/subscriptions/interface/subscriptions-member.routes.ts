import type { Request } from 'express';
import { requireActor } from '../../../middleware/authenticate.js';
import { getValidated } from '../../../middleware/validate.js';
import { defineRoute, type AnyRouteSpec, type RouteGroup, type RouteResult, type RouteSpec } from '../../../shared/http/route.js';
import type {
  GetMyAiAllowanceUseCase,
  GetMyBillingHistoryUseCase,
  GetMySubscriptionUseCase,
  ListMemberPlansUseCase,
} from '../application/use-cases/member-subscriptions.js';
import {
  billingHistoryRequest,
  memberPlansSchema,
  myAiAllowanceSchema,
  myBillingHistorySchema,
  mySubscriptionSchema,
  presentMemberPlans,
  presentMyAiAllowance,
  presentMyBillingHistory,
  presentMySubscription,
} from './subscriptions-member.schemas.js';

export interface SubscriptionsMemberUseCases {
  listPlans: ListMemberPlansUseCase;
  getMine: GetMySubscriptionUseCase;
  getMyAllowance: GetMyAiAllowanceUseCase;
  getMyBilling: GetMyBillingHistoryUseCase;
}

const tags = ['Subscriptions'];
const authenticated = { kind: 'authenticated' } as const;
type Spec = Omit<RouteSpec<unknown>, 'tags'>;
const route = (spec: Spec): AnyRouteSpec => defineRoute({ ...spec, tags });

/**
 * Member subscription API (Monetization M06), mounted at /api/v1/subscriptions. Every route reads only the caller's
 * own data: there is no user id in any path or query.
 */
export function createSubscriptionsMemberRoutes(
  basePath: string,
  u: SubscriptionsMemberUseCases,
  /** Access requests (M07-A), built by `memberAccessRequestRoutes`. */
  extraRoutes: readonly AnyRouteSpec[] = [],
): RouteGroup {
  return {
    basePath,
    routes: [
      route({
        method: 'get',
        path: '/plans',
        summary: 'List subscription plans',
        description: "Active plans in tier order with active prices and each period's AI allowance (null: no limit).",
        access: authenticated,
        response: { status: 200, description: 'Plans', message: 'Plans retrieved', schema: memberPlansSchema },
        handler: async (req: Request): Promise<RouteResult<unknown>> => ({
          data: presentMemberPlans(await u.listPlans.execute(requireActor(req))),
          message: 'Plans retrieved',
        }),
      }),
      route({
        method: 'get',
        path: '/me',
        summary: 'Get my subscription',
        description: 'The effective plan, whether it is complimentary, when access ends, and the live subscription.',
        access: authenticated,
        response: { status: 200, description: 'Subscription', message: 'Subscription retrieved', schema: mySubscriptionSchema },
        handler: async (req: Request): Promise<RouteResult<unknown>> => ({
          data: presentMySubscription(await u.getMine.execute(requireActor(req))),
          message: 'Subscription retrieved',
        }),
      }),
      route({
        method: 'get',
        path: '/me/ai-allowance',
        summary: 'Get my AI allowance',
        description:
          'Weekly and monthly UTC windows with units used, remaining, reset time and warning thresholds; current ' +
          'feature weights; and usage per feature in the current monthly window.',
        access: authenticated,
        response: { status: 200, description: 'AI allowance', message: 'AI allowance retrieved', schema: myAiAllowanceSchema },
        handler: async (req: Request): Promise<RouteResult<unknown>> => ({
          data: presentMyAiAllowance(await u.getMyAllowance.execute(requireActor(req))),
          message: 'AI allowance retrieved',
        }),
      }),
      route({
        method: 'get',
        path: '/me/billing-history',
        summary: 'Get my billing history',
        description: 'Billing records, newest first. Pass `nextCursor` as `cursor` for the next page.',
        access: authenticated,
        request: billingHistoryRequest,
        response: {
          status: 200,
          description: 'Billing history',
          message: 'Billing history retrieved',
          schema: myBillingHistorySchema,
        },
        handler: async (req: Request): Promise<RouteResult<unknown>> => {
          const { query } = getValidated(req, billingHistoryRequest);
          const page = await u.getMyBilling.execute(requireActor(req), {
            ...(query.cursor ? { cursor: query.cursor } : {}),
            ...(query.limit ? { limit: query.limit } : {}),
          });
          return { data: presentMyBillingHistory(page), message: 'Billing history retrieved' };
        },
      }),
      ...extraRoutes,
    ],
  };
}
