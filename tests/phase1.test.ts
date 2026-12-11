import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ViteDevServer } from 'vite';
import type { VercelRequest, VercelResponse } from '@vercel/node';

import {
  isBlockedIpAddress,
  safeFetch,
  validateOutboundUrl
} from '../api/_core/security/urlValidator.ts';
import { SlidingWindowRateLimiter } from '../api/_core/security/rateLimiter.ts';
import {
  IdempotencyStore,
  computeRequestFingerprint,
  validateIdempotencyKeyFormat
} from '../api/_core/security/idempotency.ts';
import { withApiGateway } from '../api/_core/security/gateway.ts';
import { resetGlobalMetadataDbForTests } from '../api/_core/db/metadataDb.ts';
import { connectorRegistry } from '../api/_core/connectors/registry.ts';
import { getRuntimeCapabilitiesSnapshot } from '../api/_core/capabilities.ts';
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
  let jsonBody: unknown = null;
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

describe('Phase 1 — URL Validation & SSRF Protection', () => {
  it('blocks unsupported protocols and embedded credentials', async () => {
    const fileRes = await validateOutboundUrl('file:///etc/passwd', { resolveDns: false });
    assert.equal(fileRes.valid, false);
    assert.equal(fileRes.errorCode, 'UNSUPPORTED_PROTOCOL');

    const ftpRes = await validateOutboundUrl('ftp://example.com/video.mp4', { resolveDns: false });
    assert.equal(ftpRes.valid, false);
    assert.equal(ftpRes.errorCode, 'UNSUPPORTED_PROTOCOL');

    const credRes = await validateOutboundUrl('https://user:pass@example.com/video.mp4', {
      resolveDns: false
    });
    assert.equal(credRes.valid, false);
    assert.equal(credRes.errorCode, 'CREDENTIALS_NOT_ALLOWED');
  });

  it('blocks private, loopback, link-local, metadata, and IPv6-mapped addresses', async () => {
    const blockedUrls = [
      'http://localhost:8080/video.mp4',
      'http://sub.localhost/video.mp4',
      'http://internal-service.local/video.mp4',
      'http://127.0.0.1/video.mp4',
      'http://2130706433/video.mp4',
      'http://10.0.0.5/video.mp4',
      'http://172.16.10.2/video.mp4',
      'http://192.168.1.10/video.mp4',
      'http://100.64.0.1/video.mp4',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://[::1]/video.mp4',
      'http://[::ffff:127.0.0.1]/video.mp4',
      'http://[::ffff:169.254.169.254]/video.mp4',
      'http://[fc00::1]/video.mp4',
      'http://[fe80::1]/video.mp4'
    ];

    for (const url of blockedUrls) {
      const check = await validateOutboundUrl(url, { resolveDns: false });
      assert.equal(check.valid, false, `Expected ${url} to be blocked`);
    }

    assert.equal(isBlockedIpAddress('93.184.216.34'), false);
    assert.equal(isBlockedIpAddress('10.20.30.40'), true);
    assert.equal(isBlockedIpAddress('::ffff:192.168.0.1'), true);
  });

  it('blocks hostnames resolving via DNS to private IPs and allows public resolution', async () => {
    const rebindCheck = await validateOutboundUrl('https://rebind.example.com/stream.mp4', {
      dnsResolver: async () => [{ address: '10.0.0.1', family: 4 }]
    });
    assert.equal(rebindCheck.valid, false);
    assert.equal(rebindCheck.errorCode, 'PRIVATE_IP_BLOCKED');

    const okCheck = await validateOutboundUrl('https://cdn.example.com/stream.mp4', {
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }]
    });
    assert.equal(okCheck.valid, true);
    assert.deepEqual(okCheck.resolvedAddresses, ['93.184.216.34']);
  });

  it('blocks redirect chains targeting private IP addresses in safeFetch', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' }
      });

    await assert.rejects(
      () =>
        safeFetch('https://public.example.com/video.mp4', {
          dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
          fetchImpl: mockFetch
        }),
      /SSRF validation blocked request/
    );
  });
});

describe('Phase 1 — Rate Limiting, Idempotency & Gateway', () => {
  before(() => {
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
  });

  after(() => {
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
  });

  it('enforces sliding window rate limits and resets after window expires', () => {
    const limiter = new SlidingWindowRateLimiter();
    const policy = { bucket: 'test', limit: 2, windowMs: 1000 };

    const r1 = limiter.check('1.2.3.4', policy, 1000);
    const r2 = limiter.check('1.2.3.4', policy, 1200);
    const r3 = limiter.check('1.2.3.4', policy, 1500);
    const r4 = limiter.check('1.2.3.4', policy, 2100);

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 1);
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining, 0);
    assert.equal(r3.allowed, false);
    assert.ok(r3.retryAfterSec >= 1);
    assert.equal(r4.allowed, true);
  });

  it('validates idempotency keys, replays matching payloads, and rejects conflicts', () => {
    assert.equal(validateIdempotencyKeyFormat('bad key!').valid, false);
    assert.equal(validateIdempotencyKeyFormat('req-abc-123456').valid, true);

    const store = new IdempotencyStore(60_000);
    const hashA = computeRequestFingerprint('POST', '/api/videos', { url: 'https://a.com', b: 1 });
    const hashASame = computeRequestFingerprint('POST', '/api/videos', { b: 1, url: 'https://a.com' });
    const hashB = computeRequestFingerprint('POST', '/api/videos', { url: 'https://b.com', b: 1 });

    assert.equal(hashA, hashASame);
    assert.notEqual(hashA, hashB);

    store.begin('POST:/api/videos:1.1.1.1', 'idem-12345678');
    assert.equal(
      store.lookup('POST:/api/videos:1.1.1.1', 'idem-12345678', hashA).state,
      'in_flight'
    );

    store.complete('POST:/api/videos:1.1.1.1', 'idem-12345678', hashA, 201, { id: 'vid-1' });
    const hit = store.lookup('POST:/api/videos:1.1.1.1', 'idem-12345678', hashASame);
    assert.equal(hit.state, 'hit');
    if (hit.state === 'hit') {
      assert.equal(hit.record.status, 201);
    }

    const conflict = store.lookup('POST:/api/videos:1.1.1.1', 'idem-12345678', hashB);
    assert.equal(conflict.state, 'conflict');
  });

  it('enforces method, consent, and idempotency in withApiGateway', async () => {
    let execCount = 0;
    const handler = withApiGateway(
      {
        methods: ['POST'],
        supportsIdempotency: true,
        requireConsent: true,
        rateLimitBucket: { bucket: 'gw-test', limit: 10, windowMs: 60_000 }
      },
      async (ctx) => {
        execCount++;
        return { status: 201, body: { ok: true, url: ctx.body.url, execCount } };
      }
    );

    const badMethod = createMockRes();
    await handler(createMockReq({ method: 'GET' }), badMethod.res);
    assert.equal(badMethod.getStatus(), 405);

    const noConsent = createMockRes();
    await handler(
      createMockReq({ method: 'POST', body: { url: 'https://example.com/a.mp4' } }),
      noConsent.res
    );
    assert.equal(noConsent.getStatus(), 400);

    const first = createMockRes();
    await handler(
      createMockReq({
        method: 'POST',
        headers: { 'idempotency-key': 'gateway-idem-001' },
        body: { url: 'https://example.com/a.mp4', userConsent: true }
      }),
      first.res
    );
    assert.equal(first.getStatus(), 201);
    assert.equal(first.getBody().execCount, 1);

    const replay = createMockRes();
    await handler(
      createMockReq({
        method: 'POST',
        headers: { 'idempotency-key': 'gateway-idem-001' },
        body: { userConsent: true, url: 'https://example.com/a.mp4' }
      }),
      replay.res
    );
    assert.equal(replay.getStatus(), 201);
    assert.equal(replay.getHeaders()['x-idempotency-replayed'], 'true');
    assert.equal(replay.getBody().execCount, 1);

    const mismatch = createMockRes();
    await handler(
      createMockReq({
        method: 'POST',
        headers: { 'idempotency-key': 'gateway-idem-001' },
        body: { userConsent: true, url: 'https://example.com/other.mp4' }
      }),
      mismatch.res
    );
    assert.equal(mismatch.getStatus(), 409);
  });
});

describe('Phase 1 — Universal Connector Registry & Runtime Capabilities', () => {
  it('registers all 6 initial connectors with complete capability declarations', () => {
    const descriptors = connectorRegistry.listDescriptors();
    const ids = descriptors.map((d) => d.id);
    assert.deepEqual(ids.sort(), [
      'cloud_storage',
      'html5',
      'local_upload',
      'twitch',
      'vimeo',
      'youtube'
    ]);

    for (const d of descriptors) {
      assert.ok(d.metadataCapabilities.fields.length > 0);
      assert.ok(d.supportedFormats.length > 0);
      assert.ok(d.knownLimitations.length > 0);
      assert.ok(typeof d.contentAccessCapabilities.canDownloadSource === 'boolean');
      assert.ok(typeof d.playbackMonitoringCapabilities.canMonitorPlayback === 'boolean');
    }
  });

  it('resolves supported platform, cloud storage, and direct HTML5 URLs', () => {
    const yt = connectorRegistry.resolveForUrl('https://youtu.be/dQw4w9WgXcQ');
    assert.equal(yt?.connector.id, 'youtube');
    assert.equal(yt?.match.externalId, 'dQw4w9WgXcQ');

    const vimeo = connectorRegistry.resolveForUrl('https://vimeo.com/76979871');
    assert.equal(vimeo?.connector.id, 'vimeo');
    assert.equal(vimeo?.match.externalId, '76979871');

    const twitch = connectorRegistry.resolveForUrl('https://www.twitch.tv/videos/123456789');
    assert.equal(twitch?.connector.id, 'twitch');
    assert.equal(twitch?.match.externalId, 'vod:123456789');

    const s3 = connectorRegistry.resolveForUrl('https://demo-bucket.s3.amazonaws.com/clip.mp4');
    assert.equal(s3?.connector.id, 'cloud_storage');

    const mp4 = connectorRegistry.resolveForUrl('https://cdn.example.com/assets/sample.mp4');
    assert.equal(mp4?.connector.id, 'html5');
  });

  it('serves honest runtime status from GET /api/connectors', async () => {
    const snap = await getRuntimeCapabilitiesSnapshot();
    assert.equal(snap.security.ssrfProtectionEnabled, true);

    const mock = createMockRes();
    await connectorsHandler(createMockReq({ method: 'GET', url: '/api/connectors' }), mock.res);
    assert.equal(mock.getStatus(), 200);
    const body = mock.getBody() as {
      capabilities: typeof snap;
      connectors: Array<{ descriptor: { id: string } }>;
    };
    assert.equal(body.connectors.length, 6);
    assert.equal(typeof body.capabilities.mediaProcessing.ffmpegAvailable, 'boolean');
  });
});

describe('Phase 1 — Regression: Existing P.1203 Dataset, Calculations & API Fallbacks', () => {
  let viteServer: ViteDevServer;

  before(async () => {
    viteServer = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true }
    });
  });

  after(async () => {
    await viteServer.close();
  });

  it('preserves ITU-T P.1203 dataset calculations', async () => {
    const mockData = await viteServer.ssrLoadModule('/src/data/mockData.ts');
    assert.equal(mockData.INITIAL_PROFILES.length, 12);

    const metrics = mockData.getFilteredMetrics(mockData.INITIAL_PROFILES);
    assert.equal(metrics.totalProfiles, 12);
    assert.equal(metrics.avgMOS, 3.37);

    const health = mockData.calculateHealthScore(mockData.INITIAL_PROFILES);
    assert.equal(health.score, 67.1);
    assert.equal(health.provenance, 'CALCULATED VALUE');

    const corrs = mockData.getCalculatedCorrelations(mockData.INITIAL_PROFILES);
    assert.ok(corrs[0].rValue < -0.9);
  });

  it('serves /api/connectors and /api/analytics through Vite local API middleware over HTTP', async () => {
    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      optimizeDeps: { noDiscovery: true }
    });
    await httpServer.listen();

    try {
      const address = httpServer.httpServer?.address();
      assert.ok(address && typeof address === 'object');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const connResp = await fetch(`${baseUrl}/api/connectors`);
      assert.equal(connResp.status, 200);
      const connData = (await connResp.json()) as { connectors: unknown[] };
      assert.equal(connData.connectors.length, 6);

      const analyticsResp = await fetch(`${baseUrl}/api/analytics`);
      assert.equal(analyticsResp.status, 200);
      const analyticsData = (await analyticsResp.json()) as {
        overallStats: { totalProfiles: number };
      };
      assert.equal(analyticsData.overallStats.totalProfiles, 12);
    } finally {
      await httpServer.close();
    }
  });

  it('preserves /api/analytics, /api/profiles, /api/investigate, and /api/copilot fallbacks', async () => {
    const analyticsMod = await viteServer.ssrLoadModule('/api/analytics.ts');
    const profilesMod = await viteServer.ssrLoadModule('/api/profiles.ts');
    const investigateMod = await viteServer.ssrLoadModule('/api/investigate.ts');
    const copilotMod = await viteServer.ssrLoadModule('/api/copilot.ts');

    const aRes = createMockRes();
    await analyticsMod.default(createMockReq({ url: '/api/analytics' }), aRes.res);
    assert.equal(aRes.getStatus(), 200);
    assert.equal((aRes.getBody().overallStats as { totalProfiles: number }).totalProfiles, 12);

    const pRes = createMockRes();
    await profilesMod.default(createMockReq({ url: '/api/profiles' }), pRes.res);
    assert.equal(pRes.getStatus(), 200);
    assert.equal((pRes.getBody().profiles as unknown[]).length, 12);

    const iRes = createMockRes();
    await investigateMod.default(
      createMockReq({ method: 'POST', url: '/api/investigate', body: { pvsId: 'PVS_05_HD_HEAVY_STALL_MOB' } }),
      iRes.res
    );
    assert.equal(iRes.getStatus(), 200);
    assert.equal(iRes.getBody().targetPvsId, 'PVS_05_HD_HEAVY_STALL_MOB');

    const cRes = createMockRes();
    await copilotMod.default(
      createMockReq({ method: 'POST', url: '/api/copilot', body: { question: 'Why is PVS_05 low?' } }),
      cRes.res
    );
    assert.equal(cRes.getStatus(), 200);
    assert.ok(typeof cRes.getBody().aiInterpretation === 'string');
  });
});
