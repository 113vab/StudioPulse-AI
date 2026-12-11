import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from 'vite';
import { studioPulseLocalApiPlugin } from '../api/_dev/viteApiMiddleware.ts';
import { PostgresDatabase, resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import { S3CompatibleObjectStorageProvider } from '../api/_core/storage/s3ObjectStorage.ts';
import { PostgresWorkerRunner } from '../api/_core/jobs/postgresWorker.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

describe('Stage G — S3 Cloud Object Storage (SigV4) & Durable PostgreSQL Worker Queue', () => {
  let cluster: ThreeRolePgCluster;
  let adminDb: PostgresDatabase;
  let appDb: PostgresDatabase;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-stageg-');
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });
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
    process.env.CSRF_SECRET = `stageg-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `stageg-pepper-${crypto.randomBytes(16).toString('hex')}`;
  });

  after(async () => {
    setAuthEmailProviderForTests(null);
    clearDevEmailOutbox();
    await resetGlobalPostgresDbForTests();
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    await appDb.close().catch(() => undefined);
    await adminDb.close().catch(() => undefined);
    await cluster.stop();
  });

  it('[Unit + Mocked S3 HTTP] generates AWS SigV4 presigned URLs cleanly, clamps expiration bounds, and signs private PUT/GET requests', async () => {
    const capturedCalls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const s3 = new S3CompatibleObjectStorageProvider(
      {
        bucket: 'studiopulse-private-bucket',
        region: 'us-east-1',
        endpoint: 'https://s3.us-east-1.amazonaws.com',
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        forcePathStyle: true
      },
      (async (url: string | URL, init?: RequestInit) => {
        capturedCalls.push({
          url: String(url),
          method: init?.method || 'GET',
          headers: (init?.headers ?? {}) as Record<string, string>
        });
        if (init?.method === 'PUT') return new Response('', { status: 200 });
        return new Response(Buffer.from('hello-s3'), { status: 200 });
      }) as typeof fetch
    );

    const signedPut = s3.createPresignedUrl({
      method: 'PUT',
      key: 'projects/proj-1/datasets/ds-1/v1/raw.csv',
      expiresInSec: 99_999
    });
    assert.ok(signedPut.url.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
    assert.ok(signedPut.url.includes('X-Amz-Expires=900')); // Clamped <= 900s
    assert.ok(!signedPut.url.includes('wJalrXUtnFEMI'));
    assert.ok(signedPut.url.includes('X-Amz-Signature='));

    const putRes = await s3.putObject({
      key: 'projects/proj-1/datasets/ds-1/v1/raw.csv',
      body: Buffer.from('hello-s3'),
      contentType: 'text/csv'
    });
    assert.equal(putRes.provider, 's3_compatible');
    assert.equal(capturedCalls[0].headers['x-amz-server-side-encryption'], 'AES256');
    assert.ok(capturedCalls[0].headers.authorization.startsWith('AWS4-HMAC-SHA256 '));

    const got = await s3.getObject('projects/proj-1/datasets/ds-1/v1/raw.csv');
    assert.equal(got?.toString('utf8'), 'hello-s3');
  });

  it('[Local Real-PostgreSQL + HTTP] enqueues project jobs with idempotency, prevents duplicate claim under SKIP LOCKED, enforces retries/dead-letter & presign fail-closed', async () => {
    delete process.env.S3_BUCKET;
    delete process.env.CLOUD_STORAGE_BUCKET;

    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      appType: 'custom',
      plugins: [studioPulseLocalApiPlugin()],
      logLevel: 'silent'
    });
    await httpServer.listen();

    try {
      const addr = httpServer.httpServer?.address();
      assert.ok(addr && typeof addr !== 'string');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const r = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.61' },
        body: JSON.stringify({ email: 'worker-owner@example.com', password: 'StrongPassword!1234', displayName: 'Worker Owner' })
      });
      assert.equal(r.status, 202);
      const tok = getDevEmailOutbox().find((m) => m.to === 'worker-owner@example.com' && m.kind === 'verify_email')?.rawToken ?? '';
      await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ token: tok })
      });
      const l = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.61' },
        body: JSON.stringify({ email: 'worker-owner@example.com', password: 'StrongPassword!1234' })
      });
      const { csrfToken } = (await l.json()) as { csrfToken: string };
      const cookie = (l.headers.get('set-cookie') ?? '').split(';')[0];
      const pRes = await fetch(`${baseUrl}/api/projects?scope=personal`, { headers: { Cookie: cookie } });
      const projectId = ((await pRes.json()) as { projects: Array<{ id: string }> }).projects[0].id;

      // 1. Presign fails closed with 503 when S3 unconfigured, then succeeds cleanly when configured
      const unconfiguredPresign = await fetch(`${baseUrl}/api/storage/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ projectId, operation: 'upload', filename: 'test.csv' })
      });
      assert.equal(unconfiguredPresign.status, 503);

      process.env.S3_BUCKET = 'sp-test-bucket';
      process.env.S3_REGION = 'us-east-1';
      process.env.S3_ENDPOINT = 'https://s3.us-east-1.amazonaws.com';
      process.env.S3_ACCESS_KEY_ID = 'AKIAEXAMPLE';
      process.env.S3_SECRET_ACCESS_KEY = 'secret-example-key';

      const configuredPresign = await fetch(`${baseUrl}/api/storage/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ projectId, operation: 'upload', filename: 'telemetry.parquet' })
      });
      assert.equal(configuredPresign.status, 200);
      const presignedJson = (await configuredPresign.json()) as { presigned: { url: string; key: string } };
      assert.ok(presignedJson.presigned.key.startsWith(`projects/${projectId}/uploads/`));

      // 2. Idempotent job enqueue + concurrent SKIP LOCKED claiming
      const enqueueBody = {
        projectId,
        jobType: 'dataset_profile',
        maxAttempts: 2,
        idempotencyKey: 'stageg-idem-1',
        options: { delimiter: ',' }
      };
      const j1 = await fetch(`${baseUrl}/api/project-jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(enqueueBody)
      });
      assert.equal(j1.status, 201);
      const j2 = await fetch(`${baseUrl}/api/project-jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(enqueueBody)
      });
      assert.equal(j2.status, 201);
      const job1 = ((await j1.json()) as { job: { id: string } }).job;
      const job2 = ((await j2.json()) as { job: { id: string; reusedIdempotent: boolean } }).job;
      assert.equal(job1.id, job2.id);
      assert.equal(job2.reusedIdempotent, true);

      let executions = 0;
      const w1 = new PostgresWorkerRunner('worker-alpha', appDb);
      const w2 = new PostgresWorkerRunner('worker-beta', appDb);
      for (const w of [w1, w2]) {
        w.registerHandler('dataset_profile', async (job) => {
          executions += 1;
          return {
            status: 'completed',
            artifacts: [
              {
                artifactKind: 'profile_summary',
                storageKey: `projects/${job.projectId}/jobs/${job.jobId}/out.json`,
                mimeType: 'application/json',
                sizeBytes: 64,
                sha256: 'a'.repeat(64)
              }
            ]
          };
        });
      }

      const [c1, c2] = await Promise.all([w1.processOne(), w2.processOne()]);
      assert.equal(executions, 1);
      assert.equal([c1.claimed, c2.claimed].filter(Boolean).length, 1);
      assert.equal((c1.claimed ? c1 : c2).finalStatus, 'completed');

      // 3. Failure -> Retry -> Dead-Letter transition
      const jFail = await fetch(`${baseUrl}/api/project-jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ projectId, jobType: 'always_fail', maxAttempts: 2 })
      });
      const failJobId = ((await jFail.json()) as { job: { id: string } }).job.id;
      w1.registerHandler('always_fail', async () => {
        throw new Error('Simulated transient upstream failure');
      });

      const attempt1 = await w1.processOne();
      assert.equal(attempt1.claimed, true);
      assert.equal(attempt1.finalStatus, 'queued');
      assert.equal(attempt1.deadLettered, false);

      // Move available_at to NOW so test executes retry immediately without sleeping for exponential backoff
      await adminDb.query('UPDATE jobs SET available_at = NOW() WHERE id = $1', [failJobId]);
      const attempt2 = await w1.processOne();
      assert.equal(attempt2.claimed, true);
      assert.equal(attempt2.finalStatus, 'failed');
      assert.equal(attempt2.deadLettered, true);

      // Verify job_attempts = 2 & job_artifacts = 1 persisted
      const attemptRows = await adminDb.query('SELECT attempt_number FROM job_attempts WHERE job_id = $1 ORDER BY attempt_number', [failJobId]);
      assert.equal(attemptRows.rowCount, 2);
      const artRows = await adminDb.query('SELECT id FROM job_artifacts WHERE job_id = $1', [job1.id]);
      assert.equal(artRows.rowCount, 1);
    } finally {
      await httpServer.close();
    }
  });
});
