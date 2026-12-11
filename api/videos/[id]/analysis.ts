import { globalJobQueue } from '../../_core/jobs/jobQueue.ts';
import { ApiError, withApiGateway } from '../../_core/security/gateway.ts';
import {
  toPublicContentAnalysis,
  toPublicJobProjection,
  toPublicVideoAsset
} from '../../_core/security/projections.ts';
import { globalContentAnalysisStore } from '../../_core/storage/contentAnalysisStore.ts';
import { globalVideoAssetStore } from '../../_core/storage/videoAssetStore.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    rateLimitBucket: 'inspect'
  },
  async (ctx) => {
    const rawId = ctx.query.id;
    const videoId = Array.isArray(rawId) ? rawId[0] : rawId;

    if (!videoId || !/^[A-Za-z0-9_-]{4,64}$/.test(videoId)) {
      throw new ApiError(400, 'INVALID_VIDEO_ID', 'A valid video asset ID is required.');
    }

    const video = globalVideoAssetStore.getById(videoId);
    if (!video) {
      throw new ApiError(404, 'VIDEO_NOT_FOUND', `Video asset "${videoId}" was not found.`);
    }

    const analysis = globalContentAnalysisStore.getByVideoId(videoId) ?? null;
    const latestJob =
      globalJobQueue
        .listJobsForVideo(videoId)
        .find((j) => j.jobType === 'content_analysis') ??
      globalJobQueue.listJobsForVideo(videoId)[0] ??
      null;

    return {
      status: 200,
      body: {
        videoId,
        video: toPublicVideoAsset(video),
        status: analysis ? analysis.status : latestJob ? latestJob.status : 'not_analyzed',
        latestJob: latestJob ? toPublicJobProjection(latestJob) : null,
        analysis: analysis ? toPublicContentAnalysis(analysis) : null
      }
    };
  }
);
