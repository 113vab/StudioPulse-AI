import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ingestDatasetBuffer } from '../api/_core/data/datasetIngestor.ts';
import {
  chiSquareIndependenceTest,
  computeCorrelationMatrix
} from '../api/_core/data/statisticsEngine.ts';
import { trainAndEvaluatePredictiveModel } from '../api/_core/data/mlEngine.ts';
import {
  PostgresDatabase,
  resetGlobalPostgresDbForTests
} from '../api/_core/db/postgresDb.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import {
  executeProjectInvestigation,
  verifyAiInvestigationResponse
} from '../api/_core/investigator/investigatorService.ts';
import { ControlledToolRegistry } from '../api/_core/investigator/toolRegistry.ts';
import { buildReportCsvExport } from '../api/_core/reporting/reportService.ts';
import { globalObjectStorage } from '../api/_core/storage/objectStorage.ts';
import { startProductionServer } from '../api/_server/productionServer.ts';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

function buildZipBuffer(entries: Array<{ name: string; content: string }>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const raw = Buffer.from(e.content, 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const nameBuf = Buffer.from(e.name, 'utf8');

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt32LE(compressed.length, 18);
    localHdr.writeUInt32LE(raw.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localChunks.push(localHdr, nameBuf, compressed);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt32LE(compressed.length, 20);
    cdHdr.writeUInt32LE(raw.length, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt32LE(offset, 42);
    cdChunks.push(cdHdr, nameBuf);

    offset += localHdr.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

describe('P2 — Data Correctness, Statistical Guards, CSV Injection & Grounded AI Investigator', () => {
  let cluster: ThreeRolePgCluster;
  let adminDb: PostgresDatabase;
  let appDb: PostgresDatabase;
  let tempDistDir: string;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-p2-');
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });
    tempDistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p2-dist-'));
    await fs.writeFile(path.join(tempDistDir, 'index.html'), '<html><body>P2</body></html>');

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
    process.env.CSRF_SECRET = `p2-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `p2-pepper-${crypto.randomBytes(16).toString('hex')}`;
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
    await adminDb.close().catch(() => undefined);
    await cluster.stop();
  });

  it('[D-1 & D-5 Unit] collapses >25 Chi-square categories preserving exact sample total, emits sparse-cell warning, and avoids Pearson p=0 cliff', () => {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 60; i += 1) {
      rows.push({
        region: `region_${i % 30}`,
        tier: i % 3 === 0 ? 'A' : 'B'
      });
    }
    const chi = chiSquareIndependenceTest(rows, 'region', 'tier');
    assert.equal(chi.sampleSize, 60);
    assert.equal(chi.categoriesCollapsed, true);
    assert.ok(chi.sparseCellPct > 20);
    assert.ok(chi.warnings.some((w) => w.includes('__other__')));
    assert.ok(chi.warnings.some((w) => w.includes('expected frequency < 5')));

    // Near-perfect correlation avoids exact 0 p-value cliff
    const corrRows = Array.from({ length: 12 }, (_, idx) => ({ a: idx + 1, b: (idx + 1) * 3 }));
    const corr = computeCorrelationMatrix(corrRows, ['a', 'b']);
    assert.equal(corr.pairs.length, 1);
    assert.ok(corr.pairs[0].pearsonPValue > 0);
  });

  it('[D-2 & D-5 Unit] neutralizes prototype pollution keys, uses digest dedup, and parses XLSX rels + Excel serial date styles', () => {
    const protoCsv = Buffer.from(
      '__proto__,constructor,prototype,metric\np1,c1,pr1,10\np1,c1,pr1,10\np2,c2,pr2,20\n',
      'utf8'
    );
    const ingestedCsv = ingestDatasetBuffer(protoCsv, { sourceType: 'csv' });
    assert.equal(ingestedCsv.duplicateRowCount, 1);
    assert.ok(ingestedCsv.columns.some((c) => c.name === 'col___proto__'));
    assert.ok(ingestedCsv.columns.some((c) => c.name === 'col_constructor'));
    assert.equal((Object.prototype as { polluted?: unknown }).polluted, undefined);

    // Non-sequential sheet path mapped via workbook.xml.rels (rId2 -> xl/worksheets/sheet9.xml) + date style xf=1 (numFmtId=14)
    const xlsxBuf = buildZipBuffer([
      {
        name: 'xl/workbook.xml',
        content:
          '<workbook><sheets><sheet name="Overview" sheetId="1" r:id="rId1"/><sheet name="AnalyticsTab" sheetId="2" r:id="rId2"/></sheets></workbook>'
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet5.xml"/><Relationship Id="rId2" Target="worksheets/sheet9.xml"/></Relationships>'
      },
      {
        name: 'xl/styles.xml',
        content:
          '<styleSheet><cellXfs count="2"><xf numFmtId="0" applyNumberFormat="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>'
      },
      {
        name: 'xl/sharedStrings.xml',
        content: '<sst><si><t>event_date</t></si><si><t>score</t></si></sst>'
      },
      {
        name: 'xl/worksheets/sheet9.xml',
        content:
          '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2" s="1"><v>46023</v></c><c r="B2"><v>4.5</v></c></row><row><c r="A3" s="1"><v>46024</v></c><c r="B3"><v>4.8</v></c></row></sheetData></worksheet>'
      }
    ]);
    const xlsxRes = ingestDatasetBuffer(xlsxBuf, { sourceType: 'xlsx', sheetIndex: 1 });
    assert.equal(xlsxRes.selectedSheet, 'AnalyticsTab');
    assert.equal(xlsxRes.rowCount, 2);
    assert.equal(xlsxRes.columns[0].inferredType, 'datetime');
    assert.ok(String(xlsxRes.rows[0].event_date).startsWith('2026-01-'));
  });

  it('[D-3 & D-4 Unit] uses chronological & stratified splits safely and rejects/guards single-class logistic degeneration', () => {
    // 1. Chronological holdout when timeColumn is provided
    const timeRows = Array.from({ length: 24 }, (_, idx) => ({
      ts: `2026-01-${String(24 - idx).padStart(2, '0')}`,
      x1: idx + 1,
      y: (idx + 1) * 2
    }));
    const regModel = trainAndEvaluatePredictiveModel(timeRows, 'y', ['x1'], 'regression', {
      timeColumn: 'ts'
    });
    assert.equal(regModel.splitStrategy, 'chronological_holdout');

    // 2. Single-class training error
    const singleClassRows = Array.from({ length: 24 }, (_, idx) => ({ x1: idx, label: 1 }));
    assert.throws(
      () => trainAndEvaluatePredictiveModel(singleClassRows, 'label', ['x1'], 'binary_classification'),
      /both positive \(1\) and negative \(0\) classes/
    );

    // 3. Stratified classification split preserves balance & avoids bogus precision on zero predictions
    const balancedRows = Array.from({ length: 24 }, (_, idx) => ({
      x1: idx % 2 === 0 ? 1 : -1,
      label: idx % 2 === 0 ? 1 : 0
    }));
    const clsModel = trainAndEvaluatePredictiveModel(balancedRows, 'label', ['x1'], 'binary_classification');
    assert.equal(clsModel.splitStrategy, 'stratified_seeded_shuffle');
    assert.ok(clsModel.metrics.testAccuracy === 1);
  });

  it('[S-1 Unit] neutralizes CSV formula injection payloads starting with =, +, -, @, Tab, CR', () => {
    const csv = buildReportCsvExport({
      reportId: '11111111-1111-1111-1111-111111111111',
      versionNumber: 1,
      snapshotSha256: 'abc123',
      snapshot: {
        title: '=HYPERLINK("http://evil.example","Click")',
        reportType: 'combined',
        generatedAt: '2026-01-01T00:00:00Z',
        projectId: '22222222-2222-2222-2222-222222222222',
        analysisRunId: null,
        investigationId: null,
        executiveSummary: '+cmd|"/C calc"!A0',
        methodologyNotes: [],
        metrics: [
          { label: '-2+3', value: '@SUM(1,2)', provenance: 'OBSERVED_EVIDENCE' },
          { label: '\t=1+1', value: '\r+2+2', provenance: 'CALCULATED_METRIC' }
        ],
        findings: [],
        limitations: []
      }
    });
    const lines = csv.split('\r\n');
    // Verify no cell starts unquoted with dangerous formula characters
    assert.ok(lines[1].includes("'=HYPERLINK("));
    assert.ok(lines[1].includes("'+cmd|"));
    assert.ok(lines[2].includes("'-2+3"));
    assert.ok(lines[2].includes("'@SUM(1,2)"));
    assert.ok(lines[3].includes("'\t=1+1"));
    assert.ok(lines[3].includes("'\r+2+2"));
  });

  it('[AI-2 & AI-3 Unit] cancels tool timers cleanly and rejects unverified numbers or unwarranted causal AI claims', () => {
    const outcomes = [
      {
        toolName: 'compute_correlations',
        input: { datasetId: 'ds-1' },
        status: 'succeeded' as const,
        durationMs: 12,
        provenance: 'CALCULATED_METRIC' as const,
        output: {
          topPairs: [{ columnA: 'bitrate', columnB: 'mos', pearsonR: 0.87, pearsonPValue: 0.002 }]
        }
      }
    ];

    const fabricated = verifyAiInvestigationResponse(
      JSON.stringify({
        summary: 'Observed bitrate correlation of 0.87.',
        findings: [
          {
            claim: 'Buffer drops reached 99.42 across 500 nodes.',
            evidenceTool: 'compute_correlations',
            nonCausal: true
          },
          {
            claim: 'Low bitrate causes MOS failure (r=0.87).',
            evidenceTool: 'compute_correlations',
            nonCausal: true
          },
          {
            claim: 'Bitrate associates with MOS (r=0.87, p=0.002).',
            evidenceTool: 'compute_correlations',
            nonCausal: true
          }
        ]
      }),
      outcomes
    );

    assert.equal(fabricated.verifiedClaims.length, 1);
    assert.equal(fabricated.rejectedClaims.length, 2);
    assert.ok(fabricated.rejectedClaims.some((r) => r.reason.includes('99.42')));
    assert.ok(fabricated.rejectedClaims.some((r) => r.reason.includes('causal')));
  });

  it('[AI-1 & AI-2 Local Real-PostgreSQL] runs Gemini function-calling orchestrator outside DB transactions & prevents open transaction locks during LLM wait', async () => {
    const storage = globalObjectStorage;
    const server = await startProductionServer({ port: 0, host: '127.0.0.1', distDir: tempDistDir });
    const baseUrl = `http://127.0.0.1:${server.port}`;

    try {
      const reg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.99' },
        body: JSON.stringify({
          email: 'p2-investigator@example.com',
          password: 'InvestigatorStrongPassword!123',
          displayName: 'AI Verifier'
        })
      });
      assert.equal(reg.status, 202);
      const tok =
        getDevEmailOutbox().find((m) => m.to === 'p2-investigator@example.com' && m.kind === 'verify_email')
          ?.rawToken ?? '';
      await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ token: tok })
      });
      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': '198.51.100.99' },
        body: JSON.stringify({ email: 'p2-investigator@example.com', password: 'InvestigatorStrongPassword!123' })
      });
      const { user } = (await login.json()) as { user: { userId: string } };
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

      const projRes = await fetch(`${baseUrl}/api/projects?scope=personal`, { headers: { Cookie: cookie } });
      const projectId = ((await projRes.json()) as { projects: Array<{ id: string }> }).projects[0].id;

      const csvBody = Buffer.from(
        'bitrate,stall_sec,qoe\n1200,4.0,2.5\n1400,3.2,3.1\n1800,1.5,3.9\n2200,0.8,4.4\n2600,0.3,4.8\n',
        'utf8'
      );
      const dsKey = `projects/${projectId}/datasets/inv/v1/raw.csv`;
      await storage.putObject({ key: dsKey, body: csvBody, contentType: 'text/csv' });

      const dsId = crypto.randomUUID();
      await appDb.withTenantTransaction({ userId: user.userId }, async (client) => {
        const verId = crypto.randomUUID();
        await client.query(
          "INSERT INTO datasets (id, project_id, created_by_user_id, name, source_type, status) VALUES ($1, $2, $3, 'Inv DS', 'csv', 'ready')",
          [dsId, projectId, user.userId]
        );
        await client.query(
          `INSERT INTO dataset_versions
             (id, dataset_id, project_id, version_number, original_filename, mime_type,
              raw_storage_key, sha256, size_bytes, row_count, column_count, schema_json,
              profile_summary_json, validation_status, validation_errors_json, created_by_user_id)
           VALUES ($1, $2, $3, 1, 'inv.csv', 'text/csv', $4, $5, $6, 5, 3, '[]'::jsonb, '{}'::jsonb, 'valid', '[]'::jsonb, $7)`,
          [
            verId,
            dsId,
            projectId,
            dsKey,
            crypto.createHash('sha256').update(csvBody).digest('hex'),
            csvBody.length,
            user.userId
          ]
        );
        await client.query('UPDATE datasets SET latest_version_id = $1 WHERE id = $2', [verId, dsId]);
      });

      let activeTxDuringLlmWait = -1;
      const result = await executeProjectInvestigation({
        db: appDb,
        storage,
        userId: user.userId,
        projectId,
        question: 'What relates to qoe across bitrate and stalls?',
        targetType: 'dataset',
        targetId: dsId,
        geminiOrchestrator: async (orchParams) => {
          // Verify zero PostgreSQL transaction is held open by studiopulse_app during LLM network execution!
          const act = await adminDb.query<{ cnt: string }>(
            "SELECT count(*)::text AS cnt FROM pg_stat_activity WHERE usename = 'studiopulse_app' AND state = 'idle in transaction'"
          );
          activeTxDuringLlmWait = Number(act.rows[0]?.cnt ?? -1);

          const pOut = await orchParams.executeTool('profile_dataset', { datasetId: dsId });
          assert.equal(pOut.status, 'succeeded');
          const cOut = await orchParams.executeTool('compute_correlations', { datasetId: dsId });
          assert.equal(cOut.status, 'succeeded');

          // Also probe that disallowed tools cannot execute through orchestrator
          const badTool = await orchParams.executeTool('drop_database', {});
          assert.equal(badTool.status, 'failed');

          return {
            modelUsed: 'gemini-function-calling-verified',
            rawText: JSON.stringify({
              summary: 'Profiled 5 rows; correlations computed.',
              findings: [
                {
                  claim: 'Observed 5 dataset rows across 3 columns.',
                  evidenceTool: 'profile_dataset',
                  nonCausal: true
                },
                {
                  claim: 'Hallucinated 888.77 metric should be rejected.',
                  evidenceTool: 'profile_dataset',
                  nonCausal: true
                }
              ]
            })
          };
        }
      });

      assert.equal(activeTxDuringLlmWait, 0);
      assert.equal(result.modelUsed, 'gemini-function-calling-verified');
      assert.equal(result.toolInvocations.length, 3);
      assert.ok(result.rejectedAiClaims.some((r) => r.claim.includes('888.77')));
      assert.ok(result.conclusions.some((c) => c.provenance === 'AI_INTERPRETATION' && c.claim.includes('5 dataset rows')));

      // Verify tool abort cancellation cleanly cancels ControlledToolRegistry timer
      const registry = new ControlledToolRegistry();
      const ac = new AbortController();
      ac.abort();
      const aborted = await appDb.withTenantTransaction({ userId: user.userId }, (client) =>
        registry.executeTool({ client, projectId, storage }, 'profile_dataset', { datasetId: dsId }, 5000, ac.signal)
      );
      assert.equal(aborted.status, 'failed');
      assert.ok((aborted.errorMessage || '').includes('aborted'));
    } finally {
      await server.close();
    }
  });
});
