import type { VideoSourceType } from '../../src/types/video.ts';
import { inspectExternalVideoUrl } from '../_core/connectors/inspector.ts';
import { ApiError, withApiGateway } from '../_core/security/gateway.ts';
import { toPublicVideoAsset } from '../_core/security/projections.ts';
import { globalVideoAssetStore } from '../_core/storage/videoAssetStore.ts';

const URL_SOURCE_TYPES = new Set<VideoSourceType>([
  'youtube',
  'vimeo',
  'twitch',
  'html5',
  'cloud_storage'
]);

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    rateLimitBucket: 'ingest',
    supportsIdempotency: true,
    requireConsent: false
  },
  async (ctx) => {
    if (ctx.method === 'GET') {
      const limit = Math.max(1, Math.min(200, Number(ctx.query.limit ?? 50) || 50));
      const offset = Math.max(0, Number(ctx.query.offset ?? 0) || 0);
      const assets = globalVideoAssetStore.list(limit, offset).map(toPublicVideoAsset);
      return {
        status: 200,
        body: {
          count: assets.length,
          total: globalVideoAssetStore.count(),
          limit,
          offset,
          videos: assets
        }
      };
    }

    if (ctx.body.userConsent !== true) {
      throw new ApiError(
        400,
        'CONSENT_REQUIRED',
        'Explicit userConsent: true is required to register a video source.'
      );
    }

    const url = typeof ctx.body.url === 'string' ? ctx.body.url.trim() : '';
    if (!url) {
      throw new ApiError(400, 'MISSING_URL', 'A valid "url" string is required.');
    }

    let requestedSourceType: VideoSourceType | undefined;
    if (ctx.body.sourceType !== undefined) {
      if (
        typeof ctx.body.sourceType !== 'string' ||
        !URL_SOURCE_TYPES.has(ctx.body.sourceType as VideoSourceType)
      ) {
        throw new ApiError(
          400,
          'INVALID_SOURCE_TYPE',
          'sourceType must be one of: youtube, vimeo, twitch, html5, cloud_storage.'
        );
      }
      requestedSourceType = ctx.body.sourceType as VideoSourceType;
    }

    const customTitle = typeof ctx.body.title === 'string' ? ctx.body.title : undefined;
    const inspection = await inspectExternalVideoUrl({
      url,
      requestedSourceType
    });

    const video = globalVideoAssetStore.createFromInspection({
      inspection,
      title: customTitle,
      userConsent: true
    });

    return {
      status: 201,
      body: {
        video: toPublicVideoAsset(video)
      }
    };
  }
);
