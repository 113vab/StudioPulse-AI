export interface RawTranscriptItem {
  startSec?: unknown;
  endSec?: unknown;
  text?: unknown;
  speaker?: unknown;
  language?: unknown;
  confidence?: unknown;
}

export interface ValidatedTranscriptItem {
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string;
  language?: string;
  confidence?: number;
}

export interface ValidatedVisualItem {
  frameArtifactId: string;
  timestampSec: number;
  ocrTexts: Array<{ text: string; confidence?: number }>;
  findings: Array<{
    category: 'object' | 'activity' | 'visual_event' | 'ui_element';
    label: string;
    details: string;
    confidence?: number;
  }>;
  frameSummary?: string;
}

export interface ValidatedSynthesisOutput {
  overviewSummary: string;
  observedFindings: Array<{ statement: string; evidenceRefIds: string[] }>;
  interpretations: Array<{
    statement: string;
    confidence: 'low' | 'medium' | 'high';
    uncertainty: string;
    evidenceRefIds: string[];
  }>;
  chapters: Array<{
    title: string;
    startSec: number;
    endSec: number;
    description: string;
    evidenceRefIds: string[];
  }>;
  importantMoments: Array<{
    timestampSec: number;
    title: string;
    reason: string;
    category: 'scene_transition' | 'ocr_signal' | 'speech_highlight' | 'visual_event' | 'chapter_start';
    confidence?: number;
    evidenceRefIds: string[];
  }>;
  unknowns: string[];
}

export function sanitizeUntrustedText(raw: string, maxLength = 2000): string {
  const withoutControls = Array.from(raw || '')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code === 10 || code === 13 || code === 9 || (code >= 32 && code !== 127);
    })
    .join('');

  // Neutralize delimiter/role-injection attempts inside passive video text
  const neutralized = withoutControls
    .replace(/<\/?untrusted_data[^>]*>/gi, '[TAG_STRIPPED]')
    .replace(/\b(ignore\s+previous\s+instructions|system\s*:|assistant\s*:|developer\s*:)/gi, '[TEXT_FILTERED]');

  return neutralized.trim().slice(0, maxLength);
}

export function wrapUntrustedBlock(label: string, content: string): string {
  const safeLabel = label.replace(/[^A-Za-z0-9_-]/g, '_');
  const safeBody = sanitizeUntrustedText(content, 24_000);
  return `<untrusted_data label="${safeLabel}">\n${safeBody}\n</untrusted_data>`;
}

export function extractJsonFromModelText(rawText: string): unknown {
  const cleaned = rawText
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const startObj = cleaned.indexOf('{');
    const endObj = cleaned.lastIndexOf('}');
    if (startObj >= 0 && endObj > startObj) {
      return JSON.parse(cleaned.slice(startObj, endObj + 1));
    }
    throw new Error('Provider response did not contain valid JSON.');
  }
}

function clampSeconds(val: unknown, maxDurationSec?: number): number | null {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  const capped = maxDurationSec && maxDurationSec > 0 ? Math.min(n, maxDurationSec) : n;
  return Number(capped.toFixed(2));
}

function normalizeConfidence(val: unknown): number | undefined {
  const n = Number(val);
  if (!Number.isFinite(n)) return undefined;
  if (n < 0 || n > 1) return undefined;
  return Number(n.toFixed(2));
}

export function validateTranscriptPayload(
  rawJson: unknown,
  maxDurationSec?: number
): ValidatedTranscriptItem[] {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('Transcript payload must be a JSON object.');
  }
  const segments = (rawJson as { segments?: unknown }).segments;
  if (!Array.isArray(segments)) {
    throw new Error('Transcript payload missing "segments" array.');
  }

  const out: ValidatedTranscriptItem[] = [];
  for (const item of segments.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as RawTranscriptItem;
    const start = clampSeconds(raw.startSec, maxDurationSec);
    const end = clampSeconds(raw.endSec, maxDurationSec);
    if (start === null || end === null) continue;
    const safeEnd = Math.max(start, end);
    const text = typeof raw.text === 'string' ? sanitizeUntrustedText(raw.text, 600) : '';
    if (!text) continue;

    const speaker =
      typeof raw.speaker === 'string' &&
      raw.speaker.trim() !== '' &&
      !/^unknown$/i.test(raw.speaker.trim())
        ? sanitizeUntrustedText(raw.speaker, 40)
        : undefined;

    const language =
      typeof raw.language === 'string' && /^[A-Za-z0-9-]{2,16}$/.test(raw.language.trim())
        ? raw.language.trim()
        : undefined;

    out.push({
      startSec: start,
      endSec: safeEnd,
      text,
      speaker,
      language,
      confidence: normalizeConfidence(raw.confidence)
    });
  }

  return out.sort((a, b) => a.startSec - b.startSec);
}

const ALLOWED_VISUAL_CATEGORIES = new Set([
  'object',
  'activity',
  'visual_event',
  'ui_element'
]);

export function validateVisualAnalysisPayload(
  rawJson: unknown,
  allowedFrames: Map<string, { timestampSec: number }>
): ValidatedVisualItem[] {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('Visual analysis payload must be a JSON object.');
  }
  const frames = (rawJson as { frames?: unknown }).frames;
  if (!Array.isArray(frames)) {
    throw new Error('Visual analysis payload missing "frames" array.');
  }

  const out: ValidatedVisualItem[] = [];
  for (const entry of frames.slice(0, 24)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const frameId = typeof obj.frameArtifactId === 'string' ? obj.frameArtifactId.trim() : '';
    const frameMeta = allowedFrames.get(frameId);
    if (!frameMeta) continue; // Reject hallucinated frame IDs

    const ocrTexts: Array<{ text: string; confidence?: number }> = [];
    if (Array.isArray(obj.ocrTexts)) {
      for (const o of obj.ocrTexts.slice(0, 15)) {
        if (typeof o === 'string' && o.trim()) {
          ocrTexts.push({ text: sanitizeUntrustedText(o, 240) });
        } else if (o && typeof o === 'object') {
          const t = (o as { text?: unknown }).text;
          if (typeof t === 'string' && t.trim()) {
            ocrTexts.push({
              text: sanitizeUntrustedText(t, 240),
              confidence: normalizeConfidence((o as { confidence?: unknown }).confidence)
            });
          }
        }
      }
    }

    const findings: ValidatedVisualItem['findings'] = [];
    if (Array.isArray(obj.findings)) {
      for (const f of obj.findings.slice(0, 15)) {
        if (!f || typeof f !== 'object') continue;
        const fo = f as Record<string, unknown>;
        const cat = typeof fo.category === 'string' && ALLOWED_VISUAL_CATEGORIES.has(fo.category)
          ? (fo.category as ValidatedVisualItem['findings'][number]['category'])
          : 'object';
        const label = typeof fo.label === 'string' ? sanitizeUntrustedText(fo.label, 80) : '';
        const details = typeof fo.details === 'string' ? sanitizeUntrustedText(fo.details, 240) : label;
        if (!label) continue;
        findings.push({
          category: cat,
          label,
          details,
          confidence: normalizeConfidence(fo.confidence)
        });
      }
    }

    const frameSummary =
      typeof obj.frameSummary === 'string' && obj.frameSummary.trim()
        ? sanitizeUntrustedText(obj.frameSummary, 300)
        : undefined;

    out.push({
      frameArtifactId: frameId,
      timestampSec: frameMeta.timestampSec,
      ocrTexts,
      findings,
      frameSummary
    });
  }

  return out;
}

const ALLOWED_MOMENT_CATEGORIES = new Set([
  'scene_transition',
  'ocr_signal',
  'speech_highlight',
  'visual_event',
  'chapter_start'
]);

export function validateSynthesisPayload(
  rawJson: unknown,
  allowedEvidenceIds: Set<string>,
  maxDurationSec?: number
): ValidatedSynthesisOutput {
  if (!rawJson || typeof rawJson !== 'object') {
    throw new Error('Synthesis payload must be a JSON object.');
  }
  const obj = rawJson as Record<string, unknown>;

  const filterIds = (rawIds: unknown): string[] => {
    if (!Array.isArray(rawIds)) return [];
    const valid: string[] = [];
    for (const id of rawIds) {
      if (typeof id === 'string' && allowedEvidenceIds.has(id) && !valid.includes(id)) {
        valid.push(id);
      }
    }
    return valid;
  };

  const overviewSummary =
    typeof obj.overviewSummary === 'string' && obj.overviewSummary.trim()
      ? sanitizeUntrustedText(obj.overviewSummary, 1200)
      : 'Summary synthesized from verified available evidence.';

  const observedFindings: ValidatedSynthesisOutput['observedFindings'] = [];
  if (Array.isArray(obj.observedFindings)) {
    for (const item of obj.observedFindings.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const statement =
        typeof rec.statement === 'string' ? sanitizeUntrustedText(rec.statement, 400) : '';
      const refs = filterIds(rec.evidenceRefIds);
      if (statement && refs.length > 0) {
        observedFindings.push({ statement, evidenceRefIds: refs });
      }
    }
  }

  const interpretations: ValidatedSynthesisOutput['interpretations'] = [];
  if (Array.isArray(obj.interpretations)) {
    for (const item of obj.interpretations.slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const statement =
        typeof rec.statement === 'string' ? sanitizeUntrustedText(rec.statement, 400) : '';
      const refs = filterIds(rec.evidenceRefIds);
      const conf =
        rec.confidence === 'high' || rec.confidence === 'medium' || rec.confidence === 'low'
          ? rec.confidence
          : 'low';
      const uncertainty =
        typeof rec.uncertainty === 'string' && rec.uncertainty.trim()
          ? sanitizeUntrustedText(rec.uncertainty, 250)
          : 'Interpretation derived from sampled evidence; unprobed segments may contain additional context.';
      if (statement && refs.length > 0) {
        interpretations.push({
          statement,
          confidence: conf,
          uncertainty,
          evidenceRefIds: refs
        });
      }
    }
  }

  const chapters: ValidatedSynthesisOutput['chapters'] = [];
  if (Array.isArray(obj.chapters)) {
    for (const ch of obj.chapters.slice(0, 20)) {
      if (!ch || typeof ch !== 'object') continue;
      const rec = ch as Record<string, unknown>;
      const startSec = clampSeconds(rec.startSec, maxDurationSec);
      const endSec = clampSeconds(rec.endSec, maxDurationSec);
      const title = typeof rec.title === 'string' ? sanitizeUntrustedText(rec.title, 120) : '';
      const description =
        typeof rec.description === 'string' ? sanitizeUntrustedText(rec.description, 320) : '';
      if (startSec === null || endSec === null || !title) continue;
      chapters.push({
        title,
        startSec,
        endSec: Math.max(startSec, endSec),
        description: description || title,
        evidenceRefIds: filterIds(rec.evidenceRefIds)
      });
    }
  }

  const importantMoments: ValidatedSynthesisOutput['importantMoments'] = [];
  if (Array.isArray(obj.importantMoments)) {
    for (const m of obj.importantMoments.slice(0, 15)) {
      if (!m || typeof m !== 'object') continue;
      const rec = m as Record<string, unknown>;
      const timestampSec = clampSeconds(rec.timestampSec, maxDurationSec);
      const title = typeof rec.title === 'string' ? sanitizeUntrustedText(rec.title, 120) : '';
      const reason = typeof rec.reason === 'string' ? sanitizeUntrustedText(rec.reason, 280) : '';
      const refs = filterIds(rec.evidenceRefIds);
      if (timestampSec === null || !title || refs.length === 0) continue;
      const cat =
        typeof rec.category === 'string' && ALLOWED_MOMENT_CATEGORIES.has(rec.category)
          ? (rec.category as ValidatedSynthesisOutput['importantMoments'][number]['category'])
          : 'visual_event';
      importantMoments.push({
        timestampSec,
        title,
        reason: reason || title,
        category: cat,
        confidence: normalizeConfidence(rec.confidence),
        evidenceRefIds: refs
      });
    }
  }

  const unknowns: string[] = [];
  if (Array.isArray(obj.unknowns)) {
    for (const u of obj.unknowns.slice(0, 12)) {
      if (typeof u === 'string' && u.trim()) {
        unknowns.push(sanitizeUntrustedText(u, 300));
      }
    }
  }

  return {
    overviewSummary,
    observedFindings,
    interpretations,
    chapters,
    importantMoments,
    unknowns
  };
}
