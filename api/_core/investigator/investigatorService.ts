import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { PoolClient } from 'pg';
import { GoogleGenerativeAI } from '@google/generative-ai';
import {
  resolveAuthenticatedIdentity,
  runInAuthenticatedTenantTransaction,
  type VerifiedUserIdentity
} from '../auth/context.ts';
import { assertValidCsrfRequest } from '../auth/csrf.ts';
import { getGlobalPostgresDb, PostgresDatabaseError, type PostgresDatabase } from '../db/postgresDb.ts';
import { ApiError, type GatewayContext } from '../security/gateway.ts';
import { CookieParseError } from '../security/httpSecurity.ts';
import { type ObjectStorageProvider } from '../storage/objectStorage.ts';
import { resolveActiveObjectStorageProvider } from '../storage/s3ObjectStorage.ts';
import {
  ControlledToolRegistry,
  INVESTIGATOR_TOOL_DECLARATIONS,
  type ProvenanceTier,
  type ToolInvocationOutcome
} from './toolRegistry.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GeminiToolCallOrchestrator = (params: {
  question: string;
  targetType: 'dataset' | 'video' | 'playback_session' | 'project';
  targetId: string | null;
  availableContext: {
    datasetIds: string[];
    videoAssetIds: string[];
    suggestedTargetColumn?: unknown;
    suggestedGroupColumn?: unknown;
  };
  executeTool: (name: string, args: Record<string, unknown>) => Promise<ToolInvocationOutcome>;
  signal: AbortSignal;
}) => Promise<{ modelUsed: string; rawText: string } | null>;

export interface InvestigatorServiceDeps {
  db?: PostgresDatabase;
  storage?: ObjectStorageProvider;
  geminiOrchestrator?: GeminiToolCallOrchestrator;
}

export interface InvestigationHypothesis {
  id: string;
  statement: string;
  status: 'supported' | 'rejected' | 'inconclusive';
  provenance: ProvenanceTier;
  evidenceTool: string;
  rationale: string;
}

export interface InvestigationConclusion {
  claim: string;
  provenance: ProvenanceTier;
  confidence: 'high' | 'medium' | 'low';
  nonCausal: boolean;
  supportingNodeRefs: string[];
}

function getDb(deps: InvestigatorServiceDeps = {}): PostgresDatabase {
  const db = deps.db ?? getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(503, 'INVESTIGATOR_BACKEND_UNAVAILABLE', 'PostgreSQL backend is not configured.');
  }
  return db;
}

function parseUuid(raw: unknown, field: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!UUID_REGEX.test(s)) {
    throw new ApiError(400, 'INVALID_UUID', `${field} must be a valid UUID.`);
  }
  return s;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function mapKnownInvestigatorError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CookieParseError) throw new ApiError(400, err.code, err.message);
  if (err instanceof PostgresDatabaseError) {
    if (err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE') throw new ApiError(403, 'FORBIDDEN', err.message);
    if (err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION') {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Project or target does not exist.');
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
    throw new ApiError(403, 'FORBIDDEN', `Role "${role}" cannot execute investigations.`);
  }
}

function extractNumbersFromUnknown(val: unknown, out: number[] = []): number[] {
  if (typeof val === 'number' && Number.isFinite(val)) {
    out.push(val);
    return out;
  }
  if (typeof val === 'string') {
    const matches = val.match(/-?\d+(?:\.\d+)?/g);
    if (matches) {
      for (const m of matches) {
        const parsed = Number(m);
        if (Number.isFinite(parsed)) out.push(parsed);
      }
    }
    return out;
  }
  if (Array.isArray(val)) {
    for (const item of val) extractNumbersFromUnknown(item, out);
    return out;
  }
  if (val && typeof val === 'object') {
    for (const v of Object.values(val as Record<string, unknown>)) {
      extractNumbersFromUnknown(v, out);
    }
  }
  return out;
}

function isNumberSupportedInEvidence(candidate: number, evidenceNumbers: number[]): boolean {
  for (const ev of evidenceNumbers) {
    if (Math.abs(ev - candidate) <= Math.max(0.015, Math.abs(ev) * 0.02)) {
      return true;
    }
  }
  return false;
}

const CAUSAL_CLAIM_PATTERN = /\b(causes?|caused|causing|proves?|proved|directly drives?|solely responsible for)\b/i;

export function verifyAiInvestigationResponse(
  rawText: string,
  toolOutcomes: ToolInvocationOutcome[]
): {
  verifiedSummary: string | null;
  verifiedClaims: InvestigationConclusion[];
  rejectedClaims: Array<{ claim: string; reason: string }>;
} {
  const succeededTools = toolOutcomes.filter((o) => o.status === 'succeeded');
  const succeededToolNames = new Set(succeededTools.map((o) => o.toolName));
  const evidenceNumbers = extractNumbersFromUnknown(
    succeededTools.map((o) => ({ input: o.input, output: o.output }))
  );

  // Strip optional markdown JSON fencing
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsedObj: {
    summary?: unknown;
    findings?: Array<{
      claim?: unknown;
      evidenceTool?: unknown;
      provenance?: unknown;
      nonCausal?: unknown;
    }>;
  } | null = null;
  if (cleaned.startsWith('{')) {
    try {
      parsedObj = JSON.parse(cleaned) as typeof parsedObj;
    } catch {
      parsedObj = null;
    }
  }

  const verifiedClaims: InvestigationConclusion[] = [];
  const rejectedClaims: Array<{ claim: string; reason: string }> = [];

  if (parsedObj && Array.isArray(parsedObj.findings)) {
    for (const f of parsedObj.findings) {
      const claimText = typeof f.claim === 'string' ? f.claim.trim() : '';
      const toolRef = typeof f.evidenceTool === 'string' ? f.evidenceTool.trim() : '';
      if (!claimText) continue;

      if (!toolRef || !succeededToolNames.has(toolRef)) {
        rejectedClaims.push({
          claim: claimText,
          reason: `Referenced evidenceTool "${toolRef || 'none'}" was not executed or did not succeed.`
        });
        continue;
      }

      const citedNums = extractNumbersFromUnknown(claimText);
      const unsupportedNum = citedNums.find((n) => !isNumberSupportedInEvidence(n, evidenceNumbers));
      if (unsupportedNum !== undefined) {
        rejectedClaims.push({
          claim: claimText,
          reason: `Cited numeric value ${unsupportedNum} does not match recorded tool evidence.`
        });
        continue;
      }

      if (CAUSAL_CLAIM_PATTERN.test(claimText)) {
        rejectedClaims.push({
          claim: claimText,
          reason: 'Rejected unwarranted causal conclusion inferred from observational/correlational outputs.'
        });
        continue;
      }

      verifiedClaims.push({
        claim: claimText,
        provenance: 'AI_INTERPRETATION',
        confidence: 'medium',
        nonCausal: true,
        supportingNodeRefs: [toolRef]
      });
    }
  }

  const candidateSummary =
    parsedObj && typeof parsedObj.summary === 'string'
      ? parsedObj.summary.trim()
      : !parsedObj
        ? cleaned
        : '';

  if (!candidateSummary) {
    return { verifiedSummary: null, verifiedClaims, rejectedClaims };
  }

  const summaryNums = extractNumbersFromUnknown(candidateSummary);
  const badSummaryNum = summaryNums.find((n) => !isNumberSupportedInEvidence(n, evidenceNumbers));
  if (badSummaryNum !== undefined) {
    rejectedClaims.push({
      claim: candidateSummary.slice(0, 200),
      reason: `AI summary contained unsupported numeric value ${badSummaryNum}.`
    });
    return { verifiedSummary: null, verifiedClaims, rejectedClaims };
  }

  if (CAUSAL_CLAIM_PATTERN.test(candidateSummary)) {
    rejectedClaims.push({
      claim: candidateSummary.slice(0, 200),
      reason: 'AI summary made an unverified causal claim and was withheld.'
    });
    return { verifiedSummary: null, verifiedClaims, rejectedClaims };
  }

  return {
    verifiedSummary: candidateSummary.slice(0, 3000),
    verifiedClaims,
    rejectedClaims
  };
}

async function runDefaultGeminiFunctionCallingOrchestrator(params: {
  question: string;
  targetType: 'dataset' | 'video' | 'playback_session' | 'project';
  targetId: string | null;
  availableContext: {
    datasetIds: string[];
    videoAssetIds: string[];
    suggestedTargetColumn?: unknown;
    suggestedGroupColumn?: unknown;
  };
  executeTool: (name: string, args: Record<string, unknown>) => Promise<ToolInvocationOutcome>;
  signal: AbortSignal;
}): Promise<{ modelUsed: string; rawText: string } | null> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key.startsWith('your_')) {
    return null;
  }

  const modelName = process.env.GEMINI_MODEL?.trim() || 'gemini-1.5-flash';
  const genAI = new GoogleGenerativeAI(key);
  const model = genAI.getGenerativeModel({
    model: modelName,
    tools: [{ functionDeclarations: INVESTIGATOR_TOOL_DECLARATIONS }]
  });
  const chat = model.startChat();

  let promptText = [
    'You are StudioPulse AI Investigator.',
    'RULES: Call tools first to inspect real data. NEVER invent numbers or metrics. NEVER claim causation from correlation alone.',
    'Return ONLY JSON matching: {"summary":"...","findings":[{"claim":"...","evidenceTool":"<toolName>","nonCausal":true}]}.',
    `Question: ${params.question}`,
    `Target: ${params.targetType} ${params.targetId ?? ''}`,
    `Available datasetIds: ${JSON.stringify(params.availableContext.datasetIds)}`,
    `Available videoAssetIds: ${JSON.stringify(params.availableContext.videoAssetIds)}`
  ].join('\n');

  let totalToolCalls = 0;
  for (let turn = 0; turn < 4; turn += 1) {
    if (params.signal.aborted) {
      throw new Error('Gemini investigation timed out.');
    }
    const resp = await chat.sendMessage(promptText);
    const fnCalls = resp.response.functionCalls();
    if (!fnCalls || fnCalls.length === 0) {
      const rawText = resp.response.text()?.trim() ?? '';
      return { modelUsed: modelName, rawText };
    }

    const functionResponses: Array<{
      functionResponse: { name: string; response: Record<string, unknown> };
    }> = [];
    for (const call of fnCalls) {
      if (totalToolCalls >= 8) break;
      totalToolCalls += 1;
      const args =
        call.args && typeof call.args === 'object' && !Array.isArray(call.args)
          ? (call.args as Record<string, unknown>)
          : {};
      const outcome = await params.executeTool(call.name, args);
      functionResponses.push({
        functionResponse: {
          name: call.name,
          response: outcome as unknown as Record<string, unknown>
        }
      });
    }

    if (functionResponses.length === 0) break;
    // Send structured tool responses on next turn
    const followUp = await chat.sendMessage(functionResponses);
    const moreCalls = followUp.response.functionCalls();
    if (!moreCalls || moreCalls.length === 0) {
      return { modelUsed: modelName, rawText: followUp.response.text()?.trim() ?? '' };
    }
    promptText =
      'Continue only if needed, otherwise return final verified JSON {"summary":..., "findings":[...]} with exact numbers from tool outputs.';
  }

  return null;
}

function synthesizeHypothesesAndConclusions(
  question: string,
  outcomes: ToolInvocationOutcome[]
): {
  summary: string;
  hypotheses: InvestigationHypothesis[];
  conclusions: InvestigationConclusion[];
  unknowns: string[];
} {
  const hypotheses: InvestigationHypothesis[] = [];
  const conclusions: InvestigationConclusion[] = [];
  const unknowns: string[] = [];

  const corrOut = outcomes.find((o) => o.toolName === 'compute_correlations' && o.status === 'succeeded');
  const regOut = outcomes.find((o) => o.toolName === 'fit_regression' && o.status === 'succeeded');
  const hypOut = outcomes.find((o) => o.toolName === 'test_hypothesis' && o.status === 'succeeded');
  const anomOut = outcomes.find((o) => o.toolName === 'detect_anomalies' && o.status === 'succeeded');
  const vidOut = outcomes.find((o) => o.toolName === 'inspect_video_intelligence' && o.status === 'succeeded');

  if (corrOut) {
    const pairs = (corrOut.output.topPairs as Array<{ columnA: string; columnB: string; pearsonR: number; pearsonPValue: number }> | undefined) ?? [];
    const top = pairs[0];
    if (top) {
      const strong = Math.abs(top.pearsonR) >= 0.5 && top.pearsonPValue < 0.05;
      hypotheses.push({
        id: 'hyp-corr-1',
        statement: `Significant statistical association exists between "${top.columnA}" and "${top.columnB}".`,
        status: strong ? 'supported' : 'inconclusive',
        provenance: 'CALCULATED_METRIC',
        evidenceTool: 'compute_correlations',
        rationale: `Measured Pearson r=${top.pearsonR} (p=${top.pearsonPValue}). Correlation is non-causal.`
      });
      conclusions.push({
        claim: `Strongest linear pair: ${top.columnA} ↔ ${top.columnB} (r=${top.pearsonR}, p=${top.pearsonPValue}).`,
        provenance: 'CALCULATED_METRIC',
        confidence: strong ? 'high' : 'medium',
        nonCausal: true,
        supportingNodeRefs: ['compute_correlations']
      });
    }
  }

  if (regOut && !regOut.output.skipped) {
    const rSq = Number(regOut.output.rSquared ?? 0);
    const adjRSq = Number(regOut.output.adjustedRSquared ?? 0);
    const fP = Number(regOut.output.fPValue ?? 1);
    hypotheses.push({
      id: 'hyp-ols-1',
      statement: `Linear predictors explain variance in target "${String(regOut.output.targetColumn)}".`,
      status: rSq >= 0.4 && fP < 0.05 ? 'supported' : rSq < 0.15 ? 'rejected' : 'inconclusive',
      provenance: 'ANALYTICAL_INFERENCE',
      evidenceTool: 'fit_regression',
      rationale: `OLS R²=${rSq.toFixed(4)}, Adjusted R²=${adjRSq.toFixed(4)}, overall F p=${fP.toExponential(3)}.`
    });
  }

  if (hypOut && !hypOut.output.skipped) {
    const pVal = Number(hypOut.output.pValue ?? 1);
    const sig = Boolean(hypOut.output.significantAt05);
    hypotheses.push({
      id: 'hyp-group-diff',
      statement: `Between-group difference across "${String(hypOut.output.groupColumn)}" for "${String(hypOut.output.valueColumn)}" exceeds random variation.`,
      status: sig ? 'supported' : 'rejected',
      provenance: 'CALCULATED_METRIC',
      evidenceTool: 'test_hypothesis',
      rationale: `${String(hypOut.output.test)} yielded p=${pVal.toExponential(3)} (${sig ? 'significant at α=0.05' : 'not significant at α=0.05'}).`
    });
  }

  if (anomOut) {
    const cnt = Number(anomOut.output.anomalyCount ?? 0);
    conclusions.push({
      claim: `Detected ${cnt} statistical outlier(s) in column "${String(anomOut.output.column)}".`,
      provenance: 'ANALYTICAL_INFERENCE',
      confidence: cnt > 0 ? 'high' : 'medium',
      nonCausal: true,
      supportingNodeRefs: ['detect_anomalies']
    });
  }

  if (vidOut) {
    const sessions = (vidOut.output.playbackSessions as Array<{ title: string; stability_score: number | null; rebuffer_ratio: number | null }> | undefined) ?? [];
    if (sessions.length > 0) {
      conclusions.push({
        claim: `Observed ${sessions.length} project playback session(s); latest "${sessions[0].title}" stability=${sessions[0].stability_score ?? 'N/A'}, rebufferRatio=${sessions[0].rebuffer_ratio ?? 'N/A'}.`,
        provenance: 'OBSERVED_EVIDENCE',
        confidence: 'high',
        nonCausal: true,
        supportingNodeRefs: ['inspect_video_intelligence']
      });
    }
  }

  unknowns.push('Observational metrics cannot isolate unmeasured confounders or causal direction without controlled A/B experimentation.');

  const summary =
    conclusions.length > 0
      ? `Investigation for "${question}": ${conclusions.map((c) => c.claim).join(' ')}`
      : `Completed ${outcomes.length} tool step(s) for "${question}", with insufficient complete observations for strong statistical conclusions.`;

  return { summary, hypotheses, conclusions, unknowns };
}

export interface ExecuteProjectInvestigationParams {
  db: PostgresDatabase;
  storage: ObjectStorageProvider;
  userId: string;
  projectId: string;
  question: string;
  targetType?: 'dataset' | 'video' | 'playback_session' | 'project';
  targetId?: string | null;
  title?: string;
  targetColumn?: unknown;
  groupColumn?: unknown;
  correlationId?: string;
  geminiOrchestrator?: GeminiToolCallOrchestrator;
}

export async function executeProjectInvestigation(params: ExecuteProjectInvestigationParams) {
  const question = params.question.trim().slice(0, 600);
  if (question.length < 3) {
    throw new ApiError(400, 'INVALID_QUESTION', 'Investigation question is required (min 3 chars).');
  }
  const targetType = params.targetType ?? 'dataset';
  const targetId = params.targetId ?? null;
  const title =
    typeof params.title === 'string' && params.title.trim()
      ? params.title.trim().slice(0, 160)
      : question.slice(0, 100);

  const registry = new ControlledToolRegistry();
  const outcomes: ToolInvocationOutcome[] = [];

  // Phase 1 (Short Read Transaction): Authorize role and collect candidate project assets cleanly
  const availableContext = await params.db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      await assertProjectRole(client, params.projectId, ['OWNER', 'ADMIN', 'ANALYST']);
      const dsRows = await client.query<{ id: string }>(
        'SELECT id FROM datasets WHERE project_id = $1 ORDER BY created_at DESC LIMIT 10',
        [params.projectId]
      );
      const vidRows = await client.query<{ id: string }>(
        'SELECT id FROM video_assets WHERE project_id = $1 ORDER BY created_at DESC LIMIT 10',
        [params.projectId]
      );
      return {
        datasetIds: dsRows.rows.map((r) => r.id),
        videoAssetIds: vidRows.rows.map((r) => r.id),
        suggestedTargetColumn: params.targetColumn,
        suggestedGroupColumn: params.groupColumn
      };
    },
    { correlationId: params.correlationId }
  );

  // Per-tool executor opens and closes a dedicated short transaction per call so no DB lock is held during LLM latency
  const executeAuthorizedTool = async (
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<ToolInvocationOutcome> => {
    if (outcomes.length >= 10) {
      return {
        toolName,
        input: args,
        status: 'failed',
        durationMs: 0,
        provenance: 'OBSERVED_EVIDENCE',
        output: {},
        errorMessage: 'Exceeded maximum allowed tool invocations per investigation (10).'
      };
    }
    const outcome = await params.db.withTenantTransaction(
      { userId: params.userId },
      async (client) => {
        await assertProjectRole(client, params.projectId, ['OWNER', 'ADMIN', 'ANALYST']);
        return registry.executeTool(
          { client, projectId: params.projectId, storage: params.storage },
          toolName,
          args,
          8_000,
          signal
        );
      },
      { correlationId: params.correlationId }
    );
    outcomes.push(outcome);
    return outcome;
  };

  // Phase 2 (Outside PostgreSQL Transactions): External Gemini function calling or deterministic tool execution
  const abortController = new AbortController();
  const overallTimer = setTimeout(() => abortController.abort(), 20_000);
  let modelUsed = 'deterministic_tool_synthesis_v1';
  let rawAiText: string | null = null;
  let geminiFailureNote: string | null = null;

  try {
    const orchestrator = params.geminiOrchestrator ?? runDefaultGeminiFunctionCallingOrchestrator;
    const aiResp = await orchestrator({
      question,
      targetType,
      targetId,
      availableContext,
      executeTool: (name, args) => executeAuthorizedTool(name, args, abortController.signal),
      signal: abortController.signal
    });
    if (aiResp) {
      modelUsed = aiResp.modelUsed;
      rawAiText = aiResp.rawText;
    }
  } catch (err) {
    geminiFailureNote = err instanceof Error ? err.message : 'External AI orchestration failed.';
  } finally {
    clearTimeout(overallTimer);
  }

  // Fallback / baseline tool execution if Gemini wasn't configured or invoked zero tools
  if (outcomes.length === 0) {
    let datasetIdToUse = targetType === 'dataset' ? targetId : null;
    if (!datasetIdToUse && targetType === 'project') {
      datasetIdToUse = availableContext.datasetIds[0] ?? null;
    }

    await params.db.withTenantTransaction(
      { userId: params.userId },
      async (client) => {
        await assertProjectRole(client, params.projectId, ['OWNER', 'ADMIN', 'ANALYST']);
        const toolCtx = { client, projectId: params.projectId, storage: params.storage };

        if (datasetIdToUse) {
          outcomes.push(
            await registry.executeTool(toolCtx, 'profile_dataset', { datasetId: datasetIdToUse })
          );
          outcomes.push(
            await registry.executeTool(toolCtx, 'compute_correlations', { datasetId: datasetIdToUse })
          );
          outcomes.push(
            await registry.executeTool(toolCtx, 'detect_anomalies', {
              datasetId: datasetIdToUse,
              column: params.targetColumn
            })
          );
          outcomes.push(
            await registry.executeTool(toolCtx, 'fit_regression', {
              datasetId: datasetIdToUse,
              targetColumn: params.targetColumn
            })
          );
          outcomes.push(
            await registry.executeTool(toolCtx, 'test_hypothesis', {
              datasetId: datasetIdToUse,
              groupColumn: params.groupColumn,
              valueColumn: params.targetColumn
            })
          );
        }

        if (targetType === 'video' || targetType === 'playback_session' || targetType === 'project') {
          outcomes.push(
            await registry.executeTool(toolCtx, 'inspect_video_intelligence', {
              videoAssetId: targetType === 'video' ? targetId : undefined
            })
          );
        }
      },
      { correlationId: params.correlationId }
    );
  }

  const synth = synthesizeHypothesesAndConclusions(question, outcomes);
  const aiVerification = rawAiText
    ? verifyAiInvestigationResponse(rawAiText, outcomes)
    : { verifiedSummary: null, verifiedClaims: [], rejectedClaims: [] };

  const allConclusions = [...synth.conclusions, ...aiVerification.verifiedClaims];
  const allUnknowns = [...synth.unknowns];
  if (geminiFailureNote) {
    allUnknowns.push(`External LLM fallback reason: ${geminiFailureNote}`);
  }
  for (const rej of aiVerification.rejectedClaims) {
    allUnknowns.push(`Unverified AI claim filtered (${rej.reason})`);
  }

  const finalSummary = aiVerification.verifiedSummary
    ? `${synth.summary}\n\n[Verified AI Interpretation]: ${aiVerification.verifiedSummary}`
    : synth.summary;

  // Phase 3 (Short Write Transaction): Persist investigation, tool invocations & evidence DAG cleanly
  return params.db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      await assertProjectRole(client, params.projectId, ['OWNER', 'ADMIN', 'ANALYST']);

      const invId = crypto.randomUUID();
      const invIns = await client.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO investigations
           (id, project_id, created_by_user_id, title, question, target_type, target_id,
            status, model_used, summary, hypotheses_json, conclusions_json, unknowns_json,
            correlation_id, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'completed', $8, $9, $10::jsonb, $11::jsonb, $12::jsonb, $13, NOW())
         RETURNING id, created_at`,
        [
          invId,
          params.projectId,
          params.userId,
          title,
          question,
          targetType,
          targetId,
          modelUsed,
          finalSummary,
          JSON.stringify(synth.hypotheses),
          JSON.stringify(allConclusions),
          JSON.stringify(allUnknowns),
          params.correlationId ?? null
        ]
      );

      const scopeRefId = targetId ?? invId;
      const createdNodeIds: string[] = [];
      for (let i = 0; i < outcomes.length; i += 1) {
        const out = outcomes[i];
        await client.query(
          `INSERT INTO tool_invocations
             (investigation_id, project_id, sequence_index, tool_name, input_json, output_json, status, duration_ms, error_message)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9)`,
          [
            invId,
            params.projectId,
            i,
            out.toolName,
            JSON.stringify(out.input ?? { targetId }),
            JSON.stringify(out.output),
            out.status,
            out.durationMs,
            out.errorMessage ?? null
          ]
        );

        const nodeId = crypto.randomUUID();
        await client.query(
          `INSERT INTO evidence_nodes
             (id, project_id, scope_type, scope_ref_id, evidence_type, source_ref, label, summary, provenance, confidence, metadata_json)
           VALUES ($1, $2, 'investigation', $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
          [
            nodeId,
            params.projectId,
            invId,
            out.toolName,
            `${invId}:${i}`,
            `${out.toolName} (${out.status})`,
            JSON.stringify(out.output).slice(0, 300),
            out.provenance,
            out.status === 'succeeded' ? 0.9 : 0.2,
            JSON.stringify({ scopeRefId, toolOutput: out.output })
          ]
        );
        createdNodeIds.push(nodeId);
      }

      const synthNodeId = crypto.randomUUID();
      await client.query(
        `INSERT INTO evidence_nodes
           (id, project_id, scope_type, scope_ref_id, evidence_type, source_ref, label, summary, provenance, confidence, metadata_json)
         VALUES ($1, $2, 'investigation', $3, 'investigation_conclusion', $4, $5, $6, $7, $8, $9::jsonb)`,
        [
          synthNodeId,
          params.projectId,
          invId,
          invId,
          'Evidence-Grounded Investigation Conclusion',
          finalSummary.slice(0, 400),
          aiVerification.verifiedSummary ? 'AI_INTERPRETATION' : 'ANALYTICAL_INFERENCE',
          0.85,
          JSON.stringify({ conclusions: allConclusions, rejectedAiClaims: aiVerification.rejectedClaims })
        ]
      );

      for (const srcId of createdNodeIds) {
        await client.query(
          `INSERT INTO evidence_edges
             (project_id, source_node_id, target_node_id, relationship_type, provenance, non_causal)
           VALUES ($1, $2, $3, 'supports_conclusion', 'ANALYTICAL_INFERENCE', TRUE)`,
          [params.projectId, srcId, synthNodeId]
        );
      }

      return {
        id: invIns.rows[0].id,
        projectId: params.projectId,
        title,
        question,
        targetType,
        targetId,
        status: 'completed',
        modelUsed,
        summary: finalSummary,
        hypotheses: synth.hypotheses,
        conclusions: allConclusions,
        unknowns: allUnknowns,
        rejectedAiClaims: aiVerification.rejectedClaims,
        toolInvocations: outcomes,
        evidenceNodeCount: createdNodeIds.length + 1,
        evidenceEdgeCount: createdNodeIds.length,
        createdAt: toIso(invIns.rows[0].created_at)
      };
    },
    { correlationId: params.correlationId }
  );
}

export async function handleCreateInvestigation(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: InvestigatorServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const storage = deps.storage ?? resolveActiveObjectStorageProvider();
    const identity = await requireAuth(req, ctx, db, true);

    const projectId = parseUuid(ctx.body.projectId, 'projectId');
    const question =
      typeof ctx.body.question === 'string' && ctx.body.question.trim().length >= 3
        ? ctx.body.question.trim().slice(0, 600)
        : '';
    if (!question) {
      throw new ApiError(400, 'INVALID_QUESTION', 'Investigation question is required (min 3 chars).');
    }

    const targetType = (
      typeof ctx.body.targetType === 'string' ? ctx.body.targetType.trim() : 'dataset'
    ) as 'dataset' | 'video' | 'playback_session' | 'project';
    if (!['dataset', 'video', 'playback_session', 'project'].includes(targetType)) {
      throw new ApiError(400, 'INVALID_TARGET_TYPE', 'targetType must be dataset, video, playback_session, or project.');
    }
    const targetId = ctx.body.targetId ? parseUuid(ctx.body.targetId, 'targetId') : null;
    const title =
      typeof ctx.body.title === 'string' && ctx.body.title.trim()
        ? ctx.body.title.trim().slice(0, 160)
        : question.slice(0, 100);

    const persisted = await executeProjectInvestigation({
      db,
      storage,
      userId: identity.userId,
      projectId,
      question,
      targetType,
      targetId,
      title,
      targetColumn: ctx.body.targetColumn,
      groupColumn: ctx.body.groupColumn,
      correlationId: ctx.requestId,
      geminiOrchestrator: deps.geminiOrchestrator
    });

    return { status: 201, body: { investigation: persisted } };
  } catch (err) {
    mapKnownInvestigatorError(err);
  }
}

export async function handleListInvestigations(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: InvestigatorServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const rawProjectId = Array.isArray(ctx.query.projectId) ? ctx.query.projectId[0] : ctx.query.projectId;
    const projectId = rawProjectId ? parseUuid(rawProjectId, 'projectId') : null;

    const investigations = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const res = await client.query<{
          id: string;
          project_id: string;
          title: string;
          question: string;
          target_type: string;
          target_id: string | null;
          status: string;
          model_used: string | null;
          summary: string | null;
          hypotheses_json: unknown[];
          conclusions_json: unknown[];
          created_at: Date | string;
        }>(
          `SELECT id, project_id, title, question, target_type, target_id, status,
                  model_used, summary, hypotheses_json, conclusions_json, created_at
           FROM investigations
           WHERE ($1::uuid IS NULL OR project_id = $1::uuid)
           ORDER BY created_at DESC LIMIT 30`,
          [projectId]
        );
        return res.rows.map((r) => ({
          id: r.id,
          projectId: r.project_id,
          title: r.title,
          question: r.question,
          targetType: r.target_type,
          targetId: r.target_id,
          status: r.status,
          modelUsed: r.model_used,
          summary: r.summary,
          hypotheses: r.hypotheses_json,
          conclusions: r.conclusions_json,
          createdAt: toIso(r.created_at)
        }));
      },
      { correlationId: ctx.requestId }
    );

    return { status: 200, body: { investigations } };
  } catch (err) {
    mapKnownInvestigatorError(err);
  }
}

export async function handleGetInvestigation(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: InvestigatorServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await requireAuth(req, ctx, db, false);
    const investigationId = parseUuid(ctx.query.id, 'investigationId');

    const detail = await runInAuthenticatedTenantTransaction(
      db,
      identity,
      async (client) => {
        const invRes = await client.query<{
          id: string;
          project_id: string;
          title: string;
          question: string;
          target_type: string;
          target_id: string | null;
          status: string;
          model_used: string | null;
          summary: string | null;
          hypotheses_json: unknown[];
          conclusions_json: unknown[];
          unknowns_json: string[];
          created_at: Date | string;
        }>('SELECT * FROM investigations WHERE id = $1', [investigationId]);
        const inv = invRes.rows[0];
        if (!inv) return null;

        const tools = await client.query(
          'SELECT id, sequence_index, tool_name, status, duration_ms, output_json, error_message FROM tool_invocations WHERE investigation_id = $1 ORDER BY sequence_index ASC',
          [inv.id]
        );
        const nodes = await client.query(
          'SELECT id, evidence_type, source_ref, label, summary, provenance, confidence FROM evidence_nodes WHERE scope_ref_id = $1 ORDER BY created_at ASC',
          [inv.id]
        );
        const edges = await client.query(
          'SELECT id, source_node_id, target_node_id, relationship_type, provenance, non_causal FROM evidence_edges WHERE project_id = $1 AND source_node_id = ANY($2::uuid[])',
          [inv.project_id, nodes.rows.map((n) => n.id)]
        );

        return {
          id: inv.id,
          projectId: inv.project_id,
          title: inv.title,
          question: inv.question,
          targetType: inv.target_type,
          targetId: inv.target_id,
          status: inv.status,
          modelUsed: inv.model_used,
          summary: inv.summary,
          hypotheses: inv.hypotheses_json,
          conclusions: inv.conclusions_json,
          unknowns: inv.unknowns_json,
          toolInvocations: tools.rows,
          evidenceNodes: nodes.rows,
          evidenceEdges: edges.rows,
          createdAt: toIso(inv.created_at)
        };
      },
      { correlationId: ctx.requestId }
    );

    if (!detail) throw new ApiError(404, 'INVESTIGATION_NOT_FOUND', 'Investigation not found.');
    return { status: 200, body: { investigation: detail } };
  } catch (err) {
    mapKnownInvestigatorError(err);
  }
}
