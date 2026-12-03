import type {
  BufferedRangeSample,
  ClientPlaybackEventInput,
  PlaybackEventType,
  TelemetryCapabilityDeclaration
} from '../../types/qoe.ts';
import type { PlaybackInstrumentationMechanism, VideoSourceType } from '../../types/video.ts';
import { getTelemetryCapabilities } from './capabilities.ts';

export type TelemetryEventSink = (event: ClientPlaybackEventInput) => void;

export interface PlaybackTelemetryAdapter<TTarget = unknown> {
  readonly sourceType: VideoSourceType;
  readonly mechanism: PlaybackInstrumentationMechanism;
  readonly telemetryCapabilities: TelemetryCapabilityDeclaration;
  attach(target: TTarget, emit: TelemetryEventSink): () => void;
}

function makeEventId(prefix: string): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

function buildEvent(
  type: PlaybackEventType,
  extras: Partial<Omit<ClientPlaybackEventInput, 'eventId' | 'type' | 'clientTimestampMs'>> = {}
): ClientPlaybackEventInput {
  return {
    eventId: makeEventId('evt'),
    type,
    clientTimestampMs: Date.now(),
    ...extras
  };
}

// ============================================================
// 1. HTML5 & StudioPulse Local Video Player Adapter
// ============================================================

export interface Html5VideoLike {
  currentTime: number;
  duration: number;
  videoWidth?: number;
  videoHeight?: number;
  buffered?: {
    length: number;
    start(index: number): number;
    end(index: number): number;
  };
  error?: { code?: number; message?: string } | null;
  getVideoPlaybackQuality?: () => {
    droppedVideoFrames?: number;
    totalVideoFrames?: number;
  };
  addEventListener(type: string, listener: (ev?: unknown) => void): void;
  removeEventListener(type: string, listener: (ev?: unknown) => void): void;
}

function extractBufferedRanges(video: Html5VideoLike): BufferedRangeSample[] | undefined {
  if (!video.buffered || typeof video.buffered.length !== 'number') return undefined;
  const ranges: BufferedRangeSample[] = [];
  for (let i = 0; i < Math.min(video.buffered.length, 10); i++) {
    ranges.push({
      startSec: Number(video.buffered.start(i).toFixed(2)),
      endSec: Number(video.buffered.end(i).toFixed(2))
    });
  }
  return ranges;
}

function extractDroppedQuality(video: Html5VideoLike): {
  droppedFrames?: number;
  totalFrames?: number;
} {
  if (typeof video.getVideoPlaybackQuality !== 'function') return {};
  const q = video.getVideoPlaybackQuality();
  return {
    droppedFrames:
      typeof q?.droppedVideoFrames === 'number' ? q.droppedVideoFrames : undefined,
    totalFrames:
      typeof q?.totalVideoFrames === 'number' ? q.totalVideoFrames : undefined
  };
}

export class Html5PlaybackAdapter implements PlaybackTelemetryAdapter<Html5VideoLike> {
  readonly sourceType: VideoSourceType;
  readonly mechanism = 'html5_media_element' as const;
  readonly telemetryCapabilities: TelemetryCapabilityDeclaration;

  constructor(sourceType: 'html5' | 'local_upload' | 'cloud_storage' = 'html5') {
    this.sourceType = sourceType;
    this.telemetryCapabilities = getTelemetryCapabilities(sourceType);
  }

  attach(video: Html5VideoLike, emit: TelemetryEventSink): () => void {
    let hasStarted = false;
    let isBuffering = false;
    let lastResolution = '';
    let lastHeartbeatMs = 0;

    const baseSnapshot = () => {
      const durationSec =
        Number.isFinite(video.duration) && video.duration > 0
          ? Number(video.duration.toFixed(2))
          : undefined;
      const positionSec =
        Number.isFinite(video.currentTime) && video.currentTime >= 0
          ? Number(video.currentTime.toFixed(2))
          : 0;
      const quality = extractDroppedQuality(video);
      return {
        positionSec,
        durationSec,
        bufferedRanges: extractBufferedRanges(video),
        droppedFrames: quality.droppedFrames,
        totalFrames: quality.totalFrames
      };
    };

    const onLoadedMetadata = () => {
      emit(buildEvent('player_ready', baseSnapshot()));
    };

    const onPlay = () => {
      emit(buildEvent(hasStarted ? 'playback_resumed' : 'play_requested', baseSnapshot()));
    };

    const onPlaying = () => {
      if (isBuffering) {
        isBuffering = false;
        emit(buildEvent('buffering_end', baseSnapshot()));
      }
      if (!hasStarted) {
        hasStarted = true;
        emit(buildEvent('playback_started', baseSnapshot()));
      }
    };

    const onWaiting = () => {
      if (hasStarted && !isBuffering) {
        isBuffering = true;
        emit(buildEvent('buffering_start', baseSnapshot()));
      }
    };

    const onPause = () => {
      if (hasStarted) {
        emit(buildEvent('playback_paused', baseSnapshot()));
      }
    };

    const onEnded = () => {
      if (isBuffering) {
        isBuffering = false;
        emit(buildEvent('buffering_end', baseSnapshot()));
      }
      emit(buildEvent('playback_ended', baseSnapshot()));
    };

    const onError = () => {
      emit(
        buildEvent('playback_error', {
          ...baseSnapshot(),
          errorCode: video.error?.code ? `MEDIA_ERR_${video.error.code}` : 'MEDIA_ERROR',
          errorMessage: video.error?.message || 'HTML5 media playback error occurred.'
        })
      );
    };

    const onResize = () => {
      if (video.videoWidth && video.videoHeight) {
        const res = `${video.videoWidth}x${video.videoHeight}`;
        if (res !== lastResolution) {
          lastResolution = res;
          if (this.telemetryCapabilities.exposesQualityChanges) {
            emit(
              buildEvent('quality_change', {
                ...baseSnapshot(),
                resolution: res,
                qualityLabel: `${video.videoHeight}p`
              })
            );
          }
        }
      }
    };

    const onTimeUpdate = () => {
      const now = Date.now();
      if (now - lastHeartbeatMs >= 4000) {
        lastHeartbeatMs = now;
        emit(buildEvent('progress_heartbeat', baseSnapshot()));
      }
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('play', onPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('stalled', onWaiting);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onError);
    video.addEventListener('resize', onResize);
    video.addEventListener('timeupdate', onTimeUpdate);

    return () => {
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onWaiting);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onError);
      video.removeEventListener('resize', onResize);
      video.removeEventListener('timeupdate', onTimeUpdate);
    };
  }
}

export class StudioPulseLocalPlayerAdapter extends Html5PlaybackAdapter {
  constructor() {
    super('local_upload');
  }
}

// ============================================================
// 2. YouTube IFrame Player API Adapter
// ============================================================

export interface YouTubePlayerLike {
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlaybackQuality?: () => string;
  addEventListener?: (event: string, listener: (e: { data: unknown }) => void) => void;
  removeEventListener?: (event: string, listener: (e: { data: unknown }) => void) => void;
}

export interface YouTubeBridgeTarget {
  player: YouTubePlayerLike;
  onStateChangeHandler?: (listener: (stateCode: number) => void) => () => void;
  onQualityChangeHandler?: (listener: (qualityLabel: string) => void) => () => void;
  onErrorHandler?: (listener: (errorCode: number) => void) => () => void;
}

export class YouTubeIframePlaybackAdapter implements PlaybackTelemetryAdapter<YouTubeBridgeTarget> {
  readonly sourceType = 'youtube' as const;
  readonly mechanism = 'youtube_iframe_api' as const;
  readonly telemetryCapabilities = getTelemetryCapabilities('youtube');

  attach(target: YouTubeBridgeTarget, emit: TelemetryEventSink): () => void {
    let hasStarted = false;
    let isBuffering = false;
    let isPaused = false;

    const snapshot = () => ({
      positionSec:
        typeof target.player.getCurrentTime === 'function'
          ? Number((target.player.getCurrentTime() || 0).toFixed(2))
          : undefined,
      durationSec:
        typeof target.player.getDuration === 'function' && target.player.getDuration() > 0
          ? Number(target.player.getDuration().toFixed(2))
          : undefined,
      qualityLabel:
        typeof target.player.getPlaybackQuality === 'function'
          ? target.player.getPlaybackQuality()
          : undefined
    });

    emit(buildEvent('player_ready', snapshot()));

    const handleState = (state: number) => {
      // YT.PlayerState: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
      if (state === 3) {
        if (!hasStarted) {
          emit(buildEvent('play_requested', snapshot()));
        } else if (!isBuffering) {
          isBuffering = true;
          emit(buildEvent('buffering_start', snapshot()));
        }
      } else if (state === 1) {
        if (isBuffering) {
          isBuffering = false;
          emit(buildEvent('buffering_end', snapshot()));
        }
        if (!hasStarted) {
          hasStarted = true;
          emit(buildEvent('playback_started', snapshot()));
        } else if (isPaused) {
          isPaused = false;
          emit(buildEvent('playback_resumed', snapshot()));
        }
      } else if (state === 2) {
        if (hasStarted) {
          isPaused = true;
          emit(buildEvent('playback_paused', snapshot()));
        }
      } else if (state === 0) {
        if (isBuffering) {
          isBuffering = false;
          emit(buildEvent('buffering_end', snapshot()));
        }
        emit(buildEvent('playback_ended', snapshot()));
      }
    };

    const handleQuality = (qualityLabel: string) => {
      if (qualityLabel) {
        emit(buildEvent('quality_change', { ...snapshot(), qualityLabel }));
      }
    };

    const handleError = (errorCode: number) => {
      emit(
        buildEvent('playback_error', {
          ...snapshot(),
          errorCode: `YT_ERR_${errorCode}`,
          errorMessage: `YouTube IFrame Player error code ${errorCode}`
        })
      );
    };

    const cleanups: Array<() => void> = [];
    if (target.onStateChangeHandler) {
      cleanups.push(target.onStateChangeHandler(handleState));
    }
    if (target.onQualityChangeHandler) {
      cleanups.push(target.onQualityChangeHandler(handleQuality));
    }
    if (target.onErrorHandler) {
      cleanups.push(target.onErrorHandler(handleError));
    }

    if (target.player.addEventListener) {
      const stateListener = (ev: { data: unknown }) => handleState(Number(ev?.data));
      const qualListener = (ev: { data: unknown }) => handleQuality(String(ev?.data || ''));
      const errListener = (ev: { data: unknown }) => handleError(Number(ev?.data));
      target.player.addEventListener('onStateChange', stateListener);
      target.player.addEventListener('onPlaybackQualityChange', qualListener);
      target.player.addEventListener('onError', errListener);
      cleanups.push(() => {
        target.player.removeEventListener?.('onStateChange', stateListener);
        target.player.removeEventListener?.('onPlaybackQualityChange', qualListener);
        target.player.removeEventListener?.('onError', errListener);
      });
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }
}

// ============================================================
// 3. Vimeo Player SDK Adapter
// ============================================================

export interface VimeoPlayerLike {
  on(event: string, callback: (data?: Record<string, unknown>) => void): void;
  off?(event: string, callback: (data?: Record<string, unknown>) => void): void;
}

export class VimeoPlayerPlaybackAdapter implements PlaybackTelemetryAdapter<VimeoPlayerLike> {
  readonly sourceType = 'vimeo' as const;
  readonly mechanism = 'vimeo_player_sdk' as const;
  readonly telemetryCapabilities = getTelemetryCapabilities('vimeo');

  attach(player: VimeoPlayerLike, emit: TelemetryEventSink): () => void {
    let hasStarted = false;
    let isBuffering = false;
    let lastHeartbeatMs = 0;

    const mapPos = (data?: Record<string, unknown>) => ({
      positionSec: typeof data?.seconds === 'number' ? Number(data.seconds.toFixed(2)) : undefined,
      durationSec: typeof data?.duration === 'number' ? Number(data.duration.toFixed(2)) : undefined
    });

    const onLoaded = (d?: Record<string, unknown>) => emit(buildEvent('player_ready', mapPos(d)));
    const onPlay = (d?: Record<string, unknown>) => {
      emit(buildEvent(hasStarted ? 'playback_resumed' : 'play_requested', mapPos(d)));
    };
    const onPlaying = (d?: Record<string, unknown>) => {
      if (isBuffering) {
        isBuffering = false;
        emit(buildEvent('buffering_end', mapPos(d)));
      }
      if (!hasStarted) {
        hasStarted = true;
        emit(buildEvent('playback_started', mapPos(d)));
      }
    };
    const onBufferStart = (d?: Record<string, unknown>) => {
      if (hasStarted && !isBuffering) {
        isBuffering = true;
        emit(buildEvent('buffering_start', mapPos(d)));
      }
    };
    const onBufferEnd = (d?: Record<string, unknown>) => {
      if (isBuffering) {
        isBuffering = false;
        emit(buildEvent('buffering_end', mapPos(d)));
      }
    };
    const onPause = (d?: Record<string, unknown>) => emit(buildEvent('playback_paused', mapPos(d)));
    const onEnded = (d?: Record<string, unknown>) => emit(buildEvent('playback_ended', mapPos(d)));
    const onQualityChange = (d?: Record<string, unknown>) => {
      const qualityLabel = typeof d?.quality === 'string' ? d.quality : undefined;
      if (qualityLabel) {
        emit(buildEvent('quality_change', { ...mapPos(d), qualityLabel }));
      }
    };
    const onTimeUpdate = (d?: Record<string, unknown>) => {
      const now = Date.now();
      if (now - lastHeartbeatMs >= 4000) {
        lastHeartbeatMs = now;
        emit(buildEvent('progress_heartbeat', mapPos(d)));
      }
    };
    const onError = (d?: Record<string, unknown>) => {
      emit(
        buildEvent('playback_error', {
          errorCode: typeof d?.name === 'string' ? d.name : 'VIMEO_ERROR',
          errorMessage: typeof d?.message === 'string' ? d.message : 'Vimeo player error.'
        })
      );
    };

    const bindings: Array<[string, (d?: Record<string, unknown>) => void]> = [
      ['loaded', onLoaded],
      ['play', onPlay],
      ['playing', onPlaying],
      ['bufferstart', onBufferStart],
      ['bufferend', onBufferEnd],
      ['pause', onPause],
      ['ended', onEnded],
      ['qualitychange', onQualityChange],
      ['timeupdate', onTimeUpdate],
      ['error', onError]
    ];

    for (const [ev, fn] of bindings) {
      player.on(ev, fn);
    }

    return () => {
      if (player.off) {
        for (const [ev, fn] of bindings) {
          player.off(ev, fn);
        }
      }
    };
  }
}

// ============================================================
// 4. Twitch Embed Player API Adapter
// ============================================================

export interface TwitchPlayerLike {
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getQuality?: () => string;
  addEventListener(event: string, listener: (data?: unknown) => void): void;
  removeEventListener?(event: string, listener: (data?: unknown) => void): void;
}

export class TwitchEmbedPlaybackAdapter implements PlaybackTelemetryAdapter<TwitchPlayerLike> {
  readonly sourceType = 'twitch' as const;
  readonly mechanism = 'twitch_embed_sdk' as const;
  readonly telemetryCapabilities = getTelemetryCapabilities('twitch');

  attach(player: TwitchPlayerLike, emit: TelemetryEventSink): () => void {
    let hasStarted = false;
    let isPaused = false;

    const snapshot = () => ({
      positionSec:
        typeof player.getCurrentTime === 'function'
          ? Number((player.getCurrentTime() || 0).toFixed(2))
          : undefined,
      durationSec:
        typeof player.getDuration === 'function' && player.getDuration() > 0
          ? Number(player.getDuration().toFixed(2))
          : undefined,
      qualityLabel: typeof player.getQuality === 'function' ? player.getQuality() : undefined
    });

    const onReady = () => emit(buildEvent('player_ready', snapshot()));
    const onPlay = () => {
      emit(buildEvent(hasStarted ? 'playback_resumed' : 'play_requested', snapshot()));
    };
    const onPlaying = () => {
      if (!hasStarted) {
        hasStarted = true;
        emit(buildEvent('playback_started', snapshot()));
      } else if (isPaused) {
        isPaused = false;
        emit(buildEvent('playback_resumed', snapshot()));
      }
    };
    const onPause = () => {
      isPaused = true;
      emit(buildEvent('playback_paused', snapshot()));
    };
    const onEnded = () => emit(buildEvent('playback_ended', snapshot()));
    const onOffline = () => {
      emit(
        buildEvent('playback_interruption', {
          ...snapshot(),
          errorCode: 'TWITCH_OFFLINE',
          errorMessage: 'Twitch broadcast went offline.'
        })
      );
    };

    const bindings: Array<[string, () => void]> = [
      ['ready', onReady],
      ['play', onPlay],
      ['playing', onPlaying],
      ['pause', onPause],
      ['ended', onEnded],
      ['offline', onOffline]
    ];

    for (const [ev, fn] of bindings) {
      player.addEventListener(ev, fn);
    }

    return () => {
      if (player.removeEventListener) {
        for (const [ev, fn] of bindings) {
          player.removeEventListener(ev, fn);
        }
      }
    };
  }
}

export function createPlaybackAdapter(sourceType: VideoSourceType): PlaybackTelemetryAdapter {
  switch (sourceType) {
    case 'youtube':
      return new YouTubeIframePlaybackAdapter();
    case 'vimeo':
      return new VimeoPlayerPlaybackAdapter();
    case 'twitch':
      return new TwitchEmbedPlaybackAdapter();
    case 'local_upload':
      return new StudioPulseLocalPlayerAdapter();
    case 'cloud_storage':
      return new Html5PlaybackAdapter('cloud_storage');
    case 'html5':
    default:
      return new Html5PlaybackAdapter('html5');
  }
}
