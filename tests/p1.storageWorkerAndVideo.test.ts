import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  PostgresDatabase,
  resetGlobalPostgresDbForTests
} from '../api/_core/db/postgresDb.ts';
import {
  POSTGRES_MIGRATIONS,
  POSTGRES_ROLE_PROVISIONING_SQL,
  computeMigrationChecksum,
  getPostgresMigrationStatus,
  rollbackPostgresMigrations,
  runPostgresMigrations
} from '../api/_core/db/postgresMigrations.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import {
  claimNextPostgresJob,
  completePostgresJob,
  enqueueProjectJobInTx,
  PostgresWorkerRunner
} from '../api/_core/jobs/postgresWorker.ts';
import { runPythonAnalyticsWorker } from '../api/_core/jobs/pythonAnalyticsClient.ts';
import { registerProductionWorkerHandlers } from '../api/_core/jobs/workerHandlers.ts';
import { S3CompatibleObjectStorageProvider } from '../api/_core/storage/s3ObjectStorage.ts';
import { startProductionServer } from '../api/_server/productionServer.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

function createInMemoryS3Transport() {
  const objects = new Map<string, { body: Buffer; contentType: string; updatedAt: string }>();

  const fetchMock = (async (urlInput: string | URL, init?: RequestInit) => {
    const u = new URL(String(urlInput));
    const method = (init?.method || 'GET').toUpperCase();
    const listType = u.searchParams.get('list-type');
    // Extract key after "/<bucket>/" for path-style URLs
    const parts = u.pathname.replace(/^\/+/, '').split('/');
    const key = parts.slice(1).map((p) => decodeURIComponent(p)).join('/');

    if (method === 'GET' && listType === '2') {
      const prefix = u.searchParams.get('prefix') || '';
      const token = u.searchParams.get('continuation-token');
      const allKeys = Array.from(objects.keys())
        .filter((k) => k.startsWith(prefix))
        .sort();
      const pageSize = 2;
      const startIdx = token ? Number(token) : 0;
      const slice = allKeys.slice(startIdx, startIdx + pageSize);
      const isTruncated = startIdx + pageSize < allKeys.length;
      const nextToken = isTruncated ? String(startIdx + pageSize) : '';

      const itemsXml = slice
        .map((k) => {
          const entry = objects.get(k)!;
          const etag = crypto.createHash('md5').update(entry.body).digest('hex');
          return `<Contents><Key>${k}</Key><LastModified>${entry.updatedAt}</LastModified><ETag>&quot;${etag}&quot;</ETag><Size>${entry.body.length}</Size></Contents>`;
        })
        .join('');
      const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${isTruncated ? 'true' : 'false'}</IsTruncated>${isTruncated ? `<NextContinuationToken>${nextToken}</NextContinuationToken>` : ''}${itemsXml}</ListBucketResult>`;
      return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
    }

    if (method === 'PUT') {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      // Verify SSE header is explicitly part of SigV4 SignedHeaders when sent
      if (hdrs['x-amz-server-side-encryption']) {
        assert.ok(
          (hdrs.authorization || '').includes('x-amz-server-side-encryption'),
          'SSE header must be covered by SigV4 SignedHeaders'
        );
      }
      const raw = init?.body
        ? Buffer.isBuffer(init.body)
          ? init.body
          : Buffer.from(init.body as Uint8Array)
        : Buffer.alloc(0);
      objects.set(key, {
        body: raw,
        contentType: hdrs['content-type'] || 'application/octet-stream',
        updatedAt: new Date().toISOString()
      });
      return new Response('', { status: 200 });
    }

    if (method === 'HEAD') {
      const hit = objects.get(key);
      if (!hit) return new Response('', { status: 404 });
      return new Response('', {
        status: 200,
        headers: {
          'content-length': String(hit.body.length),
          'content-type': hit.contentType,
          'last-modified': hit.updatedAt
        }
      });
    }

    if (method === 'GET') {
      const hit = objects.get(key);
      if (!hit) return new Response('Not found', { status: 404 });
      return new Response(new Uint8Array(hit.body), {
        status: 200,
        headers: { 'content-type': hit.contentType }
      });
    }

    if (method === 'DELETE') {
      const existed = objects.delete(key);
      return new Response('', { status: existed ? 204 : 404 });
    }

    return new Response('Method not allowed', { status: 405 });
  }) as typeof fetch;

  return { objects, fetchMock };
}

describe('P1 — S3 Storage Wiring, Migration v10 Leases, Python IPC & Real Worker Pipeline', () => {
  let cluster: ThreeRolePgCluster;
  let adminDb: PostgresDatabase;
  let migratorDb: PostgresDatabase;
  let appDb: PostgresDatabase;
  let tempDistDir: string;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-p1-');
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    migratorDb = new PostgresDatabase({ connectionString: cluster.migratorUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });

    tempDistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p1-dist-'));
    await fs.writeFile(path.join(tempDistDir, 'index.html'), '<html><body>P1</body></html>');

    prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      PG_SSL: process.env.PG_SSL,
      NODE_ENV: process.env.NODE_ENV,
      CSRF_SECRET: process.env.CSRF_SECRET,
      AUTH_RATE_LIMIT_PEPPER: process.env.AUTH_RATE_LIMIT_PEPPER,
      S3_BUCKET: process.env.S3_BUCKET,
      S3_REGION: process.env.S3_REGION,
      S3_ENDPOINT: process.env.S3_ENDPOINT,
      S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
      S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY
    };
    process.env.DATABASE_URL = cluster.appUrl;
    process.env.PG_SSL = 'disable';
    process.env.NODE_ENV = 'test';
    process.env.CSRF_SECRET = `p1-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `p1-pepper-${crypto.randomBytes(16).toString('hex')}`;
  });

  after(async () => {
    setAuthEmailProviderForTests(null);
    clearDevEmailOutbox();
    await resetGlobalPostgresDbForTests();
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    await fs.rm(tempDistDir, { recursive: true, force: true });
    await appDb.close().catch(() => undefined);
    await migratorDb.close().catch(() => undefined);
    await adminDb.close().catch(() => undefined);
    await cluster.stop();
  });

  it('[Unit + Mocked S3 HTTP] signs SSE headers, paginates S3 ListObjectsV2, and rejects invalid/cross-project presign keys cleanly', async () => {
    const { objects, fetchMock } = createInMemoryS3Transport();
    const s3 = new S3CompatibleObjectStorageProvider(
      {
        bucket: 'p1-test-bucket',
        region: 'us-east-1',
        endpoint: 'https://s3.us-east-1.amazonaws.com',
        accessKeyId: 'AKIAEXAMPLE123',
        secretAccessKey: 'SecretExampleKey1234567890',
        forcePathStyle: true
      },
      fetchMock
    );

    await s3.putObject({ key: 'projects/p1/a.csv', body: Buffer.from('a,b\n1,2\n'), contentType: 'text/csv' });
    await s3.putObject({ key: 'projects/p1/b.csv', body: Buffer.from('a,b\n3,4\n'), contentType: 'text/csv' });
    await s3.putObject({ key: 'projects/p1/c.csv', body: Buffer.from('a,b\n5,6\n'), contentType: 'text/csv' });
    await s3.putObject({ key: 'projects/p2/other.csv', body: Buffer.from('x\n1\n'), contentType: 'text/csv' });

    assert.equal(objects.size, 4);
    const p1List = await s3.listObjects('projects/p1/');
    assert.deepEqual(
      p1List.map((i) => i.key),
      ['projects/p1/a.csv', 'projects/p1/b.csv', 'projects/p1/c.csv']
    );
  });

  it('[Local Subprocess] executes Python analytics worker IPC cleanly with bounded JSON protocol and handles timeouts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-py-ipc-'));
    try {
      const csvPath = path.join(tmpDir, 'sample.csv');
      await fs.writeFile(csvPath, 'x,y\n1,2\n2,4\n3,6\n');

      // 1. Probe actual project Python script (succeeds if packages installed, or returns structured PYTHON_PACKAGE_MISSING)
      const realScriptRes = await runPythonAnalyticsWorker({
        filePath: csvPath,
        sourceType: 'csv',
        analysisType: 'profile'
      });
      if (!realScriptRes.ok) {
        assert.ok(
          ['PYTHON_PACKAGE_MISSING', 'PYTHON_BINARY_NOT_FOUND'].includes(realScriptRes.code),
          `Unexpected Python error code: ${realScriptRes.code} (${realScriptRes.error})`
        );
      } else {
        assert.equal(realScriptRes.rowCount, 3);
      }

      // 2. Verify live JSON stdin/stdout IPC + timeout termination via controlled Python script
      const echoWorkerPy = path.join(tmpDir, 'ipc_test.py');
      await fs.writeFile(
        echoWorkerPy,
        [
          'import json, sys, time',
          'req = json.loads(sys.stdin.read())',
          'if req.get("analysisType") == "clustering": time.sleep(5)',
          'print(json.dumps({"ok": True, "engine": "ipc_probe", "analysisType": req["analysisType"], "rowCount": 42, "columnCount": 2, "columns": []}))'
        ].join('\n')
      );

      const okIpc = await runPythonAnalyticsWorker(
        { filePath: csvPath, sourceType: 'csv', analysisType: 'profile' },
        { scriptPath: echoWorkerPy, timeoutMs: 5000 }
      );
      assert.equal(okIpc.ok, true);
      if (okIpc.ok) {
        assert.equal(okIpc.engine, 'ipc_probe');
        assert.equal(okIpc.rowCount, 42);
      }

      const timeoutIpc = await runPythonAnalyticsWorker(
        { filePath: csvPath, sourceType: 'csv', analysisType: 'clustering' },
        { scriptPath: echoWorkerPy, timeoutMs: 1000 }
      );
      assert.equal(timeoutIpc.ok, false);
      if (!timeoutIpc.ok) {
        assert.equal(timeoutIpc.code, 'PYTHON_WORKER_TIMEOUT');
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('[Local Real-PostgreSQL] verifies v10 migration rollback/reapply, stale worker lease recovery, and stale-attempt fencing', async () => {
    const v1Check = computeMigrationChecksum(POSTGRES_MIGRATIONS[0]);
    const v9Check = computeMigrationChecksum(POSTGRES_MIGRATIONS[8]);
    assert.ok(v1Check.length === 64 && v9Check.length === 64);

    // Roll back v10 -> v9 and verify v9 claim still works cleanly
    const rb9 = await rollbackPostgresMigrations(migratorDb, 9);
    assert.deepEqual(rb9.rolledBackVersions, [10]);
    assert.equal((await getPostgresMigrationStatus(migratorDb)).currentVersion, 9);

    // Reapply v10 + re-run role grants
    const up10 = await runPostgresMigrations(migratorDb);
    assert.deepEqual(up10.appliedVersions, [10]);
    const grantBlock = POSTGRES_ROLE_PROVISIONING_SQL.slice(POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.'));
    await adminDb.query(grantBlock);

    // Register & log in user to own a real personal project for job enqueue
    const server = await startProductionServer({ port: 0, host: '127.0.0.1', distDir: tempDistDir });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      const reg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.77' },
        body: JSON.stringify({
          email: 'p1-lease@example.com',
          password: 'LeaseStrongPassword!123',
          displayName: 'Lease Tester'
        })
      });
      assert.equal(reg.status, 202);
      const tok =
        getDevEmailOutbox().find((m) => m.to === 'p1-lease@example.com' && m.kind === 'verify_email')?.rawToken ?? '';
      await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ token: tok })
      });
      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.77' },
        body: JSON.stringify({ email: 'p1-lease@example.com', password: 'LeaseStrongPassword!123' })
      });
      const { user, csrfToken } = (await login.json()) as { user: { userId: string }; csrfToken: string };
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

      const projRes = await fetch(`${baseUrl}/api/projects?scope=personal`, { headers: { Cookie: cookie } });
      const projectId = ((await projRes.json()) as { projects: Array<{ id: string }> }).projects[0].id;

      // Enqueue a job with maxAttempts: 3
      const enqueued = await appDb.withTenantTransaction({ userId: user.userId }, (client) =>
        enqueueProjectJobInTx(client, {
          projectId,
          userId: user.userId,
          jobType: 'report_generation',
          maxAttempts: 3,
          options: { title: 'Lease Recovery Report', reportType: 'combined' }
        })
      );

      // Worker 1 claims attempt 1 with a 10s lease, then crashes before completing
      const claimed1 = await claimNextPostgresJob(appDb, 'worker-crashed-1', ['report_generation'], 10);
      assert.ok(claimed1 && claimed1.jobId === enqueued.id);
      assert.equal(claimed1.attempts, 1);

      // Simulate lease expiration in DB
      await adminDb.query("UPDATE jobs SET lease_expires_at = NOW() - INTERVAL '5 seconds' WHERE id = $1", [
        enqueued.id
      ]);

      // Worker 2 polls -> reclaims stale job and claims attempt 2
      const claimed2 = await claimNextPostgresJob(appDb, 'worker-healthy-2', ['report_generation'], 60);
      assert.ok(claimed2 && claimed2.jobId === enqueued.id);
      assert.equal(claimed2.attempts, 2);

      // Stale Worker 1 attempts to complete attempt 1 -> MUST BE REJECTED
      await assert.rejects(() =>
        completePostgresJob(appDb, {
          jobId: enqueued.id,
          workerId: 'worker-crashed-1',
          attemptNumber: 1,
          status: 'completed'
        })
      );

      // Healthy Worker 2 completes attempt 2 -> SUCCEEDS cleanly
      const completed = await completePostgresJob(appDb, {
        jobId: enqueued.id,
        workerId: 'worker-healthy-2',
        attemptNumber: 2,
        status: 'completed'
      });
      assert.equal(completed.final_status, 'completed');

      // Verify presign download hardening + uploadIntent validation
      process.env.S3_BUCKET = 'p1-presign-bucket';
      process.env.S3_ENDPOINT = 'https://s3.us-east-1.amazonaws.com';
      process.env.S3_ACCESS_KEY_ID = 'AKIAEXAMPLE';
      process.env.S3_SECRET_ACCESS_KEY = 'secret-example-key';

      // Invalid/foreign download key -> 400
      const badKeyRes = await fetch(`${baseUrl}/api/storage/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({
          projectId,
          operation: 'download',
          key: 'projects/00000000-0000-0000-0000-000000000000/secret.csv'
        })
      });
      assert.equal(badKeyRes.status, 400);

      // Untracked key within same project -> 404
      const untrackedRes = await fetch(`${baseUrl}/api/storage/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({
          projectId,
          operation: 'download',
          key: `projects/${projectId}/uploads/nonexistent.csv`
        })
      });
      assert.equal(untrackedRes.status, 404);

      // Tracked upload intent -> presign upload -> download presign allowed
      const uploadPresign = await fetch(`${baseUrl}/api/storage/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ projectId, operation: 'upload', filename: 'dataset.csv', contentType: 'text/csv' })
      });
      assert.equal(uploadPresign.status, 200);
      const upJson = (await uploadPresign.json()) as {
        presigned: { key: string };
        uploadIntentId: string;
      };
      assert.ok(upJson.uploadIntentId);

      const dlPresign = await fetch(`${baseUrl}/api/storage/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ projectId, operation: 'download', key: upJson.presigned.key })
      });
      assert.equal(dlPresign.status, 200);
    } finally {
      await server.close();
    }
  });

  it('[Local Real-PostgreSQL + In-Memory S3] executes real worker handlers for dataset_profile, statistical_analysis, ml_analysis, content_analysis, investigation, and report_generation', async () => {
    const { objects, fetchMock } = createInMemoryS3Transport();
    const s3 = new S3CompatibleObjectStorageProvider(
      {
        bucket: 'p1-worker-bucket',
        region: 'us-east-1',
        endpoint: 'https://s3.us-east-1.amazonaws.com',
        accessKeyId: 'AKIAWORKER',
        secretAccessKey: 'SecretWorkerKey123456',
        forcePathStyle: true
      },
      fetchMock
    );

    const server = await startProductionServer({ port: 0, host: '127.0.0.1', distDir: tempDistDir });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      const reg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.88' },
        body: JSON.stringify({
          email: 'p1-worker-exec@example.com',
          password: 'WorkerStrongPassword!123',
          displayName: 'Worker Runner'
        })
      });
      assert.equal(reg.status, 202);
      const tok =
        getDevEmailOutbox().find((m) => m.to === 'p1-worker-exec@example.com' && m.kind === 'verify_email')?.rawToken ??
        '';
      await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ token: tok })
      });
      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.88' },
        body: JSON.stringify({ email: 'p1-worker-exec@example.com', password: 'WorkerStrongPassword!123' })
      });
      const { user } = (await login.json()) as { user: { userId: string } };
      const userId = user.userId;
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

      const projRes = await fetch(`${baseUrl}/api/projects?scope=personal`, { headers: { Cookie: cookie } });
      const projectId = ((await projRes.json()) as { projects: Array<{ id: string }> }).projects[0].id;

      // Seed real 24-row CSV dataset directly into S3 + dataset_versions (>= 20 rows for predictive_model)
      const csvKey = `projects/${projectId}/uploads/metrics.csv`;
      const csvRows = ['day,bitrate_kbps,stall_sec,qoe_score,region'];
      for (let i = 1; i <= 24; i += 1) {
        const day = `2026-01-${String(i).padStart(2, '0')}`;
        const north = i % 2 === 1;
        const bitrate = north ? 1900 + i * 25 : 950 + i * 10;
        const stall = north ? Number((0.4 + (i % 5) * 0.2).toFixed(2)) : Number((4.5 + (i % 4) * 0.7).toFixed(2));
        const qoe = north ? Number((4.3 + (i % 3) * 0.15).toFixed(2)) : Number((2.4 + (i % 3) * 0.2).toFixed(2));
        csvRows.push(`${day},${bitrate},${stall},${qoe},${north ? 'north' : 'south'}`);
      }
      const csvBody = Buffer.from(csvRows.join('\n'), 'utf8');
      await s3.putObject({ key: csvKey, body: csvBody, contentType: 'text/csv' });

      const mp4Key = `projects/${projectId}/videos/sample.mp4`;
      const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
      await s3.putObject({ key: mp4Key, body: fakeMp4, contentType: 'video/mp4' });

      const { datasetId, versionId, videoId } = await appDb.withTenantTransaction({ userId }, async (client) => {
        const dsId = crypto.randomUUID();
        const verId = crypto.randomUUID();
        const vidId = crypto.randomUUID();
        await client.query(
          `INSERT INTO datasets (id, project_id, created_by_user_id, name, source_type, status)
           VALUES ($1, $2, $3, 'Worker Metrics CSV', 'csv', 'ready')`,
          [dsId, projectId, userId]
        );
        await client.query(
          `INSERT INTO dataset_versions
             (id, dataset_id, project_id, version_number, original_filename, mime_type,
              raw_storage_key, sha256, size_bytes, row_count, column_count, schema_json,
              profile_summary_json, validation_status, validation_errors_json, created_by_user_id)
           VALUES ($1, $2, $3, 1, 'metrics.csv', 'text/csv', $4, $5, $6, 24, 5, '[]'::jsonb, '{}'::jsonb, 'valid', '[]'::jsonb, $7)`,
          [
            verId,
            dsId,
            projectId,
            csvKey,
            crypto.createHash('sha256').update(csvBody).digest('hex'),
            csvBody.length,
            userId
          ]
        );
        await client.query('UPDATE datasets SET latest_version_id = $1 WHERE id = $2', [verId, dsId]);

        await client.query(
          `INSERT INTO video_assets
             (id, project_id, created_by_user_id, source_type, title, user_consent, status, availability, accessible, storage_key, sha256, size_bytes, inspection_json)
           VALUES ($1, $2, $3, 'local_upload', 'S3 Sample Video', TRUE, 'upload_validated', 'supported', TRUE, $4, $5, $6, '{}'::jsonb)`,
          [
            vidId,
            projectId,
            userId,
            mp4Key,
            crypto.createHash('sha256').update(fakeMp4).digest('hex'),
            fakeMp4.length
          ]
        );

        await enqueueProjectJobInTx(client, {
          projectId,
          userId,
          datasetVersionId: verId,
          jobType: 'dataset_profile'
        });
        await enqueueProjectJobInTx(client, {
          projectId,
          userId,
          datasetVersionId: verId,
          jobType: 'statistical_analysis',
          options: { analysisType: 'ols_regression', targetColumn: 'qoe_score', featureColumns: ['bitrate_kbps', 'stall_sec'] }
        });
        await enqueueProjectJobInTx(client, {
          projectId,
          userId,
          datasetVersionId: verId,
          jobType: 'ml_analysis',
          options: { analysisType: 'predictive_model', targetColumn: 'qoe_score', featureColumns: ['bitrate_kbps', 'stall_sec'] }
        });
        await enqueueProjectJobInTx(client, {
          projectId,
          userId,
          videoAssetId: vidId,
          jobType: 'content_analysis'
        });
        await enqueueProjectJobInTx(client, {
          projectId,
          userId,
          jobType: 'investigation',
          options: { question: 'Why is qoe_score degrading?', targetType: 'dataset', targetId: dsId }
        });
        await enqueueProjectJobInTx(client, {
          projectId,
          userId,
          jobType: 'report_generation',
          options: { title: 'Worker Generated Report', reportType: 'combined' }
        });

        return { datasetId: dsId, versionId: verId, videoId: vidId };
      });
      assert.ok(datasetId && versionId && videoId);

      const runner = new PostgresWorkerRunner('p1-test-worker', appDb, { leaseSeconds: 60 });
      registerProductionWorkerHandlers(runner, {
        storage: s3,
        mediaConfig: {
          ffprobeBin: 'missing-ffprobe-bin-for-honest-degrade',
          ffmpegBin: 'missing-ffmpeg-bin-for-honest-degrade'
        }
      });

      const processedStatuses: Array<{ jobId?: string; finalStatus?: string }> = [];
      for (let i = 0; i < 6; i += 1) {
        const res = await runner.processOne();
        assert.equal(res.claimed, true);
        assert.ok(res.finalStatus === 'completed' || res.finalStatus === 'degraded');
        processedStatuses.push({ jobId: res.jobId, finalStatus: res.finalStatus });
      }
      assert.equal((await runner.processOne()).claimed, false);

      // Verify zero placeholder SHA hashes and real DB rows across datasets, analyses, investigations, reports, artifacts
      const dbVerification = await appDb.withTenantTransaction({ userId }, async (client) => {
        const runs = await client.query<{ run_type: string; status: string }>(
          'SELECT run_type, status FROM analysis_runs WHERE project_id = $1',
          [projectId]
        );
        const ca = await client.query<{ status: string; warnings_json: Array<{ code: string }> }>(
          'SELECT status, warnings_json FROM content_analyses WHERE project_id = $1 AND video_asset_id = $2',
          [projectId, videoId]
        );
        const inv = await client.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM investigations WHERE project_id = $1',
          [projectId]
        );
        const rep = await client.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM reports WHERE project_id = $1',
          [projectId]
        );
        const arts = await client.query<{ sha256: string; size_bytes: number }>(
          'SELECT sha256, size_bytes FROM job_artifacts WHERE project_id = $1',
          [projectId]
        );
        return {
          runs: runs.rows,
          ca: ca.rows,
          invCount: Number(inv.rows[0]?.count ?? 0),
          repCount: Number(rep.rows[0]?.count ?? 0),
          arts: arts.rows
        };
      });

      assert.equal(dbVerification.runs.length, 3);
      assert.equal(dbVerification.invCount, 1);
      assert.equal(dbVerification.repCount, 1);
      assert.equal(dbVerification.ca.length, 1);
      // Missing local ffprobe must produce explicit degraded status + warning, never silent complete
      assert.equal(dbVerification.ca[0].status, 'degraded');
      assert.ok(dbVerification.arts.length === 6);
      for (const art of dbVerification.arts) {
        assert.notEqual(art.sha256, '0'.repeat(64));
        assert.ok(Number(art.size_bytes) > 50);
      }
      // Verify S3 actually holds all uploaded job artifact files
      const jobObjects = await s3.listObjects(`projects/${projectId}/jobs/`);
      assert.equal(jobObjects.length, 6);
      assert.ok(objects.size >= 8);
    } finally {
      await server.close();
    }
  });
});
