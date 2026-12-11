import type { EvidenceGraphQueryResult } from '../../../src/types/evidence.ts';
import type { PlaybackSessionRecord, SessionQoEReport } from '../../../src/types/qoe.ts';
import type {
  AnalysisJobRecord,
  ContentAnalysisRecord,
  ContentEvidenceReference,
  ExtractedArtifact,
  MediaProcessingSummary,
  UploadValidationInfo,
  VideoAssetRecord,
  VideoInspectionResult,
  VideoMetadataRecord,
  VideoSourceType
} from '../../../src/types/video.ts';
import {
  redactPathsAndSecretsInString,
  redactValue
} from '../observability/logger.ts';

const SENSITIVE_PUBLIC_QUERY_PARAMS = new Set([
  'token',
  'sig',
  'signature',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-algorithm',
  'x-amz-date',
  'x-amz-expires',
  'x-amz-signedheaders',
  'x-goog-signature',
  'x-goog-credential',
  'x-goog-algorithm',
  'x-goog-date',
  'x-goog-expires',
  'x-goog-signedheaders',
  'awsaccesskeyid',
  'googleaccessid',
  'policy',
  'key-pair-id',
  'expires',
  'se',
  'sp',
  'sv',
  'sr',
  'st',
  'spr',
  'skoid',
  'sktid',
  'skt',
  'ske',
  'sks',
  'skv',
  'sas',
  'key',
  'apikey',
  'api_key',
  'access_token',
  'refresh_token',
  'auth',
  'secret',
  'password',
  'passwd',
  'credential',
  'session',
  'sessiontoken',
  'session_token',
  'jwt',
  'bearer',
  'hmac',
  'client_secret'
]);

function isSensitiveQueryKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    SENSITIVE_PUBLIC_QUERY_PARAMS.has(lower) ||
    lower.includes('token') ||
    lower.includes('secret') ||
    lower.includes('signature') ||
    lower.includes('credential') ||
    lower.includes('password') ||
    lower.startsWith('x-amz-') ||
    lower.startsWith('x-goog-')
  );
}

export function sanitizePublicUrl(
  rawUrl: string | undefined,
  sourceType?: VideoSourceType
): string | undefined {
  if (!rawUrl || !rawUrl.trim()) return undefined;
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'file:') {
      return '[LOCAL_PATH]';
    }
    parsed.username = '';
    parsed.password = '';
    if (sourceType === 'cloud_storage') {
      // Signed cloud URLs often use provider-specific query parameters; strip all query/hash tokens publicly.
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString();
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (isSensitiveQueryKey(key)) {
        parsed.searchParams.delete(key);
      }
    }
    if (
      parsed.hash &&
      /(?:token|secret|sig|signature|key|password|auth|credential|session)=/i.test(parsed.hash)
    ) {
      parsed.hash = '';
    }
    return parsed.toString();
  } catch {
    return redactPathsAndSecretsInString(trimmed);
  }
}

function sanitizePublicMetadata(
  metadata: VideoMetadataRecord | null
): VideoMetadataRecord | null {
  if (!metadata) return null;
  return {
    ...metadata,
    ...(metadata.title !== undefined
      ? { title: redactPathsAndSecretsInString(metadata.title) }
      : {}),
    ...(metadata.description !== undefined
      ? { description: redactPathsAndSecretsInString(metadata.description) }
      : {}),
    ...(metadata.author !== undefined
      ? { author: redactPathsAndSecretsInString(metadata.author) }
      : {}),
    ...(metadata.thumbnailUrl !== undefined
      ? { thumbnailUrl: sanitizePublicUrl(metadata.thumbnailUrl) }
      : {}),
    ...(metadata.embedUrl !== undefined
      ? { embedUrl: sanitizePublicUrl(metadata.embedUrl) }
      : {}),
    ...(metadata.chapters
      ? {
          chapters: metadata.chapters.map((ch) => ({
            ...ch,
            title: redactPathsAndSecretsInString(ch.title)
          }))
        }
      : {})
  };
}

export function sanitizePublicInspection(
  inspection: VideoInspectionResult
): VideoInspectionResult {
  return {
    ...inspection,
    ...(inspection.normalizedUrl
      ? { normalizedUrl: sanitizePublicUrl(inspection.normalizedUrl, inspection.sourceType) }
      : {}),
    metadata: sanitizePublicMetadata(inspection.metadata),
    limitations: (inspection.limitations || []).map((line) => redactPathsAndSecretsInString(line)),
    warnings: (inspection.warnings || []).map((line) => redactPathsAndSecretsInString(line)),
    unavailableReasons: (inspection.unavailableReasons || []).map((line) =>
      redactPathsAndSecretsInString(line)
    ),
    mediaProcessingStatus: {
      ...inspection.mediaProcessingStatus,
      message: redactPathsAndSecretsInString(inspection.mediaProcessingStatus.message)
    }
  };
}

export type PublicUploadValidationInfo = Omit<UploadValidationInfo, 'storageKey'>;

export function toPublicUploadInfo(
  uploadInfo: UploadValidationInfo
): PublicUploadValidationInfo {
  return {
    originalFilename: redactPathsAndSecretsInString(uploadInfo.originalFilename),
    sanitizedFilename: uploadInfo.sanitizedFilename,
    extension: uploadInfo.extension,
    ...(uploadInfo.declaredMimeType ? { declaredMimeType: uploadInfo.declaredMimeType } : {}),
    detectedMimeType: uploadInfo.detectedMimeType,
    signatureFormat: uploadInfo.signatureFormat,
    majorBrand: uploadInfo.majorBrand,
    compatibleBrands: uploadInfo.compatibleBrands,
    sizeBytes: uploadInfo.sizeBytes,
    sha256: uploadInfo.sha256
  };
}

export type PublicVideoAssetProjection = Omit<VideoAssetRecord, 'uploadInfo'> & {
  uploadInfo?: PublicUploadValidationInfo;
};

export function toPublicVideoAsset(asset: VideoAssetRecord): PublicVideoAssetProjection {
  return {
    id: asset.id,
    sourceType: asset.sourceType,
    ...(asset.externalId ? { externalId: asset.externalId } : {}),
    ...(asset.sourceUrl
      ? { sourceUrl: sanitizePublicUrl(asset.sourceUrl, asset.sourceType) }
      : {}),
    title: redactPathsAndSecretsInString(asset.title),
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
    userConsent: asset.userConsent,
    status: asset.status,
    inspection: sanitizePublicInspection(asset.inspection),
    ...(asset.uploadInfo ? { uploadInfo: toPublicUploadInfo(asset.uploadInfo) } : {}),
    ...(asset.latestJobId ? { latestJobId: asset.latestJobId } : {}),
    ...(asset.probedMetadata !== undefined ? { probedMetadata: asset.probedMetadata } : {})
  };
}

export type PublicSessionSummaryProjection = Omit<PlaybackSessionRecord, 'sourceUrl'>;

export function toPublicSessionSummary(
  session: PlaybackSessionRecord
): PublicSessionSummaryProjection {
  return {
    id: session.id,
    ...(session.videoId ? { videoId: session.videoId } : {}),
    sourceType: session.sourceType,
    title: redactPathsAndSecretsInString(session.title),
    isLive: session.isLive,
    ...(session.mediaDurationSec !== undefined
      ? { mediaDurationSec: session.mediaDurationSec }
      : {}),
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.endedAt ? { endedAt: session.endedAt } : {}),
    eventCount: session.eventCount,
    deduplicatedEventCount: session.deduplicatedEventCount,
    telemetryCapabilities: session.telemetryCapabilities
  };
}

export function toSanitizedOwnedSession(session: PlaybackSessionRecord): PlaybackSessionRecord {
  return {
    ...session,
    ...(session.sourceUrl
      ? { sourceUrl: sanitizePublicUrl(session.sourceUrl, session.sourceType) }
      : {}),
    title: redactPathsAndSecretsInString(session.title)
  };
}

export type PublicExtractedArtifact = Omit<ExtractedArtifact, 'storageKey'>;

function toPublicExtractedArtifact(art: ExtractedArtifact): PublicExtractedArtifact {
  return {
    id: art.id,
    kind: art.kind,
    mimeType: art.mimeType,
    sizeBytes: art.sizeBytes,
    ...(art.timestampSec !== undefined ? { timestampSec: art.timestampSec } : {}),
    sha256: art.sha256,
    createdAt: art.createdAt
  };
}

export type PublicMediaProcessingSummary = Omit<
  MediaProcessingSummary,
  'audioArtifact' | 'keyframes' | 'sceneFrames'
> & {
  audioArtifact?: PublicExtractedArtifact;
  keyframes: PublicExtractedArtifact[];
  sceneFrames: PublicExtractedArtifact[];
};

function toPublicMediaSummary(summary: MediaProcessingSummary): PublicMediaProcessingSummary {
  return {
    ffprobeStatus: summary.ffprobeStatus,
    ffmpegStatus: summary.ffmpegStatus,
    probedMetadata: summary.probedMetadata,
    ...(summary.audioArtifact
      ? { audioArtifact: toPublicExtractedArtifact(summary.audioArtifact) }
      : {}),
    keyframes: (summary.keyframes || []).map(toPublicExtractedArtifact),
    sceneFrames: (summary.sceneFrames || []).map(toPublicExtractedArtifact),
    limitations: (summary.limitations || []).map((line) => redactPathsAndSecretsInString(line))
  };
}

export type PublicContentEvidenceReference = Omit<ContentEvidenceReference, 'storageKey'>;

export type PublicContentAnalysisProjection = Omit<
  ContentAnalysisRecord,
  'evidenceReferences'
> & {
  evidenceReferences: PublicContentEvidenceReference[];
};

export function toPublicContentAnalysis(
  analysis: ContentAnalysisRecord
): PublicContentAnalysisProjection {
  return {
    ...analysis,
    evidenceReferences: (analysis.evidenceReferences || []).map((ref) => ({
      id: ref.id,
      kind: ref.kind,
      label: redactPathsAndSecretsInString(ref.label),
      ...(ref.timestampSec !== undefined ? { timestampSec: ref.timestampSec } : {}),
      ...(ref.artifactId ? { artifactId: ref.artifactId } : {}),
      ...(ref.excerpt ? { excerpt: redactPathsAndSecretsInString(ref.excerpt) } : {})
    })),
    limitations: (analysis.limitations || []).map((line) => redactPathsAndSecretsInString(line)),
    warnings: (analysis.warnings || []).map((line) => redactPathsAndSecretsInString(line))
  };
}

export type PublicAnalysisJobProjection = Omit<
  AnalysisJobRecord,
  'idempotencyKey' | 'result' | 'contentResult'
> & {
  result?: PublicMediaProcessingSummary;
  contentResult?: PublicContentAnalysisProjection;
};

export function toPublicJobProjection(job: AnalysisJobRecord): PublicAnalysisJobProjection {
  return {
    id: job.id,
    ...(job.correlationId ? { correlationId: job.correlationId } : {}),
    videoId: job.videoId,
    jobType: job.jobType,
    status: job.status,
    progressPct: job.progressPct,
    stage: job.stage,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    options: job.options,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.completedAt ? { completedAt: job.completedAt } : {}),
    ...(job.durationMs !== undefined ? { durationMs: job.durationMs } : {}),
    ...(job.result ? { result: toPublicMediaSummary(job.result) } : {}),
    ...(job.contentResult ? { contentResult: toPublicContentAnalysis(job.contentResult) } : {}),
    warnings: (job.warnings || []).map((w) => redactPathsAndSecretsInString(w)),
    ...(job.error
      ? {
          error: {
            ...job.error,
            message: redactPathsAndSecretsInString(job.error.message),
            ...(job.error.details !== undefined ? { details: redactValue(job.error.details) } : {})
          }
        }
      : {})
  };
}

export function toPublicQoEReport(report: SessionQoEReport): SessionQoEReport {
  return {
    ...report,
    session: toSanitizedOwnedSession(report.session),
    warnings: (report.warnings || []).map((w) => redactPathsAndSecretsInString(w)),
    investigationContext: {
      ...report.investigationContext,
      videoTitle: redactPathsAndSecretsInString(report.investigationContext.videoTitle),
      ...(report.investigationContext.contentOverview !== undefined
        ? { contentOverview: redactPathsAndSecretsInString(report.investigationContext.contentOverview) }
        : {})
    }
  };
}

export function toPublicEvidenceGraph(graph: EvidenceGraphQueryResult): EvidenceGraphQueryResult {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const sanitizedMeta = node.metadata
        ? (redactValue(node.metadata) as Record<string, unknown>)
        : undefined;
      if (sanitizedMeta) {
        delete sanitizedMeta.storageKey;
        delete sanitizedMeta.storagePath;
      }
      return {
        ...node,
        label: redactPathsAndSecretsInString(node.label),
        ...(node.summary !== undefined
          ? { summary: redactPathsAndSecretsInString(node.summary) }
          : {}),
        ...(sanitizedMeta ? { metadata: sanitizedMeta } : {})
      };
    })
  };
}
