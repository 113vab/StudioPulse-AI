import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { PoolClient } from 'pg';
import {
  resolveAuthenticatedIdentity,
  runInAuthenticatedTenantTransaction,
  type VerifiedUserIdentity
} from '../auth/context.ts';
import { assertValidCsrfRequest } from '../auth/csrf.ts';
import { inspectExternalVideoUrl } from '../connectors/inspector.ts';
import { connectorRegistry } from '../connectors/registry.ts';
import {
  runContentIntelligencePipeline,
  type ContentPipelineDependencies
} from '../content/contentPipeline.ts';
import { getGlobalPostgresDb, PostgresDatabaseError, type PostgresDatabase } from '../db/postgresDb.ts';
import { runSandboxedMediaPipeline, type MediaProcessorConfig } from '../media/mediaProcessor.ts';
import { computeSessionMetricsAndIncidents } from '../qoe/metricsEngine.ts';
import { ApiError, type GatewayContext } from '../security/gateway.ts';
import { CookieParseError } from '../security/httpSecurity.ts';
import { enqueueProjectJobInTx } from '../jobs/postgresWorker.ts';
import { type ObjectStorageProvider } from '../storage/objectStorage.ts';
import { resolveActiveObjectStorageProvider } from '../storage/s3ObjectStorage.ts';
import { materializeStorageObjectToTemp } from '../storage/tempObjectFiles.ts';
import type { ClientPlaybackEventInput, TelemetryCapabilityDeclaration, ValidatedPlaybackEvent } from '../../../src/types/qoe.ts';
import type { ContentAnalysisRecord, VideoAssetRecord, VideoInspectionResult, VideoSourceType } from '../../../src/types/video.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProjectVideoServiceDeps {
  db?: PostgresDatabase;
  storage?: ObjectStorageProvider;
  contentDeps?: ContentPipelineDependencies;
  mediaConfig?: Partial<MediaProcessorConfig>;
  fetchImpl?: typeof fetch;
}

function getDb(deps: ProjectVideoServiceDeps = {}): PostgresDatabase {
  const db = deps.db ?? getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(503, 'VIDEO_BACKEND_UNAVAILABLE', 'PostgreSQL backend is not configured.');
  }
  return db;
}

function getStorage(deps: ProjectVideoServiceDeps = {}): ObjectStorageProvider {
  return deps.storage ?? resolveActiveObjectStorageProvider();
}

function parseUuid(raw: unknown, field: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!UUID_REGEX.test(s)) {
    throw new ApiError(400, 'INVALID_UUID', `${field} must be a valid UUID.`);
  }
  return s;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function mapKnownVideoError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CookieParseError) throw new ApiError(400, err.code, err.message);
  if (err instanceof PostgresDatabaseError) {
    if (err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE') {
      throw new ApiError(403, 'FORBIDDEN', err.message);
    }
    if (err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION') {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Referenced project or video does not exist.');
    }
  }
  throw err;
}

async function requireAuth(
  req: VercelRequest,
  ctx: GatewayContext,
  db: PostgresDatabase,
  requireCsrf: boolean
): Promise<VerifiedUserIdentity> {
  const identity = await resolveAuthenticatedIdentity(req, {
    db,
    touch: false,
    correlationId: ctx.requestId
  });
  if (requireCsrf) assertValidCsrfRequest(req, identity);
  return identity;
}

async function assertProjectRole(
  client: PoolClient,
  projectId: string,
  allowedRoles: Array<'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER'>
): Promise<{ workspaceId: string | null; effectiveRole: string }> {
  const res = await client.query<{
    workspace_id: string | null;
    effective_role: string;
  }>(
    `SELECT p.workspace_id,
            CASE
              WHEN p.ownership_scope = 'personal' AND p.owner_user_id = sp_current_user_uuid() THEN 'OWNER'
              ELSE COALESCE(wm.role, pm.role, 'VIEWER')
            END AS effective_role
     FROM projects p
     LEFT JOIN workspace_memberships wm ON wm.workspace_id = p.workspace_id AND wm.user_id = sp_current_user_uuid()
     LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = sp_current_user_uuid()
     WHERE p.id = $1 AND p.status <> 'deleted'`,
    [projectId]
  );
  const row = res.rows[0];
  if (!row) throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  if (!allowedRoles.includes(row.effective_role as 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER')) {
    throw new ApiError(403, 'FORBIDDEN', `Role "${row.effective_role}" cannot perform this video action.`);
  }
  return { workspaceId: row.workspace_id, effectiveRole: row.effective_role };
}

function validateMp4MovSignature(buf: Buffer): { format: 'mp4' | 'mov'; majorBrand: string } {
  if (buf.length < 16 || buf.subarray(4, 8).toString('ascii') !== 'ftyp') {
    throw new ApiError(
      400,
      'INVALID_MEDIA_SIGNATURE',
      'Uploaded video must contain a valid ISO Base Media File Format (ftyp) header.'
    );
  }
  const brand = buf.subarray(8, 12).toString('ascii');
  return {
    format: brand === 'qt  ' ? 'mov' : 'mp4',
    majorBrand: brand
  };
}

function buildDefaultTelemetryCapability(sourceType: VideoSourceType): TelemetryCapabilityDeclaration {
  return {
    sourceType,
    mechanism: sourceType === 'youtube' ? 'youtube_iframe_api' : sourceType === 'vimeo' ? 'vimeo_player_sdk' : sourceType === 'twitch' ? 'twitch_embed_sdk' : 'html5_media_element',
    supportedEvents: [
      'player_ready',
      'play_requested',
      'playback_started',
      'first_frame',
      'buffering_start',
      'buffering_end',
      'quality_change',
      'playback_ended'
    ],
    supportedMetrics: [
      'playback_states',
      'startup_delay',
      'buffering_events',
      'buffering_duration',
      'quality_changes',
      'session_completion'
    ],
    unavailableMetrics: [
      'actual_bitrate',
      'network_throughput_kbps',
      'cdn_edge_node',
      'network_rtt_ms',
      'packet_loss_rate',
      'itu_p1203_official_mos'
    ],
    exposesBufferedRanges: sourceType === 'html5' || sourceType === 'local_upload' || sourceType === 'cloud_storage',
    exposesDroppedFrames: sourceType === 'html5' || sourceType === 'local_upload' || sourceType === 'cloud_storage',
    exposesQualityChanges: true,
    exposesBitrateKbps: sourceType === 'html5' || sourceType === 'local_upload',
    exposesBufferingEvents: true,
    limitations: [
      'Derived client telemetry QoE stability metrics are strictly separate from standardized ITU-T P.1203 MOS.'
    ]
  };
}

export async function handleListProjectVideos(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ProjectVideoServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const rawProjectId = Array.isArray(ctx.query.projectId) ? ctx.query.projectId[0] : ctx.query.projectId;
    const projectId = rawProjectId ? parseUuid(rawProjectId, 'projectId') : null;

    const videos = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          project_id: string;
          source_type: VideoSourceType;
          source_url: string | null;
          title: string;
          status: string;
          availability: string | null;
          accessible: boolean;
          auth_required: boolean;
          drm_protected: boolean;
          sha256: string | null;
          size_bytes: number | null;
          duration_sec: number | null;
          created_at: Date | string;
        }>(
          `SELECT id, project_id, source_type, source_url, title, status, availability,
                  accessible, auth_required, drm_protected, sha256, size_bytes, duration_sec, created_at
           FROM video_assets
           WHERE ($1::uuid IS NULL OR project_id = $1::uuid)
           ORDER BY created_at DESC`,
          [projectId]
        );
        return res.rows.map((r) => ({
          id: r.id,
          projectId: r.project_id,
          sourceType: r.source_type,
          sourceUrl: r.source_url,
          title: r.title,
          status: r.status,
          availability: r.availability,
          accessible: r.accessible,
          authRequired: r.auth_required,
          drmProtected: r.drm_protected,
          sha256: r.sha256,
          sizeBytes: r.size_bytes !== null ? Number(r.size_bytes) : null,
          durationSec: r.duration_sec !== null ? Number(r.duration_sec) : null,
          createdAt: toIso(r.created_at)
        }));
      },
      { correlationId: ctx.requestId }
    );

    return { status: 200, body: { videos } };
  } catch (err) {
    mapKnownVideoError(err);
  }
}

export async function handleIngestProjectVideo(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ProjectVideoServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const storage = getStorage(deps);
    const identity = await requireAuth(req, ctx, db, true);

    if (ctx.body.userConsent !== true) {
      throw new ApiError(
        400,
        'USER_CONSENT_REQUIRED',
        'Explicit userConsent: true is required before ingesting video sources.'
      );
    }

    const projectId = parseUuid(ctx.body.projectId, 'projectId');
    const sourceUrl = typeof ctx.body.sourceUrl === 'string' ? ctx.body.sourceUrl.trim() : '';
    const contentBase64 =
      typeof ctx.body.contentBase64 === 'string' ? ctx.body.contentBase64.trim() : '';
    const uploadIntentId = ctx.body.uploadIntentId ? parseUuid(ctx.body.uploadIntentId, 'uploadIntentId') : null;
    const requestedStorageKey =
      typeof ctx.body.storageKey === 'string' && ctx.body.storageKey.trim()
        ? ctx.body.storageKey.trim()
        : null;

    if (!sourceUrl && !contentBase64 && !(uploadIntentId && requestedStorageKey)) {
      throw new ApiError(
        400,
        'MISSING_VIDEO_SOURCE',
        'Provide sourceUrl (external/cloud), uploadIntentId+storageKey, or contentBase64 (local upload).'
      );
    }

    const videoAssetId = crypto.randomUUID();
    let sourceType: VideoSourceType = 'local_upload';
    let externalId: string | null = null;
    let title =
      typeof ctx.body.title === 'string' && ctx.body.title.trim().length > 0
        ? ctx.body.title.trim().slice(0, 180)
        : 'Untitled Video Asset';
    let status: VideoAssetRecord['status'] = 'upload_validated';
    let availability = 'supported';
    let accessible = true;
    let authRequired = false;
    let drmProtected = false;
    let storageKey: string | null = null;
    let sha256: string | null = null;
    let sizeBytes: number | null = null;
    let durationSec: number | null = null;
    let inspection: VideoInspectionResult;

    // Authorize project access BEFORE writing or reading storage
    let intentBuffer: Buffer | null = null;
    if (uploadIntentId && requestedStorageKey) {
      const intentMeta = await runInAuthenticatedTenantTransaction(db, identity, async (client) => {
        await assertProjectRole(client, projectId, ['OWNER', 'ADMIN', 'ANALYST']);
        const res = await client.query<{
          id: string;
          storage_key: string;
          filename: string;
          max_bytes: number;
          status: string;
          expires_at: Date | string;
        }>(
          `SELECT id, storage_key, filename, max_bytes, status, expires_at
           FROM storage_upload_intents
           WHERE id = $1 AND project_id = $2
           FOR UPDATE`,
          [uploadIntentId, projectId]
        );
        const intent = res.rows[0];
        if (!intent || intent.storage_key !== requestedStorageKey) {
          throw new ApiError(404, 'UPLOAD_INTENT_NOT_FOUND', 'Video upload intent not found for project.');
        }
        if (intent.status !== 'pending') {
          throw new ApiError(409, 'UPLOAD_INTENT_ALREADY_CONSUMED', 'Upload intent was already consumed.');
        }
        if (new Date(intent.expires_at).getTime() <= Date.now()) {
          await client.query("UPDATE storage_upload_intents SET status = 'expired' WHERE id = $1", [intent.id]);
          throw new ApiError(410, 'UPLOAD_INTENT_EXPIRED', 'Presigned upload intent has expired.');
        }
        await client.query(
          "UPDATE storage_upload_intents SET status = 'consumed', consumed_at = NOW() WHERE id = $1",
          [intent.id]
        );
        return intent;
      });
      const fetched = await storage.getObject(intentMeta.storage_key);
      if (!fetched) {
        throw new ApiError(404, 'STORAGE_OBJECT_NOT_FOUND', 'Uploaded video object missing in storage.');
      }
      if (fetched.length > Number(intentMeta.max_bytes)) {
        throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Uploaded video exceeds authorized maxBytes.');
      }
      intentBuffer = fetched;
      storageKey = intentMeta.storage_key;
    } else {
      await runInAuthenticatedTenantTransaction(db, identity, async (client) => {
        await assertProjectRole(client, projectId, ['OWNER', 'ADMIN', 'ANALYST']);
      });
    }

    if (contentBase64 || intentBuffer) {
      const buf = intentBuffer ?? Buffer.from(contentBase64, 'base64');
      const sig = validateMp4MovSignature(buf);
      sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      sizeBytes = buf.length;
      if (!storageKey) {
        storageKey = `projects/${projectId}/videos/${videoAssetId}/source.${sig.format}`;
        await storage.putObject({
          key: storageKey,
          body: buf,
          contentType: sig.format === 'mov' ? 'video/quicktime' : 'video/mp4'
        });
      }
      const localConn = connectorRegistry.get('local_upload');
      const localCapabilities = localConn!.descriptor;
      const localRuntimeStatus = {
        id: 'local_upload' as const,
        available: true,
        configured: true,
        degradedReasons: [],
        missingEnvVars: [],
        mediaPipelineReady: Boolean(process.env.GEMINI_API_KEY)
      };
      inspection = {
        inspectedAt: new Date().toISOString(),
        sourceType: 'local_upload',
        normalizedUrl: '',
        availability: 'supported',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title,
          mimeType: sig.format === 'mov' ? 'video/quicktime' : 'video/mp4',
          fileSizeBytes: sizeBytes,
          sourceMetadataMethod: 'client_upload'
        },
        capabilities: localCapabilities,
        runtimeStatus: localRuntimeStatus,
        limitations: [],
        warnings: [],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: false,
          ffmpegAvailable: false,
          message: `Validated ${sig.format.toUpperCase()} (${sig.majorBrand}) container signature.`
        }
      };
    } else {
      inspection = await inspectExternalVideoUrl({
        url: sourceUrl,
        fetchImpl: deps.fetchImpl
      });
      sourceType = inspection.sourceType;
      externalId = inspection.externalId ?? null;
      if (inspection.metadata.title) title = inspection.metadata.title;
      availability = inspection.availability;
      accessible = inspection.accessible;
      authRequired = inspection.authRequired;
      drmProtected = inspection.drmProtected;
      durationSec = inspection.metadata.durationSec ?? null;
      status = accessible ? 'inspected' : 'restricted';
    }

    const saved = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const proj = await assertProjectRole(client, projectId, ['OWNER', 'ADMIN', 'ANALYST']);

        const ins = await client.query<{ id: string; created_at: Date | string }>(
          `INSERT INTO video_assets
             (id, project_id, created_by_user_id, source_type, external_id, source_url, title,
              user_consent, status, availability, accessible, auth_required, drm_protected,
              storage_key, sha256, size_bytes, duration_sec, inspection_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb)
           RETURNING id, created_at`,
          [
            videoAssetId,
            projectId,
            identity.userId,
            sourceType,
            externalId,
            sourceUrl || null,
            title,
            status,
            availability,
            accessible,
            authRequired,
            drmProtected,
            storageKey,
            sha256,
            sizeBytes,
            durationSec,
            JSON.stringify(inspection)
          ]
        );

        await client.query(
          `INSERT INTO audit_logs
             (actor_user_id, workspace_id, project_id, action, resource_type, resource_id, outcome, correlation_id, metadata_json)
           VALUES ($1, $2, $3, 'video.ingested', 'video_asset', $4, 'success', $5, $6::jsonb)`,
          [
            identity.userId,
            proj.workspaceId,
            projectId,
            videoAssetId,
            ctx.requestId,
            JSON.stringify({ sourceType, accessible, sizeBytes })
          ]
        );

        return {
          id: ins.rows[0].id,
          projectId,
          sourceType,
          externalId,
          sourceUrl: sourceUrl || null,
          title,
          status,
          availability,
          accessible,
          sha256,
          sizeBytes,
          durationSec,
          inspection,
          createdAt: toIso(ins.rows[0].created_at)
        };
      },
      { correlationId: ctx.requestId }
    );

    return { status: 201, body: { video: saved } };
  } catch (err) {
    mapKnownVideoError(err);
  }
}

export async function handleGetProjectVideo(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ProjectVideoServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const videoId = parseUuid(ctx.query.id, 'videoId');
    const searchQuery =
      typeof ctx.query.q === 'string' && ctx.query.q.trim().length > 0
        ? ctx.query.q.trim().toLowerCase()
        : null;

    const payload = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const vRes = await client.query<{
          id: string;
          project_id: string;
          source_type: VideoSourceType;
          source_url: string | null;
          title: string;
          status: string;
          availability: string | null;
          accessible: boolean;
          sha256: string | null;
          size_bytes: number | null;
          duration_sec: number | null;
          inspection_json: VideoInspectionResult;
          probed_metadata_json: Record<string, unknown> | null;
          created_at: Date | string;
        }>(
          `SELECT id, project_id, source_type, source_url, title, status, availability,
                  accessible, sha256, size_bytes, duration_sec, inspection_json, probed_metadata_json, created_at
           FROM video_assets WHERE id = $1`,
          [videoId]
        );
        const v = vRes.rows[0];
        if (!v) return null;

        const caRes = await client.query<{
          id: string;
          status: string;
          capabilities_json: Record<string, unknown>;
          transcript_json: Array<{ text: string; startSec?: number; endSec?: number }>;
          ocr_detections_json: unknown[];
          visual_findings_json: unknown[];
          scenes_json: unknown[];
          chapters_json: unknown[];
          important_moments_json: unknown[];
          synthesis_json: Record<string, unknown>;
          limitations_json: string[];
          warnings_json: string[];
          analyzed_at: Date | string;
        }>(
          `SELECT id, status, capabilities_json, transcript_json, ocr_detections_json,
                  visual_findings_json, scenes_json, chapters_json, important_moments_json,
                  synthesis_json, limitations_json, warnings_json, analyzed_at
           FROM content_analyses
           WHERE project_id = $1 AND video_asset_id = $2
           ORDER BY analyzed_at DESC
           LIMIT 5`,
          [v.project_id, v.id]
        );

        const analyses = caRes.rows.map((a) => {
          const transcriptMatches = searchQuery
            ? (a.transcript_json ?? []).filter((seg) =>
                String(seg.text ?? '').toLowerCase().includes(searchQuery)
              )
            : [];
          return {
            id: a.id,
            status: a.status,
            capabilities: a.capabilities_json,
            transcript: a.transcript_json,
            ...(searchQuery ? { transcriptSearchMatches: transcriptMatches } : {}),
            ocrDetections: a.ocr_detections_json,
            visualFindings: a.visual_findings_json,
            scenes: a.scenes_json,
            chapters: a.chapters_json,
            importantMoments: a.important_moments_json,
            synthesis: a.synthesis_json,
            limitations: a.limitations_json,
            warnings: a.warnings_json,
            analyzedAt: toIso(a.analyzed_at)
          };
        });

        const sessRes = await client.query<{
          id: string;
          title: string;
          status: string;
          event_count: number;
          stability_score: number | null;
          rebuffer_ratio: number | null;
          qoe_metrics_json: Record<string, unknown> | null;
          created_at: Date | string;
        }>(
          `SELECT id, title, status, event_count, stability_score, rebuffer_ratio, qoe_metrics_json, created_at
           FROM playback_sessions
           WHERE project_id = $1 AND video_asset_id = $2
           ORDER BY created_at DESC
           LIMIT 10`,
          [v.project_id, v.id]
        );

        return {
          id: v.id,
          projectId: v.project_id,
          sourceType: v.source_type,
          sourceUrl: v.source_url,
          title: v.title,
          status: v.status,
          availability: v.availability,
          accessible: v.accessible,
          sha256: v.sha256,
          sizeBytes: v.size_bytes !== null ? Number(v.size_bytes) : null,
          durationSec: v.duration_sec !== null ? Number(v.duration_sec) : null,
          inspection: v.inspection_json,
          probedMetadata: v.probed_metadata_json,
          createdAt: toIso(v.created_at),
          analyses,
          playbackSessions: sessRes.rows.map((s) => ({
            id: s.id,
            title: s.title,
            status: s.status,
            eventCount: s.event_count,
            stabilityScore: s.stability_score,
            rebufferRatio: s.rebuffer_ratio,
            qoeMetrics: s.qoe_metrics_json,
            createdAt: toIso(s.created_at)
          }))
        };
      },
      { correlationId: ctx.requestId }
    );

    if (!payload) throw new ApiError(404, 'VIDEO_NOT_FOUND', 'Video asset not found.');
    return { status: 200, body: { video: payload } };
  } catch (err) {
    mapKnownVideoError(err);
  }
}

export async function executeProjectVideoAnalysis(params: {
  db: PostgresDatabase;
  userId: string;
  videoId: string;
  correlationId: string;
  options: {
    samplingIntervalSec?: number;
    maxFrames?: number;
    includeAudio?: boolean;
    includeScenes?: boolean;
    includeTranscription?: boolean;
    includeOcr?: boolean;
    includeVisualDetection?: boolean;
    includeChapters?: boolean;
    languageHint?: string;
    force?: boolean;
  };
  deps?: ProjectVideoServiceDeps;
}) {
  const deps = params.deps ?? {};
  const storage = getStorage(deps);
  const row = await params.db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        project_id: string;
        source_type: VideoSourceType;
        source_url: string | null;
        external_id: string | null;
        title: string;
        storage_key: string | null;
        inspection_json: VideoInspectionResult;
        created_at: Date | string;
      }>(
        `SELECT id, project_id, source_type, source_url, external_id, title, storage_key, inspection_json, created_at
         FROM video_assets WHERE id = $1`,
        [params.videoId]
      );
      const found = res.rows[0];
      if (!found) return null;
      await assertProjectRole(client, found.project_id, ['OWNER', 'ADMIN', 'ANALYST']);
      return found;
    },
    { correlationId: params.correlationId }
  );

  if (!row) throw new ApiError(404, 'VIDEO_NOT_FOUND', 'Video asset not found.');

  const assetRecord: VideoAssetRecord = {
    id: row.id,
    sourceType: row.source_type,
    externalId: row.external_id ?? undefined,
    sourceUrl: row.source_url ?? undefined,
    title: row.title,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.created_at),
    userConsent: true,
    status: 'processing',
    inspection: row.inspection_json
  };

  let mediaSummary;
  let mediaFailureReason: string | null = null;
  if (row.storage_key) {
    let tempObj: Awaited<ReturnType<typeof materializeStorageObjectToTemp>> = null;
    try {
      tempObj = await materializeStorageObjectToTemp(storage, row.storage_key);
      if (!tempObj) {
        mediaFailureReason = `Source media object "${row.storage_key}" was not found in configured storage.`;
      } else {
        mediaSummary = await runSandboxedMediaPipeline({
          videoId: row.id,
          jobId: params.correlationId,
          inputPath: tempObj.filePath,
          config: {
            ...(deps.mediaConfig ?? {}),
            storage
          }
        });
        assetRecord.probedMetadata = mediaSummary.probedMetadata ?? null;
      }
    } catch (err) {
      mediaFailureReason =
        err instanceof Error ? err.message : 'Sandboxed FFmpeg/FFprobe media processing failed.';
      mediaSummary = undefined;
    } finally {
      if (tempObj) {
        await tempObj.cleanup();
      }
    }
  }

  const analysis: ContentAnalysisRecord = await runContentIntelligencePipeline({
    asset: assetRecord,
    jobId: params.correlationId,
    mediaSummary,
    options: {
      analysisMode: 'full',
      samplingIntervalSec: params.options.samplingIntervalSec ?? 10,
      maxFrames: params.options.maxFrames ?? 8,
      includeAudio: params.options.includeAudio !== false,
      includeScenes: params.options.includeScenes !== false,
      includeTranscription: params.options.includeTranscription !== false,
      includeOcr: params.options.includeOcr !== false,
      includeVisualDetection: params.options.includeVisualDetection !== false,
      includeChapters: params.options.includeChapters !== false,
      languageHint: params.options.languageHint ?? 'en',
      force: params.options.force === true
    },
    deps: {
      storage,
      ...(deps.contentDeps ?? {})
    }
  });

  if (mediaFailureReason) {
    analysis.status = 'degraded';
    analysis.warnings = [
      ...analysis.warnings,
      `[MEDIA_PIPELINE_FAILED] ${mediaFailureReason}`
    ];
    analysis.limitations = [...analysis.limitations, `Media pipeline failure: ${mediaFailureReason}`];
  }

  const saved = await params.db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      const caIns = await client.query<{ id: string; analyzed_at: Date | string }>(
        `INSERT INTO content_analyses
           (project_id, video_asset_id, status, capabilities_json, transcript_json,
            ocr_detections_json, visual_findings_json, scenes_json, chapters_json,
            important_moments_json, synthesis_json, limitations_json, warnings_json)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb, $13::jsonb)
         RETURNING id, analyzed_at`,
        [
          row.project_id,
          row.id,
          analysis.status,
          JSON.stringify(analysis.capabilities),
          JSON.stringify(analysis.transcript),
          JSON.stringify(analysis.ocrDetections),
          JSON.stringify(analysis.visualFindings),
          JSON.stringify(analysis.scenes),
          JSON.stringify(analysis.chapters),
          JSON.stringify(analysis.importantMoments),
          JSON.stringify(analysis.synthesis),
          JSON.stringify(analysis.limitations),
          JSON.stringify(analysis.warnings)
        ]
      );

      const finalAssetStatus = mediaFailureReason && !mediaSummary ? 'failed' : analysis.status === 'degraded' ? 'degraded' : 'processed';
      await client.query(
        `UPDATE video_assets
         SET status = $2,
             probed_metadata_json = COALESCE($3::jsonb, probed_metadata_json),
             duration_sec = COALESCE($4, duration_sec),
             updated_at = NOW()
         WHERE id = $1`,
        [
          row.id,
          finalAssetStatus,
          assetRecord.probedMetadata ? JSON.stringify(assetRecord.probedMetadata) : null,
          assetRecord.probedMetadata?.durationSec ?? null
        ]
      );

      return {
        ...analysis,
        id: caIns.rows[0].id,
        analyzedAt: toIso(caIns.rows[0].analyzed_at)
      };
    },
    { correlationId: params.correlationId }
  );

  return {
    projectId: row.project_id,
    videoAssetId: row.id,
    mediaFailureReason,
    analysis: saved
  };
}

export async function handleAnalyzeProjectVideo(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ProjectVideoServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, true);
    const videoId = parseUuid(ctx.query.id, 'videoId');
    const options = {
      samplingIntervalSec:
        typeof ctx.body.samplingIntervalSec === 'number' ? ctx.body.samplingIntervalSec : 10,
      maxFrames: typeof ctx.body.maxFrames === 'number' ? ctx.body.maxFrames : 8,
      includeAudio: ctx.body.includeAudio !== false,
      includeScenes: ctx.body.includeScenes !== false,
      includeTranscription: ctx.body.includeTranscription !== false,
      includeOcr: ctx.body.includeOcr !== false,
      includeVisualDetection: ctx.body.includeVisualDetection !== false,
      includeChapters: ctx.body.includeChapters !== false,
      languageHint: typeof ctx.body.languageHint === 'string' ? ctx.body.languageHint : 'en',
      force: ctx.body.force === true
    };

    if (ctx.body.async === true) {
      const job = await runInAuthenticatedTenantTransaction(
        db,
        identity,
        async (client) => {
          const res = await client.query<{ project_id: string }>(
            'SELECT project_id FROM video_assets WHERE id = $1',
            [videoId]
          );
          const found = res.rows[0];
          if (!found) return null;
          await assertProjectRole(client, found.project_id, ['OWNER', 'ADMIN', 'ANALYST']);
          return enqueueProjectJobInTx(client, {
            projectId: found.project_id,
            userId: identity.userId,
            videoAssetId: videoId,
            jobType: 'content_analysis',
            idempotencyKey: ctx.idempotencyKey ?? null,
            correlationId: ctx.requestId,
            options
          });
        },
        { correlationId: ctx.requestId }
      );
      if (!job) throw new ApiError(404, 'VIDEO_NOT_FOUND', 'Video asset not found.');
      return { status: 202, body: { queued: true, job } };
    }

    const result = await executeProjectVideoAnalysis({
      db,
      userId: identity.userId,
      videoId,
      correlationId: ctx.requestId,
      options,
      deps
    });

    return { status: 200, body: { analysis: result.analysis } };
  } catch (err) {
    mapKnownVideoError(err);
  }
}

export async function handleRecordProjectQoESession(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ProjectVideoServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, true);

    const projectId = parseUuid(ctx.body.projectId, 'projectId');
    const videoAssetId = ctx.body.videoAssetId ? parseUuid(ctx.body.videoAssetId, 'videoAssetId') : null;
    const sourceType = (String(ctx.body.sourceType || 'html5').trim() as VideoSourceType);
    const title =
      typeof ctx.body.title === 'string' && ctx.body.title.trim().length > 0
        ? ctx.body.title.trim().slice(0, 160)
        : 'Playback QoE Session';
    const rawEvents = Array.isArray(ctx.body.events) ? (ctx.body.events as ClientPlaybackEventInput[]) : [];
    const caps = buildDefaultTelemetryCapability(sourceType);

    const sessionId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const validatedEvents: ValidatedPlaybackEvent[] = rawEvents.map((ev, idx) => ({
      ...ev,
      eventId: typeof ev.eventId === 'string' && ev.eventId ? ev.eventId : `ev-${idx + 1}`,
      sequenceIndex: idx + 1,
      receivedAt: nowIso,
      sourceType,
      collectionSource: caps.mechanism
    }));

    const computed = computeSessionMetricsAndIncidents({
      session: {
        id: sessionId,
        videoId: videoAssetId ?? undefined,
        sourceType,
        title,
        status: 'ended',
        createdAt: nowIso,
        updatedAt: nowIso,
        endedAt: nowIso,
        eventCount: validatedEvents.length,
        deduplicatedEventCount: validatedEvents.length,
        telemetryCapabilities: caps
      },
      events: validatedEvents,
      capabilities: caps
    });

    const stabilityScore = computed.metrics.studioPulseStabilityScore.value;
    const rebufferRatio =
      computed.metrics.rebufferRatio.status === 'measured'
        ? computed.metrics.rebufferRatio.value
        : null;

    const saved = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        await assertProjectRole(client, projectId, ['OWNER', 'ADMIN', 'ANALYST']);
        const ins = await client.query<{ id: string; created_at: Date | string }>(
          `INSERT INTO playback_sessions
             (id, project_id, created_by_user_id, video_asset_id, source_type, title,
              status, event_count, deduplicated_event_count, telemetry_capabilities_json,
              qoe_metrics_json, stability_score, rebuffer_ratio, ended_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'ended', $7, $7, $8::jsonb, $9::jsonb, $10, $11, NOW())
           RETURNING id, created_at`,
          [
            sessionId,
            projectId,
            identity.userId,
            videoAssetId,
            sourceType,
            title,
            validatedEvents.length,
            JSON.stringify(caps),
            JSON.stringify({
              metrics: computed.metrics,
              incidents: computed.incidents,
              warnings: computed.warnings,
              p1203SeparationNotice:
                'Derived client telemetry stability score is strictly distinct from standardized ITU-T P.1203 MOS.'
            }),
            stabilityScore,
            rebufferRatio
          ]
        );
        return {
          id: ins.rows[0].id,
          projectId,
          videoAssetId,
          sourceType,
          title,
          eventCount: validatedEvents.length,
          stabilityScore,
          rebufferRatio,
          metrics: computed.metrics,
          incidents: computed.incidents,
          warnings: computed.warnings,
          createdAt: toIso(ins.rows[0].created_at)
        };
      },
      { correlationId: ctx.requestId }
    );

    return { status: 201, body: { playbackSession: saved } };
  } catch (err) {
    mapKnownVideoError(err);
  }
}
