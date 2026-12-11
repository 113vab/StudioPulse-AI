import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { PoolClient } from 'pg';
import { resolveAuthenticatedIdentity, runInAuthenticatedTenantTransaction, type VerifiedUserIdentity } from '../auth/context.ts';
import { assertValidCsrfRequest } from '../auth/csrf.ts';
import {
  AuthRateLimitConfigurationError,
  PostgresAuthRateLimiter,
  type AuthRateLimitCheckResult
} from '../auth/rateLimit.ts';
import { hashSessionToken } from '../auth/sessions.ts';
import { getGlobalPostgresDb, PostgresDatabaseError, type PostgresDatabase } from '../db/postgresDb.ts';
import {
  acceptWorkspaceInvitation,
  listMyPendingWorkspaceInvitations,
  listWorkspaceMembers,
  lookupWorkspaceInvitationByTokenHash,
  softDeleteProject,
  transferWorkspaceOwnership,
  type WorkspaceRole
} from '../db/postgresIdentity.ts';
import { EmailDeliveryError, resolveAuthEmailProvider, type AuthEmailProvider } from '../email/emailProvider.ts';
import { globalLogger } from '../observability/logger.ts';
import { ApiError, type GatewayContext } from '../security/gateway.ts';
import { CookieParseError } from '../security/httpSecurity.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface WorkspaceServiceDeps {
  db?: PostgresDatabase;
  emailProvider?: AuthEmailProvider;
}

export interface WorkspaceProjection {
  id: string;
  organizationId: string | null;
  name: string;
  slug: string;
  workspaceType: 'personal' | 'shared';
  role: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectProjection {
  id: string;
  ownershipScope: 'personal' | 'workspace';
  ownerUserId: string | null;
  workspaceId: string | null;
  visibility: 'private' | 'workspace';
  name: string;
  slug: string;
  description: string | null;
  status: 'active' | 'archived' | 'deleted';
  createdByUserId: string;
  effectiveRole: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceInvitationProjection {
  id: string;
  workspaceId: string;
  email: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  invitedByUserId: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

function getDb(deps: WorkspaceServiceDeps = {}): PostgresDatabase {
  const db = deps.db ?? getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(
      503,
      'WORKSPACE_BACKEND_UNAVAILABLE',
      'PostgreSQL backend is not configured for workspace operations.'
    );
  }
  return db;
}

function mapKnownWorkspaceError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CookieParseError) {
    throw new ApiError(400, err.code, err.message);
  }
  if (err instanceof EmailDeliveryError) {
    throw new ApiError(err.status, err.code, err.message);
  }
  if (err instanceof AuthRateLimitConfigurationError) {
    throw new ApiError(500, err.code, 'Server rate-limit configuration is incomplete.');
  }
  if (err instanceof PostgresDatabaseError) {
    if (err.code === 'POSTGRES_UNIQUE_VIOLATION') {
      if (err.constraint?.includes('workspace_invitations')) {
        throw new ApiError(
          409,
          'INVITATION_ALREADY_ACTIVE',
          'An active invitation already exists for this workspace and email address.'
        );
      }
      if (err.constraint?.includes('slug') || err.table === 'workspaces' || err.table === 'projects') {
        throw new ApiError(409, 'SLUG_ALREADY_EXISTS', 'A resource with that slug already exists.');
      }
      throw new ApiError(409, 'RESOURCE_CONFLICT', 'Requested operation conflicts with existing state.');
    }
    if (err.code === 'POSTGRES_CHECK_VIOLATION') {
      throw new ApiError(409, 'POLICY_CONSTRAINT_VIOLATION', err.message);
    }
    if (err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE') {
      throw new ApiError(403, 'FORBIDDEN', err.message);
    }
    if (err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION') {
      throw new ApiError(400, 'INVALID_REFERENCE', 'Referenced entity does not exist.');
    }
  }
  throw err;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function parseUuidParam(raw: string | string[] | undefined, label: string): string {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val || !UUID_REGEX.test(val.trim())) {
    throw new ApiError(400, 'INVALID_IDENTIFIER', `A valid UUID ${label} is required.`);
  }
  return val.trim();
}

function slugifyCandidate(name: string, prefix: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = crypto.randomBytes(4).toString('hex');
  const candidate = base.length >= 2 ? `${base}-${suffix}` : `${prefix}-${suffix}`;
  return candidate.slice(0, 78);
}

function validateSlugOrGenerate(rawSlug: unknown, fallbackName: string, prefix: string): string {
  if (rawSlug === undefined || rawSlug === null || rawSlug === '') {
    return slugifyCandidate(fallbackName, prefix);
  }
  if (typeof rawSlug !== 'string') {
    throw new ApiError(400, 'INVALID_SLUG', 'slug must be a string.');
  }
  const normalized = rawSlug.trim().toLowerCase();
  if (!SLUG_REGEX.test(normalized)) {
    throw new ApiError(
      400,
      'INVALID_SLUG',
      'slug must be 3-80 lowercase alphanumeric/hyphen characters and cannot start or end with a hyphen.'
    );
  }
  return normalized;
}

function validateDisplayTitle(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_NAME', `${fieldName} must be a non-empty string.`);
  }
  const trimmed = raw.normalize('NFC').trim();
  if (trimmed.length < 1 || trimmed.length > 120) {
    throw new ApiError(
      400,
      'INVALID_NAME',
      `${fieldName} must be between 1 and 120 characters.`
    );
  }
  return trimmed;
}

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_EMAIL', 'A valid email address is required.');
  }
  const normalized = raw.normalize('NFC').trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 320 || !EMAIL_REGEX.test(normalized)) {
    throw new ApiError(400, 'INVALID_EMAIL', 'A valid email address is required.');
  }
  return normalized;
}

async function recordAuditLog(
  client: PoolClient,
  params: {
    actorUserId: string;
    workspaceId?: string | null;
    projectId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    outcome?: 'success' | 'denied' | 'failure';
    correlationId?: string;
    ipAddress?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs
       (actor_user_id, workspace_id, project_id, action, resource_type, resource_id, outcome, correlation_id, ip_address, metadata_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::inet, $10::jsonb)`,
    [
      params.actorUserId,
      params.workspaceId ?? null,
      params.projectId ?? null,
      params.action,
      params.resourceType,
      params.resourceId ?? null,
      params.outcome ?? 'success',
      params.correlationId ?? null,
      params.ipAddress ?? null,
      JSON.stringify(params.metadata ?? {})
    ]
  );
}

function applyRlHeaders(res: VercelResponse, rl: AuthRateLimitCheckResult): void {
  res.setHeader('X-RateLimit-Limit', String(rl.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
  res.setHeader('X-RateLimit-Reset', String(rl.resetAtEpochSec));
  if (!rl.allowed) {
    if (rl.failClosed) {
      throw new ApiError(
        503,
        'AUTH_RATE_LIMIT_UNAVAILABLE',
        'Rate limiting service is temporarily unavailable.'
      );
    }
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    throw new ApiError(
      429,
      'RATE_LIMIT_EXCEEDED',
      `Rate limit exceeded. Try again in ${rl.retryAfterSec}s.`
    );
  }
}

async function requireAuthSession(
  req: VercelRequest,
  ctx: GatewayContext,
  db: PostgresDatabase,
  options: { requireCsrf?: boolean; touch?: boolean } = {}
): Promise<VerifiedUserIdentity> {
  const identity = await resolveAuthenticatedIdentity(req, {
    db,
    touch: options.touch ?? false,
    correlationId: ctx.requestId
  });
  if (options.requireCsrf) {
    assertValidCsrfRequest(req, identity);
  }
  return identity;
}

// ============================================================================
// Workspaces
// ============================================================================

export async function handleListWorkspaces(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const typeFilter = Array.isArray(ctx.query.type) ? ctx.query.type[0] : ctx.query.type;

    const workspaces = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          organization_id: string | null;
          name: string;
          slug: string;
          workspace_type: 'personal' | 'shared';
          role: WorkspaceRole;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT w.id, w.organization_id, w.name, w.slug, w.workspace_type, wm.role, w.created_at, w.updated_at
           FROM workspaces w
           JOIN workspace_memberships wm
             ON wm.workspace_id = w.id
            AND wm.user_id = sp_current_user_uuid()
           WHERE ($1::text IS NULL OR w.workspace_type = $1::text)
           ORDER BY CASE WHEN w.workspace_type = 'personal' THEN 0 ELSE 1 END ASC, w.created_at ASC`,
          [typeFilter === 'personal' || typeFilter === 'shared' ? typeFilter : null]
        );
        return res.rows.map(
          (r): WorkspaceProjection => ({
            id: r.id,
            organizationId: r.organization_id,
            name: r.name,
            slug: r.slug,
            workspaceType: r.workspace_type,
            role: r.role,
            createdAt: toIso(r.created_at),
            updatedAt: toIso(r.updated_at)
          })
        );
      },
      { correlationId: ctx.requestId }
    );

    return { status: 200, body: { workspaces } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleCreateWorkspace(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });

    if (ctx.body.workspaceType === 'personal' || ctx.body.workspace_type === 'personal') {
      throw new ApiError(
        400,
        'PERSONAL_WORKSPACE_SINGLETON',
        'Additional personal workspaces cannot be created manually; only shared workspaces may be created.'
      );
    }

    const name = validateDisplayTitle(ctx.body.name, 'Workspace name');
    const slug = validateSlugOrGenerate(ctx.body.slug, name, 'ws');
    const rawOrgId = ctx.body.organizationId;
    let organizationId: string | null = null;
    if (rawOrgId !== undefined && rawOrgId !== null && rawOrgId !== '') {
      organizationId = parseUuidParam(String(rawOrgId), 'organizationId');
    }

    const workspace = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRes = await client.query<{
          id: string;
          organization_id: string | null;
          name: string;
          slug: string;
          workspace_type: 'personal' | 'shared';
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `INSERT INTO workspaces (organization_id, name, slug, workspace_type, created_by_user_id)
           VALUES ($1, $2, $3, 'shared', $4)
           RETURNING id, organization_id, name, slug, workspace_type, created_at, updated_at`,
          [organizationId, name, slug, identity.userId]
        );
        const ws = wsRes.rows[0];

        await client.query(
          `INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
           VALUES ($1, $2, 'OWNER', $2)`,
          [ws.id, identity.userId]
        );

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId: ws.id,
          action: 'workspace.created',
          resourceType: 'workspace',
          resourceId: ws.id,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: { slug: ws.slug, workspaceType: ws.workspace_type }
        });

        return {
          id: ws.id,
          organizationId: ws.organization_id,
          name: ws.name,
          slug: ws.slug,
          workspaceType: ws.workspace_type,
          role: 'OWNER' as WorkspaceRole,
          createdAt: toIso(ws.created_at),
          updatedAt: toIso(ws.updated_at)
        };
      },
      { correlationId: ctx.requestId }
    );

    globalLogger.info('workspace.created', {
      correlationId: ctx.requestId,
      requestId: ctx.requestId,
      details: { workspaceId: workspace.id }
    });

    return { status: 201, body: { workspace } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleGetWorkspace(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');

    const workspace = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          organization_id: string | null;
          name: string;
          slug: string;
          workspace_type: 'personal' | 'shared';
          role: WorkspaceRole;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT w.id, w.organization_id, w.name, w.slug, w.workspace_type, wm.role, w.created_at, w.updated_at
           FROM workspaces w
           JOIN workspace_memberships wm
             ON wm.workspace_id = w.id
            AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1`,
          [workspaceId]
        );
        const r = res.rows[0];
        if (!r) return null;
        return {
          id: r.id,
          organizationId: r.organization_id,
          name: r.name,
          slug: r.slug,
          workspaceType: r.workspace_type,
          role: r.role,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at)
        } satisfies WorkspaceProjection;
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    if (!workspace) {
      throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
    }
    return { status: 200, body: { workspace, currentRole: workspace.role } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleUpdateWorkspace(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');

    if (
      ctx.body.workspaceType !== undefined ||
      ctx.body.workspace_type !== undefined ||
      ctx.body.createdByUserId !== undefined ||
      ctx.body.created_by_user_id !== undefined
    ) {
      throw new ApiError(
        403,
        'PROTECTED_WORKSPACE_FIELD',
        'Workspace type and creator fields are immutable.'
      );
    }

    const nextName =
      ctx.body.name !== undefined ? validateDisplayTitle(ctx.body.name, 'Workspace name') : undefined;
    const nextSlug =
      ctx.body.slug !== undefined ? validateSlugOrGenerate(ctx.body.slug, 'ws', 'ws') : undefined;
    const hasOrgUpdate = ctx.body.organizationId !== undefined;
    const nextOrgId =
      hasOrgUpdate && ctx.body.organizationId !== null && ctx.body.organizationId !== ''
        ? parseUuidParam(String(ctx.body.organizationId), 'organizationId')
        : hasOrgUpdate
          ? null
          : undefined;

    if (nextName === undefined && nextSlug === undefined && !hasOrgUpdate) {
      throw new ApiError(400, 'EMPTY_UPDATE', 'At least one updatable field is required.');
    }

    const updated = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const curRes = await client.query<{
          id: string;
          organization_id: string | null;
          name: string;
          slug: string;
          workspace_type: 'personal' | 'shared';
          role: WorkspaceRole;
        }>(
          `SELECT w.id, w.organization_id, w.name, w.slug, w.workspace_type, wm.role
           FROM workspaces w
           JOIN workspace_memberships wm
             ON wm.workspace_id = w.id
            AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1
           FOR UPDATE OF w`,
          [workspaceId]
        );
        const cur = curRes.rows[0];
        if (!cur) return null;

        if (cur.role !== 'OWNER' && cur.role !== 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Only workspace OWNER or ADMIN may update settings.');
        }
        if (hasOrgUpdate && nextOrgId !== cur.organization_id && cur.role !== 'OWNER') {
          throw new ApiError(403, 'FORBIDDEN', 'Only a workspace OWNER may change organization link.');
        }

        const wsRes = await client.query<{
          id: string;
          organization_id: string | null;
          name: string;
          slug: string;
          workspace_type: 'personal' | 'shared';
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `UPDATE workspaces
           SET name = COALESCE($2, name),
               slug = COALESCE($3, slug),
               organization_id = CASE WHEN $4 THEN $5::uuid ELSE organization_id END,
               updated_at = NOW()
           WHERE id = $1
           RETURNING id, organization_id, name, slug, workspace_type, created_at, updated_at`,
          [workspaceId, nextName ?? null, nextSlug ?? null, hasOrgUpdate, nextOrgId ?? null]
        );
        const row = wsRes.rows[0];

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId: row.id,
          action: 'workspace.updated',
          resourceType: 'workspace',
          resourceId: row.id,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: {
            changedFields: [
              ...(nextName !== undefined ? ['name'] : []),
              ...(nextSlug !== undefined ? ['slug'] : []),
              ...(hasOrgUpdate ? ['organizationId'] : [])
            ]
          }
        });

        return {
          id: row.id,
          organizationId: row.organization_id,
          name: row.name,
          slug: row.slug,
          workspaceType: row.workspace_type,
          role: cur.role,
          createdAt: toIso(row.created_at),
          updatedAt: toIso(row.updated_at)
        } satisfies WorkspaceProjection;
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    if (!updated) {
      throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
    }
    return { status: 200, body: { workspace: updated } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleDeleteWorkspace(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');

    await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const curRes = await client.query<{
          id: string;
          workspace_type: 'personal' | 'shared';
          role: WorkspaceRole;
        }>(
          `SELECT w.id, w.workspace_type, wm.role
           FROM workspaces w
           JOIN workspace_memberships wm
             ON wm.workspace_id = w.id
            AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1
           FOR UPDATE OF w`,
          [workspaceId]
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (cur.workspace_type === 'personal') {
          throw new ApiError(
            400,
            'CANNOT_DELETE_PERSONAL_WORKSPACE',
            'Personal workspaces cannot be deleted directly.'
          );
        }
        if (cur.role !== 'OWNER') {
          throw new ApiError(403, 'FORBIDDEN', 'Only a workspace OWNER may delete a shared workspace.');
        }

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId,
          action: 'workspace.deleted',
          resourceType: 'workspace',
          resourceId: workspaceId,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp
        });

        await client.query('DELETE FROM workspaces WHERE id = $1', [workspaceId]);
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    return { status: 200, body: { deleted: true, workspaceId } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

// ============================================================================
// Members, Self-Leave & Ownership Transfer
// ============================================================================

export async function handleListWorkspaceMembers(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');

    const result = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRow = await client.query<{ role: WorkspaceRole }>(
          'SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = sp_current_user_uuid()',
          [workspaceId]
        );
        if (wsRow.rowCount === 0) {
          return null;
        }
        const members = await listWorkspaceMembers(client, workspaceId);
        return {
          currentRole: wsRow.rows[0].role,
          members
        };
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    if (!result) {
      throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
    }
    return { status: 200, body: result };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleUpdateWorkspaceMemberRole(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');
    const targetUserId = parseUuidParam(ctx.query.userId, 'userId');
    const newRoleRaw = typeof ctx.body.role === 'string' ? ctx.body.role.trim().toUpperCase() : '';

    if (newRoleRaw !== 'ADMIN' && newRoleRaw !== 'ANALYST' && newRoleRaw !== 'VIEWER') {
      throw new ApiError(
        400,
        'INVALID_ROLE',
        'role must be ADMIN, ANALYST, or VIEWER (use transfer-ownership to grant OWNER).'
      );
    }

    const updatedMember = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRes = await client.query<{
          workspace_type: 'personal' | 'shared';
          caller_role: WorkspaceRole;
        }>(
          `SELECT w.workspace_type, wm.role AS caller_role
           FROM workspaces w
           JOIN workspace_memberships wm ON wm.workspace_id = w.id AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1`,
          [workspaceId]
        );
        const ws = wsRes.rows[0];
        if (!ws) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (ws.workspace_type !== 'shared') {
          throw new ApiError(400, 'PERSONAL_WORKSPACE_IMMUTABLE_MEMBERSHIP', 'Personal workspace roles cannot be changed.');
        }
        if (ws.caller_role !== 'OWNER' && ws.caller_role !== 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Only workspace OWNER or ADMIN may change member roles.');
        }

        const targetRes = await client.query<{ role: WorkspaceRole }>(
          'SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2 FOR UPDATE',
          [workspaceId, targetUserId]
        );
        const target = targetRes.rows[0];
        if (!target) {
          throw new ApiError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
        }

        if (ws.caller_role === 'ADMIN') {
          if (target.role === 'OWNER' || target.role === 'ADMIN') {
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Workspace ADMIN cannot modify an OWNER or fellow ADMIN.'
            );
          }
          if (newRoleRaw === 'ADMIN') {
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Workspace ADMIN cannot assign ADMIN role.'
            );
          }
        }

        await client.query(
          `UPDATE workspace_memberships
           SET role = $3, updated_at = NOW()
           WHERE workspace_id = $1 AND user_id = $2`,
          [workspaceId, targetUserId, newRoleRaw]
        );

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId,
          action: 'workspace.member_role_updated',
          resourceType: 'workspace_membership',
          resourceId: `${workspaceId}:${targetUserId}`,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: {
            targetUserId,
            previousRole: target.role,
            newRole: newRoleRaw
          }
        });

        const members = await listWorkspaceMembers(client, workspaceId);
        return members.find((m) => m.userId === targetUserId) ?? null;
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    return { status: 200, body: { member: updatedMember } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleRemoveWorkspaceMember(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');
    const targetUserId = parseUuidParam(ctx.query.userId, 'userId');
    const isSelfLeave = targetUserId === identity.userId;

    await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRes = await client.query<{
          workspace_type: 'personal' | 'shared';
          caller_role: WorkspaceRole;
        }>(
          `SELECT w.workspace_type, wm.role AS caller_role
           FROM workspaces w
           JOIN workspace_memberships wm ON wm.workspace_id = w.id AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1`,
          [workspaceId]
        );
        const ws = wsRes.rows[0];
        if (!ws) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (ws.workspace_type !== 'shared') {
          throw new ApiError(400, 'PERSONAL_WORKSPACE_IMMUTABLE_MEMBERSHIP', 'Cannot remove the owner of a personal workspace.');
        }

        const targetRes = await client.query<{ role: WorkspaceRole }>(
          'SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
          [workspaceId, targetUserId]
        );
        const target = targetRes.rows[0];
        if (!target) {
          throw new ApiError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
        }

        if (!isSelfLeave) {
          if (ws.caller_role !== 'OWNER' && ws.caller_role !== 'ADMIN') {
            throw new ApiError(403, 'FORBIDDEN', 'Only workspace OWNER or ADMIN may remove members.');
          }
          if (ws.caller_role === 'ADMIN' && (target.role === 'OWNER' || target.role === 'ADMIN')) {
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Workspace ADMIN cannot remove an OWNER or fellow ADMIN.'
            );
          }
        }

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId,
          action: isSelfLeave ? 'workspace.member_left' : 'workspace.member_removed',
          resourceType: 'workspace_membership',
          resourceId: `${workspaceId}:${targetUserId}`,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: { targetUserId, removedRole: target.role }
        });

        const delRes = await client.query(
          'DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
          [workspaceId, targetUserId]
        );
        if ((delRes.rowCount ?? 0) === 0) {
          throw new ApiError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
        }
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    return {
      status: 200,
      body: { removed: true, workspaceId, userId: targetUserId, leftWorkspace: isSelfLeave }
    };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleLeaveWorkspace(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  const db = getDb(deps);
  const identity = await requireAuthSession(req, ctx, db, { requireCsrf: false });
  const patchedCtx: GatewayContext = {
    ...ctx,
    query: { ...ctx.query, userId: identity.userId }
  };
  return handleRemoveWorkspaceMember(patchedCtx, req, res, deps);
}

export async function handleTransferWorkspaceOwnership(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');
    const newOwnerUserId = parseUuidParam(
      typeof ctx.body.newOwnerUserId === 'string' ? ctx.body.newOwnerUserId : undefined,
      'newOwnerUserId'
    );

    if (newOwnerUserId === identity.userId) {
      throw new ApiError(400, 'INVALID_TRANSFER_TARGET', 'Cannot transfer ownership to yourself.');
    }

    await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRes = await client.query<{
          workspace_type: 'personal' | 'shared';
          caller_role: WorkspaceRole;
        }>(
          `SELECT w.workspace_type, wm.role AS caller_role
           FROM workspaces w
           JOIN workspace_memberships wm ON wm.workspace_id = w.id AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1`,
          [workspaceId]
        );
        const ws = wsRes.rows[0];
        if (!ws) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (ws.workspace_type !== 'shared') {
          throw new ApiError(400, 'PERSONAL_WORKSPACE_NO_TRANSFER', 'Personal workspace ownership cannot be transferred.');
        }
        if (ws.caller_role !== 'OWNER') {
          throw new ApiError(403, 'FORBIDDEN', 'Only the workspace OWNER may transfer ownership.');
        }

        await transferWorkspaceOwnership(client, workspaceId, newOwnerUserId);
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    globalLogger.info('workspace.ownership_transferred', {
      correlationId: ctx.requestId,
      requestId: ctx.requestId,
      details: { workspaceId, newOwnerUserId }
    });

    return {
      status: 200,
      body: {
        transferred: true,
        workspaceId,
        newOwnerUserId,
        previousOwnerNewRole: 'ADMIN'
      }
    };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

// ============================================================================
// Invitations
// ============================================================================

export async function handleListWorkspaceInvitations(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');

    const invitations = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const roleRes = await client.query<{ role: WorkspaceRole }>(
          'SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = sp_current_user_uuid()',
          [workspaceId]
        );
        const callerRole = roleRes.rows[0]?.role;
        if (!callerRole) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (callerRole !== 'OWNER' && callerRole !== 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Only workspace OWNER or ADMIN may list invitations.');
        }

        const res = await client.query<{
          id: string;
          workspace_id: string;
          email: string;
          role: Exclude<WorkspaceRole, 'OWNER'>;
          invited_by_user_id: string | null;
          expires_at: Date | string;
          accepted_at: Date | string | null;
          revoked_at: Date | string | null;
          created_at: Date | string;
        }>(
          `SELECT id, workspace_id, email, role, invited_by_user_id, expires_at, accepted_at, revoked_at, created_at
           FROM workspace_invitations
           WHERE workspace_id = $1
           ORDER BY created_at DESC`,
          [workspaceId]
        );
        return res.rows.map(
          (r): WorkspaceInvitationProjection => ({
            id: r.id,
            workspaceId: r.workspace_id,
            email: r.email,
            role: r.role,
            invitedByUserId: r.invited_by_user_id,
            expiresAt: toIso(r.expires_at),
            acceptedAt: toNullableIso(r.accepted_at),
            revokedAt: toNullableIso(r.revoked_at),
            createdAt: toIso(r.created_at)
          })
        );
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    return { status: 200, body: { invitations } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleCreateWorkspaceInvitation(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const emailProvider = deps.emailProvider ?? resolveAuthEmailProvider();
    if (!emailProvider.isConfigured()) {
      throw new ApiError(
        503,
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        'Transactional email delivery is required before sending workspace invitations.'
      );
    }

    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');
    const inviteeEmail = normalizeEmail(ctx.body.email);
    const roleRaw = typeof ctx.body.role === 'string' ? ctx.body.role.trim().toUpperCase() : 'VIEWER';

    if (roleRaw !== 'ADMIN' && roleRaw !== 'ANALYST' && roleRaw !== 'VIEWER') {
      throw new ApiError(400, 'INVALID_INVITATION_ROLE', 'Invitation role must be ADMIN, ANALYST, or VIEWER.');
    }

    const limiter = new PostgresAuthRateLimiter(db);
    const ipRl = await limiter.consume(
      { bucket: 'workspace_invite_ip', limit: 30, windowMs: 15 * 60 * 1000 },
      ctx.clientIp,
      ctx.requestId
    );
    applyRlHeaders(res, ipRl);
    const wsRl = await limiter.consume(
      { bucket: 'workspace_invite_ws', limit: 50, windowMs: 15 * 60 * 1000 },
      workspaceId,
      ctx.requestId
    );
    applyRlHeaders(res, wsRl);

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    const committed = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRes = await client.query<{
          id: string;
          name: string;
          workspace_type: 'personal' | 'shared';
          caller_role: WorkspaceRole;
        }>(
          `SELECT w.id, w.name, w.workspace_type, wm.role AS caller_role
           FROM workspaces w
           JOIN workspace_memberships wm ON wm.workspace_id = w.id AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1`,
          [workspaceId]
        );
        const ws = wsRes.rows[0];
        if (!ws) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (ws.workspace_type !== 'shared') {
          throw new ApiError(
            400,
            'PERSONAL_WORKSPACE_NO_INVITATIONS',
            'Personal workspaces cannot issue or accept shared invitations.'
          );
        }
        if (ws.caller_role !== 'OWNER' && ws.caller_role !== 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Only workspace OWNER or ADMIN may create invitations.');
        }
        if (ws.caller_role === 'ADMIN' && roleRaw === 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Workspace ADMIN cannot invite another ADMIN.');
        }

        const existingMembers = await listWorkspaceMembers(client, workspaceId);
        if (existingMembers.some((m) => m.email.toLowerCase() === inviteeEmail)) {
          throw new ApiError(409, 'ALREADY_WORKSPACE_MEMBER', 'This user is already a member of the workspace.');
        }

        // Strict Decision 3 check: never replace or silently revoke an active pending invitation
        const existingPending = await client.query<{ id: string }>(
          `SELECT id
           FROM workspace_invitations
           WHERE workspace_id = $1
             AND email = $2
             AND accepted_at IS NULL
             AND revoked_at IS NULL
             AND expires_at > NOW()
           LIMIT 1`,
          [workspaceId, inviteeEmail]
        );
        if ((existingPending.rowCount ?? 0) > 0) {
          throw new ApiError(
            409,
            'INVITATION_ALREADY_ACTIVE',
            'An active invitation already exists for this workspace and email address.'
          );
        }

        const invRes = await client.query<{
          id: string;
          workspace_id: string;
          email: string;
          role: Exclude<WorkspaceRole, 'OWNER'>;
          invited_by_user_id: string | null;
          expires_at: Date | string;
          accepted_at: Date | string | null;
          revoked_at: Date | string | null;
          created_at: Date | string;
        }>(
          `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, workspace_id, email, role, invited_by_user_id, expires_at, accepted_at, revoked_at, created_at`,
          [workspaceId, inviteeEmail, roleRaw, tokenHash, identity.userId, expiresAt.toISOString()]
        );
        const row = invRes.rows[0];

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId,
          action: 'workspace.invitation_created',
          resourceType: 'workspace_invitation',
          resourceId: row.id,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: { role: row.role, inviteeEmail }
        });

        return {
          workspaceName: ws.name,
          invitation: {
            id: row.id,
            workspaceId: row.workspace_id,
            email: row.email,
            role: row.role,
            invitedByUserId: row.invited_by_user_id,
            expiresAt: toIso(row.expires_at),
            acceptedAt: toNullableIso(row.accepted_at),
            revokedAt: toNullableIso(row.revoked_at),
            createdAt: toIso(row.created_at)
          } satisfies WorkspaceInvitationProjection
        };
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    // Send email ONLY AFTER database commit succeeds
    try {
      await emailProvider.sendWorkspaceInvitationEmail({
        to: committed.invitation.email,
        workspaceName: committed.workspaceName,
        inviterName: identity.displayName,
        role: committed.invitation.role,
        rawToken,
        expiresAt: committed.invitation.expiresAt,
        correlationId: ctx.requestId
      });
    } catch {
      globalLogger.error('workspace.invitation.email_delivery_failed', {
        correlationId: ctx.requestId,
        requestId: ctx.requestId,
        errorCode: 'INVITATION_EMAIL_DELIVERY_FAILED',
        details: { invitationId: committed.invitation.id, workspaceId }
      });
      throw new ApiError(
        502,
        'INVITATION_EMAIL_DELIVERY_FAILED',
        'Invitation was saved in the database, but transactional email delivery failed.',
        {
          invitation: committed.invitation,
          invitationSaved: true,
          emailDispatched: false
        }
      );
    }

    return {
      status: 201,
      body: {
        invitation: committed.invitation,
        emailDispatched: true
      }
    };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleRevokeWorkspaceInvitation(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');
    const invitationId = parseUuidParam(
      ctx.query.invitationId ?? (typeof ctx.body.invitationId === 'string' ? ctx.body.invitationId : undefined),
      'invitationId'
    );

    const revoked = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRoleRes = await client.query<{ role: WorkspaceRole }>(
          'SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = sp_current_user_uuid()',
          [workspaceId]
        );
        const callerRole = wsRoleRes.rows[0]?.role;
        if (!callerRole) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (callerRole !== 'OWNER' && callerRole !== 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Only workspace OWNER or ADMIN may revoke invitations.');
        }

        const invRes = await client.query<{
          id: string;
          role: Exclude<WorkspaceRole, 'OWNER'>;
          accepted_at: Date | string | null;
          revoked_at: Date | string | null;
        }>(
          `SELECT id, role, accepted_at, revoked_at
           FROM workspace_invitations
           WHERE id = $1 AND workspace_id = $2
           FOR UPDATE`,
          [invitationId, workspaceId]
        );
        const inv = invRes.rows[0];
        if (!inv) {
          throw new ApiError(404, 'INVITATION_NOT_FOUND', 'Workspace invitation not found.');
        }
        if (inv.accepted_at !== null) {
          throw new ApiError(409, 'INVITATION_ALREADY_ACCEPTED', 'Accepted invitations cannot be revoked.');
        }
        if (inv.revoked_at !== null) {
          throw new ApiError(409, 'INVITATION_ALREADY_REVOKED', 'Invitation has already been revoked.');
        }
        if (callerRole === 'ADMIN' && inv.role === 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Workspace ADMIN cannot revoke an ADMIN invitation.');
        }

        const updRes = await client.query<{
          id: string;
          workspace_id: string;
          email: string;
          role: Exclude<WorkspaceRole, 'OWNER'>;
          invited_by_user_id: string | null;
          expires_at: Date | string;
          accepted_at: Date | string | null;
          revoked_at: Date | string | null;
          created_at: Date | string;
        }>(
          `UPDATE workspace_invitations
           SET revoked_at = NOW()
           WHERE id = $1 AND workspace_id = $2
           RETURNING id, workspace_id, email, role, invited_by_user_id, expires_at, accepted_at, revoked_at, created_at`,
          [invitationId, workspaceId]
        );
        const row = updRes.rows[0];

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId,
          action: 'workspace.invitation_revoked',
          resourceType: 'workspace_invitation',
          resourceId: row.id,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: { role: row.role, inviteeEmail: row.email }
        });

        return {
          id: row.id,
          workspaceId: row.workspace_id,
          email: row.email,
          role: row.role,
          invitedByUserId: row.invited_by_user_id,
          expiresAt: toIso(row.expires_at),
          acceptedAt: toNullableIso(row.accepted_at),
          revokedAt: toNullableIso(row.revoked_at),
          createdAt: toIso(row.created_at)
        } satisfies WorkspaceInvitationProjection;
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    return { status: 200, body: { invitation: revoked } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleListMyPendingInvitations(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const invitations = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      (client) => listMyPendingWorkspaceInvitations(client),
      { correlationId: ctx.requestId }
    );
    return { status: 200, body: { invitations } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleInspectInvitationToken(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.consume(
      { bucket: 'invite_token_ip', limit: 20, windowMs: 15 * 60 * 1000 },
      ctx.clientIp,
      ctx.requestId
    );
    applyRlHeaders(res, rl);

    const rawToken = typeof ctx.body.token === 'string' ? ctx.body.token.trim() : '';
    if (!INVITE_TOKEN_REGEX.test(rawToken)) {
      throw new ApiError(404, 'INVITATION_NOT_FOUND', 'Workspace invitation not found.');
    }

    const inv = await lookupWorkspaceInvitationByTokenHash(db, hashSessionToken(rawToken));
    if (!inv || inv.email.toLowerCase() !== identity.email.toLowerCase()) {
      throw new ApiError(404, 'INVITATION_NOT_FOUND', 'Workspace invitation not found.');
    }

    return {
      status: 200,
      body: {
        invitation: {
          invitationId: inv.invitationId,
          workspaceId: inv.workspaceId,
          workspaceName: inv.workspaceName,
          role: inv.role,
          expiresAt: inv.expiresAt,
          acceptedAt: inv.acceptedAt,
          revokedAt: inv.revokedAt,
          isValid: inv.isValid,
          requiresEmailVerification: !identity.emailVerified
        }
      }
    };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleAcceptInvitationToken(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.consume(
      { bucket: 'invite_token_ip', limit: 20, windowMs: 15 * 60 * 1000 },
      ctx.clientIp,
      ctx.requestId
    );
    applyRlHeaders(res, rl);

    if (!identity.emailVerified) {
      throw new ApiError(
        403,
        'EMAIL_VERIFICATION_REQUIRED',
        'Verified email address is required before accepting a workspace invitation.'
      );
    }

    const rawToken = typeof ctx.body.token === 'string' ? ctx.body.token.trim() : '';
    if (!INVITE_TOKEN_REGEX.test(rawToken)) {
      throw new ApiError(400, 'INVALID_INVITATION_TOKEN', 'A valid workspace invitation token is required.');
    }

    const tokenHash = hashSessionToken(rawToken);
    let accepted;
    try {
      accepted = await runInAuthenticatedTenantTransaction(
        db,
        identity,
        (client) => acceptWorkspaceInvitation(client, tokenHash),
        { correlationId: ctx.requestId }
      );
    } catch (err) {
      if (err instanceof PostgresDatabaseError) {
        if (err.pgCode === '23505') {
          throw new ApiError(409, 'ALREADY_WORKSPACE_MEMBER', 'You are already a member of this workspace.');
        }
        if (err.pgCode === '22023' || err.pgCode === '23514') {
          throw new ApiError(400, 'INVALID_OR_EXPIRED_INVITATION', err.message);
        }
        if (err.pgCode === '42501') {
          throw new ApiError(403, 'FORBIDDEN', err.message);
        }
      }
      throw err;
    }

    return {
      status: 200,
      body: {
        accepted: true,
        invitationId: accepted.invitationId,
        workspaceId: accepted.workspaceId,
        role: accepted.role,
        acceptedAt: accepted.acceptedAt
      }
    };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

// ============================================================================
// Projects (Private Personal & Shared Workspace)
// ============================================================================

export async function handleListProjects(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const scopeParam = Array.isArray(ctx.query.scope) ? ctx.query.scope[0] : ctx.query.scope;
    const scopeFilter =
      scopeParam === 'personal' || scopeParam === 'workspace' ? scopeParam : null;
    const rawWsFilter = Array.isArray(ctx.query.workspaceId)
      ? ctx.query.workspaceId[0]
      : ctx.query.workspaceId;
    const wsFilter = rawWsFilter ? parseUuidParam(rawWsFilter, 'workspaceId') : null;
    const includeArchivedRaw = Array.isArray(ctx.query.includeArchived)
      ? ctx.query.includeArchived[0]
      : ctx.query.includeArchived;
    const includeArchived = includeArchivedRaw !== 'false';

    const projects = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          ownership_scope: 'personal' | 'workspace';
          owner_user_id: string | null;
          workspace_id: string | null;
          visibility: 'private' | 'workspace';
          name: string;
          slug: string;
          description: string | null;
          status: 'active' | 'archived' | 'deleted';
          created_by_user_id: string;
          effective_role: WorkspaceRole;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT p.id,
                  p.ownership_scope,
                  p.owner_user_id,
                  p.workspace_id,
                  p.visibility,
                  p.name,
                  p.slug,
                  p.description,
                  p.status,
                  p.created_by_user_id,
                  CASE
                    WHEN p.ownership_scope = 'personal' AND p.owner_user_id = sp_current_user_uuid() THEN 'OWNER'
                    ELSE COALESCE(wm.role, pm.role, 'VIEWER')
                  END AS effective_role,
                  p.created_at,
                  p.updated_at
           FROM projects p
           LEFT JOIN workspace_memberships wm
             ON wm.workspace_id = p.workspace_id
            AND wm.user_id = sp_current_user_uuid()
           LEFT JOIN project_memberships pm
             ON pm.project_id = p.id
            AND pm.user_id = sp_current_user_uuid()
           WHERE p.status <> 'deleted'
             AND ($1::text IS NULL OR p.ownership_scope = $1::text)
             AND ($2::uuid IS NULL OR p.workspace_id = $2::uuid)
             AND ($3::boolean OR p.status = 'active')
           ORDER BY p.created_at DESC`,
          [scopeFilter, wsFilter, includeArchived]
        );
        return res.rows.map(
          (r): ProjectProjection => ({
            id: r.id,
            ownershipScope: r.ownership_scope,
            ownerUserId: r.owner_user_id,
            workspaceId: r.workspace_id,
            visibility: r.visibility,
            name: r.name,
            slug: r.slug,
            description: r.description,
            status: r.status,
            createdByUserId: r.created_by_user_id,
            effectiveRole: r.effective_role,
            createdAt: toIso(r.created_at),
            updatedAt: toIso(r.updated_at)
          })
        );
      },
      { workspaceId: wsFilter ?? undefined, correlationId: ctx.requestId }
    );

    return { status: 200, body: { projects } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleCreateProject(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const rawScope =
      typeof ctx.body.ownershipScope === 'string'
        ? ctx.body.ownershipScope.trim().toLowerCase()
        : ctx.body.workspaceId
          ? 'workspace'
          : 'personal';

    if (rawScope !== 'personal' && rawScope !== 'workspace') {
      throw new ApiError(400, 'INVALID_OWNERSHIP_SCOPE', 'ownershipScope must be personal or workspace.');
    }

    const name = validateDisplayTitle(ctx.body.name, 'Project name');
    const slug = validateSlugOrGenerate(ctx.body.slug, name, 'proj');
    const description =
      typeof ctx.body.description === 'string'
        ? ctx.body.description.normalize('NFC').trim().slice(0, 1000) || null
        : null;

    if (rawScope === 'personal') {
      if (ctx.body.workspaceId) {
        throw new ApiError(400, 'INVALID_PROJECT_SCOPE', 'Personal projects cannot belong to a workspace.');
      }
      if (ctx.body.visibility && ctx.body.visibility !== 'private') {
        throw new ApiError(400, 'PERSONAL_PROJECT_PRIVATE_ONLY', 'Personal projects must have private visibility.');
      }

      const project = await runInAuthenticatedTenantTransaction(
        db,
        identity,
        async (client) => {
          const ins = await client.query<{
            id: string;
            ownership_scope: 'personal' | 'workspace';
            owner_user_id: string | null;
            workspace_id: string | null;
            visibility: 'private' | 'workspace';
            name: string;
            slug: string;
            description: string | null;
            status: 'active' | 'archived' | 'deleted';
            created_by_user_id: string;
            created_at: Date | string;
            updated_at: Date | string;
          }>(
            `INSERT INTO projects
               (ownership_scope, owner_user_id, workspace_id, visibility, name, slug, description, created_by_user_id)
             VALUES ('personal', $1, NULL, 'private', $2, $3, $4, $1)
             RETURNING id, ownership_scope, owner_user_id, workspace_id, visibility, name, slug, description, status, created_by_user_id, created_at, updated_at`,
            [identity.userId, name, slug, description]
          );
          const row = ins.rows[0];
          await recordAuditLog(client, {
            actorUserId: identity.userId,
            projectId: row.id,
            action: 'project.created',
            resourceType: 'project',
            resourceId: row.id,
            correlationId: ctx.requestId,
            ipAddress: ctx.clientIp,
            metadata: { ownershipScope: 'personal', slug: row.slug }
          });
          return {
            id: row.id,
            ownershipScope: row.ownership_scope,
            ownerUserId: row.owner_user_id,
            workspaceId: row.workspace_id,
            visibility: row.visibility,
            name: row.name,
            slug: row.slug,
            description: row.description,
            status: row.status,
            createdByUserId: row.created_by_user_id,
            effectiveRole: 'OWNER' as WorkspaceRole,
            createdAt: toIso(row.created_at),
            updatedAt: toIso(row.updated_at)
          } satisfies ProjectProjection;
        },
        { correlationId: ctx.requestId }
      );
      return { status: 201, body: { project } };
    }

    // Shared workspace project creation (Decision 2: OWNER + ADMIN ONLY)
    const workspaceId = parseUuidParam(
      typeof ctx.body.workspaceId === 'string' ? ctx.body.workspaceId : undefined,
      'workspaceId'
    );
    const visibility = ctx.body.visibility === 'private' ? 'private' : 'workspace';

    const project = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const wsRes = await client.query<{
          workspace_type: 'personal' | 'shared';
          role: WorkspaceRole;
        }>(
          `SELECT w.workspace_type, wm.role
           FROM workspaces w
           JOIN workspace_memberships wm ON wm.workspace_id = w.id AND wm.user_id = sp_current_user_uuid()
           WHERE w.id = $1`,
          [workspaceId]
        );
        const ws = wsRes.rows[0];
        if (!ws) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (ws.workspace_type !== 'shared') {
          throw new ApiError(
            400,
            'INVALID_PROJECT_SCOPE',
            'Workspace-scoped projects must belong to a shared workspace.'
          );
        }
        if (ws.role !== 'OWNER' && ws.role !== 'ADMIN') {
          throw new ApiError(
            403,
            'PROJECT_CREATION_FORBIDDEN',
            'Only workspace OWNER or ADMIN may create shared workspace projects.'
          );
        }

        const ins = await client.query<{
          id: string;
          ownership_scope: 'personal' | 'workspace';
          owner_user_id: string | null;
          workspace_id: string | null;
          visibility: 'private' | 'workspace';
          name: string;
          slug: string;
          description: string | null;
          status: 'active' | 'archived' | 'deleted';
          created_by_user_id: string;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `INSERT INTO projects
             (ownership_scope, owner_user_id, workspace_id, visibility, name, slug, description, created_by_user_id)
           VALUES ('workspace', NULL, $1, $2, $3, $4, $5, $6)
           RETURNING id, ownership_scope, owner_user_id, workspace_id, visibility, name, slug, description, status, created_by_user_id, created_at, updated_at`,
          [workspaceId, visibility, name, slug, description, identity.userId]
        );
        const row = ins.rows[0];

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId,
          projectId: row.id,
          action: 'project.created',
          resourceType: 'project',
          resourceId: row.id,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: { ownershipScope: 'workspace', slug: row.slug, visibility }
        });

        return {
          id: row.id,
          ownershipScope: row.ownership_scope,
          ownerUserId: row.owner_user_id,
          workspaceId: row.workspace_id,
          visibility: row.visibility,
          name: row.name,
          slug: row.slug,
          description: row.description,
          status: row.status,
          createdByUserId: row.created_by_user_id,
          effectiveRole: ws.role,
          createdAt: toIso(row.created_at),
          updatedAt: toIso(row.updated_at)
        } satisfies ProjectProjection;
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    return { status: 201, body: { project } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleGetProject(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const projectId = parseUuidParam(ctx.query.id, 'projectId');

    const project = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          ownership_scope: 'personal' | 'workspace';
          owner_user_id: string | null;
          workspace_id: string | null;
          visibility: 'private' | 'workspace';
          name: string;
          slug: string;
          description: string | null;
          status: 'active' | 'archived' | 'deleted';
          created_by_user_id: string;
          effective_role: WorkspaceRole;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT p.id, p.ownership_scope, p.owner_user_id, p.workspace_id, p.visibility,
                  p.name, p.slug, p.description, p.status, p.created_by_user_id,
                  CASE
                    WHEN p.ownership_scope = 'personal' AND p.owner_user_id = sp_current_user_uuid() THEN 'OWNER'
                    ELSE COALESCE(wm.role, pm.role, 'VIEWER')
                  END AS effective_role,
                  p.created_at, p.updated_at
           FROM projects p
           LEFT JOIN workspace_memberships wm ON wm.workspace_id = p.workspace_id AND wm.user_id = sp_current_user_uuid()
           LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = sp_current_user_uuid()
           WHERE p.id = $1 AND p.status <> 'deleted'`,
          [projectId]
        );
        const r = res.rows[0];
        if (!r) return null;
        return {
          id: r.id,
          ownershipScope: r.ownership_scope,
          ownerUserId: r.owner_user_id,
          workspaceId: r.workspace_id,
          visibility: r.visibility,
          name: r.name,
          slug: r.slug,
          description: r.description,
          status: r.status,
          createdByUserId: r.created_by_user_id,
          effectiveRole: r.effective_role,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at)
        } satisfies ProjectProjection;
      },
      { correlationId: ctx.requestId }
    );

    if (!project) {
      throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    }
    return { status: 200, body: { project } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleUpdateProject(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const projectId = parseUuidParam(ctx.query.id, 'projectId');

    if (
      ctx.body.ownershipScope !== undefined ||
      ctx.body.ownership_scope !== undefined ||
      ctx.body.ownerUserId !== undefined ||
      ctx.body.owner_user_id !== undefined ||
      ctx.body.workspaceId !== undefined ||
      ctx.body.workspace_id !== undefined ||
      ctx.body.status === 'deleted'
    ) {
      throw new ApiError(
        403,
        'PROTECTED_PROJECT_FIELD',
        'Protected project scope/ownership fields and soft-deletion must use dedicated endpoints.'
      );
    }

    const nextName =
      ctx.body.name !== undefined ? validateDisplayTitle(ctx.body.name, 'Project name') : undefined;
    const nextSlug =
      ctx.body.slug !== undefined ? validateSlugOrGenerate(ctx.body.slug, 'proj', 'proj') : undefined;
    const hasDesc = ctx.body.description !== undefined;
    const nextDesc = hasDesc
      ? typeof ctx.body.description === 'string'
        ? ctx.body.description.normalize('NFC').trim().slice(0, 1000) || null
        : null
      : undefined;
    const nextStatus =
      ctx.body.status === 'active' || ctx.body.status === 'archived'
        ? (ctx.body.status as 'active' | 'archived')
        : ctx.body.status !== undefined
          ? (() => {
              throw new ApiError(400, 'INVALID_STATUS', 'status must be active or archived.');
            })()
          : undefined;
    const nextVisibility =
      ctx.body.visibility === 'private' || ctx.body.visibility === 'workspace'
        ? (ctx.body.visibility as 'private' | 'workspace')
        : ctx.body.visibility !== undefined
          ? (() => {
              throw new ApiError(400, 'INVALID_VISIBILITY', 'visibility must be private or workspace.');
            })()
          : undefined;

    if (
      nextName === undefined &&
      nextSlug === undefined &&
      !hasDesc &&
      nextStatus === undefined &&
      nextVisibility === undefined
    ) {
      throw new ApiError(400, 'EMPTY_UPDATE', 'At least one updatable project field is required.');
    }

    const updated = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const curRes = await client.query<{
          id: string;
          ownership_scope: 'personal' | 'workspace';
          owner_user_id: string | null;
          workspace_id: string | null;
          status: 'active' | 'archived' | 'deleted';
          effective_role: WorkspaceRole;
        }>(
          `SELECT p.id, p.ownership_scope, p.owner_user_id, p.workspace_id, p.status,
                  CASE
                    WHEN p.ownership_scope = 'personal' AND p.owner_user_id = sp_current_user_uuid() THEN 'OWNER'
                    ELSE COALESCE(wm.role, pm.role, 'VIEWER')
                  END AS effective_role
           FROM projects p
           LEFT JOIN workspace_memberships wm ON wm.workspace_id = p.workspace_id AND wm.user_id = sp_current_user_uuid()
           LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = sp_current_user_uuid()
           WHERE p.id = $1 AND p.status <> 'deleted'
           FOR UPDATE OF p`,
          [projectId]
        );
        const cur = curRes.rows[0];
        if (!cur) return null;

        if (cur.effective_role !== 'OWNER' && cur.effective_role !== 'ADMIN') {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Only a project OWNER or ADMIN may update project settings or archive status.'
          );
        }
        if (cur.ownership_scope === 'personal' && nextVisibility === 'workspace') {
          throw new ApiError(400, 'PERSONAL_PROJECT_PRIVATE_ONLY', 'Personal projects must remain private.');
        }

        const updRes = await client.query<{
          id: string;
          ownership_scope: 'personal' | 'workspace';
          owner_user_id: string | null;
          workspace_id: string | null;
          visibility: 'private' | 'workspace';
          name: string;
          slug: string;
          description: string | null;
          status: 'active' | 'archived' | 'deleted';
          created_by_user_id: string;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `UPDATE projects
           SET name = COALESCE($2, name),
               slug = COALESCE($3, slug),
               description = CASE WHEN $4 THEN $5 ELSE description END,
               status = COALESCE($6, status),
               visibility = COALESCE($7, visibility),
               updated_at = NOW()
           WHERE id = $1
           RETURNING id, ownership_scope, owner_user_id, workspace_id, visibility, name, slug, description, status, created_by_user_id, created_at, updated_at`,
          [
            projectId,
            nextName ?? null,
            nextSlug ?? null,
            hasDesc,
            nextDesc ?? null,
            nextStatus ?? null,
            nextVisibility ?? null
          ]
        );
        const row = updRes.rows[0];

        await recordAuditLog(client, {
          actorUserId: identity.userId,
          workspaceId: row.workspace_id,
          projectId: row.id,
          action: nextStatus === 'archived' ? 'project.archived' : 'project.updated',
          resourceType: 'project',
          resourceId: row.id,
          correlationId: ctx.requestId,
          ipAddress: ctx.clientIp,
          metadata: { status: row.status, visibility: row.visibility }
        });

        return {
          id: row.id,
          ownershipScope: row.ownership_scope,
          ownerUserId: row.owner_user_id,
          workspaceId: row.workspace_id,
          visibility: row.visibility,
          name: row.name,
          slug: row.slug,
          description: row.description,
          status: row.status,
          createdByUserId: row.created_by_user_id,
          effectiveRole: cur.effective_role,
          createdAt: toIso(row.created_at),
          updatedAt: toIso(row.updated_at)
        } satisfies ProjectProjection;
      },
      { correlationId: ctx.requestId }
    );

    if (!updated) {
      throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    }
    return { status: 200, body: { project: updated } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

export async function handleArchiveProject(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  const archivedStatus = ctx.body.archived === false ? 'active' : 'archived';
  const patchedCtx: GatewayContext = {
    ...ctx,
    body: { status: archivedStatus }
  };
  return handleUpdateProject(patchedCtx, req, res, deps);
}

export async function handleDeleteProject(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db, { requireCsrf: true });
    const projectId = parseUuidParam(ctx.query.id, 'projectId');

    const deleted = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const visibleRes = await client.query<{ id: string }>(
          "SELECT id FROM projects WHERE id = $1 AND status <> 'deleted'",
          [projectId]
        );
        if ((visibleRes.rowCount ?? 0) === 0) {
          throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
        }
        return softDeleteProject(client, projectId);
      },
      { correlationId: ctx.requestId }
    );

    return { status: 200, body: deleted };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}

// ============================================================================
// Workspace Audit History
// ============================================================================

export async function handleListWorkspaceAuditLogs(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: WorkspaceServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuthSession(req, ctx, db);
    const workspaceId = parseUuidParam(ctx.query.id, 'workspaceId');
    const rawLimit = Number(Array.isArray(ctx.query.limit) ? ctx.query.limit[0] : ctx.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;

    const events = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const memberRes = await client.query<{ role: WorkspaceRole }>(
          'SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = sp_current_user_uuid()',
          [workspaceId]
        );
        const role = memberRes.rows[0]?.role;
        if (!role) {
          throw new ApiError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (role !== 'OWNER' && role !== 'ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'Only workspace OWNER or ADMIN may view workspace audit history.');
        }

        const res = await client.query<{
          id: string;
          actor_user_id: string | null;
          workspace_id: string | null;
          project_id: string | null;
          action: string;
          resource_type: string;
          resource_id: string | null;
          outcome: string;
          correlation_id: string | null;
          metadata_json: Record<string, unknown>;
          created_at: Date | string;
        }>(
          `SELECT id, actor_user_id, workspace_id, project_id, action, resource_type, resource_id, outcome, correlation_id, metadata_json, created_at
           FROM audit_logs
           WHERE workspace_id = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [workspaceId, limit]
        );
        return res.rows.map((r) => ({
          id: r.id,
          actorUserId: r.actor_user_id,
          workspaceId: r.workspace_id,
          projectId: r.project_id,
          action: r.action,
          resourceType: r.resource_type,
          resourceId: r.resource_id,
          outcome: r.outcome,
          correlationId: r.correlation_id,
          metadata: r.metadata_json,
          createdAt: toIso(r.created_at)
        }));
      },
      { workspaceId, correlationId: ctx.requestId }
    );

    return { status: 200, body: { events } };
  } catch (err) {
    mapKnownWorkspaceError(err);
  }
}
