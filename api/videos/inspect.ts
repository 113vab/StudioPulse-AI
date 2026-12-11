import type { VideoSourceType } from '../../src/types/video.ts';
import { inspectExternalVideoUrl } from '../_core/connectors/inspector.ts';
import { ApiError, withApiGateway } from '../_core/security/gateway.ts';
import { sanitizePublicInspection } from '../_core/security/projections.ts';

const URL_SOURCE_TYPES = new Set<VideoSourceType>([
  'youtube',
  'vimeo',
  'twitch',
  'html5',
  'cloud_storage'
]);

export default withApiGateway(
  {
    methods: ['POST'],
    rateLimitBucket: 'inspect',
    supportsIdempotency: true,
    requireConsent: true
  },
  async (ctx) => {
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

    const inspection = await inspectExternalVideoUrl({
      url,
      requestedSourceType
    });

    return {
      status: 200,
      body: {
        inspection: sanitizePublicInspection(inspection)
      }
    };
  }
);
