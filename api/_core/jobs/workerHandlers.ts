import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { PostgresDatabase } from '../db/postgresDb.ts';
import { type DatasetSourceType } from '../data/datasetIngestor.ts';
import {
  executeAnalyticalComputation,
  ingestDatasetBufferWithParquetSupport,
  type DatasetAnalysisType
} from '../data/datasetService.ts';
import { executeProjectInvestigation } from '../investigator/investigatorService.ts';
import { type ContentPipelineDependencies } from '../content/contentPipeline.ts';
import { type MediaProcessorConfig, runSandboxedMediaPipeline } from '../media/mediaProcessor.ts';
import { createProjectReportSnapshotInTx, type ReportSnapshotContent } from '../reporting/reportService.ts';
import { type ObjectStorageProvider } from '../storage/objectStorage.ts';
import { resolveActiveObjectStorageProvider } from '../storage/s3ObjectStorage.ts';
import { materializeStorageObjectToTemp } from '../storage/tempObjectFiles.ts';
import { executeProjectVideoAnalysis } from '../video/projectVideoService.ts';
import {
  type ClaimedPostgresJob,
  type JobExecutionArtifact,
  type PostgresWorkerRunner
} from './postgresWorker.ts';
import { runPythonAnalyticsWorker } from './pythonAnalyticsClient.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProductionWorkerDeps {
  storage?: ObjectStorageProvider;
  mediaConfig?: Partial<MediaProcessorConfig>;
  contentDeps?: ContentPipelineDependencies;
  fetchImpl?: typeof fetch;
}

function assertJobUserId(job: ClaimedPostgresJob): string {
  if (!job.createdByUserId || !UUID_REGEX.test(job.createdByUserId)) {
    throw new Error(`Worker job ${job.jobId} is missing an authenticated createdByUserId.`);
  }
  return job.createdByUserId;
}

async function assertWorkerProjectAccess(client: PoolClient, projectId: string): Promise<void> {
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
  if (!role) {
    throw new Error(`Project ${projectId} not found or inaccessible to job owner.`);
  }
  if (!['OWNER', 'ADMIN', 'ANALYST'].includes(role)) {
    throw new Error(`Role "${role}" is no longer permitted to execute project job ${projectId}.`);
  }
}

async function resolveVerifiedDatasetSource(
  db: PostgresDatabase,
  userId: string,
  job: ClaimedPostgresJob
): Promise<{
  datasetId: string;
  versionId: string;
  sourceType: DatasetSourceType;
  rawStorageKey: string;
  originalFilename: string | null;
}> {
  const optVersionId =
    typeof job.options.datasetVersionId === 'string' && UUID_REGEX.test(job.options.datasetVersionId)
      ? job.options.datasetVersionId
      : job.datasetVersionId;
  const optDatasetId =
    typeof job.options.datasetId === 'string' && UUID_REGEX.test(job.options.datasetId)
      ? job.options.datasetId
      : null;

  return db.withTenantTransaction({ userId }, async (client) => {
    await assertWorkerProjectAccess(client, job.projectId);

    const res = optVersionId
      ? await client.query<{
          dataset_id: string;
          version_id: string;
          source_type: DatasetSourceType;
          raw_storage_key: string;
          original_filename: string | null;
        }>(
          `SELECT d.id AS dataset_id, dv.id AS version_id, d.source_type, dv.raw_storage_key, dv.original_filename
           FROM dataset_versions dv
           JOIN datasets d ON d.id = dv.dataset_id AND d.project_id = dv.project_id
           WHERE dv.id = $1 AND dv.project_id = $2`,
          [optVersionId, job.projectId]
        )
      : await client.query<{
          dataset_id: string;
          version_id: string;
          source_type: DatasetSourceType;
          raw_storage_key: string;
          original_filename: string | null;
        }>(
          `SELECT d.id AS dataset_id, dv.id AS version_id, d.source_type, dv.raw_storage_key, dv.original_filename
           FROM datasets d
           JOIN dataset_versions dv ON dv.id = d.latest_version_id AND dv.project_id = d.project_id
           WHERE d.project_id = $1 AND ($2::uuid IS NULL OR d.id = $2::uuid)
           ORDER BY d.created_at DESC
           LIMIT 1`,
          [job.projectId, optDatasetId]
        );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`No accessible dataset version found for project ${job.projectId}.`);
    }
    return {
      datasetId: row.dataset_id,
      versionId: row.version_id,
      sourceType: row.source_type,
      rawStorageKey: row.raw_storage_key,
      originalFilename: row.original_filename
    };
  });
}

async function uploadJsonArtifact(
  storage: ObjectStorageProvider,
  params: {
    projectId: string;
    jobId: string;
    filename: string;
    artifactKind: string;
    payload: unknown;
    metadata?: Record<string, unknown>;
  }
): Promise<JobExecutionArtifact> {
  const buf = Buffer.from(JSON.stringify(params.payload, null, 2), 'utf8');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const storageKey = `projects/${params.projectId}/jobs/${params.jobId}/${params.filename}`;
  await storage.putObject({
    key: storageKey,
    body: buf,
    contentType: 'application/json'
  });
  return {
    artifactKind: params.artifactKind,
    storageKey,
    mimeType: 'application/json',
    sizeBytes: buf.length,
    sha256,
    metadata: params.metadata
  };
}

export function registerProductionWorkerHandlers(
  runner: PostgresWorkerRunner,
  deps: ProductionWorkerDeps = {}
): void {
  const getStorage = () => deps.storage ?? resolveActiveObjectStorageProvider();

  runner.registerHandler('dataset_profile', async (job, db) => {
    const userId = assertJobUserId(job);
    const storage = getStorage();
    const src = await resolveVerifiedDatasetSource(db, userId, job);
    if (src.sourceType !== 'csv' && src.sourceType !== 'xlsx' && src.sourceType !== 'json' && src.sourceType !== 'parquet') {
      throw new Error(`dataset_profile job does not support sourceType "${src.sourceType}".`);
    }

    const tempObj = await materializeStorageObjectToTemp(storage, src.rawStorageKey, {
      extensionHint: `.${src.sourceType}`
    });
    if (!tempObj) {
      throw new Error(`Dataset source object "${src.rawStorageKey}" not found in storage.`);
    }

    try {
      const pyRes = await runPythonAnalyticsWorker({
        filePath: tempObj.filePath,
        sourceType: src.sourceType,
        analysisType: 'profile'
      });

      let profilePayload: Record<string, unknown>;
      let engineUsed: string;

      if (pyRes.ok) {
        engineUsed = pyRes.engine;
        profilePayload = {
          engine: engineUsed,
          rowCount: pyRes.rowCount,
          columnCount: pyRes.columnCount,
          columns: pyRes.columns,
          warnings: []
        };
      } else {
        const pyErr = 'error' in pyRes ? pyRes.error : 'Unknown Python worker failure';
        if (src.sourceType === 'parquet') {
          throw new Error(`Parquet profiling requires Python/DuckDB analytics worker: ${pyErr}`);
        }
        const rawBuf = await storage.getObject(src.rawStorageKey);
        if (!rawBuf) {
          throw new Error(`Dataset buffer "${src.rawStorageKey}" vanished before TypeScript fallback.`);
        }
        const ingested = await ingestDatasetBufferWithParquetSupport(rawBuf, {
          sourceType: src.sourceType,
          filename: src.originalFilename ?? undefined
        });
        engineUsed = 'studiopulse_ts_ingestor_v1';
        profilePayload = {
          engine: engineUsed,
          rowCount: ingested.rowCount,
          columnCount: ingested.columnCount,
          duplicateRowCount: ingested.duplicateRowCount,
          columns: ingested.columns,
          warnings: [...ingested.warnings, { code: 'PYTHON_WORKER_UNAVAILABLE', message: pyErr }]
        };
      }

      const runId = crypto.randomUUID();
      await db.withTenantTransaction({ userId }, async (client) => {
        await assertWorkerProjectAccess(client, job.projectId);
        await client.query(
          `UPDATE dataset_versions
           SET row_count = COALESCE($2, row_count),
               column_count = COALESCE($3, column_count),
               profile_summary_json = jsonb_set(COALESCE(profile_summary_json, '{}'::jsonb), '{workerProfile}', $4::jsonb)
           WHERE id = $1 AND project_id = $5`,
          [
            src.versionId,
            Number(profilePayload.rowCount ?? 0),
            Number(profilePayload.columnCount ?? 0),
            JSON.stringify(profilePayload),
            job.projectId
          ]
        );
        await client.query(
          `INSERT INTO analysis_runs
             (id, project_id, dataset_version_id, created_by_user_id, run_type, engine, status,
              parameters_json, metrics_summary_json, results_json, warnings_json, completed_at)
           VALUES ($1, $2, $3, $4, 'dataset_profile', $5, 'completed', $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, NOW())`,
          [
            runId,
            job.projectId,
            src.versionId,
            userId,
            engineUsed,
            JSON.stringify(job.options),
            JSON.stringify({
              rowCount: profilePayload.rowCount,
              columnCount: profilePayload.columnCount
            }),
            JSON.stringify(profilePayload),
            JSON.stringify(profilePayload.warnings ?? [])
          ]
        );
      });

      const artifact = await uploadJsonArtifact(storage, {
        projectId: job.projectId,
        jobId: job.jobId,
        filename: 'dataset_profile.json',
        artifactKind: 'dataset_profile_report',
        payload: { analysisRunId: runId, ...profilePayload },
        metadata: { engine: engineUsed, datasetId: src.datasetId, versionId: src.versionId }
      });
      return { status: 'completed', artifacts: [artifact] };
    } finally {
      await tempObj.cleanup();
    }
  });

  const runDatasetAnalysisJob = async (
    job: ClaimedPostgresJob,
    db: PostgresDatabase,
    defaultType: DatasetAnalysisType
  ) => {
    const userId = assertJobUserId(job);
    const storage = getStorage();
    const src = await resolveVerifiedDatasetSource(db, userId, job);
    if (src.sourceType !== 'csv' && src.sourceType !== 'xlsx' && src.sourceType !== 'json' && src.sourceType !== 'parquet') {
      throw new Error(`Dataset analysis worker does not support sourceType "${src.sourceType}".`);
    }
    const requestedType =
      (typeof job.options.analysisType === 'string'
        ? (job.options.analysisType.trim() as DatasetAnalysisType)
        : defaultType);

    const tempObj = await materializeStorageObjectToTemp(storage, src.rawStorageKey, {
      extensionHint: `.${src.sourceType}`
    });
    if (!tempObj) {
      throw new Error(`Dataset source object "${src.rawStorageKey}" not found in storage.`);
    }

    try {
      const pyAnalysisType =
        requestedType === 'clustering'
          ? 'clustering'
          : requestedType === 'correlation'
            ? 'correlation'
            : requestedType === 'ols_regression'
              ? 'regression'
              : requestedType === 'time_series'
                ? 'mann_kendall'
                : requestedType === 'anomaly_detection'
                  ? 'anomaly_detection'
                  : 'profile';

      const pyRes = await runPythonAnalyticsWorker({
        filePath: tempObj.filePath,
        sourceType: src.sourceType,
        analysisType: pyAnalysisType,
        targetColumn: typeof job.options.targetColumn === 'string' ? job.options.targetColumn : undefined,
        valueColumn: typeof job.options.valueColumn === 'string' ? job.options.valueColumn : undefined,
        featureColumns: Array.isArray(job.options.featureColumns)
          ? (job.options.featureColumns.filter((c): c is string => typeof c === 'string'))
          : undefined,
        clusters: typeof job.options.clusters === 'number' ? job.options.clusters : undefined,
        includeSampleRows: src.sourceType === 'parquet'
      });

      const pyFailureMsg = 'error' in pyRes ? pyRes.error : null;
      if (pyFailureMsg && src.sourceType === 'parquet') {
        throw new Error(`Parquet analysis requires DuckDB/Polars Python worker: ${pyFailureMsg}`);
      }

      const rawBuf = await storage.getObject(src.rawStorageKey);
      if (!rawBuf) {
        throw new Error(`Dataset source object "${src.rawStorageKey}" vanished.`);
      }
      const ingested = await ingestDatasetBufferWithParquetSupport(rawBuf, {
        sourceType: src.sourceType,
        filename: src.originalFilename ?? undefined
      });
      const tsComputed = executeAnalyticalComputation(ingested, {
        analysisType: requestedType,
        targetColumn: typeof job.options.targetColumn === 'string' ? job.options.targetColumn : undefined,
        featureColumns: Array.isArray(job.options.featureColumns)
          ? (job.options.featureColumns.filter((c): c is string => typeof c === 'string'))
          : undefined,
        groupColumn: typeof job.options.groupColumn === 'string' ? job.options.groupColumn : undefined,
        valueColumn: typeof job.options.valueColumn === 'string' ? job.options.valueColumn : undefined,
        timeColumn: typeof job.options.timeColumn === 'string' ? job.options.timeColumn : undefined,
        clusters: typeof job.options.clusters === 'number' ? job.options.clusters : undefined,
        horizon: typeof job.options.horizon === 'number' ? job.options.horizon : undefined
      });

      const finalEngine = pyRes.ok ? `${pyRes.engine}+${tsComputed.engine}` : tsComputed.engine;
      const finalResults = pyRes.ok
        ? { ...tsComputed.results, pythonEngineOutput: pyRes }
        : tsComputed.results;
      const warnings = pyRes.ok
        ? tsComputed.warnings
        : [...tsComputed.warnings, `Python scientific worker fallback reason: ${pyFailureMsg}`];

      const runId = crypto.randomUUID();
      await db.withTenantTransaction({ userId }, async (client) => {
        await assertWorkerProjectAccess(client, job.projectId);
        await client.query(
          `INSERT INTO analysis_runs
             (id, project_id, dataset_version_id, created_by_user_id, run_type, engine, status,
              parameters_json, metrics_summary_json, results_json, warnings_json, completed_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'completed', $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, NOW())`,
          [
            runId,
            job.projectId,
            src.versionId,
            userId,
            requestedType,
            finalEngine,
            JSON.stringify(job.options),
            JSON.stringify(tsComputed.metricsSummary),
            JSON.stringify(finalResults),
            JSON.stringify(warnings)
          ]
        );
      });

      const artifact = await uploadJsonArtifact(storage, {
        projectId: job.projectId,
        jobId: job.jobId,
        filename: `${job.jobType}_result.json`,
        artifactKind: `${job.jobType}_output`,
        payload: { analysisRunId: runId, engine: finalEngine, results: finalResults, warnings },
        metadata: { engine: finalEngine, datasetId: src.datasetId }
      });
      return { status: 'completed' as const, artifacts: [artifact] };
    } finally {
      await tempObj.cleanup();
    }
  };

  runner.registerHandler('statistical_analysis', (job, db) =>
    runDatasetAnalysisJob(job, db, 'comprehensive')
  );

  runner.registerHandler('ml_analysis', (job, db) =>
    runDatasetAnalysisJob(job, db, 'predictive_model')
  );

  runner.registerHandler('media_ingestion', async (job, db) => {
    const userId = assertJobUserId(job);
    const storage = getStorage();
    const videoId =
      job.videoAssetId ||
      (typeof job.options.videoAssetId === 'string' && UUID_REGEX.test(job.options.videoAssetId)
        ? job.options.videoAssetId
        : null);
    if (!videoId) {
      throw new Error('media_ingestion job requires a valid videoAssetId.');
    }

    const row = await db.withTenantTransaction({ userId }, async (client) => {
      await assertWorkerProjectAccess(client, job.projectId);
      const res = await client.query<{ storage_key: string | null; title: string }>(
        'SELECT storage_key, title FROM video_assets WHERE id = $1 AND project_id = $2',
        [videoId, job.projectId]
      );
      return res.rows[0] ?? null;
    });
    if (!row) {
      throw new Error(`Video asset ${videoId} not found in project ${job.projectId}.`);
    }
    if (!row.storage_key) {
      throw new Error(`Video asset ${videoId} has no binary storage_key for media ingestion.`);
    }

    const tempObj = await materializeStorageObjectToTemp(storage, row.storage_key);
    if (!tempObj) {
      throw new Error(`Storage object "${row.storage_key}" missing for media ingestion.`);
    }

    try {
      const summary = await runSandboxedMediaPipeline({
        videoId,
        jobId: job.jobId,
        inputPath: tempObj.filePath,
        config: {
          ...(deps.mediaConfig ?? {}),
          storage
        }
      });

      const isDegraded =
        summary.ffprobeStatus === 'failed' ||
        summary.ffprobeStatus === 'unavailable' ||
        summary.ffmpegStatus === 'failed' ||
        summary.ffmpegStatus === 'unavailable';
      const assetStatus = isDegraded ? 'degraded' : 'processed';

      await db.withTenantTransaction({ userId }, async (client) => {
        await assertWorkerProjectAccess(client, job.projectId);
        await client.query(
          `UPDATE video_assets
           SET status = $2,
               probed_metadata_json = COALESCE($3::jsonb, probed_metadata_json),
               duration_sec = COALESCE($4, duration_sec),
               updated_at = NOW()
           WHERE id = $1 AND project_id = $5`,
          [
            videoId,
            assetStatus,
            summary.probedMetadata ? JSON.stringify(summary.probedMetadata) : null,
            summary.probedMetadata?.durationSec ?? null,
            job.projectId
          ]
        );
      });

      const artifact = await uploadJsonArtifact(storage, {
        projectId: job.projectId,
        jobId: job.jobId,
        filename: 'media_ingestion.json',
        artifactKind: 'media_pipeline_summary',
        payload: summary,
        metadata: { videoAssetId: videoId, status: assetStatus }
      });

      return {
        status: isDegraded ? ('degraded' as const) : ('completed' as const),
        artifacts: [artifact]
      };
    } finally {
      await tempObj.cleanup();
    }
  });

  runner.registerHandler('content_analysis', async (job, db) => {
    const userId = assertJobUserId(job);
    const storage = getStorage();
    const videoId =
      job.videoAssetId ||
      (typeof job.options.videoAssetId === 'string' && UUID_REGEX.test(job.options.videoAssetId)
        ? job.options.videoAssetId
        : null);
    if (!videoId) {
      throw new Error('content_analysis job requires a valid videoAssetId.');
    }

    const result = await executeProjectVideoAnalysis({
      db,
      userId,
      videoId,
      correlationId: job.correlationId || job.jobId,
      options: {
        samplingIntervalSec:
          typeof job.options.samplingIntervalSec === 'number' ? job.options.samplingIntervalSec : 10,
        maxFrames: typeof job.options.maxFrames === 'number' ? job.options.maxFrames : 8,
        includeAudio: job.options.includeAudio !== false,
        includeScenes: job.options.includeScenes !== false,
        includeTranscription: job.options.includeTranscription !== false,
        includeOcr: job.options.includeOcr !== false,
        includeVisualDetection: job.options.includeVisualDetection !== false,
        includeChapters: job.options.includeChapters !== false,
        languageHint: typeof job.options.languageHint === 'string' ? job.options.languageHint : 'en',
        force: job.options.force === true
      },
      deps: {
        storage,
        mediaConfig: deps.mediaConfig,
        contentDeps: deps.contentDeps,
        fetchImpl: deps.fetchImpl
      }
    });

    const artifact = await uploadJsonArtifact(storage, {
      projectId: job.projectId,
      jobId: job.jobId,
      filename: 'content_analysis.json',
      artifactKind: 'content_analysis_summary',
      payload: result.analysis,
      metadata: {
        videoAssetId: videoId,
        contentAnalysisId: result.analysis.id,
        mediaFailureReason: result.mediaFailureReason
      }
    });

    return {
      status: result.analysis.status === 'degraded' ? ('degraded' as const) : ('completed' as const),
      artifacts: [artifact]
    };
  });

  runner.registerHandler('investigation', async (job, db) => {
    const userId = assertJobUserId(job);
    const storage = getStorage();
    const question =
      typeof job.options.question === 'string' && job.options.question.trim().length >= 3
        ? job.options.question.trim()
        : '';
    if (!question) {
      throw new Error('investigation job requires options.question (min 3 chars).');
    }

    const targetType = (
      typeof job.options.targetType === 'string' ? job.options.targetType : 'project'
    ) as 'dataset' | 'video' | 'playback_session' | 'project';
    const targetId =
      typeof job.options.targetId === 'string' && UUID_REGEX.test(job.options.targetId)
        ? job.options.targetId
        : null;

    const investigation = await executeProjectInvestigation({
      db,
      storage,
      userId,
      projectId: job.projectId,
      question,
      targetType,
      targetId,
      title: typeof job.options.title === 'string' ? job.options.title : undefined,
      targetColumn: job.options.targetColumn,
      groupColumn: job.options.groupColumn,
      correlationId: job.correlationId || job.jobId
    });

    const artifact = await uploadJsonArtifact(storage, {
      projectId: job.projectId,
      jobId: job.jobId,
      filename: 'investigation.json',
      artifactKind: 'investigation_snapshot',
      payload: investigation,
      metadata: { investigationId: investigation.id }
    });
    return { status: 'completed' as const, artifacts: [artifact] };
  });

  runner.registerHandler('report_generation', async (job, db) => {
    const userId = assertJobUserId(job);
    const storage = getStorage();
    const title =
      typeof job.options.title === 'string' && job.options.title.trim().length >= 2
        ? job.options.title.trim().slice(0, 180)
        : `Automated Report ${job.jobId.slice(0, 8)}`;
    const reportType = (
      typeof job.options.reportType === 'string' ? job.options.reportType.trim() : 'combined'
    ) as ReportSnapshotContent['reportType'];
    if (!['data_analysis', 'video_intelligence', 'qoe_session', 'investigation', 'combined'].includes(reportType)) {
      throw new Error(`Invalid reportType "${reportType}" in report_generation job.`);
    }

    const analysisRunId =
      typeof job.options.analysisRunId === 'string' && UUID_REGEX.test(job.options.analysisRunId)
        ? job.options.analysisRunId
        : null;
    const investigationId =
      typeof job.options.investigationId === 'string' && UUID_REGEX.test(job.options.investigationId)
        ? job.options.investigationId
        : null;

    const report = await db.withTenantTransaction({ userId }, (client) =>
      createProjectReportSnapshotInTx(client, {
        projectId: job.projectId,
        userId,
        title,
        reportType,
        analysisRunId,
        investigationId,
        executiveSummary:
          typeof job.options.executiveSummary === 'string' ? job.options.executiveSummary : null
      })
    );

    const artifact = await uploadJsonArtifact(storage, {
      projectId: job.projectId,
      jobId: job.jobId,
      filename: 'report_snapshot.json',
      artifactKind: 'report_snapshot',
      payload: report,
      metadata: { reportId: report.id, snapshotSha256: report.snapshotSha256 }
    });
    return { status: 'completed' as const, artifacts: [artifact] };
  });
}
