import type { VercelRequest } from '@vercel/node';
import type { EvidenceProvenanceTier } from '../../src/types/evidence.ts';
import { globalEvidenceGraphStore } from '../_core/evidence/evidenceGraph.ts';
import { globalSessionStore } from '../_core/qoe/sessionStore.ts';
import { ApiError, withApiGateway } from '../_core/security/gateway.ts';

const VALID_PROVENANCE = new Set<EvidenceProvenanceTier>([
  'OBSERVED_EVIDENCE',
  'CALCULATED_METRIC',
  'ANALYTICAL_INFERENCE',
  'AI_INTERPRETATION'
]);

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
    methods: ['GET'],
    rateLimitBucket: 'inspect'
  },
  async (ctx, req) => {
    const rawScope = typeof ctx.query.scopeId === 'string' ? ctx.query.scopeId.trim() : undefined;
    const rawVideoId = typeof ctx.query.videoId === 'string' ? ctx.query.videoId.trim() : undefined;
    const rawSessionId =
      typeof ctx.query.sessionId === 'string' ? ctx.query.sessionId.trim() : undefined;
    const rawNodeId = typeof ctx.query.nodeId === 'string' ? ctx.query.nodeId.trim() : undefined;
    const rawProvenance =
      typeof ctx.query.provenance === 'string' ? ctx.query.provenance.trim() : undefined;

    if (rawVideoId && !/^[A-Za-z0-9_-]{4,64}$/.test(rawVideoId)) {
      throw new ApiError(400, 'INVALID_VIDEO_ID', 'Invalid videoId parameter.');
    }
    if (rawSessionId && !/^[A-Za-z0-9_-]{4,64}$/.test(rawSessionId)) {
      throw new ApiError(400, 'INVALID_SESSION_ID', 'Invalid sessionId parameter.');
    }

    let scopeId = rawScope;
    if (!scopeId && rawVideoId) scopeId = `video:${rawVideoId}`;
    if (!scopeId && rawSessionId) scopeId = `session:${rawSessionId}`;

    if (!scopeId) {
      // Only list video scopes by default; never expose unauthenticated private session scopes
      const scopes = globalEvidenceGraphStore
        .listScopes(50)
        .filter((s) => s.scopeId.startsWith('video:'));
      return {
        status: 200,
        body: {
          scopes
        }
      };
    }

    if (!/^(?:video|session):[A-Za-z0-9_-]{4,64}$/.test(scopeId)) {
      throw new ApiError(
        400,
        'INVALID_SCOPE_ID',
        'scopeId must be formatted as video:<id> or session:<id>.'
      );
    }

    // Enforce session ownership for private session evidence graphs
    if (scopeId.startsWith('session:')) {
      const sid = scopeId.slice('session:'.length);
      globalSessionStore.verifySessionAccess(sid, extractSessionToken(req));
    }

    let provenance: EvidenceProvenanceTier | undefined;
    if (rawProvenance) {
      if (!VALID_PROVENANCE.has(rawProvenance as EvidenceProvenanceTier)) {
        throw new ApiError(400, 'INVALID_PROVENANCE', 'Invalid provenance filter.');
      }
      provenance = rawProvenance as EvidenceProvenanceTier;
    }

    const limit = Math.max(1, Math.min(200, Number(ctx.query.limit ?? 50) || 50));
    const offset = Math.max(0, Number(ctx.query.offset ?? 0) || 0);

    if (rawNodeId) {
      if (!/^[A-Za-z0-9_.:-]{4,128}$/.test(rawNodeId)) {
        throw new ApiError(400, 'INVALID_NODE_ID', 'Invalid nodeId parameter.');
      }
      const depth = Math.max(1, Math.min(3, Number(ctx.query.depth ?? 1) || 1));
      const graph = globalEvidenceGraphStore.traverseNeighbors({
        scopeId,
        nodeId: rawNodeId,
        depth,
        limit
      });
      return {
        status: 200,
        body: { graph }
      };
    }

    const graph = globalEvidenceGraphStore.queryGraph({
      scopeId,
      provenance,
      limit,
      offset
    });

    return {
      status: 200,
      body: { graph }
    };
  }
);
