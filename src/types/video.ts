export type VideoSourceType =
  | 'youtube'
  | 'vimeo'
  | 'twitch'
  | 'html5'
  | 'local_upload'
  | 'cloud_storage';

export type ConnectorCategory = 'platform_embed' | 'direct_media' | 'user_upload' | 'cloud_storage';

export type MetadataExtractionMethod =
  | 'official_api'
  | 'oembed'
  | 'ffprobe'
  | 'client_upload'
  | 'html_metadata'
  | 'none';

export type PlaybackInstrumentationMechanism =
  | 'youtube_iframe_api'
  | 'vimeo_player_sdk'
  | 'twitch_embed_sdk'
  | 'html5_media_element'
  | 'none';

export type PlaybackMetricName =
  | 'playback_states'
  | 'startup_delay'
  | 'buffering_events'
  | 'buffering_duration'
  | 'playback_position'
  | 'quality_changes'
  | 'playback_interruptions'
  | 'buffered_ranges'
  | 'dropped_frames'
  | 'session_completion';

export type UnavailableMetricName =
  | 'actual_bitrate'
  | 'network_throughput_kbps'
  | 'cdn_edge_node'
  | 'network_rtt_ms'
  | 'packet_loss_rate'
  | 'itu_p1203_official_mos';

export type AuthRequirementType =
  | 'none'
  | 'api_key'
  | 'oauth'
  | 'signed_url'
  | 'user_consent';

export interface MetadataCapabilities {
  supported: boolean;
  methods: MetadataExtractionMethod[];
  fields: Array<
    | 'title'
    | 'description'
    | 'durationSec'
    | 'author'
    | 'thumbnailUrl'
    | 'resolution'
    | 'codec'
    | 'fps'
    | 'bitrateKbps'
    | 'captionsAvailable'
    | 'chapters'
    | 'mimeType'
    | 'fileSizeBytes'
  >;
}

export interface ContentAccessCapabilities {
  canDownloadSource: boolean;
  canInspectMediaContainer: boolean;
  canExtractAudio: boolean;
  canExtractFrames: boolean;
  canFetchCaptions: boolean;
  canTranscribeServerSide: boolean;
  requiresUserUploadOrPermission: boolean;
  notes: string;
}

export interface PlaybackMonitoringCapabilities {
  canMonitorPlayback: boolean;
  instrumentationMechanism: PlaybackInstrumentationMechanism;
  supportedMetrics: PlaybackMetricName[];
  unavailableMetrics: UnavailableMetricName[];
  notes: string;
}

export interface AuthenticationRequirements {
  required: boolean;
  authType: AuthRequirementType;
  envVars: string[];
  userConsentRequired: boolean;
  notes: string;
}

export interface ConnectorDescriptor {
  id: VideoSourceType;
  displayName: string;
  category: ConnectorCategory;
  description: string;
  metadataCapabilities: MetadataCapabilities;
  contentAccessCapabilities: ContentAccessCapabilities;
  playbackMonitoringCapabilities: PlaybackMonitoringCapabilities;
  authenticationRequirements: AuthenticationRequirements;
  supportedFormats: string[];
  knownLimitations: string[];
}

export interface ConnectorRuntimeStatus {
  id: VideoSourceType;
  available: boolean;
  configured: boolean;
  degradedReasons: string[];
  missingEnvVars: string[];
  mediaPipelineReady: boolean;
}

export interface ConnectorCatalogEntry {
  descriptor: ConnectorDescriptor;
  runtimeStatus: ConnectorRuntimeStatus;
}

export interface RuntimeCapabilitiesSnapshot {
  checkedAt: string;
  database: {
    clickhouseConfigured: boolean;
    fallbackActive: boolean;
  };
  ai: {
    geminiConfigured: boolean;
    model: string;
    fallbackActive: boolean;
  };
  mediaProcessing: {
    ffmpegAvailable: boolean;
    ffprobeAvailable: boolean;
    sandboxMode: 'unavailable' | 'local_subprocess';
    notes: string;
  };
  connectors: {
    youtubeApiConfigured: boolean;
    vimeoTokenConfigured: boolean;
    twitchConfigured: boolean;
    cloudStorageConfigured: boolean;
  };
  security: {
    authTokenEnforced: boolean;
    ssrfProtectionEnabled: boolean;
    rateLimitingEnabled: boolean;
    idempotencyEnabled: boolean;
  };
}

export interface UrlMatchResult {
  matched: boolean;
  confidence: number;
  externalId?: string;
  normalizedUrl?: string;
  reason?: string;
}

export type InspectionAvailability =
  | 'supported'
  | 'partial'
  | 'auth_required'
  | 'unsupported'
  | 'unavailable'
  | 'blocked';

export interface VideoChapter {
  title: string;
  startSec: number;
}

export interface StreamVariantInfo {
  bandwidthKbps?: number;
  resolution?: string;
  codecs?: string;
}

export interface VideoMetadataRecord {
  title?: string;
  description?: string;
  durationSec?: number;
  author?: string;
  thumbnailUrl?: string;
  resolution?: string;
  width?: number;
  height?: number;
  codec?: string;
  fps?: number;
  bitrateKbps?: number;
  mimeType?: string;
  fileSizeBytes?: number;
  acceptRanges?: boolean;
  corsAllowed?: boolean;
  captionsAvailable?: boolean;
  chapters?: VideoChapter[];
  isLive?: boolean;
  embedUrl?: string;
  variants?: StreamVariantInfo[];
  sourceMetadataMethod: MetadataExtractionMethod;
}

export interface MediaProcessingCapabilityNote {
  phase: 'not_started' | 'queued' | 'processing' | 'completed' | 'degraded' | 'failed';
  ffprobeAvailable: boolean;
  ffmpegAvailable: boolean;
  latestJobId?: string;
  message: string;
}

export interface VideoInspectionResult {
  inspectedAt: string;
  sourceType: VideoSourceType;
  externalId?: string;
  normalizedUrl?: string;
  availability: InspectionAvailability;
  accessible: boolean;
  authRequired: boolean;
  drmProtected: boolean;
  metadata: VideoMetadataRecord | null;
  capabilities: ConnectorDescriptor;
  runtimeStatus: ConnectorRuntimeStatus;
  limitations: string[];
  warnings: string[];
  unavailableReasons: string[];
  mediaProcessingStatus: MediaProcessingCapabilityNote;
}

export interface UploadValidationInfo {
  originalFilename: string;
  sanitizedFilename: string;
  extension: string;
  declaredMimeType?: string;
  detectedMimeType: 'video/mp4' | 'video/quicktime';
  signatureFormat: 'mp4' | 'mov';
  majorBrand: string;
  compatibleBrands: string[];
  sizeBytes: number;
  sha256: string;
  storageKey: string;
}

export interface VideoAssetRecord {
  id: string;
  sourceType: VideoSourceType;
  externalId?: string;
  sourceUrl?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  userConsent: boolean;
  status: 'inspected' | 'upload_validated' | 'restricted' | 'processing' | 'processed' | 'degraded';
  inspection: VideoInspectionResult;
  uploadInfo?: UploadValidationInfo;
  latestJobId?: string;
  probedMetadata?: ProbedMediaMetadata | null;
}

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'degraded';

export type JobType = 'media_ingestion' | 'content_analysis';

export interface JobErrorInfo {
  code: string;
  message: string;
  retryable: boolean;
  stage?: string;
  details?: unknown;
}

export interface VideoStreamInfo {
  index: number;
  codec?: string;
  profile?: string;
  width?: number;
  height?: number;
  resolution?: string;
  fps?: number;
  bitrateKbps?: number;
  pixFmt?: string;
}

export interface AudioStreamInfo {
  index: number;
  codec?: string;
  sampleRateHz?: number;
  channels?: number;
  bitrateKbps?: number;
  language?: string;
}

export interface ProbedMediaMetadata {
  containerFormat?: string;
  durationSec?: number;
  fileSizeBytes?: number;
  bitrateKbps?: number;
  videoStreams: VideoStreamInfo[];
  audioStreams: AudioStreamInfo[];
  probedAt: string;
  source: 'ffprobe';
}

export interface ExtractedArtifact {
  id: string;
  kind: 'original_media' | 'audio_wav' | 'keyframe_jpg' | 'scene_frame_jpg' | 'ffprobe_json';
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  timestampSec?: number;
  sha256: string;
  createdAt: string;
}

export interface MediaProcessingSummary {
  ffprobeStatus: 'completed' | 'unavailable' | 'failed' | 'skipped';
  ffmpegStatus: 'completed' | 'unavailable' | 'failed' | 'skipped';
  probedMetadata: ProbedMediaMetadata | null;
  audioArtifact?: ExtractedArtifact;
  keyframes: ExtractedArtifact[];
  sceneFrames: ExtractedArtifact[];
  limitations: string[];
}

export interface AnalyzeJobOptions {
  analysisMode?: 'ingestion' | 'content' | 'full';
  samplingIntervalSec?: number;
  maxFrames?: number;
  includeAudio?: boolean;
  includeScenes?: boolean;
  includeTranscription?: boolean;
  includeOcr?: boolean;
  includeVisualDetection?: boolean;
  includeChapters?: boolean;
  languageHint?: string;
  force?: boolean;
}

export type ContentStageStatus =
  | 'completed'
  | 'unavailable'
  | 'skipped_no_audio'
  | 'skipped_no_frames'
  | 'skipped_disabled'
  | 'failed';

export interface TranscriptSegment {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string;
  language?: string;
  confidence?: number;
  evidenceRefId: string;
}

export interface OcrDetection {
  id: string;
  timestampSec: number;
  text: string;
  frameArtifactId: string;
  confidence?: number;
  evidenceRefId: string;
}

export interface VisualFinding {
  id: string;
  timestampSec: number;
  category: 'object' | 'activity' | 'visual_event' | 'ui_element';
  label: string;
  details: string;
  frameArtifactId: string;
  confidence?: number;
  evidenceRefId: string;
}

export interface SceneSegment {
  id: string;
  sceneIndex: number;
  startSec: number;
  endSec: number;
  title: string;
  description: string;
  source: 'scene_frames' | 'metadata_chapters' | 'transcript_segmentation' | 'keyframe_intervals';
  frameArtifactIds: string[];
  transcriptSegmentIds: string[];
  evidenceRefIds: string[];
}

export interface VideoChapterSummary {
  id: string;
  chapterIndex: number;
  title: string;
  startSec: number;
  endSec: number;
  description: string;
  source: 'metadata_chapters' | 'ai_synthesis' | 'deterministic_timeline';
  evidenceRefIds: string[];
}

export interface ImportantMoment {
  id: string;
  timestampSec: number;
  title: string;
  reason: string;
  category: 'scene_transition' | 'ocr_signal' | 'speech_highlight' | 'visual_event' | 'chapter_start';
  confidence?: number;
  evidenceRefIds: string[];
}

export interface TimestampedSummaryItem {
  id: string;
  startSec: number;
  endSec: number;
  summary: string;
  evidenceRefIds: string[];
}

export interface ContentEvidenceReference {
  id: string;
  kind:
    | 'video_metadata'
    | 'ffprobe_stream'
    | 'audio_artifact'
    | 'keyframe_artifact'
    | 'scene_frame_artifact'
    | 'transcript_segment'
    | 'ocr_detection'
    | 'visual_finding';
  label: string;
  timestampSec?: number;
  artifactId?: string;
  storageKey?: string;
  excerpt?: string;
}

export interface ObservedFindingItem {
  statement: string;
  evidenceRefIds: string[];
}

export interface ModelInterpretationItem {
  statement: string;
  confidence: 'low' | 'medium' | 'high';
  uncertainty: string;
  evidenceRefIds: string[];
}

export interface ContentSynthesisReport {
  mode: 'gemini_grounded' | 'deterministic_fallback';
  modelUsed: string;
  overviewSummary: string;
  observedFindings: ObservedFindingItem[];
  interpretations: ModelInterpretationItem[];
  unknowns: string[];
}

export interface ContentAnalysisRecord {
  id: string;
  videoId: string;
  jobId: string;
  analyzedAt: string;
  status: 'completed' | 'degraded';
  capabilities: {
    speechStatus: ContentStageStatus;
    ocrStatus: ContentStageStatus;
    visualDetectionStatus: ContentStageStatus;
    synthesisStatus: 'completed' | 'deterministic_fallback' | 'failed';
    speechProvider: string;
    visualProvider: string;
    synthesisProvider: string;
  };
  transcript: TranscriptSegment[];
  ocrDetections: OcrDetection[];
  visualFindings: VisualFinding[];
  scenes: SceneSegment[];
  chapters: VideoChapterSummary[];
  importantMoments: ImportantMoment[];
  timestampedSummaries: TimestampedSummaryItem[];
  synthesis: ContentSynthesisReport;
  evidenceReferences: ContentEvidenceReference[];
  limitations: string[];
  warnings: string[];
}

export interface AnalysisJobRecord {
  id: string;
  idempotencyKey?: string;
  correlationId?: string;
  videoId: string;
  jobType: JobType;
  status: JobStatus;
  progressPct: number;
  stage: string;
  attempts: number;
  maxAttempts: number;
  options: Required<AnalyzeJobOptions>;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  result?: MediaProcessingSummary;
  contentResult?: ContentAnalysisRecord;
  error?: JobErrorInfo;
  warnings: string[];
}

