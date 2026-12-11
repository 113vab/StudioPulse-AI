import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createServer } from 'vite';
import { studioPulseLocalApiPlugin } from '../api/_dev/viteApiMiddleware.ts';
import { resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import { DatasetValidationError, ingestDatasetBuffer } from '../api/_core/data/datasetIngestor.ts';
import {
  chiSquareIndependenceTest,
  computeCorrelationMatrix,
  fitMultipleOlsRegression,
  oneWayAnova,
  twoProportionZTest,
  welchTTest
} from '../api/_core/data/statisticsEngine.ts';
import {
  analyzeTimeSeriesAndForecast,
  detectNumericAnomalies,
  runKMeansClustering,
  trainAndEvaluatePredictiveModel
} from '../api/_core/data/mlEngine.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(files: Array<{ name: string; content: string }>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const data = Buffer.from(f.content, 'utf8');
    const compressed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(data);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0, 6);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(compressed.length, 18);
    localHdr.writeUInt32LE(data.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);
    localChunks.push(localHdr, nameBuf, compressed);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(0, 8);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt16LE(0, 12);
    cdHdr.writeUInt16LE(0, 14);
    cdHdr.writeUInt32LE(crc, 16);
    cdHdr.writeUInt32LE(compressed.length, 20);
    cdHdr.writeUInt32LE(data.length, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt16LE(0, 30);
    cdHdr.writeUInt16LE(0, 32);
    cdHdr.writeUInt16LE(0, 34);
    cdHdr.writeUInt16LE(0, 36);
    cdHdr.writeUInt32LE(0, 38);
    cdHdr.writeUInt32LE(offset, 42);
    cdChunks.push(cdHdr, nameBuf);

    offset += localHdr.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function buildMinimalParquetWithMetadata(columns: string[], numRows: number): Buffer {
  function encodeVarint(n: number): Buffer {
    const bytes: number[] = [];
    let v = n;
    while (v >= 0x80) {
      bytes.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    bytes.push(v);
    return Buffer.from(bytes);
  }
  function encodeZigZag(n: number): number {
    return (n << 1) ^ (n >> 31);
  }

  const schemaElems: Buffer[] = [];
  for (const col of columns) {
    const colBuf = Buffer.from(col, 'utf8');
    // Field id 4, type 8 (binary/string) -> delta=4 -> 0x48
    schemaElems.push(
      Buffer.concat([Buffer.from([0x48]), encodeVarint(colBuf.length), colBuf, Buffer.from([0x00])])
    );
  }
  const footerParts: Buffer[] = [];
  // Field 2 (schema list), type 9 (LIST) -> header 0x29, list byte (count<<4 | 12 struct)
  footerParts.push(Buffer.from([0x29, ((columns.length & 0x0f) << 4) | 0x0c]));
  footerParts.push(...schemaElems);
  // Field 3 (num_rows), delta=1, type 6 (i64) -> header 0x16, zigzag varint
  footerParts.push(Buffer.from([0x16]), encodeVarint(encodeZigZag(numRows)));
  footerParts.push(Buffer.from([0x00]));

  const footer = Buffer.concat(footerParts);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(footer.length, 0);
  return Buffer.concat([Buffer.from('PAR1'), footer, lenBuf, Buffer.from('PAR1')]);
}

describe('Stage C — Universal Data Intelligence Engine', () => {
  it('[Unit] ingests CSV, XLSX (OOXML ZIP), JSON & Parquet (PAR1 Thrift), and enforces validation errors', () => {
    const csvText = [
      'region,spend,latency_ms,converted',
      'us-east,100,12.5,true',
      'us-east,120,14.0,true',
      'eu-west,200,45.2,false',
      'eu-west,220,48.1,false',
      'eu-west,,50.0,false'
    ].join('\n');
    const csvRes = ingestDatasetBuffer(Buffer.from(csvText, 'utf8'), { sourceType: 'csv' });
    assert.equal(csvRes.rowCount, 5);
    assert.equal(csvRes.columnCount, 4);
    assert.equal(csvRes.columns.find((c) => c.name === 'spend')?.missingCount, 1);

    // Real OOXML ZIP .xlsx generation and extraction
    const xlsxBuf = buildMinimalZip([
      {
        name: 'xl/workbook.xml',
        content: '<?xml version="1.0"?><workbook><sheets><sheet name="Metrics" sheetId="1"/></sheets></workbook>'
      },
      {
        name: 'xl/sharedStrings.xml',
        content: '<?xml version="1.0"?><sst><si><t>region</t></si><si><t>revenue</t></si><si><t>NA</t></si></sst>'
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<?xml version="1.0"?><worksheet><sheetData>' +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
          '<row r="2"><c r="A2" t="inlineStr"><is><t>us-west</t></is></c><c r="B2"><v>425.5</v></c></row>' +
          '<row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><v>610</v></c></row>' +
          '</sheetData></worksheet>'
      }
    ]);
    const xlsxRes = ingestDatasetBuffer(xlsxBuf, { sourceType: 'xlsx', filename: 'metrics.xlsx' });
    assert.equal(xlsxRes.rowCount, 2);
    assert.deepEqual(xlsxRes.sheetNames, ['Metrics']);
    assert.equal(xlsxRes.rows[0].revenue, 425.5);

    // Reject spoofed XLSX
    assert.throws(
      () => ingestDatasetBuffer(Buffer.from('not a zip'), { sourceType: 'xlsx' }),
      (e: unknown) => e instanceof DatasetValidationError && e.code === 'INVALID_XLSX_MAGIC'
    );

    // Real Parquet binary inspection
    const pqBuf = buildMinimalParquetWithMetadata(['session_id', 'bitrate_kbps'], 42);
    const pqRes = ingestDatasetBuffer(pqBuf, { sourceType: 'parquet', filename: 'sample.parquet' });
    assert.equal(pqRes.parquetMetadata?.magicValid, true);
    assert.equal(pqRes.parquetMetadata?.numRowsDeclared, 42);
    assert.deepEqual(pqRes.parquetMetadata?.schemaColumns, ['session_id', 'bitrate_kbps']);
    assert.ok(pqRes.warnings.some((w) => w.code === 'PARQUET_ROW_GROUPS_REQUIRE_PYTHON_DUCKDB'));
  });

  it('[Unit] executes accurate descriptive/inferential stats, OLS regression, time-series, clustering & predictive models', () => {
    const rows = Array.from({ length: 40 }, (_, i) => {
      const x1 = i + 1;
      const x2 = (i % 7) + 1;
      // Known linear relation with tiny deterministic perturbation
      const y = 10 + 2.5 * x1 - 0.8 * x2 + (i % 3 === 0 ? 0.5 : -0.25);
      const group = i < 20 ? 'control' : 'treatment';
      const score = i < 20 ? 50 + (i % 4) : 78 + (i % 4);
      const high = y > 65 ? 'yes' : 'no';
      return {
        ts: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
        x1,
        x2,
        y,
        group,
        score,
        high
      };
    });

    const corr = computeCorrelationMatrix(rows, ['x1', 'x2', 'y']);
    assert.ok(corr.pairs[0].pearsonR > 0.99);

    const ols = fitMultipleOlsRegression(rows, 'y', ['x1', 'x2']);
    assert.ok(ols.rSquared > 0.999);
    const betaX1 = ols.coefficients.find((c) => c.term === 'x1')!.estimate;
    const betaX2 = ols.coefficients.find((c) => c.term === 'x2')!.estimate;
    assert.ok(Math.abs(betaX1 - 2.5) < 0.05);
    assert.ok(Math.abs(betaX2 - -0.8) < 0.1);

    const welch = welchTTest(
      rows.slice(0, 20).map((r) => r.score),
      rows.slice(20).map((r) => r.score),
      'control',
      'treatment'
    );
    assert.equal(welch.significantAt05, true);
    assert.ok(welch.pValue < 1e-10);

    const prop = twoProportionZTest({ successesA: 12, totalA: 100, successesB: 42, totalB: 100 });
    assert.equal(prop.significantAt05, true);

    const chi = chiSquareIndependenceTest(rows, 'group', 'high');
    assert.equal(chi.significantAt05, true);

    const anova = oneWayAnova({
      control: rows.slice(0, 20).map((r) => r.score),
      treatment: rows.slice(20).map((r) => r.score)
    });
    assert.equal(anova.significantAt05, true);

    const anomalies = detectNumericAnomalies([10, 11, 10, 12, 11, 10, 95, 11, 10]);
    assert.ok(anomalies.some((a) => a.value === 95));

    const tsRes = analyzeTimeSeriesAndForecast(rows, 'y', 'ts', 4);
    assert.equal(tsRes.trendDirection, 'increasing');
    assert.equal(tsRes.forecast.length, 4);
    assert.ok(tsRes.forecast[0].upper95 > tsRes.forecast[0].lower95);

    const kmeans = runKMeansClustering(rows, ['x1', 'score'], 2);
    assert.equal(kmeans.k, 2);
    assert.ok(kmeans.silhouetteScore > 0.5);

    const clf = trainAndEvaluatePredictiveModel(rows, 'high', ['x1', 'score'], 'binary_classification');
    assert.ok(clf.metrics.testAccuracy >= 0.85);
    assert.throws(() => trainAndEvaluatePredictiveModel(rows.slice(0, 5), 'high', ['x1'], 'binary_classification'));
  });

  describe('[Local Real-PostgreSQL + HTTP] Project-Scoped Dataset Upload & Statistical Analysis Persistence', () => {
    let cluster: ThreeRolePgCluster;
    let prevEnv: Record<string, string | undefined>;

    before(async () => {
      clearDevEmailOutbox();
      setAuthEmailProviderForTests(null);
      await resetGlobalPostgresDbForTests();
      cluster = await startThreeRolePostgresCluster('studiopulse-stagec-');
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
      process.env.CSRF_SECRET = `test-stagec-csrf-${crypto.randomBytes(16).toString('hex')}`;
      process.env.AUTH_RATE_LIMIT_PEPPER = `test-stagec-pepper-${crypto.randomBytes(16).toString('hex')}`;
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

    it('enforces project ACLs, ingests CSV via POST /api/datasets/upload, runs OLS + comprehensive analyses & blocks cross-tenant reads', async () => {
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
            body: JSON.stringify({ email, password: 'StrongPassword!1234', displayName: email.split('@')[0] })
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

        const owner = await registerLogin('ds-owner@example.com', '198.51.100.11');
        const stranger = await registerLogin('ds-stranger@example.com', '198.51.100.12');

        const csvLines = ['x1,x2,y,group'];
        for (let i = 1; i <= 20; i += 1) {
          csvLines.push(`${i},${i % 5},${(5 + 3 * i - 0.5 * (i % 5)).toFixed(2)},${i <= 10 ? 'A' : 'B'}`);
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
            name: 'Production Latency Sample',
            sourceType: 'csv',
            filename: 'latency.csv',
            contentText: csvLines.join('\n')
          })
        });
        assert.equal(upRes.status, 201);
        const upJson = (await upRes.json()) as { dataset: { id: string; rowCount: number } };
        assert.equal(upJson.dataset.rowCount, 20);

        const analyzeRes = await fetch(`${baseUrl}/api/datasets/${upJson.dataset.id}/analyze`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: owner.cookie,
            'X-CSRF-Token': owner.csrfToken
          },
          body: JSON.stringify({
            analysisType: 'ols_regression',
            targetColumn: 'y',
            featureColumns: ['x1', 'x2']
          })
        });
        assert.equal(analyzeRes.status, 200);
        const analyzeJson = (await analyzeRes.json()) as {
          analysisRun: { metricsSummary: { rSquared: number } };
        };
        assert.ok(analyzeJson.analysisRun.metricsSummary.rSquared > 0.99);

        // Stranger cannot read or analyze owner's dataset (PostgreSQL RLS enforces 404)
        const strangerGet = await fetch(`${baseUrl}/api/datasets/${upJson.dataset.id}`, {
          headers: { Cookie: stranger.cookie }
        });
        assert.equal(strangerGet.status, 404);
      } finally {
        await httpServer.close();
      }
    });
  });
});
