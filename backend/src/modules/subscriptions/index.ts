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
import type { IdempotencyService } from '../../shared/idempotency/idempotency.js';
import type { SubscriptionNoticePort } from './application/ports.js';
import {
  ApproveAccessRequestUseCase,
  CancelMyAccessRequestUseCase,
  CreateMyAccessRequestUseCase,
  ListAccessRequestsUseCase,
  ListMyAccessRequestsUseCase,
  RejectAccessRequestUseCase,
} from './application/use-cases/access-requests.js';
import { RunSubscriptionLifecycleUseCase, type ReachedThresholds } from './application/use-cases/run-lifecycle.js';
import {
  SubscriptionLifecycleWorker,
  type LifecycleWorkerLogger,
} from './application/services/lifecycle-worker.js';
import {
  PgAccessRequestRepository,
  PgSubscriptionLifecycleRepository,
} from './infrastructure/pg-lifecycle-repositories.js';
import { adminAccessRequestRoutes, memberAccessRequestRoutes } from './interface/subscriptions-access-requests.js';
import {
  ProcessRevenueCatEventUseCase,
  type RevenueCatWebhookLogger,
} from './application/use-cases/revenuecat-webhook.js';
import { PgRevenueCatSyncRepository } from './infrastructure/pg-revenuecat-repository.js';
import { createRevenueCatWebhookRoutes } from './interface/revenuecat-webhook.routes.js';

export type { Entitlement } from './domain/entitlement.js';
export type { LifecycleNotice, LifecycleNoticeDestination } from './domain/lifecycle.js';
export type { LifecycleRunSummary } from './application/use-cases/run-lifecycle.js';
export type { RevenueCatWebhookResult } from './application/use-cases/revenuecat-webhook.js';
export type { RevenueCatEvent } from './domain/revenuecat.js';
export { ProcessRevenueCatEventUseCase };
export { RunSubscriptionLifecycleUseCase, SubscriptionLifecycleWorker };
export type { AllowancePeriod, AllowanceWindow } from './domain/allowance.js';
export { resolveAllowanceWindows, utcPeriodBounds } from './domain/allowance.js';
export type {
  AllowanceQuote,
  AllowanceRepository,
  AllowanceThresholdCrossing,
} from './application/services/allowance-service.js';
export { AI_ALLOWANCE_ACTIONS } from './application/services/allowance-service.js';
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
  SubscriptionNoticePort,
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
  /** The AI quota's allowance provider (weighted units per plan, configurable daily/weekly/monthly UTC windows). */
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
  /** Scheduled lifecycle pass (M07-A); present when a notice port is given. The composition root starts it. */
  lifecycleWorker?: SubscriptionLifecycleWorker;
  /** RevenueCat webhook (M08-B); present when `revenueCat` is configured. */
  processRevenueCatEvent?: ProcessRevenueCatEventUseCase;
  webhookRoutes?: RouteGroup;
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
  /** Makes access-request writes retryable with an Idempotency-Key. */
  idempotency?: IdempotencyService;
  /**
   * Queues member notices (expiry, expiry reminders, usage warnings, request decisions) in the caller's transaction.
   * Without it no notices are sent and no lifecycle worker is built (the expiry sweep can still be run directly).
   */
  notices?: SubscriptionNoticePort;
  /**
   * RevenueCat webhook (M08-B), mounted at `basePath` (e.g. /api/v1/webhooks/revenuecat). Omitted: not mounted.
   * Store subscriptions it creates sit next to complimentary grants; entitlement resolves to the better one.
   */
  revenueCat?: {
    basePath: string;
    authorization: string;
    signingSecret: string | null;
    environments: readonly string[];
    stores: readonly string[];
    /** RevenueCat app ids accepted; empty = any app of the project. */
    appIds?: readonly string[];
    logger?: RevenueCatWebhookLogger;
  };
  lifecycle?: {
    intervalMs: number;
    batchSize?: number;
    logger?: LifecycleWorkerLogger;
    onNoticesQueued?: () => void;
  };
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
    expireElapsed: new ExpireElapsedSubscriptionsUseCase(repo, deps.uow, clock, deps.notices),
  };

  const adminRepository = deps.adminRepository ?? new PgSubscriptionAdminRepository(deps.db);

  if (deps.notices && deps.lifecycle) {
    // Same plan, policy and usage resolution as the AI quota and GET /me/ai-allowance.
    const reachedThresholds: ReachedThresholds = async (userId, now) => {
      const { planCode, windows } = await allowance.quote(userId, 'coach_chat', now);
      const used = await adminRepository.unitsInWindows(userId, windows);
      return {
        planCode,
        windows: windows.map((w, i) => ({
          period: w.period,
          periodStart: w.periodStart,
          thresholdsReached: w.warningThresholds.filter((t) => (used[i] ?? 0) * 100 >= t * w.unitLimit),
        })),
      };
    };
    const run = new RunSubscriptionLifecycleUseCase({
      reachedThresholds,
      repo,
      lifecycle: new PgSubscriptionLifecycleRepository(deps.db),
      expireElapsed: module.expireElapsed,
      notices: deps.notices,
      uow: deps.uow,
      clock,
      ...(deps.lifecycle.batchSize ? { batchSize: deps.lifecycle.batchSize } : {}),
    });
    module.lifecycleWorker = new SubscriptionLifecycleWorker({
      run,
      intervalMs: deps.lifecycle.intervalMs,
      ...(deps.lifecycle.logger ? { logger: deps.lifecycle.logger } : {}),
      ...(deps.lifecycle.onNoticesQueued ? { onNoticesQueued: deps.lifecycle.onNoticesQueued } : {}),
    });
  }

  if (deps.revenueCat) {
    const rc = deps.revenueCat;
    module.processRevenueCatEvent = new ProcessRevenueCatEventUseCase({
      repo,
      sync: new PgRevenueCatSyncRepository(deps.db),
      uow: deps.uow,
      clock,
      environments: rc.environments,
      stores: rc.stores,
      appIds: rc.appIds ?? [],
      ...(deps.notices ? { notices: deps.notices } : {}),
      ...(rc.logger ? { logger: rc.logger } : {}),
    });
    module.webhookRoutes = createRevenueCatWebhookRoutes(
      rc.basePath,
      { authorization: rc.authorization, signingSecret: rc.signingSecret },
      module.processRevenueCatEvent,
      clock,
    );
  }

  const accessRequestDeps = {
    repo,
    requests: new PgAccessRequestRepository(deps.db),
    uow: deps.uow,
    entitlements,
    grant: module.grant,
    changePlan: module.changePlan,
    clock,
    ...(deps.audit ? { audit: deps.audit } : {}),
    ...(deps.notices ? { notices: deps.notices } : {}),
    ...(deps.idempotency ? { idempotency: deps.idempotency } : {}),
  };

  if (deps.memberBasePath) {
    const memberDeps = { repo, reads: adminRepository, entitlements, allowance, clock };
    module.memberRoutes = createSubscriptionsMemberRoutes(deps.memberBasePath, {
      listPlans: new ListMemberPlansUseCase(memberDeps),
      getMine: new GetMySubscriptionUseCase(memberDeps),
      getMyAllowance: new GetMyAiAllowanceUseCase(memberDeps),
      getMyBilling: new GetMyBillingHistoryUseCase(memberDeps),
    }, memberAccessRequestRoutes(
      {
        create: new CreateMyAccessRequestUseCase(accessRequestDeps),
        list: new ListMyAccessRequestsUseCase(accessRequestDeps),
        cancel: new CancelMyAccessRequestUseCase(accessRequestDeps),
      },
      ['Subscriptions'],
    ));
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
    module.adminRoutes = createSubscriptionsAdminRoutes(
      deps.adminBasePath,
      controller,
      adminAccessRequestRoutes(
        {
          list: new ListAccessRequestsUseCase(accessRequestDeps),
          approve: new ApproveAccessRequestUseCase(accessRequestDeps),
          reject: new RejectAccessRequestUseCase(accessRequestDeps),
        },
        ['Admin Subscriptions'],
      ),
    );
  }
  return module;
}
