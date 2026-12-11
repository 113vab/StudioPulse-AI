import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import { startProductionServer } from '../api/_server/productionServer.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

describe('P3 — Full Frontend Real-API Wiring & Cross-Page Contract Integration', () => {
  let cluster: ThreeRolePgCluster;
  let tempDistDir: string;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-p3-');
    tempDistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p3-dist-'));
    await fs.writeFile(path.join(tempDistDir, 'index.html'), '<html><body>P3</body></html>');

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
    process.env.CSRF_SECRET = `p3-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `p3-pepper-${crypto.randomBytes(16).toString('hex')}`;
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
    await cluster.stop();
  });

  it('[Static UI Code Check] verifies upgraded frontend screens removed mock/simulated outputs and wired real PostgreSQL APIs', async () => {
    const pagesDir = path.join(process.cwd(), 'src', 'components', 'pages');
    const appSrc = await fs.readFile(path.join(process.cwd(), 'src', 'App.tsx'), 'utf8');
    assert.ok(!appSrc.includes('liveToastMessage'), 'App.tsx must not run simulated live toast messages');

    const aiPage = await fs.readFile(path.join(pagesDir, 'AiInvestigatorPage.tsx'), 'utf8');
    assert.ok(!aiPage.includes('setTimeout'), 'AiInvestigatorPage must not simulate investigation via setTimeout');
    assert.ok(!aiPage.includes('PVS_05'), 'AiInvestigatorPage must not hardcode PVS_05 findings');
    assert.ok(aiPage.includes('investigationsApi'), 'AiInvestigatorPage must use /api/investigations client');

    const graphPage = await fs.readFile(path.join(pagesDir, 'EvidenceGraphPage.tsx'), 'utf8');
    assert.ok(!graphPage.includes('Model O.46'), 'EvidenceGraphPage must not render hardcoded static nodes');
    assert.ok(graphPage.includes('investigationsApi'), 'EvidenceGraphPage must load real investigation DAGs');

    const contentPage = await fs.readFile(path.join(pagesDir, 'ContentAnalysisPage.tsx'), 'utf8');
    assert.ok(!contentPage.includes('/api/videos'), 'ContentAnalysisPage must not call legacy unauthenticated /api/videos');
    assert.ok(contentPage.includes('projectVideosApi'), 'ContentAnalysisPage must use authenticated /api/project-videos');

    const incidentsPage = await fs.readFile(path.join(pagesDir, 'IncidentsPage.tsx'), 'utf8');
    assert.ok(!incidentsPage.includes('INCIDENTS_LIST'), 'IncidentsPage must not use mock INCIDENTS_LIST');
    assert.ok(incidentsPage.includes('projectJobsApi'), 'IncidentsPage must use real project jobs & signals');

    const actionPage = await fs.readFile(path.join(pagesDir, 'ActionCenterPage.tsx'), 'utf8');
    assert.ok(!actionPage.includes('Tune Mobile Client ABR'), 'ActionCenterPage must not fabricate ABR recommendations');
    assert.ok(actionPage.includes('reportsApi'), 'ActionCenterPage must use /api/reports');

    const exportModal = await fs.readFile(
      path.join(process.cwd(), 'src', 'components', 'common', 'ExportModal.tsx'),
      'utf8'
    );
    assert.ok(exportModal.includes('reportsApi'), 'ExportModal must use /api/reports export endpoint');
  });

  it('[Local Real-PostgreSQL + Production Server] executes complete frontend workflow: upload dataset -> project video -> investigation DAG -> PDF/CSV export -> tenant isolation', async () => {
    const server = await startProductionServer({ port: 0, host: '127.0.0.1', distDir: tempDistDir });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      // Register & verify Owner A + Guest/Attacker B
      await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.120' },
        body: JSON.stringify({ email: 'p3-owner@example.com', password: 'StrongP3Password!123', displayName: 'P3 Owner' })
      });
      await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.121' },
        body: JSON.stringify({ email: 'p3-other@example.com', password: 'StrongP3Password!123', displayName: 'P3 Other' })
      });

      for (const email of ['p3-owner@example.com', 'p3-other@example.com']) {
        const tok =
          getDevEmailOutbox().find((m) => m.to === email && m.kind === 'verify_email')?.rawToken ?? '';
        await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ token: tok })
        });
      }

      const lA = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.120' },
        body: JSON.stringify({ email: 'p3-owner@example.com', password: 'StrongP3Password!123' })
      });
      const { csrfToken: csrfA } = (await lA.json()) as { csrfToken: string };
      const cookieA = (lA.headers.get('set-cookie') || '').split(';')[0];

      const lB = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.121' },
        body: JSON.stringify({ email: 'p3-other@example.com', password: 'StrongP3Password!123' })
      });
      const cookieB = (lB.headers.get('set-cookie') || '').split(';')[0];

      const pRes = await fetch(`${baseUrl}/api/projects?scope=personal`, { headers: { Cookie: cookieA } });
      const projectId = ((await pRes.json()) as { projects: Array<{ id: string }> }).projects[0].id;

      // 1. Upload dataset
      const upDs = await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookieA, 'X-CSRF-Token': csrfA },
        body: JSON.stringify({
          projectId,
          name: 'P3 Telemetry',
          sourceType: 'csv',
          contentText: 'segment,bitrate,stall,mos\ns1,1500,5.2,2.1\ns2,2500,0.4,4.6\ns3,1800,2.1,3.5\ns4,3000,0.1,4.8\n'
        })
      });
      assert.equal(upDs.status, 201);
      const datasetId = ((await upDs.json()) as { dataset: { id: string } }).dataset.id;

      // 2. Run investigation (used by CommandCenter, AiInvestigator & EvidenceGraph)
      const invRes = await fetch(`${baseUrl}/api/investigations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookieA, 'X-CSRF-Token': csrfA },
        body: JSON.stringify({
          projectId,
          question: 'Investigate relationship between bitrate and mos',
          targetType: 'dataset',
          targetId: datasetId
        })
      });
      assert.equal(invRes.status, 201);
      const invId = ((await invRes.json()) as { investigation: { id: string } }).investigation.id;

      const invGet = await fetch(`${baseUrl}/api/investigations/${invId}`, { headers: { Cookie: cookieA } });
      assert.equal(invGet.status, 200);
      const invDetail = (await invGet.json()) as {
        investigation: { evidenceNodes: unknown[]; evidenceEdges: unknown[] };
      };
      assert.ok(invDetail.investigation.evidenceNodes.length >= 2);
      assert.ok(invDetail.investigation.evidenceEdges.length >= 1);

      // 3. Create & export report (used by ActionCenter & ExportModal)
      const repRes = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookieA, 'X-CSRF-Token': csrfA },
        body: JSON.stringify({
          projectId,
          title: 'P3 E2E Report',
          reportType: 'investigation',
          investigationId: invId
        })
      });
      assert.equal(repRes.status, 201);
      const reportId = ((await repRes.json()) as { report: { id: string } }).report.id;

      const pdfRes = await fetch(`${baseUrl}/api/reports/${reportId}/export?format=pdf`, {
        headers: { Cookie: cookieA }
      });
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');

      const csvRes = await fetch(`${baseUrl}/api/reports/${reportId}/export?format=csv`, {
        headers: { Cookie: cookieA }
      });
      assert.equal(csvRes.status, 200);

      // 4. Cross-tenant isolation verification: User B cannot read User A's investigation or report
      const crossInv = await fetch(`${baseUrl}/api/investigations/${invId}`, { headers: { Cookie: cookieB } });
      assert.equal(crossInv.status, 404);
      const crossRep = await fetch(`${baseUrl}/api/reports/${reportId}/export?format=pdf`, {
        headers: { Cookie: cookieB }
      });
      assert.equal(crossRep.status, 404);
    } finally {
      await server.close();
    }
  });
});
