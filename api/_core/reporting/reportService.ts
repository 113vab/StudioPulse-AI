import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { PoolClient } from 'pg';
import {
  resolveAuthenticatedIdentity,
  runInAuthenticatedTenantTransaction,
  type VerifiedUserIdentity
} from '../auth/context.ts';
import { assertValidCsrfRequest } from '../auth/csrf.ts';
import { getGlobalPostgresDb, PostgresDatabaseError, type PostgresDatabase } from '../db/postgresDb.ts';
import { ApiError, type GatewayContext } from '../security/gateway.ts';
import { CookieParseError } from '../security/httpSecurity.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ReportServiceDeps {
  db?: PostgresDatabase;
}

export interface ReportSnapshotContent {
  title: string;
  reportType: 'data_analysis' | 'video_intelligence' | 'qoe_session' | 'investigation' | 'combined';
  generatedAt: string;
  projectId: string;
  analysisRunId: string | null;
  investigationId: string | null;
  executiveSummary: string;
  methodologyNotes: string[];
  metrics: Array<{ label: string; value: string; provenance: string }>;
  findings: Array<{ claim: string; provenance: string; nonCausal?: boolean }>;
  limitations: string[];
}

function getDb(deps: ReportServiceDeps = {}): PostgresDatabase {
  const db = deps.db ?? getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(503, 'REPORT_BACKEND_UNAVAILABLE', 'PostgreSQL backend is not configured.');
  }
  return db;
}

function parseUuid(raw: unknown, field: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!UUID_REGEX.test(s)) throw new ApiError(400, 'INVALID_UUID', `${field} must be a valid UUID.`);
  return s;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function mapKnownReportError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CookieParseError) throw new ApiError(400, err.code, err.message);
  if (err instanceof PostgresDatabaseError) {
    if (err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE') throw new ApiError(403, 'FORBIDDEN', err.message);
    if (err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION') {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Referenced project or snapshot record not found.');
    }
  }
  throw err;
}

async function requireAuth(
  req: VercelRequest,
  ctx: GatewayContext,
  db: PostgresDatabase,
  requireCsrf: boolean
): Promise<VerifiedUserIdentity> {
  const identity = await resolveAuthenticatedIdentity(req, {
    db,
    touch: false,
    correlationId: ctx.requestId
  });
  if (requireCsrf) assertValidCsrfRequest(req, identity);
  return identity;
}

async function assertProjectRole(
  client: PoolClient,
  projectId: string,
  allowedRoles: Array<'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER'>
): Promise<void> {
  const res = await client.query<{ effective_role: string }>(
    `SELECT CASE
              WHEN p.ownership_scope = 'personal' AND p.owner_user_id = sp_current_user_uuid() THEN 'OWNER'
              ELSE COALESCE(wm.role, pm.role, 'VIEWER')
            END AS effective_role
     FROM projects p
     LEFT JOIN workspace_memberships wm ON wm.workspace_id = p.workspace_id AND wm.user_id = sp_current_user_uuid()
     LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = sp_current_user_uuid()
     WHERE p.id = $1 AND p.status <> 'deleted'`,
    [projectId]
  );
  const role = res.rows[0]?.effective_role;
  if (!role) throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  if (!allowedRoles.includes(role as 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER')) {
    throw new ApiError(403, 'FORBIDDEN', `Role "${role}" cannot create or publish reports.`);
  }
}

function escapePdfText(line: string): string {
  return line
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Generates a valid binary PDF 1.4 document with exact xref byte offsets.
 */
export function buildValidPdfReport(params: {
  reportId: string;
  versionNumber: number;
  snapshotSha256: string;
  snapshot: ReportSnapshotContent;
}): Buffer {
  const { reportId, versionNumber, snapshotSha256, snapshot } = params;
  const rawLines: string[] = [
    `StudioPulse AI Reproducible Intelligence Report`,
    `Title: ${snapshot.title}`,
    `Report ID: ${reportId} | Version: v${versionNumber}`,
    `Type: ${snapshot.reportType} | Generated: ${snapshot.generatedAt}`,
    `Snapshot SHA-256: ${snapshotSha256}`,
    `----------------------------------------------------------------------`,
    `Executive Summary:`,
    ...wrapText(snapshot.executiveSummary, 84),
    ``,
    `Measured Metrics:`
  ];
  for (const m of snapshot.metrics.slice(0, 12)) {
    rawLines.push(`- [${m.provenance}] ${m.label}: ${m.value}`);
  }
  rawLines.push('', 'Evidence-Grounded Findings:');
  for (const f of snapshot.findings.slice(0, 10)) {
    for (const wrapped of wrapText(`- [${f.provenance}] ${f.claim}`, 82)) {
      rawLines.push(wrapped);
    }
  }
  rawLines.push('', 'Methodology & Limitations:');
  for (const lim of [...snapshot.methodologyNotes, ...snapshot.limitations].slice(0, 8)) {
    for (const wrapped of wrapText(`* ${lim}`, 82)) {
      rawLines.push(wrapped);
    }
  }

  const linesPerPage = 44;
  const pages: string[][] = [];
  for (let i = 0; i < rawLines.length; i += linesPerPage) {
    pages.push(rawLines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push(['Empty report']);

  const objects: string[] = [];
  const pageObjectIds: number[] = [];
  const fontObjectId = 3 + pages.length * 2;

  // Object 1: Catalog, Object 2: Pages (placeholder until page count known)
  objects.push('');
  objects.push('');

  for (let p = 0; p < pages.length; p += 1) {
    const pageObjId = 3 + p * 2;
    const contentObjId = pageObjId + 1;
    pageObjectIds.push(pageObjId);

    const streamOps: string[] = ['BT', '/F1 10 Tf', '50 750 Td', '14 TL'];
    pages[p].forEach((ln, idx) => {
      const escaped = escapePdfText(ln);
      streamOps.push(idx === 0 ? `(${escaped}) Tj` : `T* (${escaped}) Tj`);
    });
    streamOps.push('ET');
    const streamBody = streamOps.join('\n');

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjectId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'latin1')} >>\nstream\n${streamBody}\nendstream\nendobj\n`
    );
  }

  objects[0] = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>\nendobj\n`;
  objects.push(`${fontObjectId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [0];
  let bytePos = chunks[0].length;

  for (const objStr of objects) {
    offsets.push(bytePos);
    const buf = Buffer.from(objStr, 'latin1');
    chunks.push(buf);
    bytePos += buf.length;
  }

  const xrefOffset = bytePos;
  const xrefLines = [
    `xref`,
    `0 ${offsets.length}`,
    `0000000000 65535 f `,
    ...offsets.slice(1).map((off) => `${String(off).padStart(10, '0')} 00000 n `)
  ];
  const trailer = [
    `trailer`,
    `<< /Size ${offsets.length} /Root 1 0 R >>`,
    `startxref`,
    `${xrefOffset}`,
    `%%EOF\n`
  ];
  chunks.push(Buffer.from([...xrefLines, ...trailer].join('\n'), 'latin1'));
  return Buffer.concat(chunks);
}

function wrapText(text: string, width: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const out: string[] = [];
  let line = '';
  for (const w of words) {
    if (!line) line = w;
    else if (line.length + 1 + w.length <= width) line += ` ${w}`;
    else {
      out.push(line);
      line = w;
    }
  }
  if (line) out.push(line);
  return out.length > 0 ? out : [''];
}

function csvCell(v: string): string {
  // Neutralize spreadsheet formula injection payloads beginning with =, +, -, @, Tab, or CR
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildReportCsvExport(params: {
  reportId: string;
  versionNumber: number;
  snapshotSha256: string;
  snapshot: ReportSnapshotContent;
}): string {
  const rows: string[][] = [
    ['report_id', 'version', 'snapshot_sha256', 'section', 'label_or_claim', 'value', 'provenance']
  ];
  rows.push([
    params.reportId,
    String(params.versionNumber),
    params.snapshotSha256,
    'summary',
    params.snapshot.title,
    params.snapshot.executiveSummary,
    'OBSERVED_EVIDENCE'
  ]);
  for (const m of params.snapshot.metrics) {
    rows.push([
      params.reportId,
      String(params.versionNumber),
      params.snapshotSha256,
      'metric',
      m.label,
      m.value,
      m.provenance
    ]);
  }
  for (const f of params.snapshot.findings) {
    rows.push([
      params.reportId,
      String(params.versionNumber),
      params.snapshotSha256,
      'finding',
      f.claim,
      f.nonCausal ? 'non_causal_association' : 'verified',
      f.provenance
    ]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

export async function handleListReports(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ReportServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const rawProjectId = Array.isArray(ctx.query.projectId) ? ctx.query.projectId[0] : ctx.query.projectId;
    const projectId = rawProjectId ? parseUuid(rawProjectId, 'projectId') : null;

    const reports = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          project_id: string;
          title: string;
          report_type: string;
          status: string;
          current_version_id: string | null;
          version_number: number | null;
          snapshot_sha256: string | null;
          created_at: Date | string;
          updated_at: Date | string;
        }>(
          `SELECT r.id, r.project_id, r.title, r.report_type, r.status, r.current_version_id,
                  rv.version_number, rv.snapshot_sha256, r.created_at, r.updated_at
           FROM reports r
           LEFT JOIN report_versions rv ON rv.id = r.current_version_id
           WHERE ($1::uuid IS NULL OR r.project_id = $1::uuid)
           ORDER BY r.created_at DESC LIMIT 30`,
          [projectId]
        );
        return res.rows.map((r) => ({
          id: r.id,
          projectId: r.project_id,
          title: r.title,
          reportType: r.report_type,
          status: r.status,
          currentVersionId: r.current_version_id,
          versionNumber: r.version_number ?? 1,
          snapshotSha256: r.snapshot_sha256,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at)
        }));
      },
      { correlationId: ctx.requestId }
    );

    return { status: 200, body: { reports } };
  } catch (err) {
    mapKnownReportError(err);
  }
}

export async function createProjectReportSnapshotInTx(
  client: PoolClient,
  params: {
    projectId: string;
    userId: string;
    title: string;
    reportType: ReportSnapshotContent['reportType'];
    analysisRunId?: string | null;
    investigationId?: string | null;
    executiveSummary?: string | null;
  }
) {
  await assertProjectRole(client, params.projectId, ['OWNER', 'ADMIN', 'ANALYST']);

  const metrics: Array<{ label: string; value: string; provenance: string }> = [];
  const findings: Array<{ claim: string; provenance: string; nonCausal?: boolean }> = [];
  const limitations: string[] = [];
  const summaryParts: string[] = [];
  const analysisRunId = params.analysisRunId ?? null;
  const investigationId = params.investigationId ?? null;

  if (analysisRunId) {
    const ar = await client.query<{
      run_type: string;
      engine: string;
      metrics_summary_json: Record<string, unknown> | null;
      warnings_json: string[];
    }>(
      'SELECT run_type, engine, metrics_summary_json, warnings_json FROM analysis_runs WHERE id = $1 AND project_id = $2',
      [analysisRunId, params.projectId]
    );
    const run = ar.rows[0];
    if (!run) throw new ApiError(404, 'ANALYSIS_RUN_NOT_FOUND', 'Referenced analysisRunId not found in project.');
    summaryParts.push(`Analysis run (${run.run_type} via ${run.engine})`);
    if (run.metrics_summary_json) {
      for (const [k, v] of Object.entries(run.metrics_summary_json)) {
        metrics.push({ label: k, value: typeof v === 'object' ? JSON.stringify(v) : String(v), provenance: 'CALCULATED_METRIC' });
      }
    }
    if (Array.isArray(run.warnings_json)) limitations.push(...run.warnings_json);
  }

  if (investigationId) {
    const inv = await client.query<{
      question: string;
      summary: string | null;
      conclusions_json: Array<{ claim: string; provenance: string; nonCausal?: boolean }>;
      unknowns_json: string[];
    }>(
      'SELECT question, summary, conclusions_json, unknowns_json FROM investigations WHERE id = $1 AND project_id = $2',
      [investigationId, params.projectId]
    );
    const row = inv.rows[0];
    if (!row) throw new ApiError(404, 'INVESTIGATION_NOT_FOUND', 'Referenced investigationId not found in project.');
    if (row.summary) summaryParts.push(row.summary);
    if (Array.isArray(row.conclusions_json)) {
      for (const c of row.conclusions_json) {
        findings.push({ claim: c.claim, provenance: c.provenance, nonCausal: c.nonCausal });
      }
    }
    if (Array.isArray(row.unknowns_json)) limitations.push(...row.unknowns_json);
  }

  if (typeof params.executiveSummary === 'string' && params.executiveSummary.trim()) {
    summaryParts.unshift(params.executiveSummary.trim().slice(0, 2000));
  }
  if (summaryParts.length === 0) {
    summaryParts.push(`Reproducible StudioPulse report generated for project ${params.projectId}.`);
  }

  const snapshot: ReportSnapshotContent = {
    title: params.title,
    reportType: params.reportType,
    generatedAt: new Date().toISOString(),
    projectId: params.projectId,
    analysisRunId,
    investigationId,
    executiveSummary: summaryParts.join(' | '),
    methodologyNotes: [
      'Provenance tiers are preserved separately: Observed Evidence, Calculated Metric, Analytical Inference, and AI Interpretation.',
      'ITU-T P.1203 official MOS remains strictly separated from client telemetry QoE stability metrics.'
    ],
    metrics,
    findings,
    limitations
  };

  const canonicalJson = JSON.stringify(snapshot);
  const snapshotSha256 = crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');

  const reportId = crypto.randomUUID();
  const versionId = crypto.randomUUID();

  await client.query(
    `INSERT INTO reports (id, project_id, created_by_user_id, title, report_type, status)
     VALUES ($1, $2, $3, $4, $5, 'published')`,
    [reportId, params.projectId, params.userId, params.title, params.reportType]
  );

  await client.query(
    `INSERT INTO report_versions
       (id, report_id, project_id, version_number, investigation_id, analysis_run_id,
        snapshot_sha256, content_json, created_by_user_id)
     VALUES ($1, $2, $3, 1, $4, $5, $6, $7::jsonb, $8)`,
    [versionId, reportId, params.projectId, investigationId, analysisRunId, snapshotSha256, canonicalJson, params.userId]
  );

  await client.query('UPDATE reports SET current_version_id = $1 WHERE id = $2', [versionId, reportId]);

  return {
    id: reportId,
    versionId,
    versionNumber: 1,
    projectId: params.projectId,
    title: params.title,
    reportType: params.reportType,
    status: 'published',
    snapshotSha256,
    content: snapshot
  };
}

export async function handleCreateReport(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ReportServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, true);

    const projectId = parseUuid(ctx.body.projectId, 'projectId');
    const title =
      typeof ctx.body.title === 'string' && ctx.body.title.trim().length >= 2
        ? ctx.body.title.trim().slice(0, 180)
        : '';
    if (!title) throw new ApiError(400, 'INVALID_TITLE', 'Report title is required.');

    const reportType = (
      typeof ctx.body.reportType === 'string' ? ctx.body.reportType.trim() : 'combined'
    ) as ReportSnapshotContent['reportType'];
    if (!['data_analysis', 'video_intelligence', 'qoe_session', 'investigation', 'combined'].includes(reportType)) {
      throw new ApiError(400, 'INVALID_REPORT_TYPE', 'Invalid reportType.');
    }

    const analysisRunId = ctx.body.analysisRunId ? parseUuid(ctx.body.analysisRunId, 'analysisRunId') : null;
    const investigationId = ctx.body.investigationId ? parseUuid(ctx.body.investigationId, 'investigationId') : null;

    const created = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      (client) =>
        createProjectReportSnapshotInTx(client, {
          projectId,
          userId: identity.userId,
          title,
          reportType,
          analysisRunId,
          investigationId,
          executiveSummary: typeof ctx.body.executiveSummary === 'string' ? ctx.body.executiveSummary : null
        }),
      { correlationId: ctx.requestId }
    );

    return { status: 201, body: { report: created } };
  } catch (err) {
    mapKnownReportError(err);
  }
}

export async function handleGetReport(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ReportServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const reportId = parseUuid(ctx.query.id, 'reportId');

    const report = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          project_id: string;
          title: string;
          report_type: string;
          status: string;
          version_number: number;
          snapshot_sha256: string;
          content_json: ReportSnapshotContent;
          created_at: Date | string;
        }>(
          `SELECT r.id, r.project_id, r.title, r.report_type, r.status,
                  rv.version_number, rv.snapshot_sha256, rv.content_json, rv.created_at
           FROM reports r
           JOIN report_versions rv ON rv.id = r.current_version_id
           WHERE r.id = $1`,
          [reportId]
        );
        const r = res.rows[0];
        if (!r) return null;
        return {
          id: r.id,
          projectId: r.project_id,
          title: r.title,
          reportType: r.report_type,
          status: r.status,
          versionNumber: r.version_number,
          snapshotSha256: r.snapshot_sha256,
          content: r.content_json,
          createdAt: toIso(r.created_at)
        };
      },
      { correlationId: ctx.requestId }
    );

    if (!report) throw new ApiError(404, 'REPORT_NOT_FOUND', 'Report not found.');
    return { status: 200, body: { report } };
  } catch (err) {
    mapKnownReportError(err);
  }
}

export async function handleExportReport(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: ReportServiceDeps = {}
) {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const reportId = parseUuid(ctx.query.id, 'reportId');
    const formatRaw = Array.isArray(ctx.query.format) ? ctx.query.format[0] : ctx.query.format;
    const format = (formatRaw || 'json').toLowerCase();
    if (!['pdf', 'csv', 'json'].includes(format)) {
      throw new ApiError(400, 'INVALID_EXPORT_FORMAT', 'format must be pdf, csv, or json.');
    }

    const row = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          version_number: number;
          snapshot_sha256: string;
          content_json: ReportSnapshotContent;
        }>(
          `SELECT r.id, rv.version_number, rv.snapshot_sha256, rv.content_json
           FROM reports r
           JOIN report_versions rv ON rv.id = r.current_version_id
           WHERE r.id = $1`,
          [reportId]
        );
        return res.rows[0] ?? null;
      },
      { correlationId: ctx.requestId }
    );

    if (!row) throw new ApiError(404, 'REPORT_NOT_FOUND', 'Report not found.');

    const basePayload = {
      reportId: row.id,
      versionNumber: row.version_number,
      snapshotSha256: row.snapshot_sha256,
      snapshot: row.content_json
    };

    if (format === 'pdf') {
      const pdfBuf = buildValidPdfReport(basePayload);
      return {
        status: 200,
        body: { exported: true, format: 'pdf', bytes: pdfBuf.length },
        rawDownload: {
          content: pdfBuf,
          contentType: 'application/pdf',
          filename: `studiopulse-report-${row.id}-v${row.version_number}.pdf`
        }
      };
    }

    if (format === 'csv') {
      const csvStr = buildReportCsvExport(basePayload);
      return {
        status: 200,
        body: { exported: true, format: 'csv' },
        rawDownload: {
          content: csvStr,
          contentType: 'text/csv; charset=utf-8',
          filename: `studiopulse-report-${row.id}-v${row.version_number}.csv`
        }
      };
    }

    return { status: 200, body: basePayload };
  } catch (err) {
    mapKnownReportError(err);
  }
}
