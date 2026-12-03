import type { TelemetryCapabilityDeclaration } from '../../types/qoe.ts';
import type { VideoSourceType } from '../../types/video.ts';

export const TELEMETRY_CAPABILITIES_BY_SOURCE: Record<
  VideoSourceType,
  TelemetryCapabilityDeclaration
> = {
  youtube: {
    sourceType: 'youtube',
    mechanism: 'youtube_iframe_api',
    supportedEvents: [
      'player_ready',
      'play_requested',
      'playback_started',
      'buffering_start',
      'buffering_end',
      'playback_paused',
      'playback_resumed',
      'playback_stopped',
      'playback_ended',
      'playback_error',
      'quality_change',
      'progress_heartbeat'
    ],
    supportedMetrics: [
      'playback_states',
      'startup_delay',
      'buffering_events',
      'buffering_duration',
      'playback_position',
      'quality_changes',
      'playback_interruptions',
      'session_completion'
    ],
    unavailableMetrics: [
      'actual_bitrate',
      'network_throughput_kbps',
      'cdn_edge_node',
      'network_rtt_ms',
      'packet_loss_rate',
      'itu_p1203_official_mos'
    ],
    exposesBufferedRanges: false,
    exposesDroppedFrames: false,
    exposesQualityChanges: true,
    exposesBitrateKbps: false,
    exposesBufferingEvents: true,
    limitations: [
      'YouTube IFrame API reports discrete quality labels (e.g. hd720, hd1080) without exact kbps bitrate.',
      'Dropped frames, exact TimeRanges buffered spans, and CDN edge diagnostics are not exposed.'
    ]
  },
  vimeo: {
    sourceType: 'vimeo',
    mechanism: 'vimeo_player_sdk',
    supportedEvents: [
      'player_ready',
      'play_requested',
      'playback_started',
      'buffering_start',
      'buffering_end',
      'playback_paused',
      'playback_resumed',
      'playback_ended',
      'playback_error',
      'quality_change',
      'progress_heartbeat'
    ],
    supportedMetrics: [
      'playback_states',
      'startup_delay',
      'buffering_events',
      'buffering_duration',
      'playback_position',
      'quality_changes',
      'playback_interruptions',
      'buffered_ranges',
      'session_completion'
    ],
    unavailableMetrics: [
      'actual_bitrate',
      'network_throughput_kbps',
      'cdn_edge_node',
      'network_rtt_ms',
      'packet_loss_rate',
      'itu_p1203_official_mos'
    ],
    exposesBufferedRanges: true,
    exposesDroppedFrames: false,
    exposesQualityChanges: true,
    exposesBitrateKbps: false,
    exposesBufferingEvents: true,
    limitations: [
      'Vimeo Player SDK does not expose dropped frame counts, exact segment bitrates, or CDN edge details.',
      'Domain-restricted embeds may block telemetry events.'
    ]
  },
  twitch: {
    sourceType: 'twitch',
    mechanism: 'twitch_embed_sdk',
    supportedEvents: [
      'player_ready',
      'play_requested',
      'playback_started',
      'playback_paused',
      'playback_resumed',
      'playback_ended',
      'playback_error',
      'playback_interruption',
      'quality_change',
      'progress_heartbeat'
    ],
    supportedMetrics: [
      'playback_states',
      'startup_delay',
      'playback_position',
      'quality_changes',
      'playback_interruptions',
      'session_completion'
    ],
    unavailableMetrics: [
      'actual_bitrate',
      'network_throughput_kbps',
      'cdn_edge_node',
      'network_rtt_ms',
      'packet_loss_rate',
      'itu_p1203_official_mos'
    ],
    exposesBufferedRanges: false,
    exposesDroppedFrames: false,
    exposesQualityChanges: true,
    exposesBitrateKbps: false,
    exposesBufferingEvents: false,
    limitations: [
      'Twitch Embed API does not emit reliable mid-stream bufferstart/bufferend events across all embed contexts.',
      'Live broadcasts have unbounded duration; completion ratio is not applicable to live streams.'
    ]
  },
  html5: {
    sourceType: 'html5',
    mechanism: 'html5_media_element',
    supportedEvents: [
      'player_ready',
      'play_requested',
      'playback_started',
      'first_frame',
      'buffering_start',
      'buffering_end',
      'playback_paused',
      'playback_resumed',
      'playback_stopped',
      'playback_ended',
      'playback_error',
      'playback_interruption',
      'quality_change',
      'progress_heartbeat'
    ],
    supportedMetrics: [
      'playback_states',
      'startup_delay',
      'buffering_events',
      'buffering_duration',
      'playback_position',
      'quality_changes',
      'playback_interruptions',
      'buffered_ranges',
      'dropped_frames',
      'session_completion'
    ],
    unavailableMetrics: [
      'network_rtt_ms',
      'packet_loss_rate',
      'cdn_edge_node',
      'itu_p1203_official_mos'
    ],
    exposesBufferedRanges: true,
    exposesDroppedFrames: true,
    exposesQualityChanges: true,
    exposesBitrateKbps: false,
    exposesBufferingEvents: true,
    limitations: [
      'Standard HTML5 <video> exposes resolution, buffered TimeRanges, and dropped frames (where supported by the browser), not raw network RTT or CDN edge nodes.'
    ]
  },
  local_upload: {
    sourceType: 'local_upload',
    mechanism: 'html5_media_element',
    supportedEvents: [
      'player_ready',
      'play_requested',
      'playback_started',
      'first_frame',
      'buffering_start',
      'buffering_end',
      'playback_paused',
      'playback_resumed',
      'playback_stopped',
      'playback_ended',
      'playback_error',
      'quality_change',
      'progress_heartbeat'
    ],
    supportedMetrics: [
      'playback_states',
      'startup_delay',
      'buffering_events',
      'buffering_duration',
      'playback_position',
      'playback_interruptions',
      'buffered_ranges',
      'dropped_frames',
      'session_completion'
    ],
    unavailableMetrics: [
      'network_throughput_kbps',
      'cdn_edge_node',
      'network_rtt_ms',
      'packet_loss_rate',
      'itu_p1203_official_mos'
    ],
    exposesBufferedRanges: true,
    exposesDroppedFrames: true,
    exposesQualityChanges: false,
    exposesBitrateKbps: false,
    exposesBufferingEvents: true,
    limitations: [
      'Local StudioPulse player runs in browser HTML5 <video>; network throughput and CDN diagnostics are not applicable for local files.'
    ]
  },
  cloud_storage: {
    sourceType: 'cloud_storage',
    mechanism: 'html5_media_element',
    supportedEvents: [
      'player_ready',
      'play_requested',
      'playback_started',
      'first_frame',
      'buffering_start',
      'buffering_end',
      'playback_paused',
      'playback_resumed',
      'playback_stopped',
      'playback_ended',
      'playback_error',
      'quality_change',
      'progress_heartbeat'
    ],
    supportedMetrics: [
      'playback_states',
      'startup_delay',
      'buffering_events',
      'buffering_duration',
      'playback_position',
      'quality_changes',
      'playback_interruptions',
      'buffered_ranges',
      'dropped_frames',
      'session_completion'
    ],
    unavailableMetrics: [
      'cdn_edge_node',
      'network_rtt_ms',
      'packet_loss_rate',
      'itu_p1203_official_mos'
    ],
    exposesBufferedRanges: true,
    exposesDroppedFrames: true,
    exposesQualityChanges: true,
    exposesBitrateKbps: false,
    exposesBufferingEvents: true,
    limitations: [
      'Plays via HTML5 <video>; CORS headers must be enabled on the storage bucket for full media element telemetry.'
    ]
  }
};

export function getTelemetryCapabilities(
  sourceType: VideoSourceType
): TelemetryCapabilityDeclaration {
  return TELEMETRY_CAPABILITIES_BY_SOURCE[sourceType];
}
