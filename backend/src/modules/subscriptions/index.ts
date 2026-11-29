import type { SqlExecutor } from '../../database/transaction.js';
import type { UnitOfWork } from '../../shared/application/unit-of-work.js';
import type { Clock, SubscriptionRepository } from './application/ports.js';
import { ExpireElapsedSubscriptionsUseCase } from './application/use-cases/expire-subscriptions.js';
import {
  ChangeSubscriptionPlanUseCase,
  ExtendSubscriptionUseCase,
  GrantComplimentarySubscriptionUseCase,
  RevokeSubscriptionUseCase,
} from './application/use-cases/manage-subscriptions.js';
import {
  GetEntitlementUseCase,
  GetSubscriptionHistoryUseCase,
  ListPlansUseCase,
  SubscriptionEntitlementService,
} from './application/use-cases/read-subscriptions.js';
import { PgSubscriptionRepository } from './infrastructure/pg-subscription-repository.js';
import { SubscriptionAllowanceService, type AllowanceRepository } from './application/services/allowance-service.js';
import { PgAllowanceRepository } from './infrastructure/pg-allowance-repository.js';
import type { SubscriptionAdminRepository } from './application/admin-ports.js';
import type { SubscriptionAuditPort } from './application/ports.js';
import {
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
} from './application/use-cases/admin-subscriptions.js';
import { PgSubscriptionAdminRepository } from './infrastructure/pg-subscription-admin-repository.js';
import { createSubscriptionsAdminController } from './interface/subscriptions-admin.controller.js';
import { createSubscriptionsAdminRoutes } from './interface/subscriptions-admin.routes.js';
import type { RouteGroup } from '../../shared/http/route.js';
import {
  GetMyAiAllowanceUseCase,
  GetMyBillingHistoryUseCase,
  GetMySubscriptionUseCase,
  ListMemberPlansUseCase,
} from './application/use-cases/member-subscriptions.js';
import { createSubscriptionsMemberRoutes } from './interface/subscriptions-member.routes.js';

export type { Entitlement } from './domain/entitlement.js';
export type { AllowancePeriod, AllowanceWindow } from './domain/allowance.js';
export { resolveAllowanceWindows, utcPeriodBounds } from './domain/allowance.js';
export type {
  AllowanceQuote,
  AllowanceRepository,
  AllowanceThresholdCrossing,
} from './application/services/allowance-service.js';
export { FALLBACK_UNIT_WEIGHTS } from './application/services/allowance-service.js';
export { resolveEntitlement } from './domain/entitlement.js';
export type {
  BillingPeriod,
  GrantType,
  Subscription,
  SubscriptionEvent,
  SubscriptionPlan,
  SubscriptionProvider,
  SubscriptionStatus,
  Validity,
} from './domain/subscription.js';
export type {
  BillingRecordView,
  Clock,
  RequestMeta,
  SubscriptionAuditAction,
  SubscriptionAuditPort,
  SubscriptionRepository,
} from './application/ports.js';
export type { SubscriptionAdminRepository } from './application/admin-ports.js';
export { PgSubscriptionAdminRepository };
export type { SubscriptionHistory } from './application/use-cases/read-subscriptions.js';
export type {
  ChangePlanInput,
  ExtendSubscriptionInput,
  GrantSubscriptionInput,
  PlanChangeResult,
  RevokeSubscriptionInput,
} from './application/use-cases/manage-subscriptions.js';
export {
  ChangeSubscriptionPlanUseCase,
  ExpireElapsedSubscriptionsUseCase,
  ExtendSubscriptionUseCase,
  GetEntitlementUseCase,
  GetSubscriptionHistoryUseCase,
  GrantComplimentarySubscriptionUseCase,
  ListPlansUseCase,
  PgAllowanceRepository,
  PgSubscriptionRepository,
  RevokeSubscriptionUseCase,
  SubscriptionAllowanceService,
  SubscriptionEntitlementService,
};

export interface SubscriptionsModule {
  entitlements: SubscriptionEntitlementService;
  /** The AI quota's allowance provider (weighted units per plan, weekly/monthly UTC windows). */
  allowance: SubscriptionAllowanceService;
  getEntitlement: GetEntitlementUseCase;
  getHistory: GetSubscriptionHistoryUseCase;
  listPlans: ListPlansUseCase;
  grant: GrantComplimentarySubscriptionUseCase;
  extend: ExtendSubscriptionUseCase;
  changePlan: ChangeSubscriptionPlanUseCase;
  revoke: RevokeSubscriptionUseCase;
  expireElapsed: ExpireElapsedSubscriptionsUseCase;
  /** Administrator API (M04); present when `adminBasePath` is given. */
  adminRoutes?: RouteGroup;
  /** Member API (M06); present when `memberBasePath` is given. */
  memberRoutes?: RouteGroup;
}

/**
 * Builds the module. `db` and `uow` MUST share one Database so repository calls join the use case's transaction.
 * The composition root passes `allowance` to the AI quota (M03) and mounts `adminRoutes` (M04) and `memberRoutes` (M06). `audit` must write
 * through the same Database as `db`, so audit rows join the change's transaction.
 */
export function createSubscriptionsModule(deps: {
  db: SqlExecutor;
  uow: UnitOfWork;
  clock?: Clock;
  repository?: SubscriptionRepository;
  allowanceRepository?: AllowanceRepository;
  adminRepository?: SubscriptionAdminRepository;
  audit?: SubscriptionAuditPort;
  /** Mount path of the administrator API, e.g. /api/v1/admin/subscriptions. */
  adminBasePath?: string;
  /** Mount path of the member API, e.g. /api/v1/subscriptions. */
  memberBasePath?: string;
}): SubscriptionsModule {
  const repo = deps.repository ?? new PgSubscriptionRepository(deps.db);
  const clock = deps.clock ?? (() => new Date());
  const entitlements = new SubscriptionEntitlementService(repo, clock);
  const managed = { repo, uow: deps.uow, clock, ...(deps.audit ? { audit: deps.audit } : {}) };
  const allowance = new SubscriptionAllowanceService(
    entitlements,
    deps.allowanceRepository ?? new PgAllowanceRepository(deps.db),
  );
  const module: SubscriptionsModule = {
    entitlements,
    allowance,
    getEntitlement: new GetEntitlementUseCase(repo, entitlements),
    getHistory: new GetSubscriptionHistoryUseCase(repo),
    listPlans: new ListPlansUseCase(repo),
    grant: new GrantComplimentarySubscriptionUseCase(managed),
    extend: new ExtendSubscriptionUseCase(managed),
    changePlan: new ChangeSubscriptionPlanUseCase(managed),
    revoke: new RevokeSubscriptionUseCase(managed),
    expireElapsed: new ExpireElapsedSubscriptionsUseCase(repo, deps.uow, clock),
  };

  const adminRepository = deps.adminRepository ?? new PgSubscriptionAdminRepository(deps.db);

  if (deps.memberBasePath) {
    const memberDeps = { repo, reads: adminRepository, entitlements, allowance, clock };
    module.memberRoutes = createSubscriptionsMemberRoutes(deps.memberBasePath, {
      listPlans: new ListMemberPlansUseCase(memberDeps),
      getMine: new GetMySubscriptionUseCase(memberDeps),
      getMyAllowance: new GetMyAiAllowanceUseCase(memberDeps),
      getMyBilling: new GetMyBillingHistoryUseCase(memberDeps),
    });
  }

  if (deps.adminBasePath) {
    const adminDeps = {
      repo,
      admin: adminRepository,
      uow: deps.uow,
      entitlements,
      allowance,
      clock,
      ...(deps.audit ? { audit: deps.audit } : {}),
    };
    const controller = createSubscriptionsAdminController({
      lookupMember: new LookupMemberByEmailUseCase(adminDeps),
      getMember: new GetMemberSubscriptionUseCase(adminDeps),
      getHistory: module.getHistory,
      getMemberUsage: new GetMemberAiUsageUseCase(adminDeps),
      grant: module.grant,
      extend: module.extend,
      changePlan: module.changePlan,
      revoke: module.revoke,
      listAdjustments: new ListAllowanceAdjustmentsUseCase(adminDeps),
      createAdjustment: new CreateAllowanceAdjustmentUseCase(adminDeps),
      revokeAdjustment: new RevokeAllowanceAdjustmentUseCase(adminDeps),
      getCatalogue: new GetPlanCatalogueUseCase(adminDeps),
      setPolicy: new SetAllowancePolicyUseCase(adminDeps),
      removePolicy: new RemoveAllowancePolicyUseCase(adminDeps),
      listWeights: new ListFeatureWeightsUseCase(adminDeps),
      setWeight: new SetFeatureWeightUseCase(adminDeps),
    });
    module.adminRoutes = createSubscriptionsAdminRoutes(deps.adminBasePath, controller);
  }
  return module;
}
