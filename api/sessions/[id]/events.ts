import type { VercelRequest } from '@vercel/node';
import { globalSessionStore } from '../../_core/qoe/sessionStore.ts';
import { ApiError, withApiGateway } from '../../_core/security/gateway.ts';

function extractSessionToken(req: VercelRequest): string | undefined {
  const tokenHeader = req.headers?.['x-session-token'];
  if (typeof tokenHeader === 'string' && tokenHeader.trim()) {
    return tokenHeader.trim();
  }
  if (Array.isArray(tokenHeader) && tokenHeader[0]) {
    return tokenHeader[0].trim();
  }
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return undefined;
}

const DISALLOWED_SUMMARY_KEYS = ['metrics', 'summary', 'qoeScore', 'rebufferRatio', 'mos'];

export default withApiGateway(
  {
    methods: ['POST'],
    rateLimitBucket: 'sessions',
    supportsIdempotency: true,
    maxBodyBytes: 128 * 1024
  },
  async (ctx, req) => {
    const rawId = ctx.query.id;
    const sessionId = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!sessionId || !/^[A-Za-z0-9_-]{4,64}$/.test(sessionId)) {
      throw new ApiError(400, 'INVALID_SESSION_ID', 'A valid session ID is required.');
    }

    for (const badKey of DISALLOWED_SUMMARY_KEYS) {
      if (ctx.body[badKey] !== undefined) {
        throw new ApiError(
          400,
          'CLIENT_METRICS_NOT_ACCEPTED',
          `Client-computed metric field "${badKey}" is not accepted; QoE metrics are derived server-side from validated playback events.`
        );
      }
    }

    const events = Array.isArray(ctx.body.events)
      ? ctx.body.events
      : ctx.body.event
      ? [ctx.body.event]
      : [];

    const result = globalSessionStore.ingestEvents({
      sessionId,
      sessionToken: extractSessionToken(req),
      events
    });

    return {
      status: 200,
      body: result
    };
  }
);
