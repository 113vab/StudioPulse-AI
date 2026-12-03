import type { VideoSourceType } from '../../src/types/video.ts';
import { globalSessionStore } from '../_core/qoe/sessionStore.ts';
import { ApiError, withApiGateway } from '../_core/security/gateway.ts';

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    rateLimitBucket: 'sessions',
    supportsIdempotency: true
  },
  async (ctx) => {
    if (ctx.method === 'GET') {
      const limit = Math.max(1, Math.min(200, Number(ctx.query.limit ?? 50) || 50));
      const offset = Math.max(0, Number(ctx.query.offset ?? 0) || 0);
      const sessions = globalSessionStore.listSessions(limit, offset);
      return {
        status: 200,
        body: {
          count: sessions.length,
          limit,
          offset,
          sessions
        }
      };
    }

    if (ctx.body.userConsent !== true) {
      throw new ApiError(
        400,
        'CONSENT_REQUIRED',
        'Explicit userConsent: true is required to start a playback monitoring session.'
      );
    }

    const videoId = typeof ctx.body.videoId === 'string' ? ctx.body.videoId.trim() : undefined;
    if (videoId && !/^[A-Za-z0-9_-]{4,64}$/.test(videoId)) {
      throw new ApiError(400, 'INVALID_VIDEO_ID', 'Invalid videoId format.');
    }

    const sourceType =
      typeof ctx.body.sourceType === 'string'
        ? (ctx.body.sourceType.trim() as VideoSourceType)
        : undefined;
    const sourceUrl =
      typeof ctx.body.sourceUrl === 'string' ? ctx.body.sourceUrl.trim() : undefined;
    const title = typeof ctx.body.title === 'string' ? ctx.body.title.trim() : undefined;
    const isLive = typeof ctx.body.isLive === 'boolean' ? ctx.body.isLive : undefined;
    const mediaDurationSec =
      ctx.body.mediaDurationSec !== undefined ? Number(ctx.body.mediaDurationSec) : undefined;

    if (
      mediaDurationSec !== undefined &&
      (!Number.isFinite(mediaDurationSec) || mediaDurationSec <= 0)
    ) {
      throw new ApiError(
        400,
        'INVALID_DURATION',
        'mediaDurationSec must be a positive finite number.'
      );
    }

    const { session, sessionToken } = globalSessionStore.createSession({
      videoId,
      sourceType,
      sourceUrl,
      title,
      isLive,
      mediaDurationSec
    });

    return {
      status: 201,
      body: {
        session,
        sessionToken
      }
    };
  }
);
