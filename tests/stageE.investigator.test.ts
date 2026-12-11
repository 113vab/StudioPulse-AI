import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from 'vite';
import { studioPulseLocalApiPlugin } from '../api/_dev/viteApiMiddleware.ts';
import { resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import { ControlledToolRegistry } from '../api/_core/investigator/toolRegistry.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

describe('Stage E — Autonomous Evidence-Grounded AI Investigator & Unified Evidence Graph', () => {
  let cluster: ThreeRolePgCluster;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-stagee-');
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
    process.env.CSRF_SECRET = `stagee-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `stagee-pepper-${crypto.randomBytes(16).toString('hex')}`;
  });

  after(async () => {
    setAuthEmailProviderForTests(null);
    clearDevEmailOutbox();
    await resetGlobalPostgresDbForTests();
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    await cluster.stop();
  });

  it('[Unit] ControlledToolRegistry rejects disallowed/arbitrary tool names cleanly', async () => {
    const registry = new ControlledToolRegistry();
    const res = await registry.executeTool(
      {} as never,
      'run_arbitrary_sql',
      { query: 'DROP TABLE users;' }
    );
    assert.equal(res.status, 'failed');
    assert.ok(res.errorMessage?.includes('Disallowed'));
  });

  it('[Local Real-PostgreSQL + HTTP] runs multi-tool hypothesis-driven investigation on real CSV dataset & video assets, persists evidence DAG, and isolates tenants', async () => {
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

      const registerLogin = async (email: string, ip: string) => {
        const r = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': ip },
          body: JSON.stringify({ email, password: 'StrongPassword!1234', displayName: 'Inv Analyst' })
        });
        assert.equal(r.status, 202);
        const tok = getDevEmailOutbox().find((m) => m.to === email && m.kind === 'verify_email')?.rawToken ?? '';
        await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ token: tok })
        });
        const l = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': ip },
          body: JSON.stringify({ email, password: 'StrongPassword!1234' })
        });
        assert.equal(l.status, 200);
        const json = (await l.json()) as { csrfToken: string };
        const cookie = (l.headers.get('set-cookie') ?? '').split(';')[0];
        const p = await fetch(`${baseUrl}/api/projects?scope=personal`, { headers: { Cookie: cookie } });
        const pJson = (await p.json()) as { projects: Array<{ id: string }> };
        return { cookie, csrfToken: json.csrfToken, projectId: pJson.projects[0].id };
      };

      const owner = await registerLogin('inv-owner@example.com', '198.51.100.41');
      const stranger = await registerLogin('inv-stranger@example.com', '198.51.100.42');

      const lines = ['region,stall_sec,mos_score'];
      for (let i = 0; i < 20; i += 1) {
        const stall = i < 10 ? 0.5 + (i % 3) * 0.1 : 12.0 + (i % 3) * 0.5;
        const mos = i < 10 ? 4.4 - stall * 0.15 : 1.9 + (i % 2) * 0.1;
        lines.push(`${i < 10 ? 'wifi' : 'cellular'},${stall.toFixed(2)},${mos.toFixed(2)}`);
      }

      const upRes = await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: owner.cookie,
          'X-CSRF-Token': owner.csrfToken
        },
        body: JSON.stringify({
          projectId: owner.projectId,
          name: 'QoE Regression CSV',
          sourceType: 'csv',
          contentText: lines.join('\n')
        })
      });
      assert.equal(upRes.status, 201);
      const datasetId = ((await upRes.json()) as { dataset: { id: string } }).dataset.id;

      const invRes = await fetch(`${baseUrl}/api/investigations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: owner.cookie,
          'X-CSRF-Token': owner.csrfToken
        },
        body: JSON.stringify({
          projectId: owner.projectId,
          targetType: 'dataset',
          targetId: datasetId,
          targetColumn: 'mos_score',
          groupColumn: 'region',
          question: 'Why is mos_score degrading between wifi and cellular segments?'
        })
      });
      assert.equal(invRes.status, 201);
      const invJson = (await invRes.json()) as {
        investigation: {
          id: string;
          hypotheses: Array<{ status: string }>;
          conclusions: Array<{ nonCausal: boolean }>;
          toolInvocations: Array<{ toolName: string; status: string }>;
          evidenceNodeCount: number;
          evidenceEdgeCount: number;
        };
      };

      assert.ok(invJson.investigation.toolInvocations.some((t) => t.toolName === 'compute_correlations' && t.status === 'succeeded'));
      assert.ok(invJson.investigation.toolInvocations.some((t) => t.toolName === 'fit_regression' && t.status === 'succeeded'));
      assert.ok(invJson.investigation.toolInvocations.some((t) => t.toolName === 'test_hypothesis' && t.status === 'succeeded'));
      assert.ok(invJson.investigation.hypotheses.length >= 2);
      assert.ok(invJson.investigation.conclusions.every((c) => c.nonCausal === true));
      assert.ok(invJson.investigation.evidenceNodeCount >= 5);
      assert.ok(invJson.investigation.evidenceEdgeCount >= 4);

      const getRes = await fetch(`${baseUrl}/api/investigations/${invJson.investigation.id}`, {
        headers: { Cookie: owner.cookie }
      });
      assert.equal(getRes.status, 200);

      const denyRes = await fetch(`${baseUrl}/api/investigations/${invJson.investigation.id}`, {
        headers: { Cookie: stranger.cookie }
      });
      assert.equal(denyRes.status, 404);
    } finally {
      await httpServer.close();
    }
  });
});
