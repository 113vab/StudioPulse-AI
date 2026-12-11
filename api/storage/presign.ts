import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { resolveAuthenticatedIdentity, runInAuthenticatedTenantTransaction } from '../_core/auth/context.ts';
import { assertValidCsrfRequest } from '../_core/auth/csrf.ts';
import { getGlobalPostgresDb } from '../_core/db/postgresDb.ts';
import { ApiError, withApiGateway, type GatewayContext } from '../_core/security/gateway.ts';
import { normalizeStorageKey } from '../_core/storage/objectStorage.ts';
import { S3CompatibleObjectStorageProvider, resolveS3StorageConfig } from '../_core/storage/s3ObjectStorage.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handlePresignStorageUrl(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse
) {
  const db = getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(503, 'BACKEND_UNAVAILABLE', 'PostgreSQL backend is required.');
  }
  const identity = await resolveAuthenticatedIdentity(req, {
    db,
    touch: false,
    correlationId: ctx.requestId
  });
  assertValidCsrfRequest(req, identity);

  const s3Cfg = resolveS3StorageConfig();
  if (!s3Cfg) {
    throw new ApiError(
      503,
      'CLOUD_STORAGE_NOT_CONFIGURED',
      'S3-compatible object storage environment variables are not configured.'
    );
  }

  const projectId = typeof ctx.body.projectId === 'string' ? ctx.body.projectId.trim() : '';
  if (!UUID_REGEX.test(projectId)) {
    throw new ApiError(400, 'INVALID_PROJECT_ID', 'projectId must be a valid UUID.');
  }

  const rawOp = typeof ctx.body.operation === 'string' ? ctx.body.operation.trim().toLowerCase() : 'upload';
  if (rawOp !== 'upload' && rawOp !== 'download') {
    throw new ApiError(400, 'INVALID_OPERATION', 'operation must be "upload" or "download".');
  }
  const operation = rawOp === 'download' ? 'GET' : 'PUT';

  const filename =
    typeof ctx.body.filename === 'string' && ctx.body.filename.trim()
      ? ctx.body.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
      : 'artifact.bin';
  const contentType =
    typeof ctx.body.contentType === 'string' && ctx.body.contentType.trim()
      ? ctx.body.contentType.trim().slice(0, 120)
      : 'application/octet-stream';
  const requestedExpires = Number(ctx.body.expiresInSec ?? 300);
  const expiresInSec = Number.isFinite(requestedExpires)
    ? Math.max(60, Math.min(900, Math.floor(requestedExpires)))
    : 300;
  const maxAllowedBytes = Math.max(1024, Number(process.env.MAX_UPLOAD_BYTES) || 100 * 1024 * 1024);
  const requestedBytes = Number(ctx.body.maxBytes ?? maxAllowedBytes);
  const maxBytes = Number.isFinite(requestedBytes) && requestedBytes > 0
    ? Math.min(maxAllowedBytes, Math.floor(requestedBytes))
    : maxAllowedBytes;

  let downloadKey: string | null = null;
  if (operation === 'GET') {
    if (typeof ctx.body.key !== 'string' || !ctx.body.key.trim()) {
      throw new ApiError(400, 'INVALID_STORAGE_KEY', 'A project-scoped object "key" is required for download presigning.');
    }
    try {
      downloadKey = normalizeStorageKey(ctx.body.key);
    } catch {
      throw new ApiError(400, 'INVALID_STORAGE_KEY', 'Malformed or unsafe storage key.');
    }
    if (!downloadKey.startsWith(`projects/${projectId}/`)) {
      throw new ApiError(
        400,
        'INVALID_STORAGE_KEY',
        'Download storage key must strictly belong to the requested project.'
      );
    }
  }

  const key =
    operation === 'GET'
      ? downloadKey!
      : `projects/${projectId}/uploads/${crypto.randomUUID()}-${filename}`;

  const intentResult = await runInAuthenticatedTenantTransaction(db, identity, async (client) => {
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
    if (operation === 'PUT' && !['OWNER', 'ADMIN', 'ANALYST'].includes(role)) {
      throw new ApiError(403, 'FORBIDDEN', 'Write permission required to presign upload URLs.');
    }

    if (operation === 'GET') {
      const owned = await client.query<{ found: number }>(
        `SELECT 1 AS found FROM dataset_versions WHERE project_id = $1 AND raw_storage_key = $2
         UNION ALL
         SELECT 1 AS found FROM video_assets WHERE project_id = $1 AND storage_key = $2
         UNION ALL
         SELECT 1 AS found FROM job_artifacts WHERE project_id = $1 AND storage_key = $2
         UNION ALL
         SELECT 1 AS found FROM storage_upload_intents WHERE project_id = $1 AND storage_key = $2 AND status IN ('pending', 'consumed')
         LIMIT 1`,
        [projectId, key]
      );
      if (owned.rowCount === 0) {
        throw new ApiError(
          404,
          'STORAGE_OBJECT_NOT_FOUND',
          'Requested object key is not registered to this project.'
        );
      }
      return { uploadIntentId: null };
    }

    const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();
    const ins = await client.query<{ id: string }>(
      `INSERT INTO storage_upload_intents
         (project_id, created_by_user_id, storage_key, filename, content_type, max_bytes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
       RETURNING id`,
      [projectId, identity.userId, key, filename, contentType, maxBytes, expiresAt]
    );
    return { uploadIntentId: ins.rows[0].id };
  });

  const provider = new S3CompatibleObjectStorageProvider(s3Cfg);
  const signed = provider.createPresignedUrl({
    method: operation,
    key,
    expiresInSec
  });
  return {
    status: 200,
    body: {
      presigned: signed,
      ...(intentResult.uploadIntentId ? { uploadIntentId: intentResult.uploadIntentId } : {})
    }
  };
}

export default withApiGateway(
  {
    methods: ['POST'],
    requireAuthIfConfigured: false,
    allowCredentials: true
  },
  (ctx, req, res) => handlePresignStorageUrl(ctx, req, res)
);
