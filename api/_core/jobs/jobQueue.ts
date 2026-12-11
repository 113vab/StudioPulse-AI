import crypto from 'node:crypto';
import type {
  AnalysisJobRecord,
  AnalyzeJobOptions,
  ContentAnalysisRecord,
  JobErrorInfo,
  JobStatus,
  JobType,
  MediaProcessingSummary
} from '../../../src/types/video.ts';
import {
  globalClickHouseSink,
  type ClickHouseAnalyticalSink
} from '../db/clickhouseMigrations.ts';
import {
  getGlobalMetadataDb,
  type SqliteMetadataDatabase
} from '../db/metadataDb.ts';
import { EvidenceGraphStore } from '../evidence/evidenceGraph.ts';

export interface EnqueueJobParams {
  videoId: string;
  jobType: JobType;
  idempotencyKey?: string;
  correlationId?: string;
  options?: AnalyzeJobOptions;
  maxAttempts?: number;
}

export interface JobQueue {
  enqueue(params: EnqueueJobParams): { job: AnalysisJobRecord; deduplicated: boolean };
  getJob(jobId: string): AnalysisJobRecord | undefined;
  listJobsForVideo(videoId: string, limit?: number, offset?: number): AnalysisJobRecord[];
  listAllJobs?(limit?: number, offset?: number): AnalysisJobRecord[];
  markProcessing(jobId: string, stage?: string): AnalysisJobRecord | undefined;
  updateProgress(jobId: string, progressPct: number, stage: string): AnalysisJobRecord | undefined;
  completeJob(
    jobId: string,
    status: Extract<JobStatus, 'completed' | 'degraded'>,
    result: MediaProcessingSummary | undefined,
    warnings?: string[],
    contentResult?: ContentAnalysisRecord
  ): AnalysisJobRecord | undefined;
  failJob(jobId: string, error: JobErrorInfo, warnings?: string[]): AnalysisJobRecord | undefined;
  retryJob(jobId: string): AnalysisJobRecord | undefined;
  clear(): void;
}

export class InMemoryJobQueue implements JobQueue {
  private readonly dbOverride?: SqliteMetadataDatabase;
  private readonly chSink: ClickHouseAnalyticalSink;

  constructor(
    db?: SqliteMetadataDatabase,
    chSink: ClickHouseAnalyticalSink = globalClickHouseSink
  ) {
    this.dbOverride = db;
    this.chSink = chSink;
  }

  private getDb(): SqliteMetadataDatabase {
    return this.dbOverride ?? getGlobalMetadataDb();
  }

  private persistJob(job: AnalysisJobRecord, materializeEvidence = false): AnalysisJobRecord {
    const db = this.getDb();
    db.runTransaction(() => {
      db.db
        .prepare(
          `INSERT OR REPLACE INTO analysis_jobs
            (id, video_id, job_type, idempotency_key, status, progress_pct, stage, attempts, max_attempts, created_at, updated_at, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          job.id,
          job.videoId,
          job.jobType,
          job.idempotencyKey ?? null,
          job.status,
          job.progressPct,
          job.stage,
          job.attempts,
          job.maxAttempts,
          job.createdAt,
          job.updatedAt,
          JSON.stringify(job)
        );
    });

    if (materializeEvidence) {
      new EvidenceGraphStore(db, this.chSink).materializeJob(job);
    }

    void this.chSink.syncRow({
      table: 'sp_analysis_jobs',
      db,
      row: {
        id: job.id,
        video_id: job.videoId,
        job_type: job.jobType,
        status: job.status,
        progress_pct: job.progressPct,
        stage: job.stage,
        attempts: job.attempts,
        created_at: job.createdAt,
        updated_at: job.updatedAt,
        payload_json: JSON.stringify(job)
      }
    });

    return job;
  }

  enqueue(params: EnqueueJobParams): { job: AnalysisJobRecord; deduplicated: boolean } {
    const db = this.getDb();

    const normalizedOptions: Required<AnalyzeJobOptions> = {
      analysisMode:
        params.options?.analysisMode ??
        (params.jobType === 'content_analysis' ? 'full' : 'ingestion'),
      samplingIntervalSec: Math.max(2, Math.min(60, params.options?.samplingIntervalSec ?? 10)),
      maxFrames: Math.max(1, Math.min(12, params.options?.maxFrames ?? 8)),
      includeAudio: params.options?.includeAudio ?? true,
      includeScenes: params.options?.includeScenes ?? true,
      includeTranscription: params.options?.includeTranscription ?? true,
      includeOcr: params.options?.includeOcr ?? true,
      includeVisualDetection: params.options?.includeVisualDetection ?? true,
      includeChapters: params.options?.includeChapters ?? true,
      languageHint: params.options?.languageHint ?? '',
      force: params.options?.force ?? false
    };

    const result = db.runTransaction(() => {
      if (params.idempotencyKey) {
        const existingIdem = db.db
          .prepare(
            'SELECT payload_json FROM analysis_jobs WHERE video_id = ? AND job_type = ? AND idempotency_key = ?'
          )
          .get(params.videoId, params.jobType, params.idempotencyKey) as
          | { payload_json: string }
          | undefined;
        if (existingIdem) {
          return {
            job: JSON.parse(existingIdem.payload_json) as AnalysisJobRecord,
            deduplicated: true
          };
        }
      }

      if (!normalizedOptions.force) {
        const activeRow = db.db
          .prepare(
            `SELECT payload_json FROM analysis_jobs
             WHERE video_id = ? AND job_type = ? AND status IN ('queued', 'processing')
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(params.videoId, params.jobType) as { payload_json: string } | undefined;
        if (activeRow) {
          return {
            job: JSON.parse(activeRow.payload_json) as AnalysisJobRecord,
            deduplicated: true
          };
        }
      }

      const now = new Date().toISOString();
      const id = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const job: AnalysisJobRecord = {
        id,
        idempotencyKey: params.idempotencyKey,
        ...(params.correlationId ? { correlationId: params.correlationId } : {}),
        videoId: params.videoId,
        jobType: params.jobType,
        status: 'queued',
        progressPct: 0,
        stage: 'queued',
        attempts: 0,
        maxAttempts: Math.max(1, Math.min(5, params.maxAttempts ?? 2)),
        options: normalizedOptions,
        createdAt: now,
        updatedAt: now,
        warnings: []
      };

      db.db
        .prepare(
          `INSERT INTO analysis_jobs
            (id, video_id, job_type, idempotency_key, status, progress_pct, stage, attempts, max_attempts, created_at, updated_at, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          job.id,
          job.videoId,
          job.jobType,
          job.idempotencyKey ?? null,
          job.status,
          job.progressPct,
          job.stage,
          job.attempts,
          job.maxAttempts,
          job.createdAt,
          job.updatedAt,
          JSON.stringify(job)
        );

      return { job, deduplicated: false };
    });

    if (!result.deduplicated) {
      void this.chSink.syncRow({
        table: 'sp_analysis_jobs',
        db,
        row: {
          id: result.job.id,
          video_id: result.job.videoId,
          job_type: result.job.jobType,
          status: result.job.status,
          progress_pct: result.job.progressPct,
          stage: result.job.stage,
          attempts: result.job.attempts,
          created_at: result.job.createdAt,
          updated_at: result.job.updatedAt,
          payload_json: JSON.stringify(result.job)
        }
      });
    }

    return result;
  }

  getJob(jobId: string): AnalysisJobRecord | undefined {
    const row = this.getDb()
      .db.prepare('SELECT payload_json FROM analysis_jobs WHERE id = ?')
      .get(jobId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as AnalysisJobRecord) : undefined;
  }

  listJobsForVideo(videoId: string, limit = 50, offset = 0): AnalysisJobRecord[] {
    const rows = this.getDb()
      .db.prepare(
        'SELECT payload_json FROM analysis_jobs WHERE video_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?'
      )
      .all(videoId, Math.max(1, Math.min(200, limit)), Math.max(0, offset)) as Array<{
      payload_json: string;
    }>;
    return rows.map((r) => JSON.parse(r.payload_json) as AnalysisJobRecord);
  }

  listAllJobs(limit = 50, offset = 0): AnalysisJobRecord[] {
    const rows = this.getDb()
      .db.prepare('SELECT payload_json FROM analysis_jobs ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(Math.max(1, Math.min(200, limit)), Math.max(0, offset)) as Array<{
      payload_json: string;
    }>;
    return rows.map((r) => JSON.parse(r.payload_json) as AnalysisJobRecord);
  }

  markProcessing(jobId: string, stage = 'starting'): AnalysisJobRecord | undefined {
    const job = this.getJob(jobId);
    if (!job) return undefined;
    const now = new Date().toISOString();
    job.status = 'processing';
    job.stage = stage;
    job.progressPct = Math.max(job.progressPct, 5);
    job.attempts += 1;
    job.startedAt = job.startedAt ?? now;
    job.updatedAt = now;
    return this.persistJob(job, false);
  }

  updateProgress(jobId: string, progressPct: number, stage: string): AnalysisJobRecord | undefined {
    const job = this.getJob(jobId);
    if (!job) return undefined;
    job.progressPct = Math.max(0, Math.min(100, progressPct));
    job.stage = stage;
    job.updatedAt = new Date().toISOString();
    return this.persistJob(job, false);
  }

  completeJob(
    jobId: string,
    status: Extract<JobStatus, 'completed' | 'degraded'>,
    result: MediaProcessingSummary | undefined,
    warnings: string[] = [],
    contentResult?: ContentAnalysisRecord
  ): AnalysisJobRecord | undefined {
    const job = this.getJob(jobId);
    if (!job) return undefined;
    const now = new Date().toISOString();
    job.status = status;
    job.progressPct = 100;
    job.stage = status;
    job.result = result;
    if (contentResult) {
      job.contentResult = contentResult;
    }
    job.warnings = warnings;
    job.completedAt = now;
    job.updatedAt = now;
    if (job.startedAt) {
      const elapsed = Date.parse(now) - Date.parse(job.startedAt);
      if (Number.isFinite(elapsed) && elapsed >= 0) job.durationMs = elapsed;
    }
    job.error = undefined;
    return this.persistJob(job, true);
  }

  failJob(
    jobId: string,
    error: JobErrorInfo,
    warnings: string[] = []
  ): AnalysisJobRecord | undefined {
    const job = this.getJob(jobId);
    if (!job) return undefined;
    const now = new Date().toISOString();
    job.status = 'failed';
    job.stage = error.stage || 'failed';
    job.error = error;
    job.warnings = warnings;
    job.completedAt = now;
    job.updatedAt = now;
    if (job.startedAt) {
      const elapsed = Date.parse(now) - Date.parse(job.startedAt);
      if (Number.isFinite(elapsed) && elapsed >= 0) job.durationMs = elapsed;
    }
    return this.persistJob(job, true);
  }

  retryJob(jobId: string): AnalysisJobRecord | undefined {
    const job = this.getJob(jobId);
    if (!job) return undefined;
    if (job.status !== 'failed' || !job.error?.retryable || job.attempts >= job.maxAttempts) {
      return undefined;
    }
    job.status = 'queued';
    job.stage = 'retrying';
    job.progressPct = 0;
    job.completedAt = undefined;
    job.updatedAt = new Date().toISOString();
    return this.persistJob(job, false);
  }

  clear(): void {
    this.getDb().db.prepare('DELETE FROM analysis_jobs').run();
  }
}

export const globalJobQueue: JobQueue = new InMemoryJobQueue();
