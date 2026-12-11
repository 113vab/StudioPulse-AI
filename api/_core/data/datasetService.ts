import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { PoolClient } from 'pg';
import {
  resolveAuthenticatedIdentity,
  runInAuthenticatedTenantTransaction,
  type VerifiedUserIdentity
} from '../auth/context.ts';
import { assertValidCsrfRequest } from '../auth/csrf.ts';
import { getGlobalPostgresDb, PostgresDatabaseError, type PostgresDatabase } from '../db/postgresDb.ts';
import { runPythonAnalyticsWorker } from '../jobs/pythonAnalyticsClient.ts';
import { ApiError, type GatewayContext } from '../security/gateway.ts';
import { CookieParseError } from '../security/httpSecurity.ts';
import { type ObjectStorageProvider } from '../storage/objectStorage.ts';
import { resolveActiveObjectStorageProvider } from '../storage/s3ObjectStorage.ts';
import {
  buildIngestedResultFromDecodedParquet,
  DatasetValidationError,
  ingestDatasetBuffer,
  type ColumnProfile,
  type DatasetIngestOptions,
  type DatasetSourceType,
  type IngestedDatasetResult
} from './datasetIngestor.ts';
import {
  buildExploratoryCharts,
  chiSquareIndependenceTest,
  computeCorrelationMatrix,
  fitMultipleOlsRegression,
  oneWayAnova,
  twoProportionZTest,
  welchTTest
} from './statisticsEngine.ts';
import {
  analyzeTimeSeriesAndForecast,
  detectNumericAnomalies,
  runKMeansClustering,
  trainAndEvaluatePredictiveModel
} from './mlEngine.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DatasetServiceDeps {
  db?: PostgresDatabase;
  storage?: ObjectStorageProvider;
}

export type DatasetAnalysisType =
  | 'comprehensive'
  | 'correlation'
  | 'welch_t_test'
  | 'two_proportion'
  | 'chi_square'
  | 'anova'
  | 'ols_regression'
  | 'time_series'
  | 'clustering'
  | 'predictive_model'
  | 'anomaly_detection';

export async function ingestDatasetBufferWithParquetSupport(
  buffer: Buffer,
  options: DatasetIngestOptions & { maxSampleRows?: number }
): Promise<IngestedDatasetResult> {
  const base = ingestDatasetBuffer(buffer, options);
  if (options.sourceType !== 'parquet' || base.rows.length > 0) {
    return base;
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-pq-'));
  const tempFile = path.join(tempDir, 'dataset.parquet');
  try {
    await fs.writeFile(tempFile, buffer);
    const pyRes = await runPythonAnalyticsWorker({
      filePath: tempFile,
      sourceType: 'parquet',
      analysisType: 'profile',
      includeSampleRows: true,
      maxSampleRows: options.maxSampleRows ?? 2000
    });
    if (pyRes.ok && Array.isArray(pyRes.sampleRows)) {
      return buildIngestedResultFromDecodedParquet({
        buffer,
        rawRows: pyRes.sampleRows,
        declaredRowCount: pyRes.rowCount,
        rowGroupCount: pyRes.parquetMetadata?.rowGroupCount,
        compression: pyRes.parquetMetadata?.compression,
        engine: pyRes.engine,
        footerMeta: base.parquetMetadata
      });
    }
    return {
      ...base,
      warnings: [
        ...base.warnings.filter((w) => w.code !== 'PARQUET_ROW_GROUPS_REQUIRE_PYTHON_DUCKDB'),
        {
          code: 'PARQUET_ROW_GROUPS_REQUIRE_PYTHON_DUCKDB',
          severity: 'warning',
          message: `Parquet PAR1 magic and Thrift footer validated cleanly, but full row-group decoding could not execute (${'error' in pyRes ? pyRes.error : 'DuckDB/PyArrow unavailable'}).`
        }
      ]
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function getDb(deps: DatasetServiceDeps = {}): PostgresDatabase {
  const db = deps.db ?? getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(
      503,
      'DATASET_BACKEND_UNAVAILABLE',
      'PostgreSQL backend is not configured for dataset persistence.'
    );
  }
  return db;
}

function getStorage(deps: DatasetServiceDeps = {}): ObjectStorageProvider {
  return deps.storage ?? resolveActiveObjectStorageProvider();
}

function parseUuid(raw: unknown, field: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!UUID_REGEX.test(s)) {
    throw new ApiError(400, 'INVALID_UUID', `${field} must be a valid UUID.`);
  }
  return s;
}

function mapKnownDatasetError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CookieParseError) throw new ApiError(400, err.code, err.message);
  if (err instanceof DatasetValidationError) {
    throw new ApiError(400, err.code, err.message, err.details);
  }
  if (err instanceof PostgresDatabaseError) {
    if (err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE') {
      throw new ApiError(403, 'FORBIDDEN', err.message);
    }
    if (err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION') {
      throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Referenced project does not exist or is inaccessible.');
    }
  }
  throw err;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function inferMimeType(sourceType: DatasetSourceType): string {
  switch (sourceType) {
    case 'csv':
      return 'text/csv';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'json':
      return 'application/json';
    case 'parquet':
      return 'application/vnd.apache.parquet';
    default:
      return 'application/octet-stream';
  }
}

export function executeAnalyticalComputation(
  ingested: IngestedDatasetResult,
  params: {
    analysisType: DatasetAnalysisType;
    targetColumn?: string;
    featureColumns?: string[];
    groupColumn?: string;
    valueColumn?: string;
    timeColumn?: string;
    categoryColumnB?: string;
    groupALabel?: string;
    groupBLabel?: string;
    horizon?: number;
    clusters?: number;
    taskType?: 'regression' | 'binary_classification';
    proportionCounts?: {
      successesA: number;
      totalA: number;
      successesB: number;
      totalB: number;
    };
  }
): {
  analysisType: DatasetAnalysisType;
  engine: string;
  results: Record<string, unknown>;
  metricsSummary: Record<string, unknown>;
  warnings: string[];
} {
  const warnings = ingested.warnings.map((w) => w.message);
  const numericCols = ingested.columns
    .filter((c) => c.inferredType === 'integer' || c.inferredType === 'float')
    .map((c) => c.name);
  const categoricalCols = ingested.columns
    .filter((c) => c.inferredType === 'categorical' || c.inferredType === 'boolean')
    .map((c) => c.name);
  const dateCols = ingested.columns.filter((c) => c.inferredType === 'datetime').map((c) => c.name);

  if (ingested.sourceType === 'parquet' && ingested.rows.length === 0) {
    return {
      analysisType: params.analysisType,
      engine: 'parquet_thrift_metadata_only',
      results: {
        parquetMetadata: ingested.parquetMetadata,
        schema: ingested.columns
      },
      metricsSummary: {
        rowCountDeclared: ingested.parquetMetadata?.numRowsDeclared ?? 0,
        columnCount: ingested.columnCount
      },
      warnings: [
        ...warnings,
        'Parquet row-group execution skipped because local DuckDB/PyArrow binary is not installed; metadata verified genuinely from PAR1 Thrift footer.'
      ]
    };
  }

  try {
    if (params.analysisType === 'correlation') {
      const corr = computeCorrelationMatrix(ingested.rows, numericCols);
      return {
        analysisType: 'correlation',
        engine: 'studiopulse_ts_stats_v1',
        results: { correlation: corr },
        metricsSummary: {
          numericColumnCount: corr.columns.length,
          pairCount: corr.pairs.length,
          strongestPair: corr.pairs[0] ?? null
        },
        warnings
      };
    }

    if (params.analysisType === 'welch_t_test') {
      const gCol = params.groupColumn || categoricalCols[0];
      const vCol = params.valueColumn || params.targetColumn || numericCols[0];
      if (!gCol || !vCol) {
        throw new DatasetValidationError(
          'MISSING_TEST_COLUMNS',
          'Welch t-test requires a categorical groupColumn and numeric valueColumn.'
        );
      }
      const distinctGroups = Array.from(
        new Set(
          ingested.rows
            .map((r) => r[gCol])
            .filter((v) => v !== null && v !== undefined)
            .map((v) => String(v))
        )
      );
      const labelA = params.groupALabel || distinctGroups[0];
      const labelB = params.groupBLabel || distinctGroups[1];
      if (!labelA || !labelB || labelA === labelB) {
        throw new DatasetValidationError(
          'INSUFFICIENT_GROUPS',
          `Welch t-test requires 2 distinct groups in "${gCol}".`
        );
      }
      const valsA = ingested.rows
        .filter((r) => String(r[gCol]) === labelA && typeof r[vCol] === 'number')
        .map((r) => Number(r[vCol]));
      const valsB = ingested.rows
        .filter((r) => String(r[gCol]) === labelB && typeof r[vCol] === 'number')
        .map((r) => Number(r[vCol]));
      const res = welchTTest(valsA, valsB, labelA, labelB);
      return {
        analysisType: 'welch_t_test',
        engine: 'studiopulse_ts_stats_v1',
        results: { hypothesisTest: res },
        metricsSummary: {
          meanDifference: res.meanDifference,
          pValue: res.pValue,
          significantAt05: res.significantAt05
        },
        warnings
      };
    }

    if (params.analysisType === 'two_proportion') {
      if (!params.proportionCounts) {
        throw new DatasetValidationError(
          'MISSING_PROPORTION_COUNTS',
          'two_proportion requires proportionCounts: { successesA, totalA, successesB, totalB }.'
        );
      }
      const res = twoProportionZTest(params.proportionCounts);
      return {
        analysisType: 'two_proportion',
        engine: 'studiopulse_ts_stats_v1',
        results: { hypothesisTest: res },
        metricsSummary: {
          rateA: res.rateA,
          rateB: res.rateB,
          pValue: res.pValue,
          significantAt05: res.significantAt05
        },
        warnings
      };
    }

    if (params.analysisType === 'chi_square') {
      const colA = params.groupColumn || categoricalCols[0];
      const colB = params.categoryColumnB || categoricalCols[1];
      if (!colA || !colB || colA === colB) {
        throw new DatasetValidationError(
          'MISSING_CATEGORICAL_COLUMNS',
          'Chi-square independence test requires two distinct categorical columns.'
        );
      }
      const res = chiSquareIndependenceTest(ingested.rows, colA, colB);
      return {
        analysisType: 'chi_square',
        engine: 'studiopulse_ts_stats_v1',
        results: { hypothesisTest: res },
        metricsSummary: {
          chiSquare: res.chiSquare,
          pValue: res.pValue,
          cramersV: res.cramersV,
          significantAt05: res.significantAt05
        },
        warnings
      };
    }

    if (params.analysisType === 'anova') {
      const gCol = params.groupColumn || categoricalCols[0];
      const vCol = params.valueColumn || params.targetColumn || numericCols[0];
      if (!gCol || !vCol) {
        throw new DatasetValidationError(
          'MISSING_TEST_COLUMNS',
          'ANOVA requires groupColumn and valueColumn.'
        );
      }
      const grouped: Record<string, number[]> = {};
      for (const r of ingested.rows) {
        const g = r[gCol];
        const v = r[vCol];
        if (g !== null && g !== undefined && typeof v === 'number' && Number.isFinite(v)) {
          const k = String(g);
          grouped[k] = grouped[k] ?? [];
          grouped[k].push(v);
        }
      }
      const res = oneWayAnova(grouped);
      return {
        analysisType: 'anova',
        engine: 'studiopulse_ts_stats_v1',
        results: { hypothesisTest: res },
        metricsSummary: {
          fStatistic: res.fStatistic,
          pValue: res.pValue,
          etaSquared: res.etaSquared,
          significantAt05: res.significantAt05
        },
        warnings
      };
    }

    if (params.analysisType === 'ols_regression') {
      const target = params.targetColumn || numericCols[0];
      const features =
        params.featureColumns && params.featureColumns.length > 0
          ? params.featureColumns.filter((f) => f !== target)
          : numericCols.filter((c) => c !== target).slice(0, 6);
      if (!target || features.length === 0) {
        throw new DatasetValidationError(
          'MISSING_REGRESSION_COLUMNS',
          'OLS regression requires a numeric targetColumn and at least one numeric featureColumn.'
        );
      }
      const ols = fitMultipleOlsRegression(ingested.rows, target, features);
      return {
        analysisType: 'ols_regression',
        engine: 'studiopulse_ts_stats_v1',
        results: { regression: ols },
        metricsSummary: {
          rSquared: ols.rSquared,
          adjustedRSquared: ols.adjustedRSquared,
          rmse: ols.rmse,
          fPValue: ols.fPValue
        },
        warnings: [...warnings, ...ols.warnings]
      };
    }

    if (params.analysisType === 'time_series') {
      const vCol = params.valueColumn || params.targetColumn || numericCols[0];
      const tCol = params.timeColumn ?? dateCols[0] ?? null;
      if (!vCol) {
        throw new DatasetValidationError('MISSING_VALUE_COLUMN', 'Time-series analysis requires numeric valueColumn.');
      }
      const ts = analyzeTimeSeriesAndForecast(ingested.rows, vCol, tCol, params.horizon ?? 5);
      return {
        analysisType: 'time_series',
        engine: 'studiopulse_ts_ml_v1',
        results: { timeSeries: ts },
        metricsSummary: {
          trendDirection: ts.trendDirection,
          mannKendallTau: ts.mannKendallTau,
          anomalyCount: ts.anomalies.length
        },
        warnings: [...warnings, ...ts.warnings]
      };
    }

    if (params.analysisType === 'clustering') {
      const features =
        params.featureColumns && params.featureColumns.length > 0
          ? params.featureColumns
          : numericCols.slice(0, 5);
      const res = runKMeansClustering(ingested.rows, features, params.clusters);
      return {
        analysisType: 'clustering',
        engine: 'studiopulse_ts_ml_v1',
        results: { clustering: res },
        metricsSummary: {
          k: res.k,
          silhouetteScore: res.silhouetteScore,
          inertia: res.inertia
        },
        warnings: [...warnings, ...res.warnings]
      };
    }

    if (params.analysisType === 'predictive_model') {
      const task = params.taskType ?? 'regression';
      const target =
        params.targetColumn ||
        (task === 'binary_classification' ? categoricalCols[0] : numericCols[0]);
      const features =
        params.featureColumns && params.featureColumns.length > 0
          ? params.featureColumns.filter((f) => f !== target)
          : numericCols.filter((c) => c !== target).slice(0, 6);
      if (!target || features.length === 0) {
        throw new DatasetValidationError(
          'MISSING_MODEL_COLUMNS',
          'Predictive model requires targetColumn and numeric featureColumns.'
        );
      }
      const model = trainAndEvaluatePredictiveModel(ingested.rows, target, features, task, {
        timeColumn: params.timeColumn || dateCols[0] || null
      });
      return {
        analysisType: 'predictive_model',
        engine: 'studiopulse_ts_ml_v1',
        results: { predictiveModel: model },
        metricsSummary: model.metrics,
        warnings: [...warnings, ...model.warnings]
      };
    }

    if (params.analysisType === 'anomaly_detection') {
      const targetCols =
        params.featureColumns && params.featureColumns.length > 0
          ? params.featureColumns.filter((c) => numericCols.includes(c))
          : numericCols.slice(0, 5);
      if (targetCols.length === 0) {
        throw new DatasetValidationError(
          'MISSING_NUMERIC_COLUMNS',
          'Anomaly detection requires at least one numeric column.'
        );
      }
      const anomaliesByColumn = targetCols.map((col) => {
        const vals = ingested.rows
          .map((r) => r[col])
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        return {
          column: col,
          anomalies: detectNumericAnomalies(vals).slice(0, 50)
        };
      });
      const totalAnomalies = anomaliesByColumn.reduce((acc, c) => acc + c.anomalies.length, 0);
      return {
        analysisType: 'anomaly_detection',
        engine: 'studiopulse_ts_ml_v1',
        results: { anomaliesByColumn },
        metricsSummary: {
          analyzedColumns: targetCols.length,
          anomalyCount: totalAnomalies
        },
        warnings
      };
    }

    // Default comprehensive suite: EDA charts + Correlation + Anomalies + optional Regression/Clustering/TS
    const correlation = computeCorrelationMatrix(ingested.rows, numericCols);
    const charts = buildExploratoryCharts(ingested.rows, ingested.columns, correlation);
    const columnAnomalies = numericCols.slice(0, 5).map((col) => {
      const vals = ingested.rows
        .map((r) => r[col])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      return {
        column: col,
        anomalies: detectNumericAnomalies(vals).slice(0, 20)
      };
    });

    let regression: unknown = null;
    if (numericCols.length >= 2 && ingested.rows.length >= 8) {
      const target = params.targetColumn && numericCols.includes(params.targetColumn)
        ? params.targetColumn
        : numericCols[0];
      const features = numericCols.filter((c) => c !== target).slice(0, 4);
      if (features.length > 0 && ingested.rows.length > features.length + 3) {
        try {
          regression = fitMultipleOlsRegression(ingested.rows, target, features);
        } catch {
          regression = null;
        }
      }
    }

    let clustering: unknown = null;
    if (numericCols.length >= 2 && ingested.rows.length >= 12) {
      try {
        clustering = runKMeansClustering(ingested.rows, numericCols.slice(0, 4), 3);
      } catch {
        clustering = null;
      }
    }

    let timeSeries: unknown = null;
    if (dateCols.length > 0 && numericCols.length > 0 && ingested.rows.length >= 6) {
      try {
        timeSeries = analyzeTimeSeriesAndForecast(ingested.rows, numericCols[0], dateCols[0], 5);
      } catch {
        timeSeries = null;
      }
    }

    return {
      analysisType: 'comprehensive',
      engine: 'studiopulse_ts_suite_v1',
      results: {
        correlation,
        charts,
        anomaliesByColumn: columnAnomalies,
        regression,
        clustering,
        timeSeries
      },
      metricsSummary: {
        rowCount: ingested.rowCount,
        columnCount: ingested.columnCount,
        numericColumns: numericCols.length,
        strongestCorrelation: correlation.pairs[0] ?? null,
        totalAnomaliesDetected: columnAnomalies.reduce((acc, c) => acc + c.anomalies.length, 0)
      },
      warnings: [
        ...warnings,
        'All computed correlations and models are observational evidence unless validated by controlled experiment.'
      ]
    };
  } catch (err) {
    if (err instanceof DatasetValidationError) throw err;
    throw new DatasetValidationError(
      'ANALYTICAL_COMPUTATION_ERROR',
      err instanceof Error ? err.message : 'Unable to execute analytical computation.'
    );
  }
}

async function assertProjectRole(
  client: PoolClient,
  projectId: string,
  allowedRoles: Array<'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER'>
): Promise<{ workspaceId: string | null; effectiveRole: string }> {
  const res = await client.query<{
    workspace_id: string | null;
    ownership_scope: 'personal' | 'workspace';
    owner_user_id: string | null;
    effective_role: string;
  }>(
    `SELECT p.workspace_id, p.ownership_scope, p.owner_user_id,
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
  if (!row) {
    throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  }
  if (!allowedRoles.includes(row.effective_role as 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER')) {
    throw new ApiError(
      403,
      'FORBIDDEN',
      `Role "${row.effective_role}" is not authorized for this dataset operation.`
    );
  }
  return { workspaceId: row.workspace_id, effectiveRole: row.effective_role };
}

export async function handleListDatasets(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: DatasetServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const rawProjectId = Array.isArray(ctx.query.projectId) ? ctx.query.projectId[0] : ctx.query.projectId;
    const projectId = rawProjectId ? parseUuid(rawProjectId, 'projectId') : null;

    const datasets = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          project_id: string;
          name: string;
          description: string | null;
          source_type: DatasetSourceType;
          status: string;
          latest_version_id: string | null;
          row_count: number | null;
          column_count: number | null;
          size_bytes: number | null;
          sha256: string | null;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT d.id, d.project_id, d.name, d.description, d.source_type, d.status,
                  d.latest_version_id, dv.row_count, dv.column_count, dv.size_bytes, dv.sha256,
                  d.created_at, d.updated_at
           FROM datasets d
           LEFT JOIN dataset_versions dv ON dv.id = d.latest_version_id
           WHERE ($1::uuid IS NULL OR d.project_id = $1::uuid)
           ORDER BY d.created_at DESC`,
          [projectId]
        );
        return res.rows.map((r) => ({
          id: r.id,
          projectId: r.project_id,
          name: r.name,
          description: r.description,
          sourceType: r.source_type,
          status: r.status,
          latestVersionId: r.latest_version_id,
          rowCount: r.row_count !== null ? Number(r.row_count) : null,
          columnCount: r.column_count !== null ? Number(r.column_count) : null,
          sizeBytes: r.size_bytes !== null ? Number(r.size_bytes) : null,
          sha256: r.sha256,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at)
        }));
      },
      { correlationId: ctx.requestId }
    );

    return { status: 200, body: { datasets } };
  } catch (err) {
    mapKnownDatasetError(err);
  }
}

export async function handleUploadDataset(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: DatasetServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const storage = getStorage(deps);
    const identity = await requireAuth(req, ctx, db, true);

    const projectId = parseUuid(ctx.body.projectId, 'projectId');
    const name =
      typeof ctx.body.name === 'string' && ctx.body.name.trim().length >= 2
        ? ctx.body.name.trim().slice(0, 140)
        : '';
    if (!name) {
      throw new ApiError(400, 'INVALID_DATASET_NAME', 'Dataset name is required (min 2 chars).');
    }
    const sourceType = String(ctx.body.sourceType || '').trim().toLowerCase() as DatasetSourceType;
    if (!['csv', 'xlsx', 'json', 'parquet'].includes(sourceType)) {
      throw new ApiError(
        400,
        'INVALID_SOURCE_TYPE',
        'sourceType must be csv, xlsx, json, or parquet.'
      );
    }

    const uploadIntentId = ctx.body.uploadIntentId ? parseUuid(ctx.body.uploadIntentId, 'uploadIntentId') : null;
    const requestedStorageKey =
      typeof ctx.body.storageKey === 'string' && ctx.body.storageKey.trim()
        ? ctx.body.storageKey.trim()
        : null;

    let rawBuffer: Buffer;
    let verifiedStorageKey: string | null = null;
    let intentFilename: string | null = null;

    if (uploadIntentId || requestedStorageKey) {
      if (!uploadIntentId || !requestedStorageKey) {
        throw new ApiError(
          400,
          'INVALID_UPLOAD_INTENT',
          'Both uploadIntentId and storageKey are required when completing a cloud presigned upload.'
        );
      }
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
          throw new ApiError(404, 'UPLOAD_INTENT_NOT_FOUND', 'Upload intent not found for project.');
        }
        if (intent.status !== 'pending') {
          throw new ApiError(409, 'UPLOAD_INTENT_ALREADY_CONSUMED', 'Upload intent was already consumed or expired.');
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
        throw new ApiError(
          404,
          'STORAGE_OBJECT_NOT_FOUND',
          'Uploaded object was not found in configured object storage.'
        );
      }
      if (fetched.length > Number(intentMeta.max_bytes)) {
        throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Uploaded object exceeds authorized upload intent maxBytes.');
      }
      rawBuffer = fetched;
      verifiedStorageKey = intentMeta.storage_key;
      intentFilename = intentMeta.filename;
    } else {
      await runInAuthenticatedTenantTransaction(db, identity, async (client) => {
        await assertProjectRole(client, projectId, ['OWNER', 'ADMIN', 'ANALYST']);
      });
      if (typeof ctx.body.contentBase64 === 'string' && ctx.body.contentBase64.length > 0) {
        rawBuffer = Buffer.from(ctx.body.contentBase64, 'base64');
      } else if (typeof ctx.body.contentText === 'string' && ctx.body.contentText.length > 0) {
        rawBuffer = Buffer.from(ctx.body.contentText, 'utf8');
      } else if (ctx.body.rows !== undefined) {
        rawBuffer = Buffer.from(JSON.stringify(ctx.body.rows), 'utf8');
      } else {
        throw new ApiError(
          400,
          'MISSING_DATASET_CONTENT',
          'Provide uploadIntentId+storageKey, contentBase64, contentText, or JSON rows.'
        );
      }
    }

    const ingested = await ingestDatasetBufferWithParquetSupport(rawBuffer, {
      sourceType,
      filename: typeof ctx.body.filename === 'string' ? ctx.body.filename : intentFilename ?? undefined,
      sheetIndex: typeof ctx.body.sheetIndex === 'number' ? ctx.body.sheetIndex : 0
    });

    const datasetId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const rawStorageKey = verifiedStorageKey ?? `projects/${projectId}/datasets/${datasetId}/v1/raw.${sourceType}`;

    if (!verifiedStorageKey) {
      await storage.putObject({
        key: rawStorageKey,
        body: rawBuffer,
        contentType: inferMimeType(sourceType)
      });
    }

    const saved = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const proj = await assertProjectRole(client, projectId, ['OWNER', 'ADMIN', 'ANALYST']);

        const dsIns = await client.query<{
          id: string;
          created_at: Date | string;
        }>(
          `INSERT INTO datasets
             (id, project_id, created_by_user_id, name, description, source_type, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'ready')
           RETURNING id, created_at`,
          [
            datasetId,
            projectId,
            identity.userId,
            name,
            typeof ctx.body.description === 'string' ? ctx.body.description.trim().slice(0, 500) : null,
            sourceType
          ]
        );

        const profileSummary = {
          duplicateRowCount: ingested.duplicateRowCount,
          sheetNames: ingested.sheetNames ?? null,
          selectedSheet: ingested.selectedSheet ?? null,
          parquetMetadata: ingested.parquetMetadata ?? null,
          warnings: ingested.warnings,
          previewRows: ingested.rows.slice(0, 25)
        };

        await client.query(
          `INSERT INTO dataset_versions
             (id, dataset_id, project_id, version_number, original_filename, mime_type,
              raw_storage_key, sha256, size_bytes, row_count, column_count, schema_json,
              profile_summary_json, validation_status, validation_errors_json, created_by_user_id)
           VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, 'valid', '[]'::jsonb, $13)`,
          [
            versionId,
            datasetId,
            projectId,
            typeof ctx.body.filename === 'string' ? ctx.body.filename.slice(0, 200) : `${name}.${sourceType}`,
            inferMimeType(sourceType),
            rawStorageKey,
            ingested.sha256,
            ingested.sizeBytes,
            ingested.rowCount,
            ingested.columnCount,
            JSON.stringify(ingested.columns),
            JSON.stringify(profileSummary),
            identity.userId
          ]
        );

        await client.query(
          'UPDATE datasets SET latest_version_id = $1, updated_at = NOW() WHERE id = $2',
          [versionId, datasetId]
        );

        await client.query(
          `INSERT INTO usage_records
             (workspace_id, project_id, user_id, metric_name, quantity, unit, period_start, period_end, metadata_json)
           VALUES ($1, $2, $3, 'dataset_ingest_bytes', $4, 'bytes', NOW(), NOW(), $5::jsonb)`,
          [
            proj.workspaceId,
            projectId,
            identity.userId,
            ingested.sizeBytes,
            JSON.stringify({ datasetId, versionId, sourceType, rowCount: ingested.rowCount })
          ]
        );

        await client.query(
          `INSERT INTO audit_logs
             (actor_user_id, workspace_id, project_id, action, resource_type, resource_id, outcome, correlation_id, metadata_json)
           VALUES ($1, $2, $3, 'dataset.uploaded', 'dataset', $4, 'success', $5, $6::jsonb)`,
          [
            identity.userId,
            proj.workspaceId,
            projectId,
            datasetId,
            ctx.requestId,
            JSON.stringify({ sourceType, rowCount: ingested.rowCount, sha256: ingested.sha256 })
          ]
        );

        return {
          id: dsIns.rows[0].id,
          projectId,
          name,
          sourceType,
          versionId,
          rowCount: ingested.rowCount,
          columnCount: ingested.columnCount,
          sha256: ingested.sha256,
          sizeBytes: ingested.sizeBytes,
          columns: ingested.columns,
          warnings: ingested.warnings,
          previewRows: ingested.rows.slice(0, 10),
          createdAt: toIso(dsIns.rows[0].created_at)
        };
      },
      { correlationId: ctx.requestId }
    );

    return { status: 201, body: { dataset: saved } };
  } catch (err) {
    mapKnownDatasetError(err);
  }
}

export async function handleGetDataset(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: DatasetServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const datasetId = parseUuid(ctx.query.id, 'datasetId');

    const payload = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const dsRes = await client.query<{
          id: string;
          project_id: string;
          name: string;
          description: string | null;
          source_type: DatasetSourceType;
          status: string;
          latest_version_id: string | null;
          created_at: Date | string;
        }>(
          `SELECT id, project_id, name, description, source_type, status, latest_version_id, created_at
           FROM datasets WHERE id = $1`,
          [datasetId]
        );
        const ds = dsRes.rows[0];
        if (!ds) return null;

        const verRes = await client.query<{
          id: string;
          version_number: number;
          original_filename: string | null;
          sha256: string;
          size_bytes: number;
          row_count: number;
          column_count: number;
          schema_json: ColumnProfile[];
          profile_summary_json: Record<string, unknown>;
          created_at: Date | string;
        }>(
          `SELECT id, version_number, original_filename, sha256, size_bytes, row_count,
                  column_count, schema_json, profile_summary_json, created_at
           FROM dataset_versions
           WHERE dataset_id = $1
           ORDER BY version_number DESC`,
          [datasetId]
        );

        const runsRes = await client.query<{
          id: string;
          run_type: string;
          engine: string;
          status: string;
          metrics_summary_json: Record<string, unknown> | null;
          results_json: Record<string, unknown> | null;
          warnings_json: string[];
          created_at: Date | string;
        }>(
          `SELECT id, run_type, engine, status, metrics_summary_json, results_json, warnings_json, created_at
           FROM analysis_runs
           WHERE project_id = $1 AND dataset_version_id = $2
           ORDER BY created_at DESC
           LIMIT 20`,
          [ds.project_id, ds.latest_version_id]
        );

        return {
          id: ds.id,
          projectId: ds.project_id,
          name: ds.name,
          description: ds.description,
          sourceType: ds.source_type,
          status: ds.status,
          latestVersionId: ds.latest_version_id,
          createdAt: toIso(ds.created_at),
          versions: verRes.rows.map((v) => ({
            id: v.id,
            versionNumber: v.version_number,
            originalFilename: v.original_filename,
            sha256: v.sha256,
            sizeBytes: Number(v.size_bytes),
            rowCount: Number(v.row_count),
            columnCount: Number(v.column_count),
            schema: v.schema_json,
            profileSummary: v.profile_summary_json,
            createdAt: toIso(v.created_at)
          })),
          recentAnalysisRuns: runsRes.rows.map((r) => ({
            id: r.id,
            runType: r.run_type,
            engine: r.engine,
            status: r.status,
            metricsSummary: r.metrics_summary_json,
            results: r.results_json,
            warnings: r.warnings_json,
            createdAt: toIso(r.created_at)
          }))
        };
      },
      { correlationId: ctx.requestId }
    );

    if (!payload) {
      throw new ApiError(404, 'DATASET_NOT_FOUND', 'Dataset not found.');
    }
    return { status: 200, body: { dataset: payload } };
  } catch (err) {
    mapKnownDatasetError(err);
  }
}

export async function handleAnalyzeDataset(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: DatasetServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const storage = getStorage(deps);
    const identity = await requireAuth(req, ctx, db, true);
    const datasetId = parseUuid(ctx.query.id, 'datasetId');

    const analysisType = (
      typeof ctx.body.analysisType === 'string'
        ? ctx.body.analysisType.trim()
        : 'comprehensive'
    ) as DatasetAnalysisType;

    // Fetch metadata inside tenant-isolated PG transaction
    const dsMeta = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          dataset_id: string;
          project_id: string;
          source_type: DatasetSourceType;
          version_id: string;
          raw_storage_key: string;
          original_filename: string | null;
        }>(
          `SELECT d.id AS dataset_id, d.project_id, d.source_type,
                  dv.id AS version_id, dv.raw_storage_key, dv.original_filename
           FROM datasets d
           JOIN dataset_versions dv ON dv.id = d.latest_version_id
           WHERE d.id = $1`,
          [datasetId]
        );
        const row = res.rows[0];
        if (!row) return null;
        await assertProjectRole(client, row.project_id, ['OWNER', 'ADMIN', 'ANALYST']);
        return row;
      },
      { correlationId: ctx.requestId }
    );

    if (!dsMeta) {
      throw new ApiError(404, 'DATASET_NOT_FOUND', 'Dataset or version not found.');
    }

    const rawBuf = await storage.getObject(dsMeta.raw_storage_key);
    if (!rawBuf) {
      throw new ApiError(
        404,
        'DATASET_OBJECT_MISSING',
        'Dataset raw artifact is unavailable in object storage.'
      );
    }

    const ingested = await ingestDatasetBufferWithParquetSupport(rawBuf, {
      sourceType: dsMeta.source_type,
      filename: dsMeta.original_filename ?? undefined
    });

    const computed = executeAnalyticalComputation(ingested, {
      analysisType,
      targetColumn: typeof ctx.body.targetColumn === 'string' ? ctx.body.targetColumn : undefined,
      featureColumns: Array.isArray(ctx.body.featureColumns)
        ? ctx.body.featureColumns.filter((f): f is string => typeof f === 'string')
        : undefined,
      groupColumn: typeof ctx.body.groupColumn === 'string' ? ctx.body.groupColumn : undefined,
      valueColumn: typeof ctx.body.valueColumn === 'string' ? ctx.body.valueColumn : undefined,
      timeColumn: typeof ctx.body.timeColumn === 'string' ? ctx.body.timeColumn : undefined,
      categoryColumnB:
        typeof ctx.body.categoryColumnB === 'string' ? ctx.body.categoryColumnB : undefined,
      groupALabel: typeof ctx.body.groupALabel === 'string' ? ctx.body.groupALabel : undefined,
      groupBLabel: typeof ctx.body.groupBLabel === 'string' ? ctx.body.groupBLabel : undefined,
      horizon: typeof ctx.body.horizon === 'number' ? ctx.body.horizon : undefined,
      clusters: typeof ctx.body.clusters === 'number' ? ctx.body.clusters : undefined,
      taskType:
        ctx.body.taskType === 'binary_classification' || ctx.body.taskType === 'regression'
          ? ctx.body.taskType
          : undefined,
      proportionCounts:
        ctx.body.proportionCounts && typeof ctx.body.proportionCounts === 'object'
          ? (ctx.body.proportionCounts as {
              successesA: number;
              totalA: number;
              successesB: number;
              totalB: number;
            })
          : undefined
    });

    const analysisRun = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const ins = await client.query<{ id: string; created_at: Date | string }>(
          `INSERT INTO analysis_runs
             (project_id, dataset_version_id, run_type, engine, parameters_json, status,
              results_json, metrics_summary_json, warnings_json, created_by_user_id, started_at, completed_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, 'completed', $6::jsonb, $7::jsonb, $8::jsonb, $9, NOW(), NOW())
           RETURNING id, created_at`,
          [
            dsMeta.project_id,
            dsMeta.version_id,
            computed.analysisType,
            computed.engine,
            JSON.stringify(ctx.body ?? {}),
            JSON.stringify(computed.results),
            JSON.stringify(computed.metricsSummary),
            JSON.stringify(computed.warnings),
            identity.userId
          ]
        );
        return {
          id: ins.rows[0].id,
          projectId: dsMeta.project_id,
          datasetId,
          datasetVersionId: dsMeta.version_id,
          analysisType: computed.analysisType,
          engine: computed.engine,
          status: 'completed',
          results: computed.results,
          metricsSummary: computed.metricsSummary,
          warnings: computed.warnings,
          createdAt: toIso(ins.rows[0].created_at)
        };
      },
      { correlationId: ctx.requestId }
    );

    return { status: 200, body: { analysisRun } };
  } catch (err) {
    mapKnownDatasetError(err);
  }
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
  if (requireCsrf) {
    assertValidCsrfRequest(req, identity);
  }
  return identity;
}
