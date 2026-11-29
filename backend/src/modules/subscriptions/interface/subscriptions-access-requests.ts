import type { Request } from 'express';
import { z } from 'zod';
import { requireActor } from '../../../middleware/authenticate.js';
import { getValidated } from '../../../middleware/validate.js';
import { defineRoute, type AnyRouteSpec, type RouteResult } from '../../../shared/http/route.js';
import { idempotencyHeadersSchema } from '../../../shared/http/schemas.js';
import type {
  ApproveAccessRequestUseCase,
  CancelMyAccessRequestUseCase,
  CreateMyAccessRequestUseCase,
  ListAccessRequestsUseCase,
  ListMyAccessRequestsUseCase,
  RejectAccessRequestUseCase,
} from '../application/use-cases/access-requests.js';
import { ACCESS_REQUEST_STATUSES } from '../domain/lifecycle.js';
import { MAX_NOTE_LENGTH } from '../domain/subscription.js';
import { validitySchema } from './subscriptions-admin.schemas.js';

/**
 * HTTP surface of upgrade access requests (Monetization M07-A). The member routes join the member group
 * (/api/v1/subscriptions) and the administrator routes join the admin group (/api/v1/admin/subscriptions).
 */

// ================================================================== requests

const planCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/, 'Must be a plan code');
const requestIdParams = z.object({ requestId: z.uuid('Must be a valid UUID') });
const optionalText = z.string().trim().max(MAX_NOTE_LENGTH).nullable().optional();

export const createAccessRequestRequest = {
  headers: idempotencyHeadersSchema,
  body: z.strictObject({ planCode: planCodeSchema, message: optionalText }),
};
export const cancelAccessRequestRequest = { params: requestIdParams };
export const listAccessRequestsRequest = {
  query: z.object({
    status: z.enum([...ACCESS_REQUEST_STATUSES, 'all']).optional(),
    cursor: z.uuid('Must be a cursor returned by this endpoint').optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  }),
};
export const approveAccessRequestRequest = {
  params: requestIdParams,
  headers: idempotencyHeadersSchema,
  body: z.strictObject({ validity: validitySchema, note: optionalText }),
};
export const rejectAccessRequestRequest = {
  params: requestIdParams,
  headers: idempotencyHeadersSchema,
  body: z.strictObject({ reason: z.string().trim().min(1).max(MAX_NOTE_LENGTH) }),
};

// ================================================================== responses

const iso = z.iso.datetime();
const status = z.enum(ACCESS_REQUEST_STATUSES);
const planRef = z.object({ code: z.string(), name: z.string() });

export const memberAccessRequestSchema = z.object({
  id: z.uuid(),
  status,
  requestedPlan: planRef,
  currentPlanCode: z.string(),
  message: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  createdAt: iso,
  decidedAt: iso.nullable(),
});
export const memberAccessRequestListSchema = z.object({ items: z.array(memberAccessRequestSchema) });

const adminAccessRequestSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  member: z.object({ email: z.string(), displayName: z.string() }),
  status,
  requestedPlan: planRef,
  currentPlanCode: z.string(),
  message: z.string().nullable(),
  decidedBy: z.uuid().nullable(),
  decisionNote: z.string().nullable(),
  subscriptionId: z.uuid().nullable(),
  createdAt: iso,
  decidedAt: iso.nullable(),
  updatedAt: iso,
});
export const accessRequestPageSchema = z.object({
  items: z.array(adminAccessRequestSchema),
  nextCursor: z.uuid().nullable(),
});
export const accessRequestDecisionSchema = z.object({
  request: adminAccessRequestSchema,
  subscription: z.object({ id: z.uuid(), planCode: z.string(), startsAt: iso, expiresAt: iso }).nullable(),
});

// ================================================================== routes

const replayHeaders = (replayed: boolean) => (replayed ? { headers: { 'Idempotent-Replayed': 'true' } } : {});
const clientMeta = (req: Request) => ({ ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });

export interface MemberAccessRequestUseCases {
  create: CreateMyAccessRequestUseCase;
  list: ListMyAccessRequestsUseCase;
  cancel: CancelMyAccessRequestUseCase;
}

export function memberAccessRequestRoutes(u: MemberAccessRequestUseCases, tags: readonly string[]): AnyRouteSpec[] {
  const authenticated = { kind: 'authenticated' } as const;
  return [
    defineRoute({
      method: 'get',
      path: '/me/access-requests',
      summary: 'List my plan access requests',
      description: 'My latest 50 requests, newest first.',
      tags,
      access: authenticated,
      response: {
        status: 200,
        description: 'Access requests',
        message: 'Access requests retrieved',
        schema: memberAccessRequestListSchema,
      },
      handler: async (req: Request): Promise<RouteResult<unknown>> => ({
        data: { items: await u.list.execute(requireActor(req)) },
        message: 'Access requests retrieved',
      }),
    }),
    defineRoute({
      method: 'post',
      path: '/me/access-requests',
      summary: 'Request access to a higher plan',
      description:
        'Asks an administrator for a higher plan. One pending request at a time. Send an Idempotency-Key header so ' +
        'a retried request returns the first response.',
      tags,
      access: authenticated,
      request: createAccessRequestRequest,
      response: {
        status: 201,
        description: 'Created request',
        message: 'Access request submitted',
        schema: memberAccessRequestSchema,
      },
      errorStatuses: [404, 409, 422],
      handler: async (req: Request): Promise<RouteResult<unknown>> => {
        const { body, headers } = getValidated(req, createAccessRequestRequest);
        const result = await u.create.execute(requireActor(req), body, headers['idempotency-key']);
        return {
          data: result.value,
          status: 201,
          message: 'Access request submitted',
          ...replayHeaders(result.replayed),
        };
      },
    }),
    defineRoute({
      method: 'post',
      path: '/me/access-requests/:requestId/cancel',
      summary: 'Cancel my pending access request',
      tags,
      access: authenticated,
      request: cancelAccessRequestRequest,
      response: {
        status: 200,
        description: 'Cancelled request',
        message: 'Access request cancelled',
        schema: memberAccessRequestSchema,
      },
      errorStatuses: [404, 409],
      handler: async (req: Request): Promise<RouteResult<unknown>> => {
        const { params } = getValidated(req, cancelAccessRequestRequest);
        return {
          data: await u.cancel.execute(requireActor(req), params.requestId),
          message: 'Access request cancelled',
        };
      },
    }),
  ];
}

export interface AdminAccessRequestUseCases {
  list: ListAccessRequestsUseCase;
  approve: ApproveAccessRequestUseCase;
  reject: RejectAccessRequestUseCase;
}

const toValidity = (v: z.output<typeof validitySchema>) =>
  v.kind === 'until' ? { kind: 'until' as const, expiresAt: new Date(v.expiresAt) } : v;

export function adminAccessRequestRoutes(u: AdminAccessRequestUseCases, tags: readonly string[]): AnyRouteSpec[] {
  const read = { kind: 'permission', permission: 'subscriptions:read' } as const;
  const manage = { kind: 'permission', permission: 'subscriptions:manage' } as const;
  return [
    defineRoute({
      method: 'get',
      path: '/access-requests',
      summary: 'List plan access requests',
      description: 'Newest first. `status` defaults to `pending`; `all` lists every status.',
      tags,
      access: read,
      request: listAccessRequestsRequest,
      response: {
        status: 200,
        description: 'Access requests',
        message: 'Access requests retrieved',
        schema: accessRequestPageSchema,
      },
      errorStatuses: [401, 403],
      handler: async (req: Request): Promise<RouteResult<unknown>> => {
        const { query } = getValidated(req, listAccessRequestsRequest);
        return {
          data: await u.list.execute(requireActor(req), {
            ...(query.status ? { status: query.status } : {}),
            ...(query.cursor ? { cursor: query.cursor } : {}),
            ...(query.limit ? { limit: query.limit } : {}),
          }),
          message: 'Access requests retrieved',
        };
      },
    }),
    defineRoute({
      method: 'post',
      path: '/access-requests/:requestId/approve',
      summary: 'Approve a plan access request',
      description:
        'Grants the requested plan as a complimentary subscription (or upgrades the member\'s complimentary ' +
        'subscription) for `validity` from now, in one audited transaction, and notifies the member.',
      tags,
      access: manage,
      request: approveAccessRequestRequest,
      response: {
        status: 200,
        description: 'Decision',
        message: 'Access request approved',
        schema: accessRequestDecisionSchema,
      },
      errorStatuses: [401, 403, 404, 409, 422],
      handler: async (req: Request): Promise<RouteResult<unknown>> => {
        const { params, body, headers } = getValidated(req, approveAccessRequestRequest);
        const result = await u.approve.execute(
          requireActor(req),
          params.requestId,
          { validity: toValidity(body.validity), note: body.note ?? null },
          clientMeta(req),
          headers['idempotency-key'],
        );
        return { data: result.value, message: 'Access request approved', ...replayHeaders(result.replayed) };
      },
    }),
    defineRoute({
      method: 'post',
      path: '/access-requests/:requestId/reject',
      summary: 'Reject a plan access request',
      description: 'The reason is audited and shown to the member with the request (not in the push).',
      tags,
      access: manage,
      request: rejectAccessRequestRequest,
      response: {
        status: 200,
        description: 'Decision',
        message: 'Access request rejected',
        schema: accessRequestDecisionSchema,
      },
      errorStatuses: [401, 403, 404, 409],
      handler: async (req: Request): Promise<RouteResult<unknown>> => {
        const { params, body, headers } = getValidated(req, rejectAccessRequestRequest);
        const result = await u.reject.execute(
          requireActor(req),
          params.requestId,
          body,
          clientMeta(req),
          headers['idempotency-key'],
        );
        return { data: result.value, message: 'Access request rejected', ...replayHeaders(result.replayed) };
      },
    }),
  ];
}
