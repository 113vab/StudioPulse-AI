import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AnalysisJobRecord, MediaProcessingSummary } from '../../../src/types/video.ts';
import { probeMediaBinaries } from '../capabilities.ts';
import {
  MediaProcessingError,
  getMaxIngestBytes,
  runSandboxedMediaPipeline,
  type MediaProcessorConfig
} from '../media/mediaProcessor.ts';
import { validateOutboundUrl, type DnsResolver } from '../security/urlValidator.ts';
import { globalObjectStorage, type ObjectStorageProvider } from '../storage/objectStorage.ts';
import { globalVideoAssetStore, type VideoAssetStore } from '../storage/videoAssetStore.ts';
import { globalJobQueue, type JobQueue } from './jobQueue.ts';
import { globalLogger, globalObservability } from '../observability/logger.ts';

import {
  runContentIntelligencePipeline,
  type ContentPipelineDependencies
} from '../content/contentPipeline.ts';
import {
  globalContentAnalysisStore,
  type ContentAnalysisStore
} from '../storage/contentAnalysisStore.ts';

export interface WorkerDependencies {
  jobQueue?: JobQueue;
  assetStore?: VideoAssetStore;
  storage?: ObjectStorageProvider;
  analysisStore?: ContentAnalysisStore;
  processorConfig?: MediaProcessorConfig;
  contentDeps?: ContentPipelineDependencies;
  dnsResolver?: DnsResolver;
  fetchImpl?: typeof fetch;
}

async function downloadExternalMediaToTemp(params: {
  url: string;
  maxBytes: number;
  dnsResolver?: DnsResolver;
  fetchImpl?: typeof fetch;
}): Promise<{ tempDir: string; filePath: string }> {
  const maxRedirects = 3;
  const fetchImpl = params.fetchImpl ?? fetch;
  let currentUrl = params.url;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = await validateOutboundUrl(currentUrl, { dnsResolver: params.dnsResolver });
    if (!check.valid || !check.normalizedUrl) {
      throw new MediaProcessingError(
        check.errorCode || 'SSRF_BLOCKED',
        check.errorMessage || 'Target URL blocked by SSRF policy.',
        'download',
        false
      );
    }

    const resp = await fetchImpl(check.normalizedUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000)
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === maxRedirects) {
        throw new MediaProcessingError('REDIRECT_BLOCKED', 'Exceeded safe redirect limit.', 'download', false);
      }
      currentUrl = new URL(location, check.normalizedUrl).toString();
      continue;
    }

    if (resp.status === 401 || resp.status === 403) {
      throw new MediaProcessingError(
        'SOURCE_AUTH_REQUIRED',
        `Media download returned HTTP ${resp.status}; authentication or authorization is required.`,
        'download',
        false
      );
    }

    if (!resp.ok) {
      throw new MediaProcessingError(
        'DOWNLOAD_FAILED',
        `Media download returned HTTP ${resp.status}.`,
        'download',
        resp.status >= 500
      );
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > params.maxBytes) {
      throw new MediaProcessingError(
        'MEDIA_TOO_LARGE',
        `Remote media size (${contentLength} bytes) exceeds ingest limit (${params.maxBytes} bytes).`,
        'download',
        false
      );
    }

    const arrBuf = await resp.arrayBuffer();
    if (arrBuf.byteLength > params.maxBytes) {
      throw new MediaProcessingError(
        'MEDIA_TOO_LARGE',
        `Downloaded media (${arrBuf.byteLength} bytes) exceeds ingest limit (${params.maxBytes} bytes).`,
        'download',
        false
      );
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-dl-'));
    const ext = path.extname(new URL(check.normalizedUrl).pathname) || '.mp4';
    const filePath = path.join(tempDir, `source${ext.replace(/[^A-Za-z0-9.]/g, '') || '.mp4'}`);
    await fs.writeFile(filePath, Buffer.from(arrBuf));
    return { tempDir, filePath };
  }

  throw new MediaProcessingError('DOWNLOAD_FAILED', 'Download terminated unexpectedly.', 'download', false);
}

export async function executeMediaIngestionJob(
  jobId: string,
  deps: WorkerDependencies = {}
): Promise<AnalysisJobRecord | undefined> {
  const startedMs = performance.now();
  const queue = deps.jobQueue ?? globalJobQueue;
  const assets = deps.assetStore ?? globalVideoAssetStore;
  const storage = deps.storage ?? globalObjectStorage;

  const job = queue.markProcessing(jobId, 'validating_asset');
  if (!job) return undefined;

  globalObservability.recordJobStarted();
  globalLogger.info('worker.job.started', {
    correlationId: job.correlationId,
    jobId: job.id,
    videoId: job.videoId,
    details: { jobType: job.jobType, attempt: job.attempts, maxAttempts: job.maxAttempts }
  });

  const asset = assets.getById(job.videoId);
  if (!asset) {
    const missing = queue.failJob(jobId, {
      code: 'VIDEO_NOT_FOUND',
      message: `Video asset "${job.videoId}" does not exist.`,
      retryable: false,
      stage: 'validating_asset'
    });
    const durationMs = performance.now() - startedMs;
    globalObservability.recordJobFinished({ status: 'failed', durationMs });
    globalLogger.error('worker.job.failed', {
      correlationId: job.correlationId,
      jobId: job.id,
      videoId: job.videoId,
      durationMs,
      errorCode: 'VIDEO_NOT_FOUND'
    });
    return missing;
  }

  asset.latestJobId = job.id;
  asset.status = 'processing';
  asset.updatedAt = new Date().toISOString();
  assets.update(asset);

  if (asset.inspection.drmProtected) {
    asset.status = 'restricted';
    assets.update(asset);
    const drmFail = queue.failJob(jobId, {
      code: 'DRM_PROTECTED_SOURCE',
      message: 'DRM-protected streams cannot be ingested or processed.',
      retryable: false,
      stage: 'validating_asset'
    });
    const durationMs = performance.now() - startedMs;
    globalObservability.recordJobFinished({ status: 'failed', durationMs });
    globalLogger.warn('worker.job.failed', {
      correlationId: job.correlationId,
      jobId: job.id,
      videoId: job.videoId,
      durationMs,
      errorCode: 'DRM_PROTECTED_SOURCE'
    });
    return drmFail;
  }

  // Non-downloadable third-party embed sources (YouTube, Vimeo, Twitch)
  if (!asset.inspection.capabilities.contentAccessCapabilities.canDownloadSource) {
    const binaries = deps.processorConfig?.forceBinariesAvailable
      ? {
          ffprobeAvailable: deps.processorConfig.forceBinariesAvailable.ffprobe,
          ffmpegAvailable: deps.processorConfig.forceBinariesAvailable.ffmpeg
        }
      : await probeMediaBinaries();

    const summary: MediaProcessingSummary = {
      ffprobeStatus: 'skipped',
      ffmpegStatus: 'skipped',
      probedMetadata: null,
      keyframes: [],
      sceneFrames: [],
      limitations: [
        `Connector "${asset.sourceType}" does not permit server-side media downloading. Official metadata is preserved without fabricating container metrics.`
      ]
    };

    asset.status = 'degraded';
    asset.inspection.mediaProcessingStatus = {
      phase: 'degraded',
      ffprobeAvailable: binaries.ffprobeAvailable,
      ffmpegAvailable: binaries.ffmpegAvailable,
      latestJobId: job.id,
      message: summary.limitations[0]
    };
    asset.updatedAt = new Date().toISOString();
    assets.update(asset);

    if (job.jobType === 'content_analysis') {
      const contentResult = await runContentIntelligencePipeline({
        asset,
        jobId: job.id,
        mediaSummary: summary,
        options: job.options,
        onProgress: (pct, stage) => queue.updateProgress(jobId, pct, stage),
        deps: {
          ...deps.contentDeps,
          storage,
          analysisStore: deps.analysisStore ?? globalContentAnalysisStore
        }
      });
      const finished = queue.completeJob(
        jobId,
        'degraded',
        summary,
        contentResult.limitations,
        contentResult
      );
      const durationMs = performance.now() - startedMs;
      globalObservability.recordJobFinished({ status: 'degraded', durationMs });
      globalLogger.info('worker.job.finished', {
        correlationId: job.correlationId,
        jobId: job.id,
        videoId: job.videoId,
        durationMs,
        details: { jobType: job.jobType, status: 'degraded', sourceType: asset.sourceType }
      });
      return finished;
    }

    const finished = queue.completeJob(jobId, 'degraded', summary, summary.limitations);
    const durationMs = performance.now() - startedMs;
    globalObservability.recordJobFinished({ status: 'degraded', durationMs });
    globalLogger.info('worker.job.finished', {
      correlationId: job.correlationId,
      jobId: job.id,
      videoId: job.videoId,
      durationMs,
      details: { jobType: job.jobType, status: 'degraded', sourceType: asset.sourceType }
    });
    return finished;
  }

  let tempCleanupDir: string | null = null;
  try {
    let summary: MediaProcessingSummary | undefined;
    const existingIngestionSummary =
      job.jobType === 'content_analysis' && job.options.analysisMode === 'content'
        ? queue
            .listJobsForVideo(asset.id)
            .find((j) => j.id !== job.id && j.result && j.result.ffprobeStatus === 'completed')
            ?.result
        : undefined;

    if (existingIngestionSummary) {
      summary = existingIngestionSummary;
    } else {
      let inputPath: string | null = null;

      if (asset.sourceType === 'local_upload' && asset.uploadInfo) {
        queue.updateProgress(jobId, 10, 'loading_staged_upload');
        if (storage.getLocalFilePath) {
          inputPath = await storage.getLocalFilePath(asset.uploadInfo.storageKey);
        }
        if (!inputPath) {
          const objBuf = await storage.getObject(asset.uploadInfo.storageKey);
          if (objBuf) {
            tempCleanupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-in-'));
            inputPath = path.join(tempCleanupDir, asset.uploadInfo.sanitizedFilename);
            await fs.writeFile(inputPath, objBuf);
          }
        }
        if (!inputPath) {
          throw new MediaProcessingError(
            'UPLOAD_OBJECT_MISSING',
            'Staged upload binary could not be located in object storage.',
            'loading_staged_upload',
            false
          );
        }
      } else if (asset.sourceUrl) {
        if (!asset.inspection.accessible) {
          throw new MediaProcessingError(
            'SOURCE_NOT_ACCESSIBLE',
            'External media source is restricted or inaccessible.',
            'download',
            false
          );
        }
        queue.updateProgress(jobId, 12, 'downloading_media');
        const dl = await downloadExternalMediaToTemp({
          url: asset.sourceUrl,
          maxBytes: deps.processorConfig?.maxInputBytes ?? getMaxIngestBytes(),
          dnsResolver: deps.dnsResolver,
          fetchImpl: deps.fetchImpl
        });
        tempCleanupDir = dl.tempDir;
        inputPath = dl.filePath;
      } else {
        throw new MediaProcessingError(
          'NO_MEDIA_INPUT',
          'No staged upload or downloadable URL available for processing.',
          'validating_asset',
          false
        );
      }

      summary = await runSandboxedMediaPipeline({
        videoId: asset.id,
        jobId: job.id,
        inputPath,
        config: {
          ...deps.processorConfig,
          storage,
          samplingIntervalSec: job.options.samplingIntervalSec,
          maxFrames: job.options.maxFrames,
          includeAudio: job.options.includeAudio,
          includeScenes: job.options.includeScenes
        },
        onProgress: (pct, stage) => {
          const scaledPct = job.jobType === 'content_analysis' ? Math.round(pct * 0.55) : pct;
          queue.updateProgress(jobId, scaledPct, stage);
        }
      });

      // Enrich verified metadata ONLY from actual FFprobe output
      if (summary.probedMetadata) {
        asset.probedMetadata = summary.probedMetadata;
        const primaryVideo = summary.probedMetadata.videoStreams[0];
        if (asset.inspection.metadata) {
          asset.inspection.metadata = {
            ...asset.inspection.metadata,
            durationSec: summary.probedMetadata.durationSec ?? asset.inspection.metadata.durationSec,
            codec: primaryVideo?.codec ?? asset.inspection.metadata.codec,
            resolution: primaryVideo?.resolution ?? asset.inspection.metadata.resolution,
            width: primaryVideo?.width ?? asset.inspection.metadata.width,
            height: primaryVideo?.height ?? asset.inspection.metadata.height,
            fps: primaryVideo?.fps ?? asset.inspection.metadata.fps,
            bitrateKbps:
              summary.probedMetadata.bitrateKbps ??
              primaryVideo?.bitrateKbps ??
              asset.inspection.metadata.bitrateKbps,
            fileSizeBytes:
              summary.probedMetadata.fileSizeBytes ?? asset.inspection.metadata.fileSizeBytes,
            sourceMetadataMethod: 'ffprobe'
          };
        }
      }
    }

    const isIngestionCompleted =
      summary.ffprobeStatus === 'completed' && summary.ffmpegStatus === 'completed';

    const binaries = deps.processorConfig?.forceBinariesAvailable
      ? {
          ffprobeAvailable: deps.processorConfig.forceBinariesAvailable.ffprobe,
          ffmpegAvailable: deps.processorConfig.forceBinariesAvailable.ffmpeg
        }
      : await probeMediaBinaries();

    if (job.jobType === 'content_analysis') {
      const contentResult = await runContentIntelligencePipeline({
        asset,
        jobId: job.id,
        mediaSummary: summary,
        options: job.options,
        onProgress: (pct, stage) => queue.updateProgress(jobId, pct, stage),
        deps: {
          ...deps.contentDeps,
          storage,
          analysisStore: deps.analysisStore ?? globalContentAnalysisStore
        }
      });

      const finalStatus =
        isIngestionCompleted && contentResult.status === 'completed' ? 'completed' : 'degraded';

      asset.status = finalStatus === 'completed' ? 'processed' : 'degraded';
      asset.inspection.mediaProcessingStatus = {
        phase: finalStatus,
        ffprobeAvailable: binaries.ffprobeAvailable,
        ffmpegAvailable: binaries.ffmpegAvailable,
        latestJobId: job.id,
        message:
          finalStatus === 'completed'
            ? 'Media ingestion and Content Intelligence analysis completed.'
            : contentResult.limitations[0] || 'Content analysis completed in degraded mode.'
      };
      asset.updatedAt = new Date().toISOString();
      assets.update(asset);

      const finished = queue.completeJob(
        jobId,
        finalStatus,
        summary,
        contentResult.limitations,
        contentResult
      );
      const durationMs = performance.now() - startedMs;
      globalObservability.recordJobFinished({ status: finalStatus, durationMs });
      globalLogger.info('worker.job.finished', {
        correlationId: job.correlationId,
        jobId: job.id,
        videoId: job.videoId,
        durationMs,
        details: { jobType: job.jobType, status: finalStatus, sourceType: asset.sourceType }
      });
      return finished;
    }

    const finalStatus = isIngestionCompleted ? 'completed' : 'degraded';
    asset.status = isIngestionCompleted ? 'processed' : 'degraded';
    asset.inspection.mediaProcessingStatus = {
      phase: finalStatus,
      ffprobeAvailable: binaries.ffprobeAvailable,
      ffmpegAvailable: binaries.ffmpegAvailable,
      latestJobId: job.id,
      message: isIngestionCompleted
        ? 'FFprobe metadata probing and FFmpeg artifact extraction completed.'
        : summary.limitations.join(' ') || 'Media processing completed in degraded mode.'
    };
    asset.updatedAt = new Date().toISOString();
    assets.update(asset);

    const finished = queue.completeJob(jobId, finalStatus, summary, summary.limitations);
    const durationMs = performance.now() - startedMs;
    globalObservability.recordJobFinished({ status: finalStatus, durationMs });
    globalLogger.info('worker.job.finished', {
      correlationId: job.correlationId,
      jobId: job.id,
      videoId: job.videoId,
      durationMs,
      details: { jobType: job.jobType, status: finalStatus, sourceType: asset.sourceType }
    });
    return finished;
  } catch (err) {
    const procErr =
      err instanceof MediaProcessingError
        ? err
        : new MediaProcessingError(
            'WORKER_EXECUTION_ERROR',
            err instanceof Error ? err.message : String(err),
            'processing',
            false
          );

    asset.status = 'degraded';
    asset.inspection.mediaProcessingStatus = {
      ...asset.inspection.mediaProcessingStatus,
      phase: 'failed',
      latestJobId: job.id,
      message: procErr.message
    };
    asset.updatedAt = new Date().toISOString();
    assets.update(asset);

    const failed = queue.failJob(jobId, {
      code: procErr.code,
      message: procErr.message,
      retryable: procErr.retryable,
      stage: procErr.stage
    });

    const durationMs = performance.now() - startedMs;
    globalObservability.recordJobFinished({ status: 'failed', durationMs });
    globalLogger.error('worker.job.failed', {
      correlationId: job.correlationId,
      jobId: job.id,
      videoId: job.videoId,
      durationMs,
      errorCode: procErr.code,
      details: { stage: procErr.stage, message: procErr.message, retryable: procErr.retryable }
    });

    if (procErr.retryable && failed && failed.attempts < failed.maxAttempts) {
      const retried = queue.retryJob(jobId);
      if (retried) {
        globalObservability.recordJobRetry();
        globalLogger.warn('worker.job.retry_scheduled', {
          correlationId: job.correlationId,
          jobId: job.id,
          videoId: job.videoId,
          details: { nextAttempt: retried.attempts + 1, maxAttempts: retried.maxAttempts }
        });
        scheduleMediaJob(jobId, deps);
      }
    }

    return failed;
  } finally {
    if (tempCleanupDir) {
      await fs.rm(tempCleanupDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export function scheduleMediaJob(jobId: string, deps: WorkerDependencies = {}): void {
  if (process.env.DISABLE_INLINE_WORKER === 'true') {
    return;
  }
  setImmediate(() => {
    void executeMediaIngestionJob(jobId, deps);
  });
}
