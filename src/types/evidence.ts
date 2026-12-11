export type EvidenceProvenanceTier =
  | 'OBSERVED_EVIDENCE'
  | 'CALCULATED_METRIC'
  | 'ANALYTICAL_INFERENCE'
  | 'AI_INTERPRETATION';

export type EvidenceNodeType =
  | 'video_asset'
  | 'media_metadata'
  | 'ffprobe_stream'
  | 'analysis_job'
  | 'extracted_artifact'
  | 'transcript_segment'
  | 'ocr_detection'
  | 'visual_finding'
  | 'scene_segment'
  | 'chapter'
  | 'important_moment'
  | 'content_synthesis'
  | 'playback_session'
  | 'playback_event'
  | 'qoe_metric'
  | 'playback_incident'
  | 'stability_indicator';

export type EvidenceRelationshipType =
  | 'HAS_METADATA'
  | 'PRODUCED_JOB'
  | 'EXTRACTED_ARTIFACT'
  | 'CONTAINS_TRANSCRIPT'
  | 'CONTAINS_OCR'
  | 'CONTAINS_VISUAL_FINDING'
  | 'CONTAINS_SCENE'
  | 'CONTAINS_CHAPTER'
  | 'CONTAINS_MOMENT'
  | 'SYNTHESIZED_FROM'
  | 'CAPTURED_SESSION'
  | 'OBSERVED_EVENT'
  | 'DERIVED_FROM_EVENT'
  | 'DETECTED_INCIDENT'
  | 'CO_OCCURS_WITH';

export interface EvidenceNode {
  id: string;
  scopeId: string;
  evidenceType: EvidenceNodeType;
  sourceRefId: string;
  label: string;
  summary?: string;
  timestampSec?: number;
  endTimestampSec?: number;
  provenance: EvidenceProvenanceTier;
  confidence?: number;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export interface EvidenceEdge {
  id: string;
  scopeId: string;
  sourceNodeId: string;
  targetNodeId: string;
  relationshipType: EvidenceRelationshipType;
  direction: 'directed';
  provenance: EvidenceProvenanceTier;
  nonCausal: boolean;
  createdAt: string;
}

export interface EvidenceGraphQueryResult {
  scopeId: string;
  totalNodes: number;
  totalEdges: number;
  limit: number;
  offset: number;
  nodes: EvidenceNode[];
  edges: EvidenceEdge[];
}

export interface StorageProviderHealth {
  providerName: string;
  mode: 'local_filesystem' | 'cloud_configured' | 'cloud_unconfigured';
  durableAcrossRestarts: boolean;
  available: boolean;
  objectCount: number;
  totalSizeBytes: number;
  retentionDays: number;
  cloudConfigured: boolean;
  cloudProvider?: string;
  notes: string;
}

export interface ClickHousePersistenceHealth {
  configured: boolean;
  schemaVersion: number;
  tablesDeclared: string[];
  p1203ProfilesPreserved: boolean;
  lastSyncStatus: 'synced' | 'degraded' | 'unavailable';
  pendingOutboxCount: number;
  lastError?: string;
}

export interface MetadataDbHealth {
  engine: 'sqlite_transactional' | 'in_memory_sqlite';
  schemaVersion: number;
  durableAcrossRestarts: boolean;
  counts: {
    videoAssets: number;
    analysisJobs: number;
    contentAnalyses: number;
    playbackSessions: number;
    playbackEvents: number;
    qoeReports: number;
    evidenceNodes: number;
    evidenceEdges: number;
  };
}

export interface PostgresPersistenceHealth {
  configured: boolean;
  connected: boolean;
  latencyMs?: number;
  serverVersion?: string;
  schemaVersion: number;
  sslEnabled: boolean;
  rlsEnforcedForRole?: boolean;
  pool: {
    totalCount: number;
    idleCount: number;
    waitingCount: number;
    maxConnections: number;
  };
  error?: string;
}

export interface PersistenceHealthReport {
  checkedAt: string;
  overallStatus: 'healthy' | 'local_durable_only' | 'degraded';
  metadataDb: MetadataDbHealth;
  postgres?: PostgresPersistenceHealth;
  clickhouse: ClickHousePersistenceHealth;
  objectStorage: StorageProviderHealth;
  warnings: string[];
}
