import type {
  PlaybackInstrumentationMechanism,
  PlaybackMetricName,
  UnavailableMetricName,
  VideoSourceType
} from './video.ts';

export type PlaybackEventType =
  | 'player_ready'
  | 'play_requested'
  | 'playback_started'
  | 'first_frame'
  | 'buffering_start'
  | 'buffering_end'
  | 'playback_paused'
  | 'playback_resumed'
  | 'playback_stopped'
  | 'playback_ended'
  | 'playback_error'
  | 'playback_interruption'
  | 'quality_change'
  | 'progress_heartbeat';

export interface BufferedRangeSample {
  startSec: number;
  endSec: number;
}

export interface ClientPlaybackEventInput {
  eventId: string;
  type: PlaybackEventType;
  clientTimestampMs: number;
  positionSec?: number;
  durationSec?: number;
  qualityLabel?: string;
  resolution?: string;
  bitrateKbps?: number;
  bufferedRanges?: BufferedRangeSample[];
  droppedFrames?: number;
  totalFrames?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface ValidatedPlaybackEvent extends ClientPlaybackEventInput {
  sequenceIndex: number;
  receivedAt: string;
  sourceType: VideoSourceType;
  collectionSource: PlaybackInstrumentationMechanism;
}

export interface TelemetryCapabilityDeclaration {
  sourceType: VideoSourceType;
  mechanism: PlaybackInstrumentationMechanism;
  supportedEvents: PlaybackEventType[];
  supportedMetrics: PlaybackMetricName[];
  unavailableMetrics: UnavailableMetricName[];
  exposesBufferedRanges: boolean;
  exposesDroppedFrames: boolean;
  exposesQualityChanges: boolean;
  exposesBitrateKbps: boolean;
  exposesBufferingEvents: boolean;
  limitations: string[];
}

export type SessionStatus = 'active' | 'ended' | 'disconnected';

export interface PlaybackSessionRecord {
  id: string;
  videoId?: string;
  sourceType: VideoSourceType;
  sourceUrl?: string;
  title: string;
  isLive?: boolean;
  mediaDurationSec?: number;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
  eventCount: number;
  deduplicatedEventCount: number;
  telemetryCapabilities: TelemetryCapabilityDeclaration;
}

export interface MetricCalculationDetail {
  value: number | null;
  unit: string;
  formula: string;
  denominator: string;
  collectionSource: PlaybackInstrumentationMechanism;
  calculationMethod: string;
  status: 'measured' | 'unavailable' | 'not_applicable';
  missingReason?: string;
  evidenceEventIds: string[];
}

export interface SessionQoEMetrics {
  startupDelayMs: MetricCalculationDetail;
  bufferingEventCount: MetricCalculationDetail;
  totalBufferingDurationMs: MetricCalculationDetail;
  rebufferRatio: MetricCalculationDetail;
  averageBufferingDurationMs: MetricCalculationDetail;
  playbackInterruptionCount: MetricCalculationDetail;
  playbackCompletionRatio: MetricCalculationDetail;
  qualitySwitchCount: MetricCalculationDetail;
  droppedFramesCount: MetricCalculationDetail;
  watchedDurationMs: MetricCalculationDetail;
  studioPulseStabilityScore: {
    value: number | null;
    scale: '0-100';
    scoreLabel: 'StudioPulse Session Stability Indicator (Analytical, 0–100)';
    isOfficialItuP1203Mos: false;
    provenanceTier: 'CALCULATED VALUE';
    formula: string;
    disclaimer: string;
    evidenceEventIds: string[];
    missingReason?: string;
  };
}

export interface PlaybackIncident {
  id: string;
  code:
    | 'EXCESSIVE_STARTUP_DELAY'
    | 'MIDSTREAM_REBUFFERING'
    | 'HIGH_REBUFFER_RATIO'
    | 'PLAYBACK_ERROR'
    | 'PLAYBACK_INTERRUPTION'
    | 'FREQUENT_QUALITY_SWITCHES'
    | 'DROPPED_FRAMES_SPIKE';
  severity: 'Critical' | 'Warning' | 'Info';
  title: string;
  description: string;
  timestampMs?: number;
  positionSec?: number;
  evidenceEventIds: string[];
}

export interface SessionQoEReport {
  generatedAt: string;
  session: PlaybackSessionRecord;
  telemetryCapabilities: TelemetryCapabilityDeclaration;
  metrics: SessionQoEMetrics;
  incidents: PlaybackIncident[];
  evidenceTimeline: ValidatedPlaybackEvent[];
  warnings: string[];
  p1203Separation: {
    officialItuP1203DatasetUsed: false;
    sessionDerivedQoeLabel: string;
    analyticalLayers: {
      officialDatasetMos: string;
      studioPulseSessionQoe: string;
      aiInterpretation: string;
    };
  };
  investigationContext: {
    videoId?: string;
    sourceType: VideoSourceType;
    videoTitle: string;
    hasContentAnalysis: boolean;
    contentOverview?: string;
    sceneCount?: number;
    chapterCount?: number;
    importantMomentTimestampsSec?: number[];
    playbackIncidentCount: number;
    nonCausalNotice: string;
  };
}
