import type {
  ConnectorDescriptor,
  ConnectorRuntimeStatus,
  InspectionAvailability,
  RuntimeCapabilitiesSnapshot,
  UrlMatchResult,
  VideoMetadataRecord,
  VideoSourceType
} from '../../../src/types/video.ts';
import type { SafeFetchOptions } from '../security/urlValidator.ts';

export interface ConnectorInspectContext {
  rawUrl: string;
  normalizedUrl: string;
  externalId?: string;
  fetchOptions?: Pick<SafeFetchOptions, 'dnsResolver' | 'fetchImpl' | 'timeoutMs'>;
}

export interface AdapterInspectOutcome {
  availability: InspectionAvailability;
  accessible: boolean;
  authRequired: boolean;
  drmProtected: boolean;
  metadata: VideoMetadataRecord | null;
  warnings: string[];
  unavailableReasons: string[];
}

export interface VideoSourceConnector {
  readonly id: VideoSourceType;
  readonly descriptor: ConnectorDescriptor;
  matchUrl(url: URL): UrlMatchResult;
  getRuntimeStatus(snapshot: RuntimeCapabilitiesSnapshot): ConnectorRuntimeStatus;
}

export function noUrlMatch(reason?: string): UrlMatchResult {
  return {
    matched: false,
    confidence: 0,
    reason
  };
}
