import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createServer, type ViteDevServer } from 'vite';

import {
  globalLogger,
  globalObservability,
  redactPathsAndSecretsInString,
  redactSensitiveUrl,
  redactValue,
  resetObservabilityForTests,
  resolveCorrelationId,
  setStructuredLogSink,
  type StructuredLogEntry
} from '../api/_core/observability/logger.ts';
import { DatabaseSync } from 'node:sqlite';
import {
  METADATA_SCHEMA_VERSION,
  SqliteMetadataDatabase,
  resetGlobalMetadataDbForTests
} from '../api/_core/db/metadataDb.ts';
import { executeMediaIngestionJob } from '../api/_core/jobs/mediaWorker.ts';
import { globalJobQueue } from '../api/_core/jobs/jobQueue.ts';
import {
  SlidingWindowRateLimiter,
  globalRateLimiter
} from '../api/_core/security/rateLimiter.ts';
import {
  IdempotencyStore,
  computeRequestFingerprint,
  globalIdempotencyStore
} from '../api/_core/security/idempotency.ts';
import { withApiGateway, extractClientIp } from '../api/_core/security/gateway.ts';
import { globalVideoAssetStore } from '../api/_core/storage/videoAssetStore.ts';
import {
  cloudStorageConnector,
  localUploadConnector,
  youtubeConnector
} from '../api/_core/connectors/definitions.ts';
import { getRuntimeCapabilitiesSnapshot } from '../api/_core/capabilities.ts';
import { globalSessionStore } from '../api/_core/qoe/sessionStore.ts';
import { globalContentAnalysisStore } from '../api/_core/storage/contentAnalysisStore.ts';
import { globalObjectStorage } from '../api/_core/storage/objectStorage.ts';
import {
  toPublicContentAnalysis,
  toPublicEvidenceGraph,
  toPublicJobProjection,
  toPublicQoEReport,
  toPublicSessionSummary,
  toPublicVideoAsset
} from '../api/_core/security/projections.ts';
import analyzeHandler from '../api/videos/[id]/analyze.ts';
import videoAnalysisHandler from '../api/videos/[id]/analysis.ts';
import videoByIdHandler from '../api/videos/[id].ts';
import videosIndexHandler from '../api/videos/index.ts';
import jobByIdHandler from '../api/jobs/[id].ts';
import sessionsIndexHandler from '../api/sessions/index.ts';
import sessionEventsHandler from '../api/sessions/[id]/events.ts';
import sessionEndHandler from '../api/sessions/[id]/end.ts';
import sessionReportHandler from '../api/sessions/[id]/report.ts';
import storageHealthHandler from '../api/storage/health.ts';
import evidenceHandler from '../api/evidence/index.ts';
import connectorsHandler from '../api/connectors.ts';

function createMockReq(overrides: Partial<VercelRequest> = {}): VercelRequest {
  return {
    method: 'GET',
    url: '/api/test',
    headers: {},
    query: {},
    body: undefined,
    socket: { remoteAddress: '127.0.0.1' } as VercelRequest['socket'],
    ...overrides
  } as VercelRequest;
}

function createMockRes() {
  let statusCode = 200;
  let jsonBody: unknown = undefined;
  const headers: Record<string, string | string[]> = {};

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
      return res;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
    send(body: unknown) {
      jsonBody = body;
      return res;
    }
  } as unknown as VercelResponse;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody as Record<string, unknown>,
    getHeaders: () => headers
  };
}

describe('Phase 7 Step 1 — Structured Logging, Correlation IDs & Sensitive-Data Redaction', () => {
  let tempDir: string;

  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p7-s1-'));
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    process.env.DISABLE_INLINE_WORKER = 'true';
    resetGlobalMetadataDbForTests();
  });

  beforeEach(() => {
    resetObservabilityForTests();
    globalJobQueue.clear();
    globalVideoAssetStore.clear();
    globalRateLimiter.clear();
    globalIdempotencyStore.clear();
  });

  after(async () => {
    resetObservabilityForTests();
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    delete process.env.DISABLE_INLINE_WORKER;
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('[Unit] redacts credentials, tokens, signed URLs, and local filesystem paths deeply', () => {
    const signedUrl =
      'https://user:pass123@cdn.example.com/videos/clip.mp4?X-Amz-Signature=deadbeef&token=secret99&width=720';
    const safeUrl = redactSensitiveUrl(signedUrl);
    assert.ok(!safeUrl.includes('pass123'));
    assert.ok(!safeUrl.includes('deadbeef'));
    assert.ok(!safeUrl.includes('secret99'));
    assert.ok(safeUrl.includes('width=720'));

    const rawText =
      'Failed reading C:\\Users\\alice\\secrets\\video.mp4 and /tmp/studiopulse/upload.mp4 with Bearer eyJhbGciOiJIUzI1NiJ9 and key AIzaSyD1234567890abcdefg';
    const sanitizedText = redactPathsAndSecretsInString(rawText);
    assert.ok(!sanitizedText.includes('C:\\Users\\alice'));
    assert.ok(!sanitizedText.includes('/tmp/studiopulse'));
    assert.ok(!sanitizedText.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(!sanitizedText.includes('AIzaSyD1234567890abcdefg'));
    assert.ok(sanitizedText.includes('[LOCAL_PATH]'));
    assert.ok(sanitizedText.includes('Bearer [REDACTED]'));
    assert.ok(sanitizedText.includes('[REDACTED_SECRET]'));

    const nested = redactValue({
      authorization: 'Bearer topsecret',
      sessionToken: 'tok_abc123',
      signedUrl,
      details: {
        filePath: '/var/data/db.sqlite',
        pathNote: 'Opened /var/data/db.sqlite for inspection',
        safeNote: 'Processed /api/videos/vid_1 cleanly'
      }
    }) as Record<string, unknown>;

    assert.equal(nested.authorization, '[REDACTED]');
    assert.equal(nested.sessionToken, '[REDACTED]');
    assert.ok(!String(nested.signedUrl).includes('deadbeef'));
    assert.equal((nested.details as Record<string, unknown>).filePath, '[REDACTED]');
    assert.equal(
      (nested.details as Record<string, unknown>).pathNote,
      'Opened [LOCAL_PATH] for inspection'
    );
    assert.equal(
      (nested.details as Record<string, unknown>).safeNote,
      'Processed /api/videos/vid_1 cleanly'
    );
  });

  it('[Unit] validates correlation IDs, propagates request IDs, and records redacted gateway logs & latency', async () => {
    const validId = resolveCorrelationId('client-corr-id-001');
    assert.equal(validId, 'client-corr-id-001');
    const regenerated = resolveCorrelationId('invalid\nid with spaces');
    assert.notEqual(regenerated, 'invalid\nid with spaces');

    const captured: StructuredLogEntry[] = [];
    setStructuredLogSink((entry) => captured.push(entry));

    const handler = withApiGateway(
      { methods: ['GET'], rateLimitBucket: 'connectors' },
      async (ctx) => ({ status: 200, body: { requestId: ctx.requestId } })
    );

    const okRes = createMockRes();
    await handler(
      createMockReq({
        url: '/api/connectors',
        headers: { 'x-request-id': 'req-corr-step1-99' }
      }),
      okRes.res
    );

    assert.equal(okRes.getStatus(), 200);
    assert.equal(okRes.getHeaders()['x-request-id'], 'req-corr-step1-99');
    assert.equal(okRes.getHeaders()['x-correlation-id'], 'req-corr-step1-99');
    assert.equal(okRes.getBody().requestId, 'req-corr-step1-99');

    const snap = globalObservability.getSnapshot();
    assert.equal(snap.totalRequests, 1);
    assert.equal(snap.statusBuckets['2xx'], 1);
    assert.ok(snap.avgHttpLatencyMs >= 0);

    const log = captured.find((e) => e.event === 'http.request.completed');
    assert.ok(log);
    assert.equal(log.requestId, 'req-corr-step1-99');
    assert.equal(log.correlationId, 'req-corr-step1-99');
    assert.equal(typeof log.durationMs, 'number');

    globalLogger.error('test.secret.guard', {
      details: { api_key: 'live-secret-key', path: 'C:\\temp\\db.sqlite' }
    });
    const last = globalObservability.getSnapshot().recentLogs[0];
    assert.equal((last.details as Record<string, unknown>).api_key, '[REDACTED]');
    assert.equal((last.details as Record<string, unknown>).path, '[LOCAL_PATH]');
  });

  it('[Mocked Integration] propagates correlationId from POST /api/videos/:id/analyze into worker logs & job latency', async () => {
    const captured: StructuredLogEntry[] = [];
    setStructuredLogSink((entry) => captured.push(entry));

    const snapshot = await getRuntimeCapabilitiesSnapshot();
    const asset = globalVideoAssetStore.createFromInspection({
      userConsent: true,
      inspection: {
        inspectedAt: new Date().toISOString(),
        sourceType: 'youtube',
        externalId: 'dQw4w9WgXcQ',
        normalizedUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        availability: 'metadata_only',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: 'Trace Test Video',
          sourceMetadataMethod: 'oembed'
        },
        capabilities: youtubeConnector.descriptor,
        runtimeStatus: youtubeConnector.getRuntimeStatus(snapshot),
        limitations: youtubeConnector.descriptor.knownLimitations,
        warnings: [],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: false,
          ffmpegAvailable: false,
          message: 'Pending'
        }
      }
    });

    const analyzeRes = createMockRes();
    await analyzeHandler(
      createMockReq({
        method: 'POST',
        url: `/api/videos/${asset.id}/analyze`,
        query: { id: asset.id },
        headers: { 'x-request-id': 'trace-job-flow-1001' },
        body: {}
      }),
      analyzeRes.res
    );

    assert.equal(analyzeRes.getStatus(), 202);
    const body = analyzeRes.getBody() as { job: { id: string; correlationId?: string } };
    assert.equal(body.job.correlationId, 'trace-job-flow-1001');

    const completed = await executeMediaIngestionJob(body.job.id);
    assert.equal(completed?.status, 'degraded');
    assert.equal(completed?.correlationId, 'trace-job-flow-1001');
    assert.equal(typeof completed?.durationMs, 'number');

    const jobLogs = captured.filter((l) => l.jobId === body.job.id);
    assert.ok(jobLogs.some((l) => l.event === 'worker.job.started' && l.correlationId === 'trace-job-flow-1001'));
    assert.ok(jobLogs.some((l) => l.event === 'worker.job.finished' && l.correlationId === 'trace-job-flow-1001'));
    assert.equal(globalObservability.getSnapshot().jobsStarted, 1);
    assert.equal(globalObservability.getSnapshot().jobsDegraded, 1);
  });
});

describe('Phase 7 Step 2 — Security Headers, CORS, Trusted Proxy IP & Safe Errors', () => {
  let viteServer: ViteDevServer;
  let analyticsHandler: (req: VercelRequest, res: VercelResponse) => Promise<unknown>;
  let profilesHandler: (req: VercelRequest, res: VercelResponse) => Promise<unknown>;
  let investigateHandler: (req: VercelRequest, res: VercelResponse) => Promise<unknown>;
  let copilotHandler: (req: VercelRequest, res: VercelResponse) => Promise<unknown>;

  before(async () => {
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
    viteServer = await createServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true }
    });
    analyticsHandler = (await viteServer.ssrLoadModule('/api/analytics.ts')).default;
    profilesHandler = (await viteServer.ssrLoadModule('/api/profiles.ts')).default;
    investigateHandler = (await viteServer.ssrLoadModule('/api/investigate.ts')).default;
    copilotHandler = (await viteServer.ssrLoadModule('/api/copilot.ts')).default;
  });

  beforeEach(() => {
    resetObservabilityForTests();
    globalRateLimiter.clear();
    globalIdempotencyStore.clear();
    delete process.env.TRUST_PROXY;
    delete process.env.TRUSTED_PROXY_IPS;
    delete process.env.CORS_ALLOWED_ORIGINS;
  });

  after(async () => {
    await viteServer.close();
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    delete process.env.TRUST_PROXY;
    delete process.env.TRUSTED_PROXY_IPS;
    delete process.env.CORS_ALLOWED_ORIGINS;
  });

  it('[Unit] ignores spoofed X-Forwarded-For unless TRUST_PROXY=true and enforces rate limit per real socket IP', async () => {
    const strictHandler = withApiGateway(
      {
        methods: ['GET'],
        rateLimitBucket: { bucket: 'test_proxy_ip', limit: 2, windowMs: 60_000 }
      },
      async (ctx) => ({ status: 200, body: { ip: ctx.clientIp } })
    );

    // Without TRUST_PROXY, attacker rotating X-Forwarded-For cannot evade rate limit
    for (let i = 0; i < 2; i++) {
      const ok = createMockRes();
      await strictHandler(
        createMockReq({
          url: '/api/test',
          headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
          socket: { remoteAddress: '198.51.100.25' } as VercelRequest['socket']
        }),
        ok.res
      );
      assert.equal(ok.getStatus(), 200);
      assert.equal(ok.getBody().ip, '198.51.100.25');
    }

    const blocked = createMockRes();
    await strictHandler(
      createMockReq({
        url: '/api/test',
        headers: { 'x-forwarded-for': '203.0.113.99' },
        socket: { remoteAddress: '198.51.100.25' } as VercelRequest['socket']
      }),
      blocked.res
    );
    assert.equal(blocked.getStatus(), 429);

    // Now enable TRUST_PROXY=true with TRUSTED_PROXY_IPS allowlist
    process.env.TRUST_PROXY = 'true';
    process.env.TRUSTED_PROXY_IPS = '10.0.0.5';
    globalRateLimiter.clear();

    const trustedIp = extractClientIp(
      createMockReq({
        headers: { 'x-forwarded-for': '203.0.113.44, 10.0.0.5' },
        socket: { remoteAddress: '10.0.0.5' } as VercelRequest['socket']
      })
    );
    assert.equal(trustedIp, '203.0.113.44');

    const untrustedHopIp = extractClientIp(
      createMockReq({
        headers: { 'x-forwarded-for': '203.0.113.44' },
        socket: { remoteAddress: '198.51.100.88' } as VercelRequest['socket']
      })
    );
    assert.equal(untrustedHopIp, '198.51.100.88');
  });

  it('[Unit] enforces CORS_ALLOWED_ORIGINS allow/deny behavior and OPTIONS preflight', async () => {
    process.env.CORS_ALLOWED_ORIGINS = 'https://app.studiopulse.example';

    // Disallowed cross-origin preflight -> 403 and NO Access-Control-Allow-Origin
    const deniedPreflight = createMockRes();
    await connectorsHandler(
      createMockReq({
        method: 'OPTIONS',
        url: '/api/connectors',
        headers: { origin: 'https://evil.example', host: 'api.studiopulse.example' }
      }),
      deniedPreflight.res
    );
    assert.equal(deniedPreflight.getStatus(), 403);
    assert.equal(deniedPreflight.getHeaders()['access-control-allow-origin'], undefined);

    // Allowed cross-origin preflight -> 204 + CORS headers
    const allowedPreflight = createMockRes();
    await connectorsHandler(
      createMockReq({
        method: 'OPTIONS',
        url: '/api/connectors',
        headers: { origin: 'https://app.studiopulse.example', host: 'api.studiopulse.example' }
      }),
      allowedPreflight.res
    );
    assert.equal(allowedPreflight.getStatus(), 204);
    assert.equal(
      allowedPreflight.getHeaders()['access-control-allow-origin'],
      'https://app.studiopulse.example'
    );

    // Disallowed origin on GET omits Access-Control-Allow-Origin while returning non-CORS response cleanly
    const getDisallowed = createMockRes();
    await connectorsHandler(
      createMockReq({
        method: 'GET',
        url: '/api/connectors',
        headers: { origin: 'https://evil.example', host: 'api.studiopulse.example' }
      }),
      getDisallowed.res
    );
    assert.equal(getDisallowed.getStatus(), 200);
    assert.equal(getDisallowed.getHeaders()['access-control-allow-origin'], undefined);

    // Allowed origin on legacy route preflight -> 204 + CORS headers
    const legacyPreflight = createMockRes();
    await analyticsHandler(
      createMockReq({
        method: 'OPTIONS',
        url: '/api/analytics',
        headers: { origin: 'https://app.studiopulse.example', host: 'api.studiopulse.example' }
      }),
      legacyPreflight.res
    );
    assert.equal(legacyPreflight.getStatus(), 204);
    assert.equal(
      legacyPreflight.getHeaders()['access-control-allow-origin'],
      'https://app.studiopulse.example'
    );
  });

  it('[Unit] sanitizes unexpected 500 errors and emits security headers on universal and legacy P.1203 routes', async () => {
    const captured: StructuredLogEntry[] = [];
    setStructuredLogSink((entry) => captured.push(entry));

    const crashingHandler = withApiGateway(
      { methods: ['GET'], rateLimitBucket: 'connectors' },
      async () => {
        throw new Error(
          'SQLite failed at C:\\Users\\secret\\db.sqlite?token=leak123&sig=xyz'
        );
      }
    );

    const errRes = createMockRes();
    await crashingHandler(createMockReq({ url: '/api/crash' }), errRes.res);
    assert.equal(errRes.getStatus(), 500);
    const errBody = errRes.getBody() as {
      error: { code: string; message: string; requestId: string };
    };
    assert.equal(errBody.error.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(errBody.error.message, 'An unexpected internal server error occurred.');
    assert.ok(!JSON.stringify(errBody).includes('C:\\Users\\secret'));
    assert.ok(!JSON.stringify(errBody).includes('leak123'));

    // Structured internal log captured the redacted error safely
    const internalErrLog = captured.find((l) => l.event === 'http.request.error');
    assert.ok(internalErrLog);
    assert.ok(!JSON.stringify(internalErrLog).includes('C:\\Users\\secret'));
    assert.ok(!JSON.stringify(internalErrLog).includes('leak123'));

    // Client-supplied X-Request-Id propagates for tracing but never bypasses auth identity
    process.env.STUDIOPULSE_API_TOKEN = 'strict-token-xyz';
    try {
      const guardedHandler = withApiGateway(
        { methods: ['GET'], requireAuthIfConfigured: true },
        async () => ({ status: 200, body: { ok: true } })
      );
      const unauth = createMockRes();
      await guardedHandler(
        createMockReq({
          url: '/api/guarded',
          headers: { 'x-request-id': 'admin-spoof-trace-123' }
        }),
        unauth.res
      );
      assert.equal(unauth.getStatus(), 401);
      assert.equal(unauth.getHeaders()['x-request-id'], 'admin-spoof-trace-123');
    } finally {
      delete process.env.STUDIOPULSE_API_TOKEN;
    }

    // Security headers present on universal + all 4 legacy P.1203 endpoints without schema breakage
    const aRes = createMockRes();
    await analyticsHandler(createMockReq({ method: 'GET', url: '/api/analytics' }), aRes.res);
    assert.equal(aRes.getStatus(), 200);
    assert.equal(aRes.getHeaders()['x-content-type-options'], 'nosniff');
    assert.equal(aRes.getHeaders()['x-frame-options'], 'DENY');
    assert.equal(aRes.getHeaders()['referrer-policy'], 'no-referrer');
    assert.ok(aRes.getHeaders()['x-request-id']);
    assert.equal((aRes.getBody().overallStats as { totalProfiles: number }).totalProfiles, 12);

    const pRes = createMockRes();
    await profilesHandler(createMockReq({ method: 'GET', url: '/api/profiles' }), pRes.res);
    assert.equal(pRes.getStatus(), 200);
    assert.equal(pRes.getHeaders()['x-frame-options'], 'DENY');
    assert.equal((pRes.getBody().profiles as unknown[]).length, 12);

    const iRes = createMockRes();
    await investigateHandler(
      createMockReq({
        method: 'POST',
        url: '/api/investigate',
        body: { pvsId: 'PVS_05_HD_HEAVY_STALL_MOB' }
      }),
      iRes.res
    );
    assert.equal(iRes.getStatus(), 200);
    assert.equal(iRes.getHeaders()['x-frame-options'], 'DENY');

    const cRes = createMockRes();
    await copilotHandler(
      createMockReq({
        method: 'POST',
        url: '/api/copilot',
        body: { question: 'Compare Mobile vs PC stalls' }
      }),
      cRes.res
    );
    assert.equal(cRes.getStatus(), 200);
    assert.equal(cRes.getHeaders()['x-frame-options'], 'DENY');
  });

  it('[Local Real-Service Integration] verifies CORS and security headers over real Vite HTTP server', async () => {
    process.env.CORS_ALLOWED_ORIGINS = 'https://trusted.studiopulse.app';

    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1', hmr: false },
      optimizeDeps: { noDiscovery: true }
    });
    await httpServer.listen();

    try {
      const address = httpServer.httpServer?.address();
      assert.ok(address && typeof address === 'object');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const preflightAllowed = await fetch(`${baseUrl}/api/analytics`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://trusted.studiopulse.app' }
      });
      assert.equal(preflightAllowed.status, 204);
      assert.equal(
        preflightAllowed.headers.get('access-control-allow-origin'),
        'https://trusted.studiopulse.app'
      );
      assert.equal(preflightAllowed.headers.get('x-frame-options'), 'DENY');
      assert.equal(preflightAllowed.headers.get('x-content-type-options'), 'nosniff');

      const preflightDenied = await fetch(`${baseUrl}/api/connectors`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://untrusted.example' }
      });
      assert.equal(preflightDenied.status, 403);
      assert.equal(preflightDenied.headers.get('access-control-allow-origin'), null);

      const analyticsResp = await fetch(`${baseUrl}/api/analytics`, {
        headers: { 'X-Request-Id': 'http-s2-trace-9001' }
      });
      assert.equal(analyticsResp.status, 200);
      assert.equal(analyticsResp.headers.get('x-request-id'), 'http-s2-trace-9001');
      assert.equal(analyticsResp.headers.get('x-frame-options'), 'DENY');
      const body = (await analyticsResp.json()) as {
        overallStats: { totalProfiles: number; avgMOS: number };
      };
      assert.equal(body.overallStats.totalProfiles, 12);
      assert.equal(body.overallStats.avgMOS, 3.37);
    } finally {
      await httpServer.close();
    }
  });
});

describe('Phase 7 Step 3 — Authorization, Session Privacy & Maintenance Protection', () => {
  let storageDir: string;
  let dbFile: string;

  before(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p7-s3-'));
    dbFile = path.join(storageDir, 'p7_s3.sqlite');
    process.env.ARTIFACT_STORAGE_DIR = storageDir;
    process.env.UPLOAD_STORAGE_DIR = storageDir;
    process.env.STUDIOPULSE_METADATA_DB_PATH = dbFile;
    process.env.DISABLE_INLINE_WORKER = 'true';
    resetGlobalMetadataDbForTests();
  });

  beforeEach(() => {
    resetObservabilityForTests();
    globalSessionStore.clear();
    globalJobQueue.clear();
    globalVideoAssetStore.clear();
    globalContentAnalysisStore.clear();
    globalRateLimiter.clear();
    globalIdempotencyStore.clear();
    delete process.env.STUDIOPULSE_ADMIN_TOKEN;
    delete process.env.STUDIOPULSE_API_TOKEN;
  });

  after(async () => {
    resetObservabilityForTests();
    resetGlobalMetadataDbForTests();
    delete process.env.ARTIFACT_STORAGE_DIR;
    delete process.env.UPLOAD_STORAGE_DIR;
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    delete process.env.DISABLE_INLINE_WORKER;
    delete process.env.STUDIOPULSE_ADMIN_TOKEN;
    delete process.env.STUDIOPULSE_API_TOKEN;
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('[Unit] redacts signed URLs, credentials, query tokens, local paths, and internal storage keys from public projections', async () => {
    const snapshot = await getRuntimeCapabilitiesSnapshot();
    const signedCloudUrl =
      'https://svcuser:superpass@mybucket.s3.us-east-1.amazonaws.com/private/clip.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIASECRET123&X-Amz-Signature=deadbeef999&Expires=1900000000#access_token=fragsecret';
    const signedHtml5Url =
      'https://user:pass@cdn.example.com/media/stream.mp4?Policy=abc&Signature=sig123&Key-Pair-Id=K999&token=tok999&quality=1080p#token=hashsecret';

    const cloudAsset = globalVideoAssetStore.createFromInspection({
      userConsent: true,
      title: 'Clip from C:\\Users\\alice\\secrets\\clip.mp4',
      inspection: {
        inspectedAt: new Date().toISOString(),
        sourceType: 'cloud_storage',
        normalizedUrl: signedCloudUrl,
        availability: 'partial',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: 'Loaded /var/data/private/clip.mp4',
          thumbnailUrl: signedHtml5Url,
          embedUrl: 'https://embed.example.com/v/1?token=embedSecret&autoplay=1',
          sourceMetadataMethod: 'html_metadata'
        },
        capabilities: cloudStorageConnector.descriptor,
        runtimeStatus: cloudStorageConnector.getRuntimeStatus(snapshot),
        limitations: ['Note reading /tmp/studiopulse/secret.mp4'],
        warnings: ['Signed header expired for C:\\temp\\clip.mp4?sig=leak'],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: false,
          ffmpegAvailable: false,
          message: 'Staged at C:\\Users\\alice\\tmp\\stage.mp4'
        }
      }
    });

    const uploadAsset = globalVideoAssetStore.createFromUpload({
      userConsent: true,
      uploadInfo: {
        originalFilename: 'demo.mp4',
        sanitizedFilename: 'demo.mp4',
        extension: '.mp4',
        declaredMimeType: 'video/mp4',
        detectedMimeType: 'video/mp4',
        signatureFormat: 'mp4',
        majorBrand: 'isom',
        compatibleBrands: ['isom'],
        sizeBytes: 2048,
        sha256: 'b'.repeat(64),
        storageKey: 'uploads/internal-uuid-secret.mp4'
      },
      inspection: {
        inspectedAt: new Date().toISOString(),
        sourceType: 'local_upload',
        availability: 'partial',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: { title: 'demo.mp4', sourceMetadataMethod: 'client_upload' },
        capabilities: localUploadConnector.descriptor,
        runtimeStatus: localUploadConnector.getRuntimeStatus(snapshot),
        limitations: [],
        warnings: [],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: false,
          ffmpegAvailable: false,
          message: 'Ready'
        }
      }
    });

    const publicCloud = toPublicVideoAsset(cloudAsset);
    const cloudJson = JSON.stringify(publicCloud);
    assert.equal(publicCloud.sourceUrl, 'https://mybucket.s3.us-east-1.amazonaws.com/private/clip.mp4');
    assert.equal(publicCloud.inspection.normalizedUrl, 'https://mybucket.s3.us-east-1.amazonaws.com/private/clip.mp4');
    assert.equal(publicCloud.inspection.metadata?.thumbnailUrl, 'https://cdn.example.com/media/stream.mp4?quality=1080p');
    assert.equal(publicCloud.inspection.metadata?.embedUrl, 'https://embed.example.com/v/1?autoplay=1');
    for (const leaked of [
      'svcuser',
      'superpass',
      'AKIASECRET123',
      'deadbeef999',
      'fragsecret',
      'hashsecret',
      'sig123',
      'tok999',
      'embedSecret',
      'C:\\Users\\alice',
      '/var/data/private',
      '/tmp/studiopulse',
      'C:\\temp'
    ]) {
      assert.ok(!cloudJson.includes(leaked), `Public video asset leaked "${leaked}"`);
    }

    const publicUpload = toPublicVideoAsset(uploadAsset);
    assert.equal((publicUpload.uploadInfo as Record<string, unknown>)?.storageKey, undefined);
    assert.equal((publicUpload.uploadInfo as Record<string, unknown>)?.storagePath, undefined);
    assert.equal(publicUpload.uploadInfo?.signatureFormat, 'mp4');

    const { session, sessionToken } = globalSessionStore.createSession({
      videoId: cloudAsset.id,
      sourceType: 'cloud_storage',
      sourceUrl: signedCloudUrl,
      title: 'Session for C:\\Users\\alice\\clip.mp4'
    });
    const publicSess = toPublicSessionSummary(session);
    assert.equal((publicSess as Record<string, unknown>).sourceUrl, undefined);
    assert.equal((publicSess as Record<string, unknown>).sessionToken, undefined);
    assert.ok(!JSON.stringify(publicSess).includes('C:\\Users\\alice'));
    assert.ok(!JSON.stringify(publicSess).includes(sessionToken));

    const publicJob = toPublicJobProjection({
      id: 'job_proj_1',
      idempotencyKey: 'secret-client-idem-key',
      correlationId: 'corr-1',
      videoId: uploadAsset.id,
      jobType: 'content_analysis',
      status: 'failed',
      progressPct: 50,
      stage: 'ffmpeg',
      attempts: 1,
      maxAttempts: 2,
      options: {
        analysisMode: 'full',
        samplingIntervalSec: 10,
        maxFrames: 8,
        includeAudio: true,
        includeScenes: true,
        includeTranscription: true,
        includeOcr: true,
        includeVisualDetection: true,
        includeChapters: true,
        languageHint: 'en',
        force: false
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      result: {
        ffprobeStatus: 'completed',
        ffmpegStatus: 'completed',
        probedMetadata: null,
        audioArtifact: {
          id: 'art_aud_1',
          kind: 'audio_wav',
          storageKey: 'artifacts/vid/job/audio.wav',
          mimeType: 'audio/wav',
          sizeBytes: 100,
          sha256: 'c'.repeat(64),
          createdAt: new Date().toISOString()
        },
        keyframes: [
          {
            id: 'art_kf_1',
            kind: 'keyframe_jpg',
            storageKey: 'artifacts/vid/job/kf1.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 200,
            timestampSec: 5,
            sha256: 'd'.repeat(64),
            createdAt: new Date().toISOString()
          }
        ],
        sceneFrames: [],
        limitations: ['Binary probed at /tmp/local-bin/ffmpeg']
      },
      error: {
        code: 'PROBE_ERR',
        message: 'Failed opening C:\\Users\\alice\\input.mp4',
        retryable: false,
        details: { filePath: '/var/tmp/secret.mp4', authorization: 'Bearer abcdef123' }
      },
      warnings: ['Warn /tmp/studiopulse/warn.log']
    });
    const jobJson = JSON.stringify(publicJob);
    assert.equal((publicJob as Record<string, unknown>).idempotencyKey, undefined);
    assert.equal((publicJob.result?.audioArtifact as Record<string, unknown>)?.storageKey, undefined);
    assert.equal((publicJob.result?.keyframes[0] as Record<string, unknown>)?.storageKey, undefined);
    assert.ok(!jobJson.includes('artifacts/vid/job/audio.wav'));
    assert.ok(!jobJson.includes('C:\\Users\\alice'));
    assert.ok(!jobJson.includes('/var/tmp/secret.mp4'));
    assert.ok(!jobJson.includes('abcdef123'));

    const publicAnalysis = toPublicContentAnalysis({
      id: 'ca_1',
      videoId: uploadAsset.id,
      jobId: 'job_proj_1',
      analyzedAt: new Date().toISOString(),
      status: 'completed',
      capabilities: {
        speechStatus: 'completed',
        ocrStatus: 'completed',
        visualDetectionStatus: 'completed',
        synthesisStatus: 'deterministic_fallback',
        speechProvider: 'mock',
        visualProvider: 'mock',
        synthesisProvider: 'deterministic'
      },
      transcript: [],
      ocrDetections: [],
      visualFindings: [],
      scenes: [],
      chapters: [],
      importantMoments: [],
      timestampedSummaries: [],
      synthesis: {
        mode: 'deterministic_fallback',
        modelUsed: 'Deterministic',
        overviewSummary: 'Ok',
        observedFindings: [],
        interpretations: [],
        unknowns: []
      },
      evidenceReferences: [
        {
          id: 'ev_1',
          kind: 'audio_artifact',
          label: 'Audio',
          artifactId: 'art_aud_1',
          storageKey: 'artifacts/vid/job/audio.wav'
        }
      ],
      limitations: ['Read from C:\\Users\\alice\\media.mp4'],
      warnings: []
    });
    assert.equal((publicAnalysis.evidenceReferences[0] as Record<string, unknown>).storageKey, undefined);
    assert.ok(!JSON.stringify(publicAnalysis).includes('C:\\Users\\alice'));

    const sanitizedReport = toPublicQoEReport(
      globalSessionStore.generateReport({ sessionId: session.id, sessionToken })
    );
    assert.equal(
      sanitizedReport.session.sourceUrl,
      'https://mybucket.s3.us-east-1.amazonaws.com/private/clip.mp4'
    );
    assert.ok(!JSON.stringify(sanitizedReport).includes('deadbeef999'));

    const sanitizedGraph = toPublicEvidenceGraph({
      scopeId: `video:${uploadAsset.id}`,
      totalNodes: 1,
      totalEdges: 0,
      limit: 10,
      offset: 0,
      nodes: [
        {
          id: 'n1',
          scopeId: `video:${uploadAsset.id}`,
          evidenceType: 'extracted_artifact',
          sourceRefId: 'art_1',
          label: 'audio_wav (art_1)',
          summary: 'Opened /tmp/studiopulse/audio.wav',
          provenance: 'OBSERVED_EVIDENCE',
          createdAt: new Date().toISOString(),
          metadata: { storageKey: 'artifacts/secret.wav', storagePath: '/tmp/secret.wav' }
        }
      ],
      edges: []
    });
    assert.equal(sanitizedGraph.nodes[0].metadata?.storageKey, undefined);
    assert.equal(sanitizedGraph.nodes[0].metadata?.storagePath, undefined);
    assert.ok(!JSON.stringify(sanitizedGraph).includes('/tmp/studiopulse'));
  });

  it('[Mocked Integration] enforces session ownership, cross-session isolation, and rejects header/id spoofing across all session routes', async () => {
    const s1Res = createMockRes();
    await sessionsIndexHandler(
      createMockReq({
        method: 'POST',
        url: '/api/sessions',
        body: {
          sourceType: 'cloud_storage',
          sourceUrl: 'https://user:pass@bucket.s3.amazonaws.com/v1.mp4?X-Amz-Signature=secret1',
          title: 'Session One',
          userConsent: true
        }
      }),
      s1Res.res
    );
    assert.equal(s1Res.getStatus(), 201);
    const { session: sess1, sessionToken: token1 } = s1Res.getBody() as {
      session: { id: string; sourceUrl?: string };
      sessionToken: string;
    };
    assert.equal(sess1.sourceUrl, 'https://bucket.s3.amazonaws.com/v1.mp4');
    assert.ok(token1 && token1.length >= 32);

    const s2Res = createMockRes();
    await sessionsIndexHandler(
      createMockReq({
        method: 'POST',
        url: '/api/sessions',
        body: { sourceType: 'html5', title: 'Session Two', userConsent: true }
      }),
      s2Res.res
    );
    assert.equal(s2Res.getStatus(), 201);
    const { sessionToken: token2 } = s2Res.getBody() as {
      session: { id: string };
      sessionToken: string;
    };
    assert.notEqual(token1, token2);

    // Public list GET /api/sessions returns sanitized summaries (no sourceUrl, no sessionToken)
    const listRes = createMockRes();
    await sessionsIndexHandler(
      createMockReq({ method: 'GET', url: '/api/sessions' }),
      listRes.res
    );
    assert.equal(listRes.getStatus(), 200);
    const listJson = JSON.stringify(listRes.getBody());
    assert.ok(!listJson.includes(token1));
    assert.ok(!listJson.includes(token2));
    assert.ok(!listJson.includes('bucket.s3.amazonaws.com'));

    // Spoofing X-Request-Id, X-Correlation-Id, query sessionToken, or client-supplied sessionId must NEVER authenticate
    const spoofedGet = createMockRes();
    await sessionsIndexHandler(
      createMockReq({
        method: 'GET',
        url: `/api/sessions?sessionId=${sess1.id}&sessionToken=${token1}`,
        query: { sessionId: sess1.id, sessionToken: token1, token: token1 },
        headers: {
          'x-request-id': token1,
          'x-correlation-id': token1
        }
      }),
      spoofedGet.res
    );
    assert.equal(spoofedGet.getStatus(), 401);

    // Cross-session read on GET /api/sessions?sessionId=sess1 with token2 -> 403
    const crossGet = createMockRes();
    await sessionsIndexHandler(
      createMockReq({
        method: 'GET',
        url: `/api/sessions?sessionId=${sess1.id}`,
        query: { sessionId: sess1.id },
        headers: { 'x-session-token': token2 }
      }),
      crossGet.res
    );
    assert.equal(crossGet.getStatus(), 403);

    // Owner read on GET /api/sessions?sessionId=sess1 with token1 -> 200
    const ownerGet = createMockRes();
    await sessionsIndexHandler(
      createMockReq({
        method: 'GET',
        url: `/api/sessions?sessionId=${sess1.id}`,
        query: { sessionId: sess1.id },
        headers: { 'x-session-token': token1 }
      }),
      ownerGet.res
    );
    assert.equal(ownerGet.getStatus(), 200);

    // Unauthorized events (missing 401, spoofed X-Request-Id 401, cross-session 403)
    const evPayload = {
      events: [{ eventId: 'evt_auth_1', type: 'play_requested', clientTimestampMs: Date.now() }]
    };

    const unauthEvents = createMockRes();
    await sessionEventsHandler(
      createMockReq({
        method: 'POST',
        url: `/api/sessions/${sess1.id}/events`,
        query: { id: sess1.id },
        headers: { 'x-request-id': token1, 'x-correlation-id': token1 },
        body: evPayload
      }),
      unauthEvents.res
    );
    assert.equal(unauthEvents.getStatus(), 401);

    const crossEvents = createMockRes();
    await sessionEventsHandler(
      createMockReq({
        method: 'POST',
        url: `/api/sessions/${sess1.id}/events`,
        query: { id: sess1.id },
        headers: { 'x-session-token': token2 },
        body: evPayload
      }),
      crossEvents.res
    );
    assert.equal(crossEvents.getStatus(), 403);

    // Authorized events with Idempotency-Key + verify unauthenticated caller CANNOT replay via same Idempotency-Key
    const authEvents = createMockRes();
    await sessionEventsHandler(
      createMockReq({
        method: 'POST',
        url: `/api/sessions/${sess1.id}/events`,
        query: { id: sess1.id },
        headers: {
          'x-session-token': token1,
          'idempotency-key': 'idem-session-auth-01'
        },
        body: evPayload
      }),
      authEvents.res
    );
    assert.equal(authEvents.getStatus(), 200);

    const replayAttack = createMockRes();
    await sessionEventsHandler(
      createMockReq({
        method: 'POST',
        url: `/api/sessions/${sess1.id}/events`,
        query: { id: sess1.id },
        headers: {
          'idempotency-key': 'idem-session-auth-01'
        },
        body: evPayload
      }),
      replayAttack.res
    );
    assert.equal(replayAttack.getStatus(), 401);

    // Unauthorized report (missing 401, cross-session 403, owner 200)
    const unauthReport = createMockRes();
    await sessionReportHandler(
      createMockReq({
        method: 'GET',
        url: `/api/sessions/${sess1.id}/report`,
        query: { id: sess1.id },
        headers: { 'x-request-id': token1 }
      }),
      unauthReport.res
    );
    assert.equal(unauthReport.getStatus(), 401);

    const crossReport = createMockRes();
    await sessionReportHandler(
      createMockReq({
        method: 'GET',
        url: `/api/sessions/${sess1.id}/report`,
        query: { id: sess1.id },
        headers: { authorization: `Bearer ${token2}` }
      }),
      crossReport.res
    );
    assert.equal(crossReport.getStatus(), 403);

    const ownerReport = createMockRes();
    await sessionReportHandler(
      createMockReq({
        method: 'GET',
        url: `/api/sessions/${sess1.id}/report`,
        query: { id: sess1.id },
        headers: { authorization: `Bearer ${token1}` }
      }),
      ownerReport.res
    );
    assert.equal(ownerReport.getStatus(), 200);
    assert.ok(!JSON.stringify(ownerReport.getBody()).includes('secret1'));

    // Cross-session evidence access -> 403, owner -> 200
    const crossEvidence = createMockRes();
    await evidenceHandler(
      createMockReq({
        method: 'GET',
        url: '/api/evidence',
        query: { scopeId: `session:${sess1.id}` },
        headers: { 'x-session-token': token2 }
      }),
      crossEvidence.res
    );
    assert.equal(crossEvidence.getStatus(), 403);

    // Unauthorized end (missing 401, cross-session 403, owner 200)
    const unauthEnd = createMockRes();
    await sessionEndHandler(
      createMockReq({
        method: 'POST',
        url: `/api/sessions/${sess1.id}/end`,
        query: { id: sess1.id },
        headers: { 'x-correlation-id': token1 },
        body: { status: 'ended' }
      }),
      unauthEnd.res
    );
    assert.equal(unauthEnd.getStatus(), 401);

    const crossEnd = createMockRes();
    await sessionEndHandler(
      createMockReq({
        method: 'POST',
        url: `/api/sessions/${sess1.id}/end`,
        query: { id: sess1.id },
        headers: { 'x-session-token': token2 },
        body: { status: 'ended' }
      }),
      crossEnd.res
    );
    assert.equal(crossEnd.getStatus(), 403);

    const ownerEnd = createMockRes();
    await sessionEndHandler(
      createMockReq({
        method: 'POST',
        url: `/api/sessions/${sess1.id}/end`,
        query: { id: sess1.id },
        headers: { 'x-session-token': token1 },
        body: { status: 'ended' }
      }),
      ownerEnd.res
    );
    assert.equal(ownerEnd.getStatus(), 200);
  });

  it('[Mocked Integration] protects destructive maintenance with STUDIOPULSE_ADMIN_TOKEN while keeping read-only diagnostics separate', async () => {
    // Stage an expired object and a video/job so both health and prune_expired are exercised
    await globalObjectStorage.putObject({
      key: 'uploads/test-maint.mp4',
      body: Buffer.from('TEST_MP4'),
      contentType: 'video/mp4'
    });

    // 1. Read-only GET /api/storage/health works WITHOUT admin credentials
    const healthRes = createMockRes();
    await storageHealthHandler(
      createMockReq({ method: 'GET', url: '/api/storage/health' }),
      healthRes.res
    );
    assert.equal(healthRes.getStatus(), 200);
    const healthBody = healthRes.getBody() as {
      health: { overallStatus: string; objectStorage: { objectCount: number } };
      recentJobs: unknown[];
    };
    assert.ok(healthBody.health.overallStatus);
    assert.ok(Array.isArray(healthBody.recentJobs));

    // 2. Missing admin credentials -> 401 (even when STUDIOPULSE_ADMIN_TOKEN is not set)
    const missingAdminUnset = createMockRes();
    await storageHealthHandler(
      createMockReq({
        method: 'POST',
        url: '/api/storage/health',
        body: { action: 'prune_expired' }
      }),
      missingAdminUnset.res
    );
    assert.equal(missingAdminUnset.getStatus(), 401);

    // 3. Provided token when STUDIOPULSE_ADMIN_TOKEN is unconfigured -> 403
    const unconfiguredAdmin = createMockRes();
    await storageHealthHandler(
      createMockReq({
        method: 'POST',
        url: '/api/storage/health',
        headers: { 'x-admin-token': 'some-token' },
        body: { action: 'prune_expired' }
      }),
      unconfiguredAdmin.res
    );
    assert.equal(unconfiguredAdmin.getStatus(), 403);

    // Configure STUDIOPULSE_ADMIN_TOKEN
    process.env.STUDIOPULSE_ADMIN_TOKEN = 'admin-super-secret-999';

    // 4. Missing admin credentials -> 401 (spoofed X-Request-Id must NOT count)
    const missingAdminSet = createMockRes();
    await storageHealthHandler(
      createMockReq({
        method: 'POST',
        url: '/api/storage/health',
        headers: { 'x-request-id': 'admin-super-secret-999' },
        body: { action: 'prune_expired' }
      }),
      missingAdminSet.res
    );
    assert.equal(missingAdminSet.getStatus(), 401);

    // 5. Invalid admin credentials -> 403
    const invalidAdmin = createMockRes();
    await storageHealthHandler(
      createMockReq({
        method: 'POST',
        url: '/api/storage/health',
        headers: { 'x-admin-token': 'wrong-admin-token' },
        body: { action: 'prune_expired' }
      }),
      invalidAdmin.res
    );
    assert.equal(invalidAdmin.getStatus(), 403);

    // 6. Authorized prune_expired via X-Admin-Token -> 200
    const authorizedPrune = createMockRes();
    await storageHealthHandler(
      createMockReq({
        method: 'POST',
        url: '/api/storage/health',
        headers: { 'x-admin-token': 'admin-super-secret-999' },
        body: { action: 'prune_expired' }
      }),
      authorizedPrune.res
    );
    assert.equal(authorizedPrune.getStatus(), 200);
    assert.equal(authorizedPrune.getBody().action, 'prune_expired');
    assert.equal(typeof authorizedPrune.getBody().scanned, 'number');

    // 7. Authorized flush_clickhouse_outbox via Authorization Bearer -> 200
    const authorizedFlush = createMockRes();
    await storageHealthHandler(
      createMockReq({
        method: 'POST',
        url: '/api/storage/health',
        headers: { authorization: 'Bearer admin-super-secret-999' },
        body: { action: 'flush_clickhouse_outbox' }
      }),
      authorizedFlush.res
    );
    assert.equal(authorizedFlush.getStatus(), 200);
    assert.equal(authorizedFlush.getBody().action, 'flush_clickhouse_outbox');
  });

  it('[Mocked Integration] preserves DataEvidencePage contracts and sanitizes GET /api/videos and GET /api/jobs/:id', async () => {
    const snapshot = await getRuntimeCapabilitiesSnapshot();
    const asset = globalVideoAssetStore.createFromUpload({
      userConsent: true,
      uploadInfo: {
        originalFilename: 'evidence.mp4',
        sanitizedFilename: 'evidence.mp4',
        extension: '.mp4',
        declaredMimeType: 'video/mp4',
        detectedMimeType: 'video/mp4',
        signatureFormat: 'mp4',
        majorBrand: 'isom',
        compatibleBrands: ['isom'],
        sizeBytes: 4096,
        sha256: 'e'.repeat(64),
        storageKey: 'uploads/evidence-internal.mp4'
      },
      inspection: {
        inspectedAt: new Date().toISOString(),
        sourceType: 'local_upload',
        availability: 'partial',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: { title: 'evidence.mp4', sourceMetadataMethod: 'client_upload' },
        capabilities: localUploadConnector.descriptor,
        runtimeStatus: localUploadConnector.getRuntimeStatus(snapshot),
        limitations: [],
        warnings: [],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: false,
          ffmpegAvailable: false,
          message: 'Ready'
        }
      }
    });

    const analyzeRes = createMockRes();
    await analyzeHandler(
      createMockReq({
        method: 'POST',
        url: `/api/videos/${asset.id}/analyze`,
        query: { id: asset.id },
        headers: { 'idempotency-key': 'analyze-proj-001' },
        body: { analysisMode: 'ingestion' }
      }),
      analyzeRes.res
    );
    assert.equal(analyzeRes.getStatus(), 202);
    const createdJob = analyzeRes.getBody().job as { id: string; idempotencyKey?: string };
    assert.equal(createdJob.idempotencyKey, undefined);

    const jobRes = createMockRes();
    await jobByIdHandler(
      createMockReq({ method: 'GET', url: `/api/jobs/${createdJob.id}`, query: { id: createdJob.id } }),
      jobRes.res
    );
    assert.equal(jobRes.getStatus(), 200);
    assert.equal((jobRes.getBody().job as { idempotencyKey?: string }).idempotencyKey, undefined);

    const { session, sessionToken } = globalSessionStore.createSession({
      videoId: asset.id,
      sourceType: 'local_upload',
      sourceUrl: 'https://user:pass@cdn.example.com/v.mp4?token=secret',
      title: 'Evidence Session'
    });

    // DataEvidencePage calls these 4 endpoints without admin token
    const hRes = createMockRes();
    await storageHealthHandler(createMockReq({ method: 'GET', url: '/api/storage/health' }), hRes.res);
    assert.equal(hRes.getStatus(), 200);
    const hBody = hRes.getBody() as {
      health: {
        metadataDb: { schemaVersion: number; counts: { videoAssets: number } };
        clickhouse: { configured: boolean };
        objectStorage: { providerName: string };
      };
      recentJobs: Array<{ id: string; status: string; progressPct: number; idempotencyKey?: string }>;
    };
    assert.equal(hBody.health.metadataDb.counts.videoAssets, 1);
    assert.equal(hBody.recentJobs[0].idempotencyKey, undefined);

    const vRes = createMockRes();
    await videosIndexHandler(
      createMockReq({ method: 'GET', url: '/api/videos?limit=25', query: { limit: '25' } }),
      vRes.res
    );
    assert.equal(vRes.getStatus(), 200);
    const vJson = JSON.stringify(vRes.getBody());
    assert.ok(!vJson.includes('uploads/evidence-internal.mp4'));
    const vList = vRes.getBody().videos as Array<{ id: string; title: string; status: string }>;
    assert.equal(vList.length, 1);
    assert.equal(vList[0].title, 'evidence.mp4');

    const vSingle = createMockRes();
    await videoByIdHandler(
      createMockReq({ method: 'GET', url: `/api/videos/${asset.id}`, query: { id: asset.id } }),
      vSingle.res
    );
    assert.equal(vSingle.getStatus(), 200);
    assert.ok(!JSON.stringify(vSingle.getBody()).includes('uploads/evidence-internal.mp4'));

    const vAnalysis = createMockRes();
    await videoAnalysisHandler(
      createMockReq({
        method: 'GET',
        url: `/api/videos/${asset.id}/analysis`,
        query: { id: asset.id }
      }),
      vAnalysis.res
    );
    assert.equal(vAnalysis.getStatus(), 200);
    assert.ok(!JSON.stringify(vAnalysis.getBody()).includes('uploads/evidence-internal.mp4'));

    const sRes = createMockRes();
    await sessionsIndexHandler(
      createMockReq({ method: 'GET', url: '/api/sessions?limit=25', query: { limit: '25' } }),
      sRes.res
    );
    assert.equal(sRes.getStatus(), 200);
    const sBody = sRes.getBody() as {
      sessions: Array<{ id: string; title: string; eventCount: number; status: string; sourceUrl?: string }>;
    };
    assert.equal(sBody.sessions.length, 1);
    assert.equal(sBody.sessions[0].title, 'Evidence Session');
    assert.equal(sBody.sessions[0].sourceUrl, undefined);
    assert.ok(!JSON.stringify(sBody).includes(sessionToken));
    assert.ok(!JSON.stringify(sBody).includes('secret'));

    const eRes = createMockRes();
    await evidenceHandler(createMockReq({ method: 'GET', url: '/api/evidence' }), eRes.res);
    assert.equal(eRes.getStatus(), 200);
    const scopes = eRes.getBody().scopes as Array<{ scopeId: string; nodeCount: number }>;
    assert.ok(scopes.some((sc) => sc.scopeId === `video:${asset.id}`));
    assert.ok(scopes.every((sc) => !sc.scopeId.startsWith('session:')));
    assert.ok(session.id);
  });

  it('[Local Real-Service Integration] enforces Step 3 auth, projections, maintenance protection, and P.1203 compatibility over Vite HTTP server', async () => {
    process.env.STUDIOPULSE_ADMIN_TOKEN = 'http-admin-token-42';

    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      optimizeDeps: { noDiscovery: true }
    });
    await httpServer.listen();

    try {
      const address = httpServer.httpServer?.address();
      assert.ok(address && typeof address === 'object');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      // Create two sessions
      const c1 = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'cloud_storage',
          sourceUrl: 'https://user:pw@bucket.s3.amazonaws.com/clip.mp4?X-Amz-Signature=deadbeef',
          title: 'HTTP Priv Session',
          userConsent: true
        })
      });
      assert.equal(c1.status, 201);
      const { session: s1, sessionToken: tok1 } = (await c1.json()) as {
        session: { id: string; sourceUrl?: string };
        sessionToken: string;
      };
      assert.equal(s1.sourceUrl, 'https://bucket.s3.amazonaws.com/clip.mp4');

      const c2 = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceType: 'html5', title: 'Other Session', userConsent: true })
      });
      assert.equal(c2.status, 201);
      const { sessionToken: tok2 } = (await c2.json()) as { sessionToken: string };

      // Public GET /api/sessions hides sourceUrl & sessionTokens
      const pubSessions = await fetch(`${baseUrl}/api/sessions?limit=25`);
      assert.equal(pubSessions.status, 200);
      const pubText = await pubSessions.text();
      assert.ok(!pubText.includes(tok1));
      assert.ok(!pubText.includes('bucket.s3.amazonaws.com'));

      // Spoofed X-Request-Id cannot read report or post events -> 401
      const spoofReport = await fetch(`${baseUrl}/api/sessions/${s1.id}/report`, {
        headers: { 'X-Request-Id': tok1 }
      });
      assert.equal(spoofReport.status, 401);

      // Cross-session token cannot post events or end -> 403
      const crossEnd = await fetch(`${baseUrl}/api/sessions/${s1.id}/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Session-Token': tok2 },
        body: JSON.stringify({ status: 'ended' })
      });
      assert.equal(crossEnd.status, 403);

      // Owner flow succeeds
      const ownerEv = await fetch(`${baseUrl}/api/sessions/${s1.id}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Session-Token': tok1 },
        body: JSON.stringify({
          events: [{ eventId: 'http_s3_ev1', type: 'play_requested', clientTimestampMs: Date.now() }]
        })
      });
      assert.equal(ownerEv.status, 200);

      // Read-only health works without admin token; prune_expired returns 401/403/200 appropriately
      const roHealth = await fetch(`${baseUrl}/api/storage/health`);
      assert.equal(roHealth.status, 200);

      const pruneNoAuth = await fetch(`${baseUrl}/api/storage/health`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'prune_expired' })
      });
      assert.equal(pruneNoAuth.status, 401);

      const pruneBadAuth = await fetch(`${baseUrl}/api/storage/health`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': 'wrong' },
        body: JSON.stringify({ action: 'prune_expired' })
      });
      assert.equal(pruneBadAuth.status, 403);

      const pruneOk = await fetch(`${baseUrl}/api/storage/health`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': 'http-admin-token-42' },
        body: JSON.stringify({ action: 'prune_expired' })
      });
      assert.equal(pruneOk.status, 200);

      // P.1203 analytics still intact
      const analytics = await fetch(`${baseUrl}/api/analytics`);
      assert.equal(analytics.status, 200);
      const analyticsJson = (await analytics.json()) as {
        overallStats: { totalProfiles: number; avgMOS: number };
      };
      assert.equal(analyticsJson.overallStats.totalProfiles, 12);
      assert.equal(analyticsJson.overallStats.avgMOS, 3.37);
    } finally {
      await httpServer.close();
    }
  });
});

describe('Phase 7 Step 4 — Persistent, Restart-Safe Idempotency & Rate Limiting', () => {
  let tempDir: string;

  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p7-s4-'));
  });

  after(async () => {
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    delete process.env.TRUST_PROXY;
    delete process.env.TRUSTED_PROXY_IPS;
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('[Unit] enforces atomic acquire/conflict/abort/expiry pruning in memory-backed SQLite store (not restart durability)', () => {
    const memDb = new SqliteMetadataDatabase(':memory:');
    assert.equal(memDb.getSchemaVersion(), METADATA_SCHEMA_VERSION);

    const idem = new IdempotencyStore(5000, memDb, 1000);
    const h1 = computeRequestFingerprint('POST', '/api/videos', { url: 'https://example.com/a.mp4' });
    const h2 = computeRequestFingerprint('POST', '/api/videos', { url: 'https://example.com/b.mp4' });

    const first = idem.acquire('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h1, 1000);
    assert.equal(first.state, 'acquired');

    // Second acquire while in_flight cannot re-execute
    const concurrentSame = idem.acquire('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h1, 1200);
    assert.equal(concurrentSame.state, 'in_flight');

    // Different payload while in_flight returns conflict
    const concurrentDiff = idem.acquire('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h2, 1200);
    assert.equal(concurrentDiff.state, 'conflict');

    // Complete -> hit on matching hash, conflict on mismatched hash
    idem.complete('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h1, 201, { ok: true }, 1500);
    const hit = idem.acquire('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h1, 2000);
    assert.equal(hit.state, 'hit');
    const conflict = idem.acquire('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h2, 2000);
    assert.equal(conflict.state, 'conflict');

    // Stale in-flight abort only deletes in_flight records, never completed records
    idem.abort('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001');
    assert.equal(
      idem.lookup('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h1, 2100).state,
      'hit'
    );

    // Expired records are pruned cleanly
    assert.equal(idem.pruneExpired(6500), 1);
    assert.equal(
      idem.lookup('POST:/api/videos:127.0.0.1:anon', 'unit-key-0001', h1, 6500).state,
      'miss'
    );

    const limiter = new SlidingWindowRateLimiter(memDb);
    const policy = { bucket: 'unit_rl', limit: 2, windowMs: 1000 };
    assert.equal(limiter.check('10.0.0.1', policy, 1000).allowed, true);
    assert.equal(limiter.check('10.0.0.1', policy, 1100).allowed, true);
    const blocked = limiter.check('10.0.0.1', policy, 1200);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterSec, 1);
    assert.equal(limiter.cleanup(3000, 1000), 2);
    memDb.close();
  });

  it('[Mocked Integration] prevents concurrent double-execution, isolates auth scopes, and enforces 409/429/proxy rules in gateway', async () => {
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
    globalRateLimiter.clear();
    globalIdempotencyStore.clear();
    delete process.env.TRUST_PROXY;

    let executions = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const gwHandler = withApiGateway(
      {
        methods: ['POST'],
        supportsIdempotency: true,
        rateLimitBucket: { bucket: 's4_gw_concurrency', limit: 5, windowMs: 60_000 }
      },
      async (ctx) => {
        executions++;
        if (executions === 1) {
          await firstGate;
        }
        return { status: 201, body: { executionNumber: executions, payload: ctx.body.val } };
      }
    );

    // 1. Fire two concurrent requests with identical Idempotency-Key & payload
    const resA = createMockRes();
    const resB = createMockRes();
    const pA = gwHandler(
      createMockReq({
        method: 'POST',
        url: '/api/concurrent-test',
        headers: { 'idempotency-key': 'concurrent-idem-key-1', 'x-session-token': 'tok-owner-a' },
        body: { val: 'alpha' }
      }),
      resA.res
    );
    const pB = gwHandler(
      createMockReq({
        method: 'POST',
        url: '/api/concurrent-test',
        headers: { 'idempotency-key': 'concurrent-idem-key-1', 'x-session-token': 'tok-owner-a' },
        body: { val: 'alpha' }
      }),
      resB.res
    );

    releaseFirst();
    await Promise.all([pA, pB]);

    assert.equal(executions, 1);
    assert.equal(resA.getStatus(), 201);
    assert.equal(resB.getStatus(), 409);
    assert.equal((resB.getBody().error as { code: string }).code, 'IDEMPOTENCY_IN_FLIGHT');

    // 2. Subsequent matching request with same auth scope replays cached 201
    const replayRes = createMockRes();
    await gwHandler(
      createMockReq({
        method: 'POST',
        url: '/api/concurrent-test',
        headers: { 'idempotency-key': 'concurrent-idem-key-1', 'x-session-token': 'tok-owner-a' },
        body: { val: 'alpha' }
      }),
      replayRes.res
    );
    assert.equal(replayRes.getStatus(), 201);
    assert.equal(replayRes.getHeaders()['x-idempotency-replayed'], 'true');
    assert.equal(executions, 1);

    // 3. Same key + different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflictRes = createMockRes();
    await gwHandler(
      createMockReq({
        method: 'POST',
        url: '/api/concurrent-test',
        headers: { 'idempotency-key': 'concurrent-idem-key-1', 'x-session-token': 'tok-owner-a' },
        body: { val: 'beta' }
      }),
      conflictRes.res
    );
    assert.equal(conflictRes.getStatus(), 409);
    assert.equal((conflictRes.getBody().error as { code: string }).code, 'IDEMPOTENCY_KEY_CONFLICT');

    // 4. Same key + different auth scope does NOT replay owner-a's response
    const otherAuthRes = createMockRes();
    await gwHandler(
      createMockReq({
        method: 'POST',
        url: '/api/concurrent-test',
        headers: { 'idempotency-key': 'concurrent-idem-key-1', 'x-session-token': 'tok-owner-b' },
        body: { val: 'alpha' }
      }),
      otherAuthRes.res
    );
    assert.equal(otherAuthRes.getStatus(), 201);
    assert.equal(otherAuthRes.getHeaders()['x-idempotency-replayed'], undefined);
    assert.equal(executions, 2);

    // 5. Spoofed X-Forwarded-For without TRUST_PROXY shares the real socket IP rate limit and returns 429 + Retry-After
    // Limit is 5; 5 requests from 127.0.0.1 have now run -> 6th with spoofed header hits 429
    const rateLimited = createMockRes();
    await gwHandler(
      createMockReq({
        method: 'POST',
        url: '/api/concurrent-test',
        headers: { 'x-forwarded-for': '203.0.113.200' },
        body: { val: 'gamma' }
      }),
      rateLimited.res
    );
    assert.equal(rateLimited.getStatus(), 429);
    assert.ok(Number(rateLimited.getHeaders()['retry-after']) >= 1);
  });

  it('[Local Real-SQLite] migrates v1->v2, persists idempotency & rate limits across restarts, enforces limits across separate SQLite handles, and prunes expired rows', async () => {
    // 1. Verify v1 -> v2 schema upgrade on a real on-disk SQLite file
    const v1UpgradePath = path.join(tempDir, 'upgrade_v1_to_v2.sqlite');
    const rawV1 = new DatabaseSync(v1UpgradePath);
    rawV1.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, 'phase6_initial_operational_schema', '2026-01-01T00:00:00.000Z');
      CREATE TABLE video_assets (id TEXT PRIMARY KEY, source_type TEXT NOT NULL, external_id TEXT, source_url TEXT, title TEXT NOT NULL, status TEXT NOT NULL, user_consent INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
      CREATE TABLE analysis_jobs (id TEXT PRIMARY KEY, video_id TEXT NOT NULL, job_type TEXT NOT NULL, idempotency_key TEXT, status TEXT NOT NULL, progress_pct INTEGER NOT NULL, stage TEXT NOT NULL, attempts INTEGER NOT NULL, max_attempts INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
      CREATE TABLE content_analyses (id TEXT PRIMARY KEY, video_id TEXT NOT NULL UNIQUE, job_id TEXT NOT NULL, status TEXT NOT NULL, analyzed_at TEXT NOT NULL, payload_json TEXT NOT NULL);
      CREATE TABLE playback_sessions (id TEXT PRIMARY KEY, video_id TEXT, source_type TEXT NOT NULL, owner_token_hash TEXT NOT NULL, status TEXT NOT NULL, created_at_ms INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, ended_at TEXT, next_sequence INTEGER NOT NULL, deduplicated_count INTEGER NOT NULL DEFAULT 0, payload_json TEXT NOT NULL);
      CREATE TABLE playback_events (session_id TEXT NOT NULL, event_id TEXT NOT NULL, event_type TEXT NOT NULL, client_timestamp_ms INTEGER NOT NULL, sequence_index INTEGER NOT NULL, received_at TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (session_id, event_id));
      CREATE TABLE qoe_reports (session_id TEXT PRIMARY KEY, generated_at TEXT NOT NULL, stability_score REAL, rebuffer_ratio REAL, payload_json TEXT NOT NULL);
      CREATE TABLE evidence_nodes (id TEXT NOT NULL, scope_id TEXT NOT NULL, evidence_type TEXT NOT NULL, source_ref_id TEXT NOT NULL, timestamp_sec REAL, provenance TEXT NOT NULL, confidence REAL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (scope_id, id));
      CREATE TABLE evidence_edges (id TEXT NOT NULL, scope_id TEXT NOT NULL, source_node_id TEXT NOT NULL, target_node_id TEXT NOT NULL, relationship_type TEXT NOT NULL, provenance TEXT NOT NULL, non_causal INTEGER NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (scope_id, id));
      CREATE TABLE clickhouse_outbox (id TEXT PRIMARY KEY, table_name TEXT NOT NULL, row_json TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at TEXT NOT NULL);
    `);
    rawV1.close();

    const upgradedDb = new SqliteMetadataDatabase(v1UpgradePath);
    assert.equal(upgradedDb.getSchemaVersion(), 2);
    const tableRows = upgradedDb.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('idempotency_records', 'rate_limit_events') ORDER BY name"
      )
      .all() as Array<{ name: string }>;
    assert.deepEqual(
      tableRows.map((r) => r.name),
      ['idempotency_records', 'rate_limit_events']
    );
    upgradedDb.close();

    // 2. Restart durability via gateway + real SQLite file
    const restartDbPath = path.join(tempDir, 'restart_durability.sqlite');
    process.env.STUDIOPULSE_METADATA_DB_PATH = restartDbPath;
    resetGlobalMetadataDbForTests();

    let handlerExecutions = 0;
    const restartHandler = withApiGateway(
      {
        methods: ['POST'],
        supportsIdempotency: true,
        rateLimitBucket: { bucket: 'restart_rl', limit: 4, windowMs: 60_000 }
      },
      async (ctx) => {
        handlerExecutions++;
        return {
          status: 201,
          body: { created: true, exec: handlerExecutions, item: ctx.body.item }
        };
      }
    );

    const first = createMockRes();
    await restartHandler(
      createMockReq({
        method: 'POST',
        url: '/api/durable',
        headers: { 'idempotency-key': 'restart-idem-0001', 'x-session-token': 'owner-secret-tok' },
        body: { item: 'clip-1' }
      }),
      first.res
    );
    assert.equal(first.getStatus(), 201);
    assert.equal(handlerExecutions, 1);

    // Consume 2nd rate-limit slot before simulated restart
    const second = createMockRes();
    await restartHandler(
      createMockReq({
        method: 'POST',
        url: '/api/durable',
        body: { item: 'clip-2' }
      }),
      second.res
    );
    assert.equal(second.getStatus(), 201);
    assert.equal(handlerExecutions, 2);

    // Simulate process restart: close & drop global DB singleton, then reopen fresh handle from same file
    resetGlobalMetadataDbForTests();

    const replayAfterRestart = createMockRes();
    await restartHandler(
      createMockReq({
        method: 'POST',
        url: '/api/durable',
        headers: { 'idempotency-key': 'restart-idem-0001', 'x-session-token': 'owner-secret-tok' },
        body: { item: 'clip-1' }
      }),
      replayAfterRestart.res
    );
    assert.equal(replayAfterRestart.getStatus(), 201);
    assert.equal(replayAfterRestart.getHeaders()['x-idempotency-replayed'], 'true');
    assert.equal(replayAfterRestart.getBody().exec, 1);
    assert.equal(handlerExecutions, 2);

    // Conflict after restart returns 409
    const conflictAfterRestart = createMockRes();
    await restartHandler(
      createMockReq({
        method: 'POST',
        url: '/api/durable',
        headers: { 'idempotency-key': 'restart-idem-0001', 'x-session-token': 'owner-secret-tok' },
        body: { item: 'clip-tampered' }
      }),
      conflictAfterRestart.res
    );
    assert.equal(conflictAfterRestart.getStatus(), 409);

    // Notice replay + conflict already hit the 3rd rate-limit slot before conflict? Wait:
    // Req 1 (201) -> 1, Req 2 (201) -> 2, Replay (201) -> 3! So next request hits 429 AFTER restart!
    const rateLimitedAfterRestart = createMockRes();
    await restartHandler(
      createMockReq({
        method: 'POST',
        url: '/api/durable',
        body: { item: 'clip-4' }
      }),
      rateLimitedAfterRestart.res
    );
    assert.equal(rateLimitedAfterRestart.getStatus(), 429);
    assert.ok(Number(rateLimitedAfterRestart.getHeaders()['retry-after']) >= 1);

    // 3. Separate SQLite handles sharing the same database file enforce atomic rate limits & idempotency
    const sharedDbPath = path.join(tempDir, 'shared_handles.sqlite');
    const handleA = new SqliteMetadataDatabase(sharedDbPath);
    const handleB = new SqliteMetadataDatabase(sharedDbPath);

    const limiterA = new SlidingWindowRateLimiter(handleA);
    const limiterB = new SlidingWindowRateLimiter(handleB);
    const sharedPolicy = { bucket: 'shared_bucket', limit: 2, windowMs: 10_000 };

    const tNow = 1_700_000_000_000;
    const s1 = limiterA.check('198.51.100.77', sharedPolicy, tNow);
    const s2 = limiterB.check('198.51.100.77', sharedPolicy, tNow + 50);
    const s3 = limiterA.check('198.51.100.77', sharedPolicy, tNow + 100);
    assert.equal(s1.allowed, true);
    assert.equal(s2.allowed, true);
    assert.equal(s3.allowed, false);
    assert.ok(s3.retryAfterSec >= 1);

    const idemA = new IdempotencyStore(5000, handleA);
    const idemB = new IdempotencyStore(5000, handleB);
    const sharedHash = computeRequestFingerprint('POST', '/api/shared', { x: 1 });

    assert.equal(idemA.acquire('shared:scope', 'shared-idem-001', sharedHash, tNow).state, 'acquired');
    assert.equal(idemB.acquire('shared:scope', 'shared-idem-001', sharedHash, tNow + 10).state, 'in_flight');
    idemA.complete('shared:scope', 'shared-idem-001', sharedHash, 201, { shared: 'ok' }, tNow + 20);
    const hitFromB = idemB.acquire('shared:scope', 'shared-idem-001', sharedHash, tNow + 30);
    assert.equal(hitFromB.state, 'hit');
    if (hitFromB.state === 'hit') {
      assert.deepEqual(hitFromB.record.body, { shared: 'ok' });
    }

    // 4. Prune expired records/events cleanly from disk DB
    const prunedIdem = idemB.pruneExpired(tNow + 10_000);
    const prunedRate = limiterB.cleanup(tNow + 20_000, 10_000);
    assert.equal(prunedIdem, 1);
    assert.equal(prunedRate, 2);

    const remainingIdem = handleA.db
      .prepare('SELECT COUNT(*) as c FROM idempotency_records')
      .get() as { c: number };
    const remainingRate = handleA.db
      .prepare('SELECT COUNT(*) as c FROM rate_limit_events')
      .get() as { c: number };
    assert.equal(remainingIdem.c, 0);
    assert.equal(remainingRate.c, 0);

    handleA.close();
    handleB.close();
  });
});
