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
import { buildReportCsvExport, buildValidPdfReport } from '../api/_core/reporting/reportService.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

describe('Stage F — Universal Reproducible Reporting Engine & Exports', () => {
  let cluster: ThreeRolePgCluster;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-stagef-');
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
    process.env.CSRF_SECRET = `stagef-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `stagef-pepper-${crypto.randomBytes(16).toString('hex')}`;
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

  it('[Unit] builds valid binary PDF 1.4 documents with xref table and structured CSV exports', () => {
    const snap = {
      title: 'Q1 Telemetry Summary',
      reportType: 'combined' as const,
      generatedAt: '2026-12-01T00:00:00.000Z',
      projectId: 'proj-1',
      analysisRunId: 'run-1',
      investigationId: 'inv-1',
      executiveSummary: 'Verified regression slope and QoE stability.',
      methodologyNotes: ['Provenance tiers enforced.'],
      metrics: [{ label: 'rSquared', value: '0.985', provenance: 'CALCULATED_METRIC' }],
      findings: [{ claim: 'Bitrate correlates with MOS', provenance: 'ANALYTICAL_INFERENCE', nonCausal: true }],
      limitations: ['Observational dataset only']
    };
    const pdf = buildValidPdfReport({
      reportId: 'rep-1',
      versionNumber: 1,
      snapshotSha256: 'deadbeef1234',
      snapshot: snap
    });
    const pdfText = pdf.toString('latin1');
    assert.ok(pdfText.startsWith('%PDF-1.4\n'));
    assert.ok(pdfText.includes('/Type /Catalog'));
    assert.ok(pdfText.includes('xref'));
    assert.ok(pdfText.includes('startxref'));
    assert.ok(pdfText.endsWith('%%EOF\n'));
    assert.ok(pdfText.includes('deadbeef1234'));

    const csv = buildReportCsvExport({
      reportId: 'rep-1',
      versionNumber: 1,
      snapshotSha256: 'deadbeef1234',
      snapshot: snap
    });
    assert.ok(csv.includes('snapshot_sha256'));
    assert.ok(csv.includes('rSquared'));
  });

  it('[Local Real-PostgreSQL + HTTP] generates reproducible versioned reports linked to analysis runs + investigations and exports PDF/CSV/JSON cleanly', async () => {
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
          body: JSON.stringify({ email, password: 'StrongPassword!1234', displayName: 'Report User' })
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

      const owner = await registerLogin('rep-owner@example.com', '198.51.100.51');
      const outsider = await registerLogin('rep-outsider@example.com', '198.51.100.52');

      const csvText = [
        'x,y',
        ...Array.from({ length: 12 }, (_, i) => `${i + 1},${(2 * (i + 1) + 4).toFixed(2)}`)
      ].join('\n');

      const dsRes = await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({ projectId: owner.projectId, name: 'Report Base CSV', sourceType: 'csv', contentText: csvText })
      });
      assert.equal(dsRes.status, 201);
      const datasetId = ((await dsRes.json()) as { dataset: { id: string } }).dataset.id;

      const runRes = await fetch(`${baseUrl}/api/datasets/${datasetId}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({ analysisType: 'ols_regression', targetColumn: 'y', featureColumns: ['x'] })
      });
      assert.equal(runRes.status, 200);
      const runId = ((await runRes.json()) as { analysisRun: { id: string } }).analysisRun.id;

      const invRes = await fetch(`${baseUrl}/api/investigations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({ projectId: owner.projectId, targetType: 'dataset', targetId: datasetId, question: 'Explain y vs x linearity' })
      });
      assert.equal(invRes.status, 201);
      const invId = ((await invRes.json()) as { investigation: { id: string } }).investigation.id;

      const repRes = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({
          projectId: owner.projectId,
          title: 'Combined Statistical & AI Evidence Report',
          reportType: 'combined',
          analysisRunId: runId,
          investigationId: invId
        })
      });
      assert.equal(repRes.status, 201);
      const repJson = (await repRes.json()) as {
        report: { id: string; snapshotSha256: string };
      };
      assert.ok(repJson.report.snapshotSha256.length === 64);

      const pdfRes = await fetch(`${baseUrl}/api/reports/${repJson.report.id}/export?format=pdf`, {
        headers: { Cookie: owner.cookie }
      });
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
      const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
      assert.ok(pdfBytes.subarray(0, 8).toString('latin1').startsWith('%PDF-1.4'));

      const csvExportRes = await fetch(`${baseUrl}/api/reports/${repJson.report.id}/export?format=csv`, {
        headers: { Cookie: owner.cookie }
      });
      assert.equal(csvExportRes.status, 200);
      const csvOut = await csvExportRes.text();
      assert.ok(csvOut.includes(repJson.report.snapshotSha256));

      const jsonExportRes = await fetch(`${baseUrl}/api/reports/${repJson.report.id}/export?format=json`, {
        headers: { Cookie: owner.cookie }
      });
      assert.equal(jsonExportRes.status, 200);
      const jsonOut = (await jsonExportRes.json()) as { snapshotSha256: string };
      assert.equal(jsonOut.snapshotSha256, repJson.report.snapshotSha256);

      // Cross-tenant export blocked (404 via PostgreSQL RLS)
      const crossPdf = await fetch(`${baseUrl}/api/reports/${repJson.report.id}/export?format=pdf`, {
        headers: { Cookie: outsider.cookie }
      });
      assert.equal(crossPdf.status, 404);
    } finally {
      await httpServer.close();
    }
  });
});
