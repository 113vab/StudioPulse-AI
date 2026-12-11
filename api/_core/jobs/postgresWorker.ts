import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { PoolClient } from 'pg';
import {
  resolveAuthenticatedIdentity,
  runInAuthenticatedTenantTransaction,
  type VerifiedUserIdentity
} from '../auth/context.ts';
import { assertValidCsrfRequest } from '../auth/csrf.ts';
import { getGlobalPostgresDb, PostgresDatabaseError, type PostgresDatabase } from '../db/postgresDb.ts';
import { globalLogger } from '../observability/logger.ts';
import { ApiError, type GatewayContext } from '../security/gateway.ts';
import { CookieParseError } from '../security/httpSecurity.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ClaimedPostgresJob {
  jobId: string;
  projectId: string;
  createdByUserId: string | null;
  videoAssetId: string | null;
  datasetVersionId: string | null;
  jobType: string;
  options: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  correlationId: string | null;
}

export interface JobExecutionArtifact {
  artifactKind: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  timestampSec?: number;
  metadata?: Record<string, unknown>;
}

export type WorkerJobHandler = (
  job: ClaimedPostgresJob,
  db: PostgresDatabase
) => Promise<{
  status?: 'completed' | 'degraded';
  artifacts?: JobExecutionArtifact[];
}>;

function getDb(dbOverride?: PostgresDatabase): PostgresDatabase {
  const db = dbOverride ?? getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(503, 'JOB_BACKEND_UNAVAILABLE', 'PostgreSQL worker queue backend is unavailable.');
  }
  return db;
}

function parseUuid(raw: unknown, field: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!UUID_REGEX.test(s)) throw new ApiError(400, 'INVALID_UUID', `${field} must be a valid UUID.`);
  return s;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function mapKnownJobError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CookieParseError) throw new ApiError(400, err.code, err.message);
  if (err instanceof PostgresDatabaseError) {
    if (err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE') throw new ApiError(403, 'FORBIDDEN', err.message);
    if (err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION') {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Project or target resource not found.');
    }
  }
  throw err;
}

async function assertProjectRole(
  client: PoolClient,
  projectId: string,
  allowedRoles: Array<'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER'>
): Promise<string> {
  const res = await client.query<{ effective_role: string }>(
    `SELECT CASE
              WHEN p.ownership_scope = 'personal' AND p.owner_user_id = sp_current_user_uuid() THEN 'OWNER'
              ELSE COALESCE(wm.role, pm.role, 'VIEWER')
            END AS effective_role
     FROM projects p
     LEFT JOIN workspace_memberships wm ON wm.workspace_id = p.workspace_id AND wm.user_id = sp_current_user_uuid()
     LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = sp_current_user_uuid()
     WHERE p.id = $1 AND p.status <> 'deleted'`,
    [projectId]
  );
  const role = res.rows[0]?.effective_role;
  if (!role) throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  if (!allowedRoles.includes(role as 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER')) {
    throw new ApiError(403, 'FORBIDDEN', `Role "${role}" is not permitted for job execution.`);
  }
  return role;
}

export async function enqueueProjectJobInTx(
  client: PoolClient,
  params: {
    projectId: string;
    userId: string;
    jobType: string;
    videoAssetId?: string | null;
    datasetVersionId?: string | null;
    maxAttempts?: number;
    idempotencyKey?: string | null;
    correlationId?: string | null;
    options?: Record<string, unknown>;
  }
) {
  const maxAttempts = Math.max(1, Math.min(10, Math.floor(params.maxAttempts ?? 3)));
  const idem = params.idempotencyKey?.trim() || null;

  if (idem) {
    const existing = await client.query<{
      id: string;
      status: string;
      attempts: number;
      max_attempts: number;
      created_at: Date | string;
    }>(
      `SELECT id, status, attempts, max_attempts, created_at
       FROM jobs
       WHERE project_id = $1 AND job_type = $2 AND idempotency_key = $3`,
      [params.projectId, params.jobType, idem]
    );
    if (existing.rows[0]) {
      const r = existing.rows[0];
      return {
        id: r.id,
        projectId: params.projectId,
        jobType: params.jobType,
        status: r.status,
        attempts: r.attempts,
        maxAttempts: r.max_attempts,
        reusedIdempotent: true,
        createdAt: toIso(r.created_at)
      };
    }
  }

  const jobId = crypto.randomUUID();
  const ins = await client.query<{ id: string; created_at: Date | string }>(
    `INSERT INTO jobs
       (id, project_id, created_by_user_id, video_asset_id, dataset_version_id, job_type,
        status, progress_pct, stage, attempts, max_attempts, idempotency_key, correlation_id, options_json)
     VALUES ($1, $2, $3, $4, $5, $6, 'queued', 0, 'queued', 0, $7, $8, $9, $10::jsonb)
     RETURNING id, created_at`,
    [
      jobId,
      params.projectId,
      params.userId,
      params.videoAssetId ?? null,
      params.datasetVersionId ?? null,
      params.jobType,
      maxAttempts,
      idem,
      params.correlationId ?? null,
      JSON.stringify(params.options ?? {})
    ]
  );

  return {
    id: ins.rows[0].id,
    projectId: params.projectId,
    jobType: params.jobType,
    status: 'queued',
    attempts: 0,
    maxAttempts,
    reusedIdempotent: false,
    createdAt: toIso(ins.rows[0].created_at)
  };
}

export async function claimNextPostgresJob(
  db: PostgresDatabase,
  workerId: string,
  jobTypes?: string[],
  leaseSeconds = 120
): Promise<ClaimedPostgresJob | null> {
  const clampedLease = Math.max(10, Math.min(3600, Math.floor(leaseSeconds)));
  return db.withTransaction(async (client) => {
    const res = await client.query<{
      job_id: string;
      project_id: string;
      created_by_user_id: string | null;
      video_asset_id: string | null;
      dataset_version_id: string | null;
      job_type: string;
      options_json: Record<string, unknown>;
      attempts: number;
      max_attempts: number;
      correlation_id: string | null;
    }>('SELECT * FROM sp_worker_claim_next_job($1, $2, $3)', [
      workerId,
      jobTypes ?? null,
      clampedLease
    ]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      jobId: r.job_id,
      projectId: r.project_id,
      createdByUserId: r.created_by_user_id,
      videoAssetId: r.video_asset_id,
      datasetVersionId: r.dataset_version_id,
      jobType: r.job_type,
      options: r.options_json ?? {},
      attempts: r.attempts,
      maxAttempts: r.max_attempts,
      correlationId: r.correlation_id
    };
  });
}

export async function renewPostgresJobLease(
  db: PostgresDatabase,
  params: {
    jobId: string;
    workerId: string;
    attemptNumber: number;
    leaseSeconds?: number;
  }
): Promise<boolean> {
  const clampedLease = Math.max(10, Math.min(3600, Math.floor(params.leaseSeconds ?? 120)));
  return db.withTransaction(async (client) => {
    const res = await client.query<{ renewed: boolean }>(
      'SELECT sp_worker_renew_lease($1, $2, $3, $4) AS renewed',
      [params.jobId, params.workerId, params.attemptNumber, clampedLease]
    );
    return res.rows[0]?.renewed === true;
  });
}

export async function completePostgresJob(
  db: PostgresDatabase,
  params: {
    jobId: string;
    workerId: string;
    attemptNumber: number;
    status: 'completed' | 'degraded' | 'failed';
    errorCode?: string;
    errorMessage?: string;
    artifacts?: JobExecutionArtifact[];
  }
) {
  return db.withTransaction(async (client) => {
    const res = await client.query<{
      job_id: string;
      final_status: string;
      attempts: number;
      max_attempts: number;
      dead_lettered: boolean;
    }>(
      'SELECT * FROM sp_worker_complete_job($1, $2, $3, $4, $5, $6, $7::jsonb)',
      [
        params.jobId,
        params.workerId,
        params.attemptNumber,
        params.status,
        params.errorCode ?? null,
        params.errorMessage ?? null,
        JSON.stringify(params.artifacts ?? [])
      ]
    );
    return res.rows[0];
  });
}

export class PostgresWorkerRunner {
  private readonly workerId: string;
  private readonly db: PostgresDatabase;
  private readonly leaseSeconds: number;
  private readonly handlers = new Map<string, WorkerJobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(workerId: string, db?: PostgresDatabase, options: { leaseSeconds?: number } = {}) {
    this.workerId = workerId;
    this.db = getDb(db);
    this.leaseSeconds = Math.max(10, Math.min(3600, Math.floor(options.leaseSeconds ?? 120)));
  }

  registerHandler(jobType: string, handler: WorkerJobHandler): void {
    this.handlers.set(jobType, handler);
  }

  async processOne(): Promise<{
    claimed: boolean;
    jobId?: string;
    finalStatus?: string;
    deadLettered?: boolean;
  }> {
    const supportedTypes = Array.from(this.handlers.keys());
    if (supportedTypes.length === 0) return { claimed: false };

    const job = await claimNextPostgresJob(this.db, this.workerId, supportedTypes, this.leaseSeconds);
    if (!job) return { claimed: false };

    const handler = this.handlers.get(job.jobType);
    if (!handler) {
      const done = await completePostgresJob(this.db, {
        jobId: job.jobId,
        workerId: this.workerId,
        attemptNumber: job.attempts,
        status: 'failed',
        errorCode: 'MISSING_JOB_HANDLER',
        errorMessage: `No registered worker handler for jobType "${job.jobType}".`
      });
      return {
        claimed: true,
        jobId: job.jobId,
        finalStatus: done.final_status,
        deadLettered: done.dead_lettered
      };
    }

    const heartbeatMs = Math.max(3000, Math.floor((this.leaseSeconds * 1000) / 3));
    const heartbeat = setInterval(() => {
      void renewPostgresJobLease(this.db, {
        jobId: job.jobId,
        workerId: this.workerId,
        attemptNumber: job.attempts,
        leaseSeconds: this.leaseSeconds
      }).catch(() => undefined);
    }, heartbeatMs);

    try {
      const result = await handler(job, this.db);
      const done = await completePostgresJob(this.db, {
        jobId: job.jobId,
        workerId: this.workerId,
        attemptNumber: job.attempts,
        status: result.status ?? 'completed',
        artifacts: result.artifacts
      });
      return {
        claimed: true,
        jobId: job.jobId,
        finalStatus: done.final_status,
        deadLettered: done.dead_lettered
      };
    } catch (err) {
      const done = await completePostgresJob(this.db, {
        jobId: job.jobId,
        workerId: this.workerId,
        attemptNumber: job.attempts,
        status: 'failed',
        errorCode: 'WORKER_EXECUTION_ERROR',
        errorMessage: err instanceof Error ? err.message : 'Worker job execution failed'
      });
      return {
        claimed: true,
        jobId: job.jobId,
        finalStatus: done.final_status,
        deadLettered: done.dead_lettered
      };
    } finally {
      clearInterval(heartbeat);
    }
  }

  start(pollIntervalMs = 2000): void {
    if (this.running) return;
    this.running = true;
    const tick = async () => {
      if (!this.running) return;
      try {
        while (this.running) {
          const res = await this.processOne();
          if (!res.claimed) break;
        }
      } catch (err) {
        globalLogger.error('postgres_worker.poll_error', {
          details: { workerId: this.workerId, message: err instanceof Error ? err.message : 'unknown' }
        });
      }
      if (this.running) {
        this.timer = setTimeout(tick, pollIntervalMs);
      }
    };
    this.timer = setTimeout(tick, 50);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

export async function handleProjectJobs(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: { db?: PostgresDatabase } = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps.db);
    const isPost = ctx.method === 'POST';
    const identity: VerifiedUserIdentity = await resolveAuthenticatedIdentity(req, {
      db,
      touch: false,
      correlationId: ctx.requestId
    });
    if (isPost) assertValidCsrfRequest(req, identity);

    if (isPost) {
      const projectId = parseUuid(ctx.body.projectId, 'projectId');
      const jobType =
        typeof ctx.body.jobType === 'string' && ctx.body.jobType.trim().length > 0
          ? ctx.body.jobType.trim().slice(0, 80)
          : '';
      if (!jobType) throw new ApiError(400, 'INVALID_JOB_TYPE', 'jobType is required.');

      const job = await runInAuthenticatedTenantTransaction(
        db,
        identity,
        async (client) => {
          await assertProjectRole(client, projectId, ['OWNER', 'ADMIN', 'ANALYST']);
          return enqueueProjectJobInTx(client, {
            projectId,
            userId: identity.userId,
            jobType,
            videoAssetId: ctx.body.videoAssetId ? parseUuid(ctx.body.videoAssetId, 'videoAssetId') : null,
            datasetVersionId: ctx.body.datasetVersionId
              ? parseUuid(ctx.body.datasetVersionId, 'datasetVersionId')
              : null,
            maxAttempts: typeof ctx.body.maxAttempts === 'number' ? ctx.body.maxAttempts : 3,
            idempotencyKey: typeof ctx.body.idempotencyKey === 'string' ? ctx.body.idempotencyKey : null,
            correlationId: ctx.requestId,
            options:
              ctx.body.options && typeof ctx.body.options === 'object'
                ? (ctx.body.options as Record<string, unknown>)
                : {}
          });
        },
        { correlationId: ctx.requestId }
      );
      return { status: 201, body: { job } };
    }

    const rawProjId = Array.isArray(ctx.query.projectId) ? ctx.query.projectId[0] : ctx.query.projectId;
    const projectId = rawProjId ? parseUuid(rawProjId, 'projectId') : null;
    const jobs = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          project_id: string;
          job_type: string;
          status: string;
          stage: string;
          attempts: number;
          max_attempts: number;
          error_code: string | null;
          error_message: string | null;
          created_at: Date | string;
        }>(
          `SELECT id, project_id, job_type, status, stage, attempts, max_attempts, error_code, error_message, created_at
           FROM jobs
           WHERE ($1::uuid IS NULL OR project_id = $1::uuid)
           ORDER BY created_at DESC LIMIT 30`,
          [projectId]
        );
        return res.rows.map((r) => ({
          id: r.id,
          projectId: r.project_id,
          jobType: r.job_type,
          status: r.status,
          stage: r.stage,
          attempts: r.attempts,
          maxAttempts: r.max_attempts,
          errorCode: r.error_code,
          errorMessage: r.error_message,
          createdAt: toIso(r.created_at)
        }));
      },
      { correlationId: ctx.requestId }
    );
    return { status: 200, body: { jobs } };
  } catch (err) {
    mapKnownJobError(err);
  }
}

export async function handleCancelProjectJob(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: { db?: PostgresDatabase } = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps.db);
    const identity = await resolveAuthenticatedIdentity(req, {
      db,
      touch: false,
      correlationId: ctx.requestId
    });
    assertValidCsrfRequest(req, identity);
    const jobId = parseUuid(ctx.query.id, 'jobId');

    const cancelled = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const row = await client.query<{ id: string; project_id: string; status: string }>(
          'SELECT id, project_id, status FROM jobs WHERE id = $1 FOR UPDATE',
          [jobId]
        );
        const job = row.rows[0];
        if (!job) return null;
        await assertProjectRole(client, job.project_id, ['OWNER', 'ADMIN', 'ANALYST']);
        const upd = await client.query<{ id: string; status: string }>(
          `UPDATE jobs
           SET status = 'cancelled', stage = 'cancelled', locked_by = NULL, updated_at = NOW()
           WHERE id = $1 AND status IN ('queued', 'processing')
           RETURNING id, status`,
          [jobId]
        );
        return upd.rows[0] ?? { id: job.id, status: job.status };
      },
      { correlationId: ctx.requestId }
    );
    if (!cancelled) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job not found.');
    return { status: 200, body: { job: cancelled } };
  } catch (err) {
    mapKnownJobError(err);
  }
}
