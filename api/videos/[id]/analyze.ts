import type { AnalyzeJobOptions } from '../../../src/types/video.ts';
import { globalJobQueue } from '../../_core/jobs/jobQueue.ts';
import { scheduleMediaJob } from '../../_core/jobs/mediaWorker.ts';
import { ApiError, withApiGateway } from '../../_core/security/gateway.ts';
import { toPublicJobProjection } from '../../_core/security/projections.ts';
import { globalVideoAssetStore } from '../../_core/storage/videoAssetStore.ts';

const FORBIDDEN_OPTION_KEYS = [
  'ffmpegArgs',
  'ffprobeArgs',
  'command',
  'cliArgs',
  'customFilter',
  'shellCommand',
  'args'
];

export default withApiGateway(
  {
    methods: ['POST'],
    rateLimitBucket: 'analyze',
    supportsIdempotency: true
  },
  async (ctx) => {
    const rawId = ctx.query.id;
    const videoId = Array.isArray(rawId) ? rawId[0] : rawId;

    if (!videoId || !/^[A-Za-z0-9_-]{4,64}$/.test(videoId)) {
      throw new ApiError(400, 'INVALID_VIDEO_ID', 'A valid video asset ID is required.');
    }

    for (const badKey of FORBIDDEN_OPTION_KEYS) {
      if (ctx.body[badKey] !== undefined) {
        throw new ApiError(
          400,
          'DISALLOWED_ARGUMENTS',
          `Custom command/FFmpeg argument "${badKey}" is strictly prohibited.`
        );
      }
    }

    const asset = globalVideoAssetStore.getById(videoId);
    if (!asset) {
      throw new ApiError(404, 'VIDEO_NOT_FOUND', `Video asset "${videoId}" was not found.`);
    }

    if (asset.inspection.drmProtected) {
      throw new ApiError(
        403,
        'DRM_PROTECTED_SOURCE',
        'Cannot enqueue media processing for DRM-protected media.'
      );
    }

    const options: AnalyzeJobOptions = {};
    let isContentRequested = false;

    if (ctx.body.analysisMode !== undefined) {
      if (
        ctx.body.analysisMode !== 'ingestion' &&
        ctx.body.analysisMode !== 'content' &&
        ctx.body.analysisMode !== 'full'
      ) {
        throw new ApiError(
          400,
          'INVALID_OPTIONS',
          'analysisMode must be one of: ingestion, content, full.'
        );
      }
      options.analysisMode = ctx.body.analysisMode;
      if (ctx.body.analysisMode === 'content' || ctx.body.analysisMode === 'full') {
        isContentRequested = true;
      }
    }

    if (ctx.body.runContentAnalysis === true) {
      isContentRequested = true;
      options.analysisMode = options.analysisMode ?? 'full';
    }

    if (ctx.body.samplingIntervalSec !== undefined) {
      const n = Number(ctx.body.samplingIntervalSec);
      if (!Number.isFinite(n) || n < 2 || n > 60) {
        throw new ApiError(
          400,
          'INVALID_OPTIONS',
          'samplingIntervalSec must be a number between 2 and 60.'
        );
      }
      options.samplingIntervalSec = n;
    }

    if (ctx.body.maxFrames !== undefined) {
      const n = Number(ctx.body.maxFrames);
      if (!Number.isFinite(n) || n < 1 || n > 12) {
        throw new ApiError(400, 'INVALID_OPTIONS', 'maxFrames must be a number between 1 and 12.');
      }
      options.maxFrames = n;
    }

    for (const boolKey of [
      'includeAudio',
      'includeScenes',
      'includeTranscription',
      'includeOcr',
      'includeVisualDetection',
      'includeChapters',
      'force'
    ] as const) {
      if (ctx.body[boolKey] !== undefined) {
        if (typeof ctx.body[boolKey] !== 'boolean') {
          throw new ApiError(400, 'INVALID_OPTIONS', `${boolKey} must be a boolean.`);
        }
        options[boolKey] = ctx.body[boolKey] as boolean;
        if (
          boolKey === 'includeTranscription' ||
          boolKey === 'includeOcr' ||
          boolKey === 'includeVisualDetection' ||
          boolKey === 'includeChapters'
        ) {
          isContentRequested = true;
        }
      }
    }

    if (ctx.body.languageHint !== undefined) {
      if (
        typeof ctx.body.languageHint !== 'string' ||
        !/^[A-Za-z0-9-]{2,16}$/.test(ctx.body.languageHint.trim())
      ) {
        throw new ApiError(
          400,
          'INVALID_OPTIONS',
          'languageHint must be a 2-16 character BCP-47 language tag (e.g. "en").'
        );
      }
      options.languageHint = ctx.body.languageHint.trim();
      isContentRequested = true;
    }

    const jobType = isContentRequested ? 'content_analysis' : 'media_ingestion';
    const { job, deduplicated } = globalJobQueue.enqueue({
      videoId,
      jobType,
      idempotencyKey: ctx.idempotencyKey,
      correlationId: ctx.requestId,
      options
    });

    if (!deduplicated) {
      asset.latestJobId = job.id;
      asset.inspection.mediaProcessingStatus = {
        ...asset.inspection.mediaProcessingStatus,
        phase: 'queued',
        latestJobId: job.id,
        message: 'Media ingestion job queued for asynchronous worker execution.'
      };
      asset.updatedAt = new Date().toISOString();
      globalVideoAssetStore.update(asset);
      scheduleMediaJob(job.id);
    }

    return {
      status: 202,
      body: {
        job: toPublicJobProjection(job),
        deduplicated,
        statusUrl: `/api/jobs/${job.id}`
      }
    };
  }
);
