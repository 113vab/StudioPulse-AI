import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import type { VercelRequest, VercelResponse } from '@vercel/node';

import {
  CLICKHOUSE_MIGRATIONS,
  ClickHouseAnalyticalSink,
  runClickHouseMigrations,
  type ClickHouseClientLike
} from '../api/_core/db/clickhouseMigrations.ts';
import {
  SqliteMetadataDatabase,
  resetGlobalMetadataDbForTests
} from '../api/_core/db/metadataDb.ts';
import { LocalObjectStorageProvider } from '../api/_core/storage/objectStorage.ts';
import { VideoAssetStore } from '../api/_core/storage/videoAssetStore.ts';
import { InMemoryJobQueue } from '../api/_core/jobs/jobQueue.ts';
import { ContentAnalysisStore } from '../api/_core/storage/contentAnalysisStore.ts';
import { PlaybackSessionStore, globalSessionStore } from '../api/_core/qoe/sessionStore.ts';
import { EvidenceGraphStore, globalEvidenceGraphStore } from '../api/_core/evidence/evidenceGraph.ts';
import { localUploadConnector } from '../api/_core/connectors/definitions.ts';
import { getRuntimeCapabilitiesSnapshot } from '../api/_core/capabilities.ts';
import { globalIdempotencyStore } from '../api/_core/security/idempotency.ts';
import { globalRateLimiter } from '../api/_core/security/rateLimiter.ts';
import storageHealthHandler from '../api/storage/health.ts';
import evidenceHandler from '../api/evidence/index.ts';

function createMockReq(overrides: Partial<VercelRequest> = {}): VercelRequest {
  return {
    method: 'GET',
    url: '/api/storage/health',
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
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader() {
      return res;
    },
    getHeader() {
      return undefined;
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
    getBody: () => jsonBody as Record<string, unknown>
  };
}

describe('Phase 6 — Non-Destructive ClickHouse Migrations & Retry Sink (Mocked Client)', () => {
  it('runs idempotent ClickHouse migrations and never touches p1203_profiles', async () => {
    const executedCommands: string[] = [];
    const migrationRows: Array<{ version: number; name: string }> = [];
    const insertedRows: Array<{ table: string; values: unknown[] }> = [];

    const mockClient: ClickHouseClientLike = {
      async command({ query }) {
        executedCommands.push(query);
      },
      async query() {
        return {
          async json() {
            return migrationRows;
          }
        };
      },
      async insert({ table, values }) {
        if (table === 'studiopulse_schema_migrations') {
          migrationRows.push(...(values as Array<{ version: number; name: string }>));
        } else {
          insertedRows.push({ table, values });
        }
      },
      async close() {
        return;
      }
    };

    const first = await runClickHouseMigrations(mockClient);
    assert.deepEqual(first.appliedVersions, [1]);
    assert.equal(executedCommands.length, 1 + CLICKHOUSE_MIGRATIONS[0].statements.length);

    // Must never alter, drop, truncate, or modify p1203_profiles
    for (const cmd of executedCommands) {
      assert.ok(!/p1203_profiles/i.test(cmd), `Unexpected DDL on p1203_profiles: ${cmd}`);
      assert.ok(!/\bDROP\b|\bTRUNCATE\b/i.test(cmd));
    }

    // Second run must be a no-op
    const second = await runClickHouseMigrations(mockClient);
    assert.deepEqual(second.appliedVersions, []);
  });

  it('queues failed ClickHouse inserts in outbox and flushes on recovery', async () => {
    const db = new SqliteMetadataDatabase(':memory:');
    let shouldFail = true;
    const delivered: Array<{ table: string; values: unknown[] }> = [];

    const sink = new ClickHouseAnalyticalSink(() => ({
      async command() {
        return;
      },
      async query() {
        return { async json() { return [{ version: 1 }]; } };
      },
      async insert({ table, values }) {
        if (shouldFail) throw new Error('Simulated ClickHouse network timeout');
        delivered.push({ table, values });
      },
      async close() {
        return;
      }
    }));

    const okFirst = await sink.syncRow({
      table: 'sp_playback_events',
      db,
      row: { event_id: 'ev_1' },
      maxRetries: 2
    });
    assert.equal(okFirst, false);
    assert.equal(sink.getHealth(db).lastSyncStatus, 'degraded');
    assert.equal(sink.getHealth(db).pendingOutboxCount, 1);

    // Recover and flush outbox
    shouldFail = false;
    const flushed = await sink.flushOutbox(db);
    assert.equal(flushed.flushed, 1);
    assert.equal(flushed.failed, 0);
    assert.equal(sink.getHealth(db).pendingOutboxCount, 0);
    assert.equal(sink.getHealth(db).lastSyncStatus, 'synced');
    assert.equal(delivered[0].table, 'sp_playback_events');
    db.close();
  });
});

describe('Phase 6 — SQLite Restart Durability & Evidence Graph', () => {
  let tempDir: string;
  let dbPath: string;

  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p6-dur-'));
    dbPath = path.join(tempDir, 'durable_test.sqlite');
  });

  after(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('persists assets, jobs, analyses, sessions, recomputed QoE, and evidence graph across DB restart', async () => {
    const snapshot = await getRuntimeCapabilitiesSnapshot();
    const disabledSink = new ClickHouseAnalyticalSink(() => null);

    // Instance 1: Create and persist full lifecycle
    const db1 = new SqliteMetadataDatabase(dbPath);
    const assets1 = new VideoAssetStore(db1, disabledSink);
    const jobs1 = new InMemoryJobQueue(db1, disabledSink);
    const analyses1 = new ContentAnalysisStore(db1, disabledSink);
    const sessions1 = new PlaybackSessionStore(db1, disabledSink);

    const asset = assets1.createFromUpload({
      userConsent: true,
      uploadInfo: {
        originalFilename: 'durable.mp4',
        sanitizedFilename: 'durable.mp4',
        extension: '.mp4',
        detectedMimeType: 'video/mp4',
        signatureFormat: 'mp4',
        majorBrand: 'isom',
        compatibleBrands: ['isom'],
        sizeBytes: 1024,
        sha256: 'a'.repeat(64),
        storageKey: 'uploads/durable.mp4'
      },
      inspection: {
        inspectedAt: new Date().toISOString(),
        sourceType: 'local_upload',
        availability: 'partial',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: { title: 'durable.mp4', durationSec: 60, sourceMetadataMethod: 'client_upload' },
        capabilities: localUploadConnector.descriptor,
        runtimeStatus: localUploadConnector.getRuntimeStatus(snapshot),
        limitations: [],
        warnings: [],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: false,
          ffmpegAvailable: false,
          message: 'Not started'
        }
      }
    });

    const { job } = jobs1.enqueue({ videoId: asset.id, jobType: 'content_analysis' });
    jobs1.markProcessing(job.id);
    jobs1.completeJob(job.id, 'completed', undefined, []);

    analyses1.save({
      id: 'ca_durable_1',
      videoId: asset.id,
      jobId: job.id,
      analyzedAt: new Date().toISOString(),
      status: 'completed',
      capabilities: {
        speechStatus: 'completed',
        ocrStatus: 'skipped_no_frames',
        visualDetectionStatus: 'skipped_no_frames',
        synthesisStatus: 'deterministic_fallback',
        speechProvider: 'mock',
        visualProvider: 'mock',
        synthesisProvider: 'deterministic'
      },
      transcript: [
        {
          id: 'tr_1',
          startSec: 1,
          endSec: 5,
          text: 'Durable storage verification',
          evidenceRefId: 'ev_tr_1'
        }
      ],
      ocrDetections: [],
      visualFindings: [],
      scenes: [],
      chapters: [],
      importantMoments: [],
      timestampedSummaries: [],
      synthesis: {
        mode: 'deterministic_fallback',
        modelUsed: 'Deterministic',
        overviewSummary: 'Verified durable analysis',
        observedFindings: [],
        interpretations: [],
        unknowns: []
      },
      evidenceReferences: [],
      limitations: [],
      warnings: []
    });

    const { session, sessionToken } = sessions1.createSession({
      videoId: asset.id,
      assetStore: assets1
    });
    const baseMs = Date.now() - 5000;
    sessions1.ingestEvents({
      sessionId: session.id,
      sessionToken,
      events: [
        { eventId: 'dur_ev_1', type: 'play_requested', clientTimestampMs: baseMs, positionSec: 0 },
        { eventId: 'dur_ev_2', type: 'playback_started', clientTimestampMs: baseMs + 400, positionSec: 0 },
        { eventId: 'dur_ev_3', type: 'playback_ended', clientTimestampMs: baseMs + 4400, positionSec: 30, durationSec: 60 }
      ]
    });
    sessions1.endSession({ sessionId: session.id, sessionToken });
    sessions1.generateReport({ sessionId: session.id, sessionToken, analysisStore: analyses1 });
    db1.close();

    // Instance 2: Reopen fresh DB & repositories from disk
    const db2 = new SqliteMetadataDatabase(dbPath);
    const assets2 = new VideoAssetStore(db2, disabledSink);
    const jobs2 = new InMemoryJobQueue(db2, disabledSink);
    const analyses2 = new ContentAnalysisStore(db2, disabledSink);
    const sessions2 = new PlaybackSessionStore(db2, disabledSink);
    const graph2 = new EvidenceGraphStore(db2, disabledSink);

    assert.equal(assets2.getById(asset.id)?.title, 'durable.mp4');
    assert.equal(jobs2.getJob(job.id)?.status, 'completed');
    assert.equal(analyses2.getByVideoId(asset.id)?.transcript[0].text, 'Durable storage verification');

    const recomputedReport = sessions2.generateReport({
      sessionId: session.id,
      sessionToken,
      analysisStore: analyses2
    });
    assert.equal(recomputedReport.metrics.startupDelayMs.value, 400);
    assert.equal(recomputedReport.metrics.playbackCompletionRatio.value, 0.5);
    assert.equal(recomputedReport.investigationContext.hasContentAnalysis, true);

    const videoGraph = graph2.queryGraph({ scopeId: `video:${asset.id}`, limit: 20, offset: 0 });
    assert.ok(videoGraph.totalNodes >= 3);
    assert.ok(videoGraph.nodes.some((n) => n.provenance === 'OBSERVED_EVIDENCE'));

    const sessionGraph = graph2.queryGraph({ scopeId: `session:${session.id}`, limit: 20, offset: 0 });
    assert.ok(sessionGraph.nodes.some((n) => n.provenance === 'CALCULATED_METRIC'));

    const traversed = graph2.traverseNeighbors({
      scopeId: `session:${session.id}`,
      nodeId: `node_sess_${session.id}`,
      depth: 1
    });
    assert.ok(traversed.nodes.length >= 2);
    db2.close();
  });
});

describe('Phase 6 — Object Storage Integrity & Retention Lifecycle', () => {
  let objDir: string;

  before(async () => {
    objDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p6-obj-'));
  });

  after(async () => {
    await fs.rm(objDir, { recursive: true, force: true });
  });

  it('verifies SHA-256 integrity, detects tampering, prunes expired objects, and reports health', async () => {
    const storage = new LocalObjectStorageProvider(objDir);
    const saved = await storage.putObject({
      key: 'artifacts/vid_int/kf_1.jpg',
      body: Buffer.from('VALID_IMAGE_BYTES'),
      contentType: 'image/jpeg'
    });

    const intact = await storage.verifyObjectIntegrity(saved.key);
    assert.equal(intact.exists, true);
    assert.equal(intact.valid, true);
    assert.equal(intact.actualSha256, saved.sha256);

    // Tamper file on disk
    const localPath = await storage.getLocalFilePath(saved.key);
    assert.ok(localPath);
    await fs.writeFile(localPath, Buffer.from('TAMPERED_BYTES'));
    const tampered = await storage.verifyObjectIntegrity(saved.key);
    assert.equal(tampered.valid, false);

    // Retention prune with future nowMs deletes expired object
    const pruneRes = await storage.pruneExpiredObjects(1000, Date.now() + 60_000);
    assert.equal(pruneRes.deletedCount, 1);

    const health = await storage.getHealth();
    assert.equal(health.objectCount, 0);
    assert.equal(health.cloudConfigured, false);
  });
});

describe('Phase 6 — Health & Evidence APIs, Auth, Pagination & Regression', () => {
  let storageDir: string;
  let dbFile: string;

  before(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p6-api-'));
    dbFile = path.join(storageDir, 'api_test.sqlite');
    process.env.ARTIFACT_STORAGE_DIR = storageDir;
    process.env.UPLOAD_STORAGE_DIR = storageDir;
    process.env.STUDIOPULSE_METADATA_DB_PATH = dbFile;
    resetGlobalMetadataDbForTests();
  });

  beforeEach(() => {
    globalSessionStore.clear();
    globalIdempotencyStore.clear();
    globalRateLimiter.clear();
  });

  after(async () => {
    resetGlobalMetadataDbForTests();
    delete process.env.ARTIFACT_STORAGE_DIR;
    delete process.env.UPLOAD_STORAGE_DIR;
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('enforces session ownership on GET /api/evidence and returns honest storage health', async () => {
    const { session, sessionToken } = globalSessionStore.createSession({
      sourceType: 'html5',
      title: 'Auth Session'
    });
    const t = Date.now() - 2000;
    globalSessionStore.ingestEvents({
      sessionId: session.id,
      sessionToken,
      events: [
        { eventId: 'auth_ev_1', type: 'play_requested', clientTimestampMs: t },
        { eventId: 'auth_ev_2', type: 'playback_started', clientTimestampMs: t + 300 }
      ]
    });
    globalSessionStore.generateReport({ sessionId: session.id, sessionToken });

    // Unauthenticated session evidence query must fail 401
    const unauth = createMockRes();
    await evidenceHandler(
      createMockReq({ url: '/api/evidence', query: { sessionId: session.id } }),
      unauth.res
    );
    assert.equal(unauth.getStatus(), 401);

    // Wrong token must fail 403
    const forbidden = createMockRes();
    await evidenceHandler(
      createMockReq({
        url: '/api/evidence',
        query: { sessionId: session.id },
        headers: { 'x-session-token': 'bad-token' }
      }),
      forbidden.res
    );
    assert.equal(forbidden.getStatus(), 403);

    // Authorized paginated query succeeds
    const authed = createMockRes();
    await evidenceHandler(
      createMockReq({
        url: '/api/evidence',
        query: { sessionId: session.id, limit: '2', offset: '0' },
        headers: { 'x-session-token': sessionToken }
      }),
      authed.res
    );
    assert.equal(authed.getStatus(), 200);
    const graph = authed.getBody().graph as { nodes: unknown[]; limit: number };
    assert.equal(graph.limit, 2);
    assert.equal(graph.nodes.length, 2);

    // Unauthenticated scope discovery must NOT leak private session:* scopes
    const scopesRes = createMockRes();
    await evidenceHandler(createMockReq({ url: '/api/evidence', query: {} }), scopesRes.res);
    assert.equal(scopesRes.getStatus(), 200);
    const scopes = scopesRes.getBody().scopes as Array<{ scopeId: string }>;
    assert.ok(scopes.every((s) => s.scopeId.startsWith('video:')));

    // Storage health reports accurate local durable state & unconfigured ClickHouse
    const healthRes = createMockRes();
    await storageHealthHandler(createMockReq({ url: '/api/storage/health' }), healthRes.res);
    assert.equal(healthRes.getStatus(), 200);
    const health = healthRes.getBody().health as {
      overallStatus: string;
      clickhouse: { configured: boolean; p1203ProfilesPreserved: boolean };
      metadataDb: { counts: { playbackSessions: number; evidenceNodes: number } };
    };
    assert.equal(health.clickhouse.configured, false);
    assert.equal(health.clickhouse.p1203ProfilesPreserved, true);
    assert.equal(health.metadataDb.counts.playbackSessions, 1);
    assert.ok(health.metadataDb.counts.evidenceNodes >= 3);
    assert.equal(globalEvidenceGraphStore.listScopes().length >= 1, true);
  });

  it('serves /api/storage/health, /api/evidence, and /api/analytics over Vite HTTP server', async () => {
    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      optimizeDeps: { noDiscovery: true }
    });
    await httpServer.listen();

    try {
      const address = httpServer.httpServer?.address();
      assert.ok(address && typeof address === 'object');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const hResp = await fetch(`${baseUrl}/api/storage/health`);
      assert.equal(hResp.status, 200);
      const hJson = (await hResp.json()) as { health: { metadataDb: { schemaVersion: number } } };
      assert.equal(hJson.health.metadataDb.schemaVersion, 1);

      const eResp = await fetch(`${baseUrl}/api/evidence`);
      assert.equal(eResp.status, 200);

      const aResp = await fetch(`${baseUrl}/api/analytics`);
      assert.equal(aResp.status, 200);
      const aJson = (await aResp.json()) as { overallStats: { totalProfiles: number } };
      assert.equal(aJson.overallStats.totalProfiles, 12);
    } finally {
      await httpServer.close();
    }
  });
});
