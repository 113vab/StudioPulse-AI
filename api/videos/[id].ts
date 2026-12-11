import { ApiError, withApiGateway } from '../_core/security/gateway.ts';
import { toPublicVideoAsset } from '../_core/security/projections.ts';
import { globalVideoAssetStore } from '../_core/storage/videoAssetStore.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    rateLimitBucket: 'inspect'
  },
  async (ctx) => {
    const rawId = ctx.query.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;

    if (!id || !/^[A-Za-z0-9_-]{4,64}$/.test(id)) {
      throw new ApiError(400, 'INVALID_VIDEO_ID', 'A valid video asset ID is required.');
    }

    const video = globalVideoAssetStore.getById(id);
    if (!video) {
      throw new ApiError(404, 'VIDEO_NOT_FOUND', `Video asset "${id}" was not found.`);
    }

    return {
      status: 200,
      body: {
        video: toPublicVideoAsset(video)
      }
    };
  }
);
