import type { PoolClient } from 'pg';
import { SchemaType, type FunctionDeclaration } from '@google/generative-ai';
import { ingestDatasetBuffer, type DatasetSourceType } from '../data/datasetIngestor.ts';
import { detectNumericAnomalies } from '../data/mlEngine.ts';
import {
  computeCorrelationMatrix,
  fitMultipleOlsRegression,
  oneWayAnova,
  welchTTest
} from '../data/statisticsEngine.ts';
import { type ObjectStorageProvider } from '../storage/objectStorage.ts';
import { resolveActiveObjectStorageProvider } from '../storage/s3ObjectStorage.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const INVESTIGATOR_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'profile_dataset',
    description: 'Inspect schema, column types, missingness, means, standard deviations, and quality warnings for a dataset.',
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        datasetId: { type: SchemaType.STRING, description: 'UUID of the authorized project dataset.' }
      },
      required: ['datasetId']
    }
  },
  {
    name: 'compute_correlations',
    description: 'Compute Pearson and Spearman correlation pairs across numeric columns (association only, never causation).',
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        datasetId: { type: SchemaType.STRING, description: 'UUID of the authorized project dataset.' }
      },
      required: ['datasetId']
    }
  },
  {
    name: 'detect_anomalies',
    description: 'Detect numeric statistical anomalies using modified z-score, IQR fences, and z-score.',
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        datasetId: { type: SchemaType.STRING, description: 'UUID of the authorized project dataset.' },
        column: { type: SchemaType.STRING, description: 'Optional target numeric column name.' }
      },
      required: ['datasetId']
    }
  },
  {
    name: 'fit_regression',
    description: 'Fit multiple OLS linear regression predicting targetColumn from numeric columns in the dataset.',
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        datasetId: { type: SchemaType.STRING, description: 'UUID of the authorized project dataset.' },
        targetColumn: { type: SchemaType.STRING, description: 'Numeric target column name.' }
      },
      required: ['datasetId']
    }
  },
  {
    name: 'test_hypothesis',
    description: 'Run Welch t-test (2 groups) or One-Way ANOVA (>=3 groups) comparing valueColumn across groupColumn.',
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        datasetId: { type: SchemaType.STRING, description: 'UUID of the authorized project dataset.' },
        groupColumn: { type: SchemaType.STRING, description: 'Categorical grouping column name.' },
        valueColumn: { type: SchemaType.STRING, description: 'Numeric outcome column name.' }
      },
      required: ['datasetId']
    }
  },
  {
    name: 'inspect_video_intelligence',
    description: 'Inspect video assets, extracted content analyses, limitations, and derived QoE stability metrics (distinct from P.1203).',
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        videoAssetId: { type: SchemaType.STRING, description: 'Optional UUID of a project video asset.' }
      }
    }
  }
];

export type ProvenanceTier =
  | 'OBSERVED_EVIDENCE'
  | 'CALCULATED_METRIC'
  | 'ANALYTICAL_INFERENCE'
  | 'AI_INTERPRETATION';

export interface ToolExecutionContext {
  client: PoolClient;
  projectId: string;
  storage: ObjectStorageProvider;
}

export interface ToolInvocationOutcome {
  toolName: string;
  input?: Record<string, unknown>;
  status: 'succeeded' | 'failed';
  durationMs: number;
  provenance: ProvenanceTier;
  output: Record<string, unknown>;
  errorMessage?: string;
}

function validateSafeColName(val: unknown, field: string): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') throw new Error(`Invalid argument "${field}": expected string.`);
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 120) {
    throw new Error(`Invalid argument "${field}": must be 1..120 characters.`);
  }
  return trimmed;
}

function sanitizeToolInput(toolName: string, rawInput: Record<string, unknown>): Record<string, unknown> {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new Error(`Tool "${toolName}" expects an object input.`);
  }
  if (toolName === 'inspect_video_intelligence') {
    const rawVid = rawInput.videoAssetId;
    if (rawVid !== undefined && rawVid !== null && rawVid !== '') {
      if (typeof rawVid !== 'string' || !UUID_REGEX.test(rawVid.trim())) {
        throw new Error('videoAssetId must be a valid UUID.');
      }
      return { videoAssetId: rawVid.trim() };
    }
    return {};
  }

  const rawDs = rawInput.datasetId;
  if (typeof rawDs !== 'string' || !UUID_REGEX.test(rawDs.trim())) {
    throw new Error(`Tool "${toolName}" requires a valid datasetId UUID.`);
  }
  const clean: Record<string, unknown> = { datasetId: rawDs.trim() };
  if (toolName === 'detect_anomalies') {
    const col = validateSafeColName(rawInput.column, 'column');
    if (col) clean.column = col;
  } else if (toolName === 'fit_regression') {
    const targetColumn = validateSafeColName(rawInput.targetColumn, 'targetColumn');
    if (targetColumn) clean.targetColumn = targetColumn;
  } else if (toolName === 'test_hypothesis') {
    const groupColumn = validateSafeColName(rawInput.groupColumn, 'groupColumn');
    const valueColumn = validateSafeColName(rawInput.valueColumn, 'valueColumn');
    if (groupColumn) clean.groupColumn = groupColumn;
    if (valueColumn) clean.valueColumn = valueColumn;
  }
  return clean;
}

export class ControlledToolRegistry {
  private readonly allowedTools = new Set([
    'profile_dataset',
    'compute_correlations',
    'detect_anomalies',
    'fit_regression',
    'test_hypothesis',
    'inspect_video_intelligence'
  ]);

  listToolNames(): string[] {
    return Array.from(this.allowedTools);
  }

  private async loadDatasetRows(
    ctx: ToolExecutionContext,
    datasetId: string
  ) {
    const res = await ctx.client.query<{
      id: string;
      name: string;
      source_type: DatasetSourceType;
      raw_storage_key: string;
      original_filename: string | null;
      row_count: number;
      column_count: number;
      schema_json: unknown[];
    }>(
      `SELECT d.id, d.name, d.source_type, dv.raw_storage_key, dv.original_filename,
              dv.row_count, dv.column_count, dv.schema_json
       FROM datasets d
       JOIN dataset_versions dv ON dv.id = d.latest_version_id
       WHERE d.id = $1 AND d.project_id = $2`,
      [datasetId, ctx.projectId]
    );
    const meta = res.rows[0];
    if (!meta) {
      throw new Error(`Dataset ${datasetId} not found in authorized project.`);
    }
    const buf = await (ctx.storage ?? resolveActiveObjectStorageProvider()).getObject(meta.raw_storage_key);
    if (!buf) {
      throw new Error(`Storage object for dataset ${datasetId} is unavailable.`);
    }
    const ingested = ingestDatasetBuffer(buf, {
      sourceType: meta.source_type,
      filename: meta.original_filename ?? undefined
    });
    return { meta, ingested };
  }

  async executeTool(
    ctx: ToolExecutionContext,
    toolName: string,
    input: Record<string, unknown>,
    timeoutMs = 8_000,
    signal?: AbortSignal
  ): Promise<ToolInvocationOutcome> {
    if (!this.allowedTools.has(toolName)) {
      return {
        toolName,
        input: {},
        status: 'failed',
        durationMs: 0,
        provenance: 'OBSERVED_EVIDENCE',
        output: {},
        errorMessage: `Disallowed or unknown investigator tool "${toolName}".`
      };
    }

    const start = Date.now();
    let timer: NodeJS.Timeout | null = null;
    let abortHandler: (() => void) | null = null;

    try {
      if (signal?.aborted) {
        throw new Error(`Tool ${toolName} aborted prior to execution.`);
      }
      const cleanInput = sanitizeToolInput(toolName, input);
      const boundedTimeout = Math.max(100, Math.min(30_000, Math.floor(timeoutMs)));
      const work = this.dispatchTool(ctx, toolName, cleanInput);
      const outcome = await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Tool ${toolName} exceeded ${boundedTimeout}ms timeout.`)),
            boundedTimeout
          );
          if (signal) {
            abortHandler = () => reject(new Error(`Tool ${toolName} was cancelled.`));
            signal.addEventListener('abort', abortHandler, { once: true });
          }
        })
      ]);
      return {
        toolName,
        input: cleanInput,
        status: 'succeeded',
        durationMs: Date.now() - start,
        provenance: outcome.provenance,
        output: outcome.output
      };
    } catch (err) {
      return {
        toolName,
        input: {},
        status: 'failed',
        durationMs: Date.now() - start,
        provenance: 'OBSERVED_EVIDENCE',
        output: {},
        errorMessage: err instanceof Error ? err.message : 'Tool execution error'
      };
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
    }
  }

  private async dispatchTool(
    ctx: ToolExecutionContext,
    toolName: string,
    input: Record<string, unknown>
  ): Promise<{ provenance: ProvenanceTier; output: Record<string, unknown> }> {
    if (toolName === 'profile_dataset') {
      const datasetId = String(input.datasetId || '');
      const { meta, ingested } = await this.loadDatasetRows(ctx, datasetId);
      return {
        provenance: 'OBSERVED_EVIDENCE',
        output: {
          datasetId: meta.id,
          name: meta.name,
          sourceType: meta.source_type,
          rowCount: ingested.rowCount,
          columnCount: ingested.columnCount,
          duplicateRowCount: ingested.duplicateRowCount,
          warnings: ingested.warnings,
          columns: ingested.columns.map((c) => ({
            name: c.name,
            type: c.inferredType,
            missingPct: c.missingPct,
            uniqueCount: c.uniqueCount,
            mean: c.numericStats?.mean ?? null,
            stdDev: c.numericStats?.stdDev ?? null
          }))
        }
      };
    }

    if (toolName === 'compute_correlations') {
      const datasetId = String(input.datasetId || '');
      const { ingested } = await this.loadDatasetRows(ctx, datasetId);
      const numericCols = ingested.columns
        .filter((c) => c.inferredType === 'integer' || c.inferredType === 'float')
        .map((c) => c.name);
      const corr = computeCorrelationMatrix(ingested.rows, numericCols);
      return {
        provenance: 'CALCULATED_METRIC',
        output: {
          columns: corr.columns,
          topPairs: corr.pairs.slice(0, 8),
          nonCausalReminder: 'Correlation reflects linear/monotonic association, not causation.'
        }
      };
    }

    if (toolName === 'detect_anomalies') {
      const datasetId = String(input.datasetId || '');
      const { ingested } = await this.loadDatasetRows(ctx, datasetId);
      const numericCols = ingested.columns
        .filter((c) => c.inferredType === 'integer' || c.inferredType === 'float')
        .map((c) => c.name);
      const targetCol =
        typeof input.column === 'string' && numericCols.includes(input.column)
          ? input.column
          : numericCols[0];
      if (!targetCol) {
        return {
          provenance: 'ANALYTICAL_INFERENCE',
          output: { message: 'No numeric columns available for anomaly detection.', anomalies: [] }
        };
      }
      const vals = ingested.rows
        .map((r) => r[targetCol])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const anomalies = detectNumericAnomalies(vals);
      return {
        provenance: 'ANALYTICAL_INFERENCE',
        output: {
          column: targetCol,
          sampleCount: vals.length,
          anomalyCount: anomalies.length,
          anomalies: anomalies.slice(0, 10)
        }
      };
    }

    if (toolName === 'fit_regression') {
      const datasetId = String(input.datasetId || '');
      const { ingested } = await this.loadDatasetRows(ctx, datasetId);
      const numericCols = ingested.columns
        .filter((c) => c.inferredType === 'integer' || c.inferredType === 'float')
        .map((c) => c.name);
      const target =
        typeof input.targetColumn === 'string' && numericCols.includes(input.targetColumn)
          ? input.targetColumn
          : numericCols[0];
      const features = numericCols.filter((c) => c !== target).slice(0, 5);
      if (!target || features.length === 0) {
        return {
          provenance: 'ANALYTICAL_INFERENCE',
          output: { skipped: true, reason: 'Need at least 2 numeric columns to fit OLS regression.' }
        };
      }
      const ols = fitMultipleOlsRegression(ingested.rows, target, features);
      return {
        provenance: 'CALCULATED_METRIC',
        output: {
          targetColumn: ols.targetColumn,
          featureColumns: ols.featureColumns,
          rSquared: ols.rSquared,
          adjustedRSquared: ols.adjustedRSquared,
          fPValue: ols.fPValue,
          rmse: ols.rmse,
          coefficients: ols.coefficients
        }
      };
    }

    if (toolName === 'test_hypothesis') {
      const datasetId = String(input.datasetId || '');
      const { ingested } = await this.loadDatasetRows(ctx, datasetId);
      const numericCols = ingested.columns
        .filter((c) => c.inferredType === 'integer' || c.inferredType === 'float')
        .map((c) => c.name);
      const catCols = ingested.columns
        .filter((c) => c.inferredType === 'categorical' || c.inferredType === 'boolean')
        .map((c) => c.name);
      const groupCol =
        typeof input.groupColumn === 'string' && catCols.includes(input.groupColumn)
          ? input.groupColumn
          : catCols[0];
      const valCol =
        typeof input.valueColumn === 'string' && numericCols.includes(input.valueColumn)
          ? input.valueColumn
          : numericCols[0];
      if (!groupCol || !valCol) {
        return {
          provenance: 'CALCULATED_METRIC',
          output: { skipped: true, reason: 'Need categorical group column and numeric value column.' }
        };
      }
      const grouped: Record<string, number[]> = {};
      for (const r of ingested.rows) {
        const g = r[groupCol];
        const v = r[valCol];
        if (g !== null && g !== undefined && typeof v === 'number' && Number.isFinite(v)) {
          const k = String(g);
          grouped[k] = grouped[k] ?? [];
          grouped[k].push(v);
        }
      }
      const keys = Object.keys(grouped).filter((k) => grouped[k].length >= 2);
      if (keys.length === 2) {
        return {
          provenance: 'CALCULATED_METRIC',
          output: {
            groupColumn: groupCol,
            valueColumn: valCol,
            ...welchTTest(grouped[keys[0]], grouped[keys[1]], keys[0], keys[1])
          }
        };
      }
      if (keys.length >= 3) {
        return {
          provenance: 'CALCULATED_METRIC',
          output: {
            groupColumn: groupCol,
            valueColumn: valCol,
            ...oneWayAnova(grouped)
          }
        };
      }
      return {
        provenance: 'CALCULATED_METRIC',
        output: { skipped: true, reason: 'Fewer than 2 valid groups with >=2 rows.' }
      };
    }

    // inspect_video_intelligence
    const videoId = typeof input.videoAssetId === 'string' ? input.videoAssetId : null;
    const vRes = await ctx.client.query<{
      id: string;
      title: string;
      source_type: string;
      status: string;
      duration_sec: number | null;
    }>(
      `SELECT id, title, source_type, status, duration_sec
       FROM video_assets
       WHERE project_id = $1 AND ($2::uuid IS NULL OR id = $2::uuid)
       ORDER BY created_at DESC LIMIT 5`,
      [ctx.projectId, videoId]
    );
    const caRes = await ctx.client.query<{
      id: string;
      video_asset_id: string;
      status: string;
      transcript_json: unknown[];
      limitations_json: string[];
      warnings_json: string[];
    }>(
      `SELECT id, video_asset_id, status, transcript_json, limitations_json, warnings_json
       FROM content_analyses
       WHERE project_id = $1 AND ($2::uuid IS NULL OR video_asset_id = $2::uuid)
       ORDER BY analyzed_at DESC LIMIT 5`,
      [ctx.projectId, videoId]
    );
    const psRes = await ctx.client.query<{
      id: string;
      title: string;
      stability_score: number | null;
      rebuffer_ratio: number | null;
      event_count: number;
    }>(
      `SELECT id, title, stability_score, rebuffer_ratio, event_count
       FROM playback_sessions
       WHERE project_id = $1 AND ($2::uuid IS NULL OR video_asset_id = $2::uuid)
       ORDER BY created_at DESC LIMIT 5`,
      [ctx.projectId, videoId]
    );

    return {
      provenance: 'OBSERVED_EVIDENCE',
      output: {
        videoAssets: vRes.rows,
        contentAnalysesCount: caRes.rowCount ?? 0,
        contentAnalyses: caRes.rows.map((a) => ({
          id: a.id,
          videoAssetId: a.video_asset_id,
          status: a.status,
          transcriptSegmentCount: Array.isArray(a.transcript_json) ? a.transcript_json.length : 0,
          limitations: a.limitations_json
        })),
        playbackSessions: psRes.rows,
        p1203SeparationNote: 'Playback stability score is telemetry-derived and kept strictly distinct from ITU-T P.1203 MOS.'
      }
    };
  }
}
