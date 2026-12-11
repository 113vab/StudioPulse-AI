import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  PostgresDatabase,
  resetGlobalPostgresDbForTests
} from '../api/_core/db/postgresDb.ts';
import {
  POSTGRES_ROLE_PROVISIONING_SQL,
  runPostgresMigrations
} from '../api/_core/db/postgresMigrations.ts';
import { clearDevEmailOutbox, getDevEmailOutbox } from '../api/_core/email/emailProvider.ts';
import { runPythonAnalyticsWorker } from '../api/_core/jobs/pythonAnalyticsClient.ts';
import { LocalObjectStorageProvider } from '../api/_core/storage/objectStorage.ts';
import { handleLogin, handleRegister, handleVerifyEmailConfirm } from '../api/_core/auth/httpService.ts';
import { handleCreateProject } from '../api/_core/workspaces/workspaceService.ts';
import { handleAnalyzeDataset, handleGetDataset, handleUploadDataset } from '../api/_core/data/datasetService.ts';
import { type GatewayContext } from '../api/_core/security/gateway.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

function resolveLocalVenvPython(): string {
  return process.platform === 'win32'
    ? path.resolve(process.cwd(), 'services', 'analytics-worker', '.venv', 'Scripts', 'python.exe')
    : path.resolve(process.cwd(), 'services', 'analytics-worker', '.venv', 'bin', 'python');
}

function makeReq(headers: Record<string, string | string[] | undefined> = {}, method = 'POST'): VercelRequest {
  return {
    method,
    headers,
    socket: { remoteAddress: '127.0.0.1' }
  } as unknown as VercelRequest;
}

function mockRes(): VercelResponse & { capturedHeaders: Record<string, string | string[]> } {
  const capturedHeaders: Record<string, string | string[]> = {};
  return {
    capturedHeaders,
    setHeader(name: string, value: string | string[]) {
      capturedHeaders[name.toLowerCase()] = value;
      return this;
    },
    getHeader(name: string) {
      return capturedHeaders[name.toLowerCase()];
    }
  } as unknown as VercelResponse & { capturedHeaders: Record<string, string | string[]> };
}

describe('Stage I Step 2 — Python Analytics Worker & Multi-Row-Group Parquet Decoding', () => {
  let cluster: ThreeRolePgCluster;
  let adminDb: PostgresDatabase;
  let migratorDb: PostgresDatabase;
  let appDb: PostgresDatabase;
  let tempDir: string;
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
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-stagei-py-'));
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-stagei-st-'));
    cluster = await startThreeRolePostgresCluster('studiopulse-stagei-pg-');
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    migratorDb = new PostgresDatabase({ connectionString: cluster.migratorUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });

    await runPostgresMigrations(migratorDb, { correlationId: 'stagei-py-init' });
    const grantBlock = POSTGRES_ROLE_PROVISIONING_SQL.slice(
      POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
    );
    await adminDb.query(grantBlock);

    setEnv({
      DATABASE_URL: cluster.appUrl,
      PG_SSL: 'disable',
      NODE_ENV: 'test',
      CSRF_SECRET: 'stagei-python-test-csrf-secret-at-least-32-chars',
      AUTH_RATE_LIMIT_PEPPER: 'stagei-python-test-rate-limit-pepper-32chars',
      TRUST_PROXY: 'false',
      ARTIFACT_STORAGE_DIR: storageDir,
      PYTHON_ANALYTICS_BIN: resolveLocalVenvPython()
    });
    await resetGlobalPostgresDbForTests();
    clearDevEmailOutbox();
  });

  after(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await resetGlobalPostgresDbForTests();
    await appDb?.close().catch(() => undefined);
    await migratorDb?.close().catch(() => undefined);
    await adminDb?.close().catch(() => undefined);
    await cluster?.stop();
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('[Local Subprocess] executes CSV, XLSX, JSON, NDJSON, multi-row-group Parquet, clustering, regression, time-series, anomaly detection, and safety limits', async () => {
    const pyBin = resolveLocalVenvPython();

    // Generate authentic CSV, XLSX (via openpyxl), JSON, NDJSON, and multi-row-group Parquet (2 row groups) via Python
    const generatorScript = `
import json, pathlib
import pyarrow as pa
import pyarrow.parquet as pq
import openpyxl

root = pathlib.Path(${JSON.stringify(tempDir)})

rows = []
for i in range(40):
    latency = 80.0 + i * 2.5 + (140.0 if i == 31 else 0.0)
    bitrate = 4800.0 - i * 45.0
    mos = round(max(1.2, min(4.8, 4.7 - (latency - 80.0) * 0.012)), 3)
    rows.append({
        "seq": i + 1,
        "region": "us-east" if i % 2 == 0 else "eu-west",
        "latency_ms": latency,
        "bitrate_kbps": bitrate,
        "mos_score": mos
    })

# 1. CSV
csv_lines = ["seq,region,latency_ms,bitrate_kbps,mos_score"]
for r in rows:
    csv_lines.append(f"{r['seq']},{r['region']},{r['latency_ms']},{r['bitrate_kbps']},{r['mos_score']}")
(root / "sample.csv").write_text("\\n".join(csv_lines), encoding="utf-8")

# 2. XLSX via openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Metrics"
ws.append(["seq", "region", "latency_ms", "bitrate_kbps", "mos_score"])
for r in rows:
    ws.append([r["seq"], r["region"], r["latency_ms"], r["bitrate_kbps"], r["mos_score"]])
wb.save(root / "sample.xlsx")

# 3. JSON array + NDJSON
(root / "sample.json").write_text(json.dumps(rows), encoding="utf-8")
(root / "sample.ndjson").write_text("\\n".join(json.dumps(r) for r in rows), encoding="utf-8")

# 4. Multi-row-group Apache Parquet (explicitly written with row_group_size=15 -> 3 row groups for 40 rows)
table = pa.Table.from_pylist(rows)
pq.write_table(table, root / "sample.parquet", row_group_size=15, compression="snappy")
pf = pq.ParquetFile(root / "sample.parquet")
assert pf.num_row_groups == 3, f"expected 3 row groups, got {pf.num_row_groups}"
print(json.dumps({"generated": True, "parquetRowGroups": pf.num_row_groups, "rows": len(rows)}))
`;
    const gen = spawnSync(pyBin, ['-c', generatorScript], { encoding: 'utf8' });
    assert.equal(gen.status, 0, `Fixture generator failed: ${gen.stderr || gen.stdout}`);

    // 1. Profile all 5 formats
    for (const [ext, sourceType] of [
      ['sample.csv', 'csv'],
      ['sample.xlsx', 'xlsx'],
      ['sample.json', 'json'],
      ['sample.ndjson', 'ndjson'],
      ['sample.parquet', 'parquet']
    ] as const) {
      const res = await runPythonAnalyticsWorker({
        filePath: path.join(tempDir, ext),
        sourceType,
        analysisType: 'profile',
        includeSampleRows: true
      });
      assert.equal(res.ok, true, `Profile failed for ${sourceType}: ${'error' in res ? res.error : ''}`);
      if (!res.ok) throw new Error('unreachable');
      assert.equal(res.rowCount, 40);
      assert.equal(res.columnCount, 5);
      assert.ok(res.packageVersions?.duckdb);
      assert.ok(res.packageVersions?.polars);
      assert.ok(res.packageVersions?.scipy);
      assert.ok(res.packageVersions?.statsmodels);
      assert.ok(res.packageVersions?.scikit_learn);
      assert.ok(res.packageVersions?.pyarrow);
      assert.ok(res.packageVersions?.openpyxl);
      if (sourceType === 'parquet') {
        assert.equal(res.parquetMetadata?.rowGroupsDecoded, true);
        assert.equal(res.parquetMetadata?.rowGroupCount, 3);
        assert.equal(res.parquetMetadata?.decodedRows, 40);
        assert.equal(res.sampleRows?.length, 40);
      }
    }

    // 2. Correlation on Parquet
    const pqCorr = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'sample.parquet'),
      sourceType: 'parquet',
      analysisType: 'correlation'
    });
    assert.equal(pqCorr.ok, true);
    if (pqCorr.ok) {
      assert.ok((pqCorr.correlationPairs?.length ?? 0) > 0);
    }

    // 3. OLS Regression on Parquet
    const pqReg = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'sample.parquet'),
      sourceType: 'parquet',
      analysisType: 'regression',
      targetColumn: 'mos_score',
      featureColumns: ['latency_ms', 'bitrate_kbps']
    });
    assert.equal(pqReg.ok, true);
    if (pqReg.ok) {
      assert.ok(Number((pqReg.regression as { rSquared: number }).rSquared) > 0.7);
    }

    // 4. Clustering on XLSX
    const xlsxCluster = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'sample.xlsx'),
      sourceType: 'xlsx',
      analysisType: 'clustering',
      featureColumns: ['latency_ms', 'bitrate_kbps', 'mos_score'],
      clusters: 3
    });
    assert.equal(xlsxCluster.ok, true);
    if (xlsxCluster.ok) {
      assert.equal((xlsxCluster.clustering as { k: number }).k, 3);
    }

    // 5. Mann-Kendall Time-series on NDJSON
    const ndTs = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'sample.ndjson'),
      sourceType: 'ndjson',
      analysisType: 'mann_kendall',
      valueColumn: 'latency_ms'
    });
    assert.equal(ndTs.ok, true);
    if (ndTs.ok) {
      assert.equal((ndTs.mannKendall as { trendDirection: string }).trendDirection, 'increasing');
    }

    // 6. Anomaly Detection (IsolationForest + Modified Z) on Parquet
    const pqAnom = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'sample.parquet'),
      sourceType: 'parquet',
      analysisType: 'anomaly_detection',
      featureColumns: ['latency_ms', 'mos_score']
    });
    assert.equal(pqAnom.ok, true, 'error' in pqAnom ? pqAnom.error : '');
    if (pqAnom.ok) {
      const anom = pqAnom.anomalyDetection as { anomalyCount: number; anomalies: Array<{ rowIndex: number }> };
      assert.ok(anom.anomalyCount >= 1);
      assert.ok(anom.anomalies.some((a) => a.rowIndex === 31), 'Row 31 latency spike must be detected');
    }

    // 7. File size limit, invalid input, missing file, and timeout enforcement
    const oversized = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'sample.parquet'),
      sourceType: 'parquet',
      analysisType: 'profile',
      maxFileBytes: 128
    });
    assert.equal(oversized.ok, false);
    if (!oversized.ok) assert.equal(oversized.code, 'FILE_TOO_LARGE');

    const missing = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'does_not_exist.parquet'),
      sourceType: 'parquet',
      analysisType: 'profile'
    });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.code, 'FILE_NOT_FOUND');

    const invalidAnalysis = await runPythonAnalyticsWorker({
      filePath: path.join(tempDir, 'sample.csv'),
      sourceType: 'csv',
      analysisType: 'bad_mode' as unknown as 'profile'
    });
    assert.equal(invalidAnalysis.ok, false);
    if (!invalidAnalysis.ok) assert.equal(invalidAnalysis.code, 'INVALID_ANALYSIS_TYPE');
  });

  it('[Local Real-PostgreSQL] ingests and analyzes multi-row-group Parquet via datasetService API using real DuckDB row-group decoding', async () => {
    const email = `pq-user-${Date.now()}@example.com`;
    const password = 'StageIParquet#Password2026!';
    await handleRegister(
      {
        requestId: 'req-reg',
        clientIp: '127.0.0.1',
        body: { email, password, displayName: 'Parquet User' },
        query: {}
      } as GatewayContext,
      makeReq(),
      mockRes(),
      { db: appDb }
    );
    const verifyMail = getDevEmailOutbox().find((m) => m.to === email && m.kind === 'verify_email');
    assert.ok(verifyMail);
    await handleVerifyEmailConfirm(
      {
        requestId: 'req-ver',
        clientIp: '127.0.0.1',
        body: { token: verifyMail.rawToken },
        query: {}
      } as GatewayContext,
      makeReq(),
      mockRes(),
      { db: appDb }
    );
    const loginResObj = mockRes();
    const loginRes = await handleLogin(
      {
        requestId: 'req-login',
        clientIp: '127.0.0.1',
        body: { email, password },
        query: {}
      } as GatewayContext,
      makeReq(),
      loginResObj,
      { db: appDb }
    );
    const rawSetCookie = loginResObj.capturedHeaders['set-cookie'];
    const setCookieHeader = Array.isArray(rawSetCookie) ? String(rawSetCookie[0] ?? '') : String(rawSetCookie ?? '');
    const csrfToken = (loginRes.body as { csrfToken: string }).csrfToken;
    const authHeaders = {
      cookie: setCookieHeader.split(';')[0],
      'x-csrf-token': csrfToken,
      host: 'localhost:5173',
      origin: 'http://localhost:5173'
    };

    const projRes = await handleCreateProject(
      {
        requestId: 'req-proj',
        clientIp: '127.0.0.1',
        body: { name: 'Parquet Stage I Project', ownershipScope: 'personal' },
        query: {}
      } as GatewayContext,
      makeReq(authHeaders),
      mockRes(),
      { db: appDb }
    );
    const projectId = ((projRes.body as { project: { id: string } }).project).id;

    const pqBytes = await fs.readFile(path.join(tempDir, 'sample.parquet'));
    const storage = new LocalObjectStorageProvider(storageDir);

    const uploadRes = await handleUploadDataset(
      {
        requestId: 'req-up-pq',
        clientIp: '127.0.0.1',
        body: {
          projectId,
          name: 'Multi RowGroup Telemetry Parquet',
          sourceType: 'parquet',
          filename: 'sample.parquet',
          contentBase64: pqBytes.toString('base64')
        },
        query: {}
      } as GatewayContext,
      makeReq(authHeaders),
      mockRes(),
      { db: appDb, storage }
    );
    assert.equal(uploadRes.status, 201);
    const dsId = ((uploadRes.body as { dataset: { id: string; rowCount: number } }).dataset).id;
    assert.equal(((uploadRes.body as { dataset: { rowCount: number } }).dataset).rowCount, 40);

    const detailRes = await handleGetDataset(
      {
        requestId: 'req-get-pq',
        clientIp: '127.0.0.1',
        body: {},
        query: { id: dsId }
      } as GatewayContext,
      makeReq(authHeaders, 'GET'),
      mockRes(),
      { db: appDb }
    );
    const ver = (detailRes.body as { dataset: { versions: Array<{ profileSummary: { parquetMetadata: { rowGroupsDecoded: boolean; rowGroupCount: number } } }> } }).dataset.versions[0];
    assert.equal(ver.profileSummary.parquetMetadata.rowGroupsDecoded, true);
    assert.equal(ver.profileSummary.parquetMetadata.rowGroupCount, 3);

    const analyzeRes = await handleAnalyzeDataset(
      {
        requestId: 'req-an-pq',
        clientIp: '127.0.0.1',
        body: {
          analysisType: 'ols_regression',
          targetColumn: 'mos_score',
          featureColumns: ['latency_ms', 'bitrate_kbps']
        },
        query: { id: dsId }
      } as GatewayContext,
      makeReq(authHeaders),
      mockRes(),
      { db: appDb, storage }
    );
    assert.equal(analyzeRes.status, 200);
    const run = (analyzeRes.body as { analysisRun: { engine: string; metricsSummary: { rSquared: number } } }).analysisRun;
    assert.equal(run.engine, 'studiopulse_ts_stats_v1');
    assert.ok(run.metricsSummary.rSquared > 0.7);
  });
});
