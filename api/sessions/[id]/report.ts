import { globalSessionStore } from '../../_core/qoe/sessionStore.ts';
import { ApiError, withApiGateway } from '../../_core/security/gateway.ts';
import { extractSessionToken } from '../../_core/security/httpSecurity.ts';
import { toPublicQoEReport } from '../../_core/security/projections.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    rateLimitBucket: 'sessions'
  },
  async (ctx, req) => {
    const rawId = ctx.query.id;
    const sessionId = Array.isArray(rawId) ? rawId[0] : rawId;
    if (!sessionId || !/^[A-Za-z0-9_-]{4,64}$/.test(sessionId)) {
      throw new ApiError(400, 'INVALID_SESSION_ID', 'A valid session ID is required.');
    }

    const rawLimit = Number(ctx.query.eventLimit ?? 250);
    const rawOffset = Number(ctx.query.eventOffset ?? 0);
    const eventLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, rawLimit)) : 250;
    const eventOffset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

    const report = globalSessionStore.generateReport({
      sessionId,
      sessionToken: extractSessionToken(req),
      eventLimit,
      eventOffset
    });

    return {
      status: 200,
      body: {
        report: toPublicQoEReport(report)
      }
    };
  }
);
