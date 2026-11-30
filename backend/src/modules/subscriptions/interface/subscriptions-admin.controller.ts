import type { Request } from 'express';
import { requireActor } from '../../../middleware/authenticate.js';
import { getValidated } from '../../../middleware/validate.js';
import type { RouteResult } from '../../../shared/http/route.js';
import type {
  CreateAllowanceAdjustmentUseCase,
  GetMemberAiUsageUseCase,
  GetMemberSubscriptionUseCase,
  GetPlanCatalogueUseCase,
  ListAllowanceAdjustmentsUseCase,
  ListFeatureWeightsUseCase,
  LookupMemberByEmailUseCase,
  RemoveAllowancePolicyUseCase,
  RevokeAllowanceAdjustmentUseCase,
  SetAllowancePolicyUseCase,
  SetFeatureWeightUseCase,
} from '../application/use-cases/admin-subscriptions.js';
import type {
  ChangeSubscriptionPlanUseCase,
  ExtendSubscriptionUseCase,
  GrantComplimentarySubscriptionUseCase,
  RevokeSubscriptionUseCase,
} from '../application/use-cases/manage-subscriptions.js';
import type { GetSubscriptionHistoryUseCase } from '../application/use-cases/read-subscriptions.js';
import type { Validity } from '../domain/subscription.js';
import {
  changePlanRequest,
  createAdjustmentRequest,
  extendRequest,
  grantRequest,
  lookupMemberRequest,
  memberRequest,
  memberUsageRequest,
  presentAdjustment,
  presentCatalogue,
  presentHistory,
  presentMemberSubscription,
  presentMemberUsage,
  presentPlanChange,
  presentPolicy,
  presentSubscription,
  presentWeight,
  removePolicyRequest,
  revokeAdjustmentRequest,
  revokeRequest,
  setPolicyRequest,
  setWeightRequest,
  type validitySchema,
} from './subscriptions-admin.schemas.js';
import type { z } from 'zod';

export interface SubscriptionsAdminUseCases {
  lookupMember: LookupMemberByEmailUseCase;
  getMember: GetMemberSubscriptionUseCase;
  getHistory: GetSubscriptionHistoryUseCase;
  getMemberUsage: GetMemberAiUsageUseCase;
  grant: GrantComplimentarySubscriptionUseCase;
  extend: ExtendSubscriptionUseCase;
  changePlan: ChangeSubscriptionPlanUseCase;
  revoke: RevokeSubscriptionUseCase;
  listAdjustments: ListAllowanceAdjustmentsUseCase;
  createAdjustment: CreateAllowanceAdjustmentUseCase;
  revokeAdjustment: RevokeAllowanceAdjustmentUseCase;
  getCatalogue: GetPlanCatalogueUseCase;
  setPolicy: SetAllowancePolicyUseCase;
  removePolicy: RemoveAllowancePolicyUseCase;
  listWeights: ListFeatureWeightsUseCase;
  setWeight: SetFeatureWeightUseCase;
}

const clientMeta = (req: Request) => ({ ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });

const toValidity = (v: z.output<typeof validitySchema>): Validity =>
  v.kind === 'until' ? { kind: 'until', expiresAt: new Date(v.expiresAt) } : v;

export type SubscriptionsAdminController = ReturnType<typeof createSubscriptionsAdminController>;

/** Thin HTTP adapter: validated input in, presented output out. Authorisation is enforced by the route and again by each use case. */
export function createSubscriptionsAdminController(useCases: SubscriptionsAdminUseCases) {
  return {
    lookupMember: async (req: Request): Promise<RouteResult<unknown>> => {
      const { query } = getValidated(req, lookupMemberRequest);
      const view = await useCases.lookupMember.execute(requireActor(req), query.email);
      return { data: presentMemberSubscription(view), message: 'Member found' };
    },

    getMember: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params } = getValidated(req, memberRequest);
      const view = await useCases.getMember.execute(requireActor(req), params.userId);
      return { data: presentMemberSubscription(view), message: 'Member subscription retrieved' };
    },

    getHistory: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params } = getValidated(req, memberRequest);
      const history = await useCases.getHistory.execute(requireActor(req), params.userId);
      return { data: presentHistory(history), message: 'Subscription history retrieved' };
    },

    getMemberUsage: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, query } = getValidated(req, memberUsageRequest);
      const usage = await useCases.getMemberUsage.execute(requireActor(req), params.userId, {
        ...(query.from ? { from: query.from } : {}),
        ...(query.to ? { to: query.to } : {}),
      });
      return { data: presentMemberUsage(usage), message: 'AI usage retrieved' };
    },

    grant: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, grantRequest);
      const subscription = await useCases.grant.execute(
        requireActor(req),
        { userId: params.userId, planCode: body.planCode, validity: toValidity(body.validity), note: body.note ?? null },
        clientMeta(req),
      );
      return { data: presentSubscription(subscription), message: 'Complimentary subscription granted', status: 201 };
    },

    extend: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, extendRequest);
      const subscription = await useCases.extend.execute(
        requireActor(req),
        { userId: params.userId, validity: toValidity(body.validity), reason: body.reason ?? null },
        clientMeta(req),
      );
      return { data: presentSubscription(subscription), message: 'Subscription extended' };
    },

    changePlan: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, changePlanRequest);
      const result = await useCases.changePlan.execute(
        requireActor(req),
        {
          userId: params.userId,
          planCode: body.planCode,
          ...(body.validity ? { validity: toValidity(body.validity) } : {}),
          reason: body.reason ?? null,
        },
        clientMeta(req),
      );
      return { data: presentPlanChange(result), message: `Subscription ${result.direction}d` };
    },

    revoke: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, revokeRequest);
      const subscription = await useCases.revoke.execute(
        requireActor(req),
        { userId: params.userId, reason: body.reason },
        clientMeta(req),
      );
      return { data: presentSubscription(subscription), message: 'Subscription revoked' };
    },

    listAdjustments: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params } = getValidated(req, memberRequest);
      const adjustments = await useCases.listAdjustments.execute(requireActor(req), params.userId);
      return { data: adjustments.map(presentAdjustment), message: 'Allowance adjustments retrieved' };
    },

    createAdjustment: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, createAdjustmentRequest);
      const adjustment = await useCases.createAdjustment.execute(
        requireActor(req),
        {
          userId: params.userId,
          adjustmentType: body.type,
          period: body.period,
          units: body.units,
          ...(body.startsAt ? { startsAt: new Date(body.startsAt) } : {}),
          endsAt: body.endsAt ? new Date(body.endsAt) : null,
          reason: body.reason,
        },
        clientMeta(req),
      );
      return { data: presentAdjustment(adjustment), message: 'Allowance adjustment created', status: 201 };
    },

    revokeAdjustment: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, revokeAdjustmentRequest);
      const adjustment = await useCases.revokeAdjustment.execute(
        requireActor(req),
        { userId: params.userId, adjustmentId: params.adjustmentId, reason: body.reason ?? null },
        clientMeta(req),
      );
      return { data: presentAdjustment(adjustment), message: 'Allowance adjustment revoked' };
    },

    getCatalogue: async (req: Request): Promise<RouteResult<unknown>> => {
      const catalogue = await useCases.getCatalogue.execute(requireActor(req));
      return { data: presentCatalogue(catalogue), message: 'Plans retrieved' };
    },

    setPolicy: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, setPolicyRequest);
      const policy = await useCases.setPolicy.execute(
        requireActor(req),
        {
          planCode: params.planCode,
          period: params.period,
          unitLimit: body.unitLimit,
          ...(body.warningThresholds ? { warningThresholds: body.warningThresholds } : {}),
          ...(body.isEnforced !== undefined ? { isEnforced: body.isEnforced } : {}),
        },
        clientMeta(req),
      );
      return { data: presentPolicy(policy), message: 'Allowance policy saved' };
    },

    removePolicy: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params } = getValidated(req, removePolicyRequest);
      const policy = await useCases.removePolicy.execute(
        requireActor(req),
        { planCode: params.planCode, period: params.period },
        clientMeta(req),
      );
      return { data: presentPolicy(policy), message: 'Allowance policy removed' };
    },

    listWeights: async (req: Request): Promise<RouteResult<unknown>> => {
      const weights = await useCases.listWeights.execute(requireActor(req));
      return { data: weights.map(presentWeight), message: 'Feature weights retrieved' };
    },

    setWeight: async (req: Request): Promise<RouteResult<unknown>> => {
      const { params, body } = getValidated(req, setWeightRequest);
      const weight = await useCases.setWeight.execute(
        requireActor(req),
        { action: params.action, units: body.units },
        clientMeta(req),
      );
      return { data: presentWeight(weight), message: 'Feature weight saved' };
    },
  };
}
