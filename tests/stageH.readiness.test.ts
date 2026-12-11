import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from 'vite';
import { studioPulseLocalApiPlugin } from '../api/_dev/viteApiMiddleware.ts';
import { resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

describe('Stage H — Production Readiness, Health & Telemetry', () => {
  let cluster: ThreeRolePgCluster;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-stageh-');
    prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      PG_SSL: process.env.PG_SSL,
      NODE_ENV: process.env.NODE_ENV,
      CSRF_SECRET: process.env.CSRF_SECRET,
      AUTH_RATE_LIMIT_PEPPER: process.env.AUTH_RATE_LIMIT_PEPPER
    };
    process.env.DATABASE_URL = cluster.appUrl;
    process.env.PG_SSL = 'disable';
    process.env.NODE_ENV = 'test';
    process.env.CSRF_SECRET = `stageh-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `stageh-pepper-${crypto.randomBytes(16).toString('hex')}`;
  });

  after(async () => {
    await resetGlobalPostgresDbForTests();
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    await cluster.stop();
  });

  it('[Local Real-PostgreSQL + HTTP] serves GET /api/health and GET /api/ready without exposing secrets or connection strings', async () => {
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

      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthBody = (await healthRes.json()) as { status: string; service: string };
      assert.equal(healthBody.status, 'ok');
      assert.equal(healthBody.service, 'studiopulse-api');

      const readyRes = await fetch(`${baseUrl}/api/ready`);
      assert.equal(readyRes.status, 200);
      const readyText = await readyRes.text();
      assert.ok(!readyText.includes('app_test_pw'));
      assert.ok(!readyText.includes('postgresql://'));
      const readyBody = JSON.parse(readyText) as {
        ready: boolean;
        dependencies: { postgres: { connected: boolean; schemaVersion: number; pendingMigrations: number } };
      };
      assert.equal(readyBody.ready, true);
      assert.equal(readyBody.dependencies.postgres.connected, true);
      assert.equal(readyBody.dependencies.postgres.schemaVersion, 10);
      assert.equal(readyBody.dependencies.postgres.pendingMigrations, 0);
    } finally {
      await httpServer.close();
    }
  });
});
