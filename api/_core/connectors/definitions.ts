import type {
  ConnectorRuntimeStatus,
  RuntimeCapabilitiesSnapshot,
  UrlMatchResult
} from '../../../src/types/video.ts';
import { noUrlMatch, type VideoSourceConnector } from './base.ts';

const DIRECT_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.mkv',
  '.m4v',
  '.ogv',
  '.m3u8',
  '.mpd'
]);

function hasDirectMediaExtension(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  for (const ext of DIRECT_MEDIA_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

function getAllowedCloudDomains(): string[] {
  const raw = process.env.CLOUD_STORAGE_ALLOWED_DOMAINS || '';
  return raw
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

function isKnownCloudStorageHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  const configured = getAllowedCloudDomains();
  if (configured.some((d) => lower === d || lower.endsWith(`.${d}`))) {
    return true;
  }
  return (
    lower === 'storage.googleapis.com' ||
    lower.endsWith('.storage.googleapis.com') ||
    lower.endsWith('.s3.amazonaws.com') ||
    /\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(lower) ||
    lower.endsWith('.blob.core.windows.net') ||
    lower.endsWith('.r2.cloudflarestorage.com')
  );
}

export const youtubeConnector: VideoSourceConnector = {
  id: 'youtube',
  descriptor: {
    id: 'youtube',
    displayName: 'YouTube',
    category: 'platform_embed',
    description:
      'Official YouTube metadata via YouTube Data API / oEmbed and playback telemetry via the official YouTube IFrame Player API.',
    metadataCapabilities: {
      supported: true,
      methods: ['official_api', 'oembed'],
      fields: ['title', 'description', 'durationSec', 'author', 'thumbnailUrl', 'captionsAvailable', 'chapters']
    },
    contentAccessCapabilities: {
      canDownloadSource: false,
      canInspectMediaContainer: false,
      canExtractAudio: false,
      canExtractFrames: false,
      canFetchCaptions: true,
      canTranscribeServerSide: false,
      requiresUserUploadOrPermission: true,
      notes:
        'YouTube video/audio streams are not downloaded server-side to respect platform terms and DRM/content protections. Content analysis relies on official metadata, authorized captions, or user-provided media uploads.'
    },
    playbackMonitoringCapabilities: {
      canMonitorPlayback: true,
      instrumentationMechanism: 'youtube_iframe_api',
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
      notes:
        'YouTube IFrame API reports player state transitions and playback quality labels (e.g. hd720, hd1080) but does not expose exact encoded bitrate, CDN edge, or raw buffered ranges.'
    },
    authenticationRequirements: {
      required: false,
      authType: 'api_key',
      envVars: ['YOUTUBE_API_KEY'],
      userConsentRequired: true,
      notes:
        'Public oEmbed metadata works without an API key; full duration, chapters, and description require YOUTUBE_API_KEY. Captions download requires OAuth owner authorization.'
    },
    supportedFormats: ['youtube.com/watch?v=*', 'youtu.be/*', 'youtube.com/shorts/*', 'youtube.com/embed/*'],
    knownLimitations: [
      'No server-side raw stream downloading or FFmpeg frame extraction on third-party YouTube URLs.',
      'Exact bitrate, network throughput, and CDN diagnostics are not exposed by the YouTube IFrame Player API.',
      'Private or age-restricted videos cannot be inspected without authorized credentials.'
    ]
  },
  matchUrl(url: URL): UrlMatchResult {
    const host = url.hostname.toLowerCase();
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) {
        return {
          matched: true,
          confidence: 1.0,
          externalId: id,
          normalizedUrl: `https://www.youtube.com/watch?v=${id}`
        };
      }
      return noUrlMatch('Invalid youtu.be video identifier.');
    }

    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com')) {
      const vParam = url.searchParams.get('v');
      if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) {
        return {
          matched: true,
          confidence: 1.0,
          externalId: vParam,
          normalizedUrl: `https://www.youtube.com/watch?v=${vParam}`
        };
      }
      const segments = url.pathname.split('/').filter(Boolean);
      if ((segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live') && segments[1] && /^[A-Za-z0-9_-]{11}$/.test(segments[1])) {
        return {
          matched: true,
          confidence: 1.0,
          externalId: segments[1],
          normalizedUrl: `https://www.youtube.com/watch?v=${segments[1]}`
        };
      }
      return noUrlMatch('YouTube URL did not contain a valid 11-character video ID.');
    }

    return noUrlMatch();
  },
  getRuntimeStatus(snapshot: RuntimeCapabilitiesSnapshot): ConnectorRuntimeStatus {
    const missingEnvVars = snapshot.connectors.youtubeApiConfigured ? [] : ['YOUTUBE_API_KEY'];
    const degradedReasons = snapshot.connectors.youtubeApiConfigured
      ? []
      : ['YOUTUBE_API_KEY not configured; metadata falls back to public oEmbed (no duration/chapters).'];
    return {
      id: 'youtube',
      available: true,
      configured: snapshot.connectors.youtubeApiConfigured,
      degradedReasons,
      missingEnvVars,
      mediaPipelineReady: false
    };
  }
};

export const vimeoConnector: VideoSourceConnector = {
  id: 'vimeo',
  descriptor: {
    id: 'vimeo',
    displayName: 'Vimeo',
    category: 'platform_embed',
    description:
      'Vimeo metadata via official Vimeo API / oEmbed and playback instrumentation via the official Vimeo Player SDK.',
    metadataCapabilities: {
      supported: true,
      methods: ['official_api', 'oembed'],
      fields: ['title', 'description', 'durationSec', 'author', 'thumbnailUrl', 'resolution', 'chapters']
    },
    contentAccessCapabilities: {
      canDownloadSource: false,
      canInspectMediaContainer: false,
      canExtractAudio: false,
      canExtractFrames: false,
      canFetchCaptions: true,
      canTranscribeServerSide: false,
      requiresUserUploadOrPermission: true,
      notes:
        'Third-party Vimeo streams cannot be downloaded without owner-authorized API access. Content analysis uses official metadata, captions, or owner-uploaded media.'
    },
    playbackMonitoringCapabilities: {
      canMonitorPlayback: true,
      instrumentationMechanism: 'vimeo_player_sdk',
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
      notes:
        'Vimeo Player SDK emits bufferstart/bufferend, timeupdate, buffered ranges, and qualitychange events where permitted by embed settings.'
    },
    authenticationRequirements: {
      required: false,
      authType: 'oauth',
      envVars: ['VIMEO_ACCESS_TOKEN'],
      userConsentRequired: true,
      notes:
        'Public oEmbed works without a token; full API metadata and authorized text tracks require VIMEO_ACCESS_TOKEN.'
    },
    supportedFormats: ['vimeo.com/<id>', 'player.vimeo.com/video/<id>'],
    knownLimitations: [
      'Domain-restricted or password-protected Vimeo videos cannot be embedded or inspected without owner authorization.',
      'Server-side frame extraction is unavailable for non-downloadable third-party Vimeo embeds.'
    ]
  },
  matchUrl(url: URL): UrlMatchResult {
    const host = url.hostname.toLowerCase();
    if (host === 'vimeo.com' || host === 'www.vimeo.com' || host === 'player.vimeo.com') {
      const segments = url.pathname.split('/').filter(Boolean);
      const numericId =
        host === 'player.vimeo.com' && segments[0] === 'video'
          ? segments[1]
          : segments.find((s) => /^\d{5,15}$/.test(s));
      if (numericId && /^\d{5,15}$/.test(numericId)) {
        return {
          matched: true,
          confidence: 1.0,
          externalId: numericId,
          normalizedUrl: `https://vimeo.com/${numericId}`
        };
      }
      return noUrlMatch('Vimeo URL does not contain a numeric video ID.');
    }
    return noUrlMatch();
  },
  getRuntimeStatus(snapshot: RuntimeCapabilitiesSnapshot): ConnectorRuntimeStatus {
    const missingEnvVars = snapshot.connectors.vimeoTokenConfigured ? [] : ['VIMEO_ACCESS_TOKEN'];
    const degradedReasons = snapshot.connectors.vimeoTokenConfigured
      ? []
      : ['VIMEO_ACCESS_TOKEN not configured; metadata falls back to public oEmbed.'];
    return {
      id: 'vimeo',
      available: true,
      configured: snapshot.connectors.vimeoTokenConfigured,
      degradedReasons,
      missingEnvVars,
      mediaPipelineReady: false
    };
  }
};

export const twitchConnector: VideoSourceConnector = {
  id: 'twitch',
  descriptor: {
    id: 'twitch',
    displayName: 'Twitch',
    category: 'platform_embed',
    description:
      'Twitch VOD, clip, and channel metadata via Twitch Helix API and playback monitoring via Twitch Embed SDK.',
    metadataCapabilities: {
      supported: true,
      methods: ['official_api'],
      fields: ['title', 'description', 'durationSec', 'author', 'thumbnailUrl']
    },
    contentAccessCapabilities: {
      canDownloadSource: false,
      canInspectMediaContainer: false,
      canExtractAudio: false,
      canExtractFrames: false,
      canFetchCaptions: false,
      canTranscribeServerSide: false,
      requiresUserUploadOrPermission: true,
      notes:
        'Twitch VODs and live streams cannot be scraped or downloaded server-side. Only official Helix metadata and client-side embed playback telemetry are supported.'
    },
    playbackMonitoringCapabilities: {
      canMonitorPlayback: true,
      instrumentationMechanism: 'twitch_embed_sdk',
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
      notes:
        'Twitch Embed SDK requires an authorized parent hostname matching the StudioPulse deployment domain.'
    },
    authenticationRequirements: {
      required: true,
      authType: 'oauth',
      envVars: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET'],
      userConsentRequired: true,
      notes: 'Twitch Helix API requires TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.'
    },
    supportedFormats: ['twitch.tv/videos/<id>', 'twitch.tv/<channel>', 'clips.twitch.tv/<slug>'],
    knownLimitations: [
      'Twitch Helix API metadata requires app credentials (TWITCH_CLIENT_ID & TWITCH_CLIENT_SECRET).',
      'Live streams have unbounded duration; completion ratio is undefined for live broadcasts.',
      'No server-side media download or speech transcription on third-party Twitch streams.'
    ]
  },
  matchUrl(url: URL): UrlMatchResult {
    const host = url.hostname.toLowerCase();
    if (host === 'clips.twitch.tv') {
      const slug = url.pathname.split('/').filter(Boolean)[0];
      if (slug) {
        return {
          matched: true,
          confidence: 0.95,
          externalId: `clip:${slug}`,
          normalizedUrl: `https://clips.twitch.tv/${slug}`
        };
      }
      return noUrlMatch('Missing Twitch clip slug.');
    }
    if (host === 'twitch.tv' || host === 'www.twitch.tv') {
      const segments = url.pathname.split('/').filter(Boolean);
      if (segments[0] === 'videos' && segments[1] && /^\d+$/.test(segments[1])) {
        return {
          matched: true,
          confidence: 1.0,
          externalId: `vod:${segments[1]}`,
          normalizedUrl: `https://www.twitch.tv/videos/${segments[1]}`
        };
      }
      if (segments[0] && /^[A-Za-z0-9_]{3,25}$/.test(segments[0])) {
        return {
          matched: true,
          confidence: 0.85,
          externalId: `channel:${segments[0]}`,
          normalizedUrl: `https://www.twitch.tv/${segments[0]}`
        };
      }
      return noUrlMatch('Twitch URL did not specify a valid VOD or channel.');
    }
    return noUrlMatch();
  },
  getRuntimeStatus(snapshot: RuntimeCapabilitiesSnapshot): ConnectorRuntimeStatus {
    const missingEnvVars: string[] = [];
    if (!process.env.TWITCH_CLIENT_ID) missingEnvVars.push('TWITCH_CLIENT_ID');
    if (!process.env.TWITCH_CLIENT_SECRET) missingEnvVars.push('TWITCH_CLIENT_SECRET');
    return {
      id: 'twitch',
      available: true,
      configured: snapshot.connectors.twitchConfigured,
      degradedReasons: snapshot.connectors.twitchConfigured
        ? []
        : ['TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET not configured; Helix metadata lookup is unavailable.'],
      missingEnvVars,
      mediaPipelineReady: false
    };
  }
};

export const html5Connector: VideoSourceConnector = {
  id: 'html5',
  descriptor: {
    id: 'html5',
    displayName: 'HTML5 Video & Direct Media URL',
    category: 'direct_media',
    description:
      'Public, non-DRM HTML5 <video> streams (MP4, WebM, HLS .m3u8, DASH .mpd) or web pages containing accessible HTML5 video metadata.',
    metadataCapabilities: {
      supported: true,
      methods: ['ffprobe', 'html_metadata'],
      fields: [
        'title',
        'durationSec',
        'resolution',
        'codec',
        'fps',
        'bitrateKbps',
        'mimeType',
        'fileSizeBytes'
      ]
    },
    contentAccessCapabilities: {
      canDownloadSource: true,
      canInspectMediaContainer: true,
      canExtractAudio: true,
      canExtractFrames: true,
      canFetchCaptions: false,
      canTranscribeServerSide: true,
      requiresUserUploadOrPermission: true,
      notes:
        'Only public, unencrypted, CORS/SSRF-safe HTTP(S) media streams with explicit user permission can be probed or ingested. DRM-protected streams (Widevine/FairPlay/PlayReady) are rejected.'
    },
    playbackMonitoringCapabilities: {
      canMonitorPlayback: true,
      instrumentationMechanism: 'html5_media_element',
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
      notes:
        'HTML5 <video> element provides buffered TimeRanges, dropped frames (getVideoPlaybackQuality), and playback events; CORS headers are required for cross-origin media telemetry.'
    },
    authenticationRequirements: {
      required: false,
      authType: 'user_consent',
      envVars: [],
      userConsentRequired: true,
      notes: 'Requires explicit user consent confirming authorization to inspect the target URL.'
    },
    supportedFormats: ['video/mp4', 'video/webm', 'application/vnd.apple.mpegurl (.m3u8)', 'application/dash+xml (.mpd)'],
    knownLimitations: [
      'Private/internal IP URLs and redirect chains to private networks are blocked by SSRF protections.',
      'Encrypted/DRM streams and authenticated paywalled pages are never bypassed.',
      'Server-side media probing and frame/audio extraction require FFprobe and FFmpeg binaries.'
    ]
  },
  matchUrl(url: URL): UrlMatchResult {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return noUrlMatch('Only HTTP/HTTPS URLs are supported.');
    }
    if (isKnownCloudStorageHost(url.hostname)) {
      return noUrlMatch('Matched authorized cloud storage host instead of generic HTML5.');
    }
    if (hasDirectMediaExtension(url.pathname)) {
      return {
        matched: true,
        confidence: 0.9,
        normalizedUrl: url.toString()
      };
    }
    return {
      matched: true,
      confidence: 0.45,
      normalizedUrl: url.toString(),
      reason: 'Fallback generic HTTP(S) HTML5 inspection candidate.'
    };
  },
  getRuntimeStatus(snapshot: RuntimeCapabilitiesSnapshot): ConnectorRuntimeStatus {
    const mediaReady = snapshot.mediaProcessing.ffmpegAvailable && snapshot.mediaProcessing.ffprobeAvailable;
    const degradedReasons = mediaReady
      ? []
      : ['FFmpeg/FFprobe not detected; HTTP header & HTML metadata inspection remains available, while container probing and frame extraction are unavailable.'];
    return {
      id: 'html5',
      available: true,
      configured: true,
      degradedReasons,
      missingEnvVars: [],
      mediaPipelineReady: mediaReady
    };
  }
};

export const localUploadConnector: VideoSourceConnector = {
  id: 'local_upload',
  descriptor: {
    id: 'local_upload',
    displayName: 'Local Video Upload',
    category: 'user_upload',
    description:
      'Direct user-uploaded video files validated by magic-byte signature, MIME allowlist, size limit, and sandboxed FFprobe/FFmpeg inspection.',
    metadataCapabilities: {
      supported: true,
      methods: ['ffprobe', 'client_upload'],
      fields: [
        'title',
        'durationSec',
        'resolution',
        'codec',
        'fps',
        'bitrateKbps',
        'mimeType',
        'fileSizeBytes'
      ]
    },
    contentAccessCapabilities: {
      canDownloadSource: true,
      canInspectMediaContainer: true,
      canExtractAudio: true,
      canExtractFrames: true,
      canFetchCaptions: true,
      canTranscribeServerSide: true,
      requiresUserUploadOrPermission: true,
      notes:
        'Full Content Intelligence (FFprobe inspection, scene keyframes, audio extraction, transcription, OCR) is supported for validated user uploads when FFmpeg/FFprobe are installed.'
    },
    playbackMonitoringCapabilities: {
      canMonitorPlayback: true,
      instrumentationMechanism: 'html5_media_element',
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
      notes:
        'Local uploads play through the HTML5 <video> monitor; CDN/network throughput metrics are marked not applicable for local playback.'
    },
    authenticationRequirements: {
      required: false,
      authType: 'user_consent',
      envVars: [],
      userConsentRequired: true,
      notes: 'Requires explicit upload consent, valid file signature, and adherence to size/duration limits.'
    },
    supportedFormats: ['video/mp4 (.mp4)', 'video/webm (.webm)', 'video/quicktime (.mov)', 'video/x-matroska (.mkv)'],
    knownLimitations: [
      'Enforces maximum upload size and duration quotas.',
      'Requires FFmpeg and FFprobe binaries on the worker host for media inspection and frame/audio extraction.'
    ]
  },
  matchUrl(): UrlMatchResult {
    return noUrlMatch('Local uploads use multipart/binary upload rather than external URLs.');
  },
  getRuntimeStatus(snapshot: RuntimeCapabilitiesSnapshot): ConnectorRuntimeStatus {
    const mediaReady = snapshot.mediaProcessing.ffmpegAvailable && snapshot.mediaProcessing.ffprobeAvailable;
    const degradedReasons = mediaReady
      ? []
      : ['FFmpeg/FFprobe binaries unavailable; uploads can be validated and stored, but deep container probing and frame extraction require FFmpeg/FFprobe.'];
    return {
      id: 'local_upload',
      available: true,
      configured: true,
      degradedReasons,
      missingEnvVars: [],
      mediaPipelineReady: mediaReady
    };
  }
};

export const cloudStorageConnector: VideoSourceConnector = {
  id: 'cloud_storage',
  descriptor: {
    id: 'cloud_storage',
    displayName: 'Authorized Cloud Storage',
    category: 'cloud_storage',
    description:
      'Pre-authorized or signed HTTPS object URLs from approved cloud storage providers (S3, GCS, Azure Blob, Cloudflare R2).',
    metadataCapabilities: {
      supported: true,
      methods: ['ffprobe'],
      fields: [
        'title',
        'durationSec',
        'resolution',
        'codec',
        'fps',
        'bitrateKbps',
        'mimeType',
        'fileSizeBytes'
      ]
    },
    contentAccessCapabilities: {
      canDownloadSource: true,
      canInspectMediaContainer: true,
      canExtractAudio: true,
      canExtractFrames: true,
      canFetchCaptions: false,
      canTranscribeServerSide: true,
      requiresUserUploadOrPermission: true,
      notes:
        'Requires explicit authorization and SSRF-validated HTTPS URLs on allowlisted cloud object storage domains.'
    },
    playbackMonitoringCapabilities: {
      canMonitorPlayback: true,
      instrumentationMechanism: 'html5_media_element',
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
      notes:
        'Plays via HTML5 <video> with CORS support on the authorized bucket.'
    },
    authenticationRequirements: {
      required: true,
      authType: 'signed_url',
      envVars: ['CLOUD_STORAGE_ALLOWED_DOMAINS'],
      userConsentRequired: true,
      notes:
        'Accepts signed HTTPS URLs or domains explicitly allowlisted via CLOUD_STORAGE_ALLOWED_DOMAINS.'
    },
    supportedFormats: ['video/mp4', 'video/webm', 'application/vnd.apple.mpegurl (.m3u8)', 'application/dash+xml (.mpd)'],
    knownLimitations: [
      'Expired or unsigned private bucket URLs will be rejected cleanly without retry-bypassing.',
      'Deep media inspection requires FFmpeg/FFprobe on the worker host.'
    ]
  },
  matchUrl(url: URL): UrlMatchResult {
    if (url.protocol !== 'https:') {
      return noUrlMatch('Cloud storage objects must use HTTPS.');
    }
    if (isKnownCloudStorageHost(url.hostname)) {
      return {
        matched: true,
        confidence: 0.92,
        normalizedUrl: url.toString()
      };
    }
    return noUrlMatch();
  },
  getRuntimeStatus(snapshot: RuntimeCapabilitiesSnapshot): ConnectorRuntimeStatus {
    const mediaReady = snapshot.mediaProcessing.ffmpegAvailable && snapshot.mediaProcessing.ffprobeAvailable;
    const degradedReasons: string[] = [];
    if (!snapshot.connectors.cloudStorageConfigured) {
      degradedReasons.push('CLOUD_STORAGE_ALLOWED_DOMAINS not explicitly set; using standard S3/GCS/Azure/R2 HTTPS host patterns.');
    }
    if (!mediaReady) {
      degradedReasons.push('FFmpeg/FFprobe unavailable; server-side media extraction disabled.');
    }
    return {
      id: 'cloud_storage',
      available: true,
      configured: snapshot.connectors.cloudStorageConfigured,
      degradedReasons,
      missingEnvVars: snapshot.connectors.cloudStorageConfigured ? [] : ['CLOUD_STORAGE_ALLOWED_DOMAINS'],
      mediaPipelineReady: mediaReady
    };
  }
};

export const INITIAL_CONNECTORS: VideoSourceConnector[] = [
  youtubeConnector,
  vimeoConnector,
  twitchConnector,
  cloudStorageConnector,
  html5Connector,
  localUploadConnector
];
