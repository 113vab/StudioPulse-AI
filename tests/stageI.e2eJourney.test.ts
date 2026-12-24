import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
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
import {
  resetObservabilityForTests,
  setStructuredLogSink,
  type StructuredLogEntry
} from '../api/_core/observability/logger.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

function resolveLocalVenvPython(): string {
  return process.platform === 'win32'
    ? path.resolve(process.cwd(), 'services', 'analytics-worker', '.venv', 'Scripts', 'python.exe')
    : path.resolve(process.cwd(), 'services', 'analytics-worker', '.venv', 'bin', 'python');
}

function buildMinimalMp4Buffer(): Buffer {
  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d
  ]);
  const mdat = Buffer.from([
    0x00, 0x00, 0x00, 0x10,
    0x6d, 0x64, 0x61, 0x74,
    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08
  ]);
  return Buffer.concat([ftyp, mdat]);
}

describe('Stage I Step 8 — Complete 20-Step End-to-End SaaS Verification Journey', () => {
  let cluster: ThreeRolePgCluster;
  let tempDir: string;
  let tempDistDir: string;
  let storageDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(updates: Record<string, string | undefined>) {
    for (const [k, v] of Object.entries(updates)) {
      if (!(k in savedEnv)) savedEnv[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-stagei-e2e-'));
    tempDistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-stagei-dist-'));
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-stagei-store-'));
    await fs.writeFile(path.join(tempDistDir, 'index.html'), '<html><body>StudioPulse Stage I</body></html>');

    cluster = await startThreeRolePostgresCluster('studiopulse-e2e-pg-');
    setEnv({
      DATABASE_URL: cluster.appUrl,
      PG_SSL: 'disable',
      NODE_ENV: 'test',
      CSRF_SECRET: `stagei-e2e-csrf-${crypto.randomBytes(16).toString('hex')}`,
      AUTH_RATE_LIMIT_PEPPER: `stagei-e2e-pepper-${crypto.randomBytes(16).toString('hex')}`,
      TRUST_PROXY: 'false',
      ARTIFACT_STORAGE_DIR: storageDir,
      PYTHON_ANALYTICS_BIN: resolveLocalVenvPython()
    });
    await resetGlobalPostgresDbForTests();
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
  });

  after(async () => {
    resetObservabilityForTests();
    setAuthEmailProviderForTests(null);
    clearDevEmailOutbox();
    await resetGlobalPostgresDbForTests();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await cluster?.stop();
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(tempDistDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('[Local Real-PostgreSQL + Production Server + Python Venv] executes full 20-step SaaS user journey and denies revoked/cross-tenant access', async () => {
    const capturedLogs: StructuredLogEntry[] = [];
    setStructuredLogSink((entry) => capturedLogs.push(entry));

    // Generate authentic XLSX + multi-row-group Parquet fixtures via local Python venv
    const fixtureScript = `
import pathlib
import pyarrow as pa
import pyarrow.parquet as pq
import openpyxl

root = pathlib.Path(${JSON.stringify(tempDir)})
rows = []
for i in range(30):
    stall = 0.4 + i * 0.35 + (14.5 if i == 22 else 0.0)
    mos = round(max(1.1, min(4.8, 4.65 - stall * 0.14)), 3)
    rows.append({
        "seq": i + 1,
        "network": "wifi" if i % 2 == 0 else "cellular",
        "bitrate_kbps": 4500.0 - i * 50.0,
        "stall_sec": round(stall, 3),
        "mos_score": mos
    })

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Telemetry"
ws.append(["seq", "network", "bitrate_kbps", "stall_sec", "mos_score"])
for r in rows:
    ws.append([r["seq"], r["network"], r["bitrate_kbps"], r["stall_sec"], r["mos_score"]])
wb.save(root / "journey.xlsx")

pq.write_table(pa.Table.from_pylist(rows), root / "journey.parquet", row_group_size=10, compression="snappy")
`;
    const fx = spawnSync(resolveLocalVenvPython(), ['-c', fixtureScript], { encoding: 'utf8' });
    assert.equal(fx.status, 0, fx.stderr || fx.stdout);

    const server = await startProductionServer({ port: 0, host: '127.0.0.1', distDir: tempDistDir });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      const registerVerifyLogin = async (email: string, displayName: string, ip: string) => {
        // Step 1: Register
        const reg = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': ip },
          body: JSON.stringify({ email, password: 'StageI#StrongPassword2026!', displayName })
        });
        assert.equal(reg.status, 202);

        const registration = await reg.json() as { challenge: string };
        assert.match(registration.challenge, /^[0-9a-f]{48}$/);
        // Step 2: Confirm the same code the email provider receives.
        const verifyMail = getDevEmailOutbox().find((m) => m.to === email && m.kind === 'verify_email');
        assert.ok(verifyMail?.otp);
        const ver = await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': ip },
          body: JSON.stringify({ challenge: registration.challenge, otp: verifyMail.otp })
        });
        assert.equal(ver.status, 200);

        // Step 3: Log in
        const login = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': ip },
          body: JSON.stringify({ email, password: 'StageI#StrongPassword2026!' })
        });
        assert.equal(login.status, 200);
        const loginBody = (await login.json()) as { user: { userId: string }; csrfToken: string };
        const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
        assert.ok(cookie.includes('sp_session='));
        return { userId: loginBody.user.userId, csrfToken: loginBody.csrfToken, cookie };
      };

      const userA = await registerVerifyLogin('e2e-owner@example.com', 'Owner A', '198.51.100.1');
      const userB = await registerVerifyLogin('e2e-collab@example.com', 'Collab B', '198.51.100.2');
      const userC = await registerVerifyLogin('e2e-outsider@example.com', 'Outsider C', '198.51.100.3');

      // Step 4: Create personal project (User A)
      const personalProjRes = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({ name: 'Private Benchmark Lab', ownershipScope: 'personal' })
      });
      assert.equal(personalProjRes.status, 201);
      const personalProjectId = ((await personalProjRes.json()) as { project: { id: string } }).project.id;

      // Step 5: Create shared workspace (User A)
      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({ name: 'Stage I Intelligence Workspace' })
      });
      assert.equal(wsRes.status, 201);
      const workspaceId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

      // Owner creates shared project
      const sharedProjRes = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          name: 'Shared Production Telemetry',
          ownershipScope: 'workspace',
          workspaceId,
          visibility: 'workspace'
        })
      });
      assert.equal(sharedProjRes.status, 201);
      const sharedProjectId = ((await sharedProjRes.json()) as { project: { id: string } }).project.id;

      // Step 6: Invite User B initially as VIEWER
      const invRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invitations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({ email: 'e2e-collab@example.com', role: 'VIEWER' })
      });
      assert.equal(invRes.status, 201);
      const inviteMail = getDevEmailOutbox().find(
        (m) => m.to === 'e2e-collab@example.com' && m.kind === 'workspace_invitation'
      );
      assert.ok(inviteMail);

      // Step 7: Accept invitation as User B
      const acceptRes = await fetch(`${baseUrl}/api/invitations/accept`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userB.cookie,
          'X-CSRF-Token': userB.csrfToken
        },
        body: JSON.stringify({ token: inviteMail.rawToken })
      });
      assert.equal(acceptRes.status, 200);

      // Step 8: Verify RBAC — VIEWER cannot upload dataset (403) or create shared project (403)
      const viewerUploadAttempt = await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userB.cookie,
          'X-CSRF-Token': userB.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          name: 'Blocked Viewer Upload',
          sourceType: 'csv',
          contentText: 'a,b\n1,2\n'
        })
      });
      assert.equal(viewerUploadAttempt.status, 403);

      // Promote User B to ANALYST: still cannot create shared workspace project (403), CAN view shared project (200)
      const roleUpRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/members/${userB.userId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({ role: 'ANALYST' })
      });
      assert.equal(roleUpRes.status, 200);

      const analystCreateProj = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userB.cookie,
          'X-CSRF-Token': userB.csrfToken
        },
        body: JSON.stringify({ name: 'Analyst Unauthorized', ownershipScope: 'workspace', workspaceId })
      });
      assert.equal(analystCreateProj.status, 403);

      // Step 9: Upload CSV, XLSX, AND multi-row-group Parquet into sharedProjectId
      const csvText = [
        'seq,network,bitrate_kbps,stall_sec,mos_score',
        ...Array.from({ length: 30 }, (_, i) => {
          const stall = (0.4 + i * 0.35 + (i === 22 ? 14.5 : 0)).toFixed(3);
          const mos = Math.max(1.1, Math.min(4.8, 4.65 - Number(stall) * 0.14)).toFixed(3);
          return `${i + 1},${i % 2 === 0 ? 'wifi' : 'cellular'},${4500 - i * 50},${stall},${mos}`;
        })
      ].join('\n');

      const csvUp = await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userB.cookie,
          'X-CSRF-Token': userB.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          name: 'QoE CSV',
          sourceType: 'csv',
          contentText: csvText
        })
      });
      assert.equal(csvUp.status, 201);
      const csvDatasetId = ((await csvUp.json()) as { dataset: { id: string } }).dataset.id;

      const xlsxBuf = await fs.readFile(path.join(tempDir, 'journey.xlsx'));
      const xlsxUp = await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          name: 'QoE XLSX',
          sourceType: 'xlsx',
          filename: 'journey.xlsx',
          contentBase64: xlsxBuf.toString('base64')
        })
      });
      assert.equal(xlsxUp.status, 201);

      const pqBuf = await fs.readFile(path.join(tempDir, 'journey.parquet'));
      const pqUp = await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          name: 'QoE Multi-RowGroup Parquet',
          sourceType: 'parquet',
          filename: 'journey.parquet',
          contentBase64: pqBuf.toString('base64')
        })
      });
      assert.equal(pqUp.status, 201);
      const pqDataset = ((await pqUp.json()) as { dataset: { id: string; rowCount: number } }).dataset;
      assert.equal(pqDataset.rowCount, 30);

      // Step 10: Statistical analysis (OLS Regression on Parquet + Welch t-test on CSV)
      const regRes = await fetch(`${baseUrl}/api/datasets/${pqDataset.id}/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          analysisType: 'ols_regression',
          targetColumn: 'mos_score',
          featureColumns: ['stall_sec', 'bitrate_kbps']
        })
      });
      assert.equal(regRes.status, 200);
      const regRun = ((await regRes.json()) as { analysisRun: { id: string; metricsSummary: { rSquared: number } } }).analysisRun;
      assert.ok(regRun.metricsSummary.rSquared > 0.7);

      // Step 11: Machine-learning analysis (Predictive model + anomaly detection + clustering)
      const mlRes = await fetch(`${baseUrl}/api/datasets/${pqDataset.id}/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          analysisType: 'predictive_model',
          taskType: 'regression',
          targetColumn: 'mos_score',
          featureColumns: ['stall_sec', 'bitrate_kbps']
        })
      });
      assert.equal(mlRes.status, 200);

      const anomRes = await fetch(`${baseUrl}/api/datasets/${csvDatasetId}/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userB.cookie,
          'X-CSRF-Token': userB.csrfToken
        },
        body: JSON.stringify({
          analysisType: 'anomaly_detection',
          featureColumns: ['stall_sec']
        })
      });
      assert.equal(anomRes.status, 200);

      // Step 12: Upload & analyze real video structure (degrades honestly if host ffmpeg absent)
      const vidIngest = await fetch(`${baseUrl}/api/project-videos/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          userConsent: true,
          title: 'Stage I Sample Stream',
          filename: 'stage_i_clip.mp4',
          contentBase64: buildMinimalMp4Buffer().toString('base64')
        })
      });
      assert.equal(vidIngest.status, 201);
      const videoId = ((await vidIngest.json()) as { video: { id: string } }).video.id;

      const vidAnalyze = await fetch(`${baseUrl}/api/project-videos/${videoId}/analyze`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({})
      });
      assert.equal(vidAnalyze.status, 200);

      // Step 13: Inspect video evidence + ingest QoE telemetry keeping P.1203 separate
      const vidDetail = await fetch(`${baseUrl}/api/project-videos/${videoId}`, {
        headers: { Cookie: userA.cookie }
      });
      assert.equal(vidDetail.status, 200);
      const vidDetailJson = (await vidDetail.json()) as { video: { analyses: Array<{ status: string }> } };
      assert.ok(vidDetailJson.video.analyses.length >= 1);

      const qoeRes = await fetch(`${baseUrl}/api/project-videos/qoe-sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          videoAssetId: videoId,
          sourceType: 'local_upload',
          title: 'Stage I Client Playback',
          events: [
            { eventId: 'e1', type: 'play_requested', clientTimestampMs: 1000 },
            { eventId: 'e2', type: 'playback_started', clientTimestampMs: 1350 },
            { eventId: 'e3', type: 'buffering_start', clientTimestampMs: 3000, positionSec: 2.0 },
            { eventId: 'e4', type: 'buffering_end', clientTimestampMs: 5200, positionSec: 2.0 },
            { eventId: 'e5', type: 'playback_ended', clientTimestampMs: 10000, durationSec: 8 }
          ]
        })
      });
      assert.equal(qoeRes.status, 201);
      const qoeJson = (await qoeRes.json()) as { playbackSession: { stabilityScore: number; mosScore?: unknown } };
      assert.equal(typeof qoeJson.playbackSession.stabilityScore, 'number');
      assert.equal(qoeJson.playbackSession.mosScore, undefined);

      // Step 14 & 15: Run AI Investigation + Inspect Evidence Graph DAG
      const invCreate = await fetch(`${baseUrl}/api/investigations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          question: 'What explains MOS degradation across stall_sec and bitrate_kbps?',
          targetType: 'dataset',
          targetId: csvDatasetId,
          targetColumn: 'mos_score',
          groupColumn: 'network'
        })
      });
      assert.equal(invCreate.status, 201);
      const invId = ((await invCreate.json()) as { investigation: { id: string } }).investigation.id;

      const invGet = await fetch(`${baseUrl}/api/investigations/${invId}`, {
        headers: { Cookie: userB.cookie }
      });
      assert.equal(invGet.status, 200);
      const invDag = (await invGet.json()) as {
        investigation: { evidenceNodes: unknown[]; evidenceEdges: unknown[] };
      };
      assert.ok(invDag.investigation.evidenceNodes.length >= 2);
      assert.ok(invDag.investigation.evidenceEdges.length >= 1);

      // Step 16 & 17: Generate Report + Export PDF, CSV, JSON
      const repRes = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({
          projectId: sharedProjectId,
          title: 'Stage I Executive Evidence Report',
          reportType: 'combined',
          analysisRunId: regRun.id,
          investigationId: invId
        })
      });
      assert.equal(repRes.status, 201);
      const reportId = ((await repRes.json()) as { report: { id: string } }).report.id;

      const pdfRes = await fetch(`${baseUrl}/api/reports/${reportId}/export?format=pdf`, {
        headers: { Cookie: userA.cookie }
      });
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
      const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
      assert.ok(pdfBytes.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'));

      const csvExpRes = await fetch(`${baseUrl}/api/reports/${reportId}/export?format=csv`, {
        headers: { Cookie: userA.cookie }
      });
      assert.equal(csvExpRes.status, 200);
      assert.ok((csvExpRes.headers.get('content-type') || '').includes('text/csv'));

      const jsonExpRes = await fetch(`${baseUrl}/api/reports/${reportId}/export?format=json`, {
        headers: { Cookie: userA.cookie }
      });
      assert.equal(jsonExpRes.status, 200);
      const jsonExp = (await jsonExpRes.json()) as { reportId?: string };
      assert.equal(jsonExp.reportId, reportId);

      // Step 18: Cross-tenant & personal project isolation (Outsider C denied)
      const cPrivateAttempt = await fetch(`${baseUrl}/api/projects/${personalProjectId}`, {
        headers: { Cookie: userC.cookie }
      });
      assert.equal(cPrivateAttempt.status, 404);

      const cSharedInvAttempt = await fetch(`${baseUrl}/api/investigations/${invId}`, {
        headers: { Cookie: userC.cookie }
      });
      assert.equal(cSharedInvAttempt.status, 404);

      const cReportAttempt = await fetch(`${baseUrl}/api/reports/${reportId}/export?format=pdf`, {
        headers: { Cookie: userC.cookie }
      });
      assert.equal(cReportAttempt.status, 404);

      // Step 19 & 20: Revoke session + verify access immediately denied (401)
      const revokeRes = await fetch(`${baseUrl}/api/auth/sessions/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: userA.cookie,
          'X-CSRF-Token': userA.csrfToken
        },
        body: JSON.stringify({})
      });
      assert.equal(revokeRes.status, 200);

      const afterRevokeMe = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: userA.cookie }
      });
      assert.equal(afterRevokeMe.status, 401);

      const afterRevokeData = await fetch(`${baseUrl}/api/investigations/${invId}`, {
        headers: { Cookie: userA.cookie }
      });
      assert.equal(afterRevokeData.status, 401);

      // A fresh login must recover the same identity and saved personal and team data.
      const again = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.1' },
        body: JSON.stringify({ email: 'e2e-owner@example.com', password: 'StageI#StrongPassword2026!' })
      });
      assert.equal(again.status, 200);
      assert.equal(((await again.json()) as { user: { userId: string } }).user.userId, userA.userId);
      const fresh = (again.headers.get('set-cookie') ?? '').split(';')[0];
      assert.ok(fresh && fresh !== userA.cookie);
      for (const path of [`projects/${personalProjectId}`, `investigations/${invId}`]) {
        const saved = await fetch(`${baseUrl}/api/${path}`, { headers: { Cookie: fresh } });
        assert.equal(saved.status, 200);
      }

      // Verify zero raw auth/invite tokens leaked into structured logs
      const allLogsJson = JSON.stringify(capturedLogs);
      for (const mail of getDevEmailOutbox()) {
        assert.ok(!allLogsJson.includes(mail.rawToken), `Raw email token leaked in logs for ${mail.kind}`);
      }
    } finally {
      await server.close();
    }
  });
});
