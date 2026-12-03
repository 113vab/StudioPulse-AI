import type { VercelRequest } from '@vercel/node';
import { globalSessionStore } from '../../_core/qoe/sessionStore.ts';
import { ApiError, withApiGateway } from '../../_core/security/gateway.ts';

function extractSessionToken(req: VercelRequest): string | undefined {
  const tokenHeader = req.headers?.['x-session-token'];
  if (typeof tokenHeader === 'string' && tokenHeader.trim()) {
    return tokenHeader.trim();
  }
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return undefined;
}

export default withApiGateway(
  {
    methods: ['POST'],
    rateLimitBucket: 'sessions',
    supportsIdempotency: true
  },
  async (ctx, req) => {
    const rawId = ctx.query.id;
    const sessionId = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!sessionId || !/^[A-Za-z0-9_-]{4,64}$/.test(sessionId)) {
      throw new ApiError(400, 'INVALID_SESSION_ID', 'A valid session ID is required.');
    }

    const status = ctx.body.status === 'disconnected' ? 'disconnected' : 'ended';
    const session = globalSessionStore.endSession({
      sessionId,
      sessionToken: extractSessionToken(req),
      status
    });

    return {
      status: 200,
      body: {
        session
      }
    };
  }
);
