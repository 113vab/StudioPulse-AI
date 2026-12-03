import type {
  PlaybackIncident,
  PlaybackSessionRecord,
  SessionQoEMetrics,
  TelemetryCapabilityDeclaration,
  ValidatedPlaybackEvent
} from '../../../src/types/qoe.ts';

export function sortEventsCanonically(
  events: ValidatedPlaybackEvent[]
): ValidatedPlaybackEvent[] {
  return [...events].sort((a, b) => {
    if (a.clientTimestampMs !== b.clientTimestampMs) {
      return a.clientTimestampMs - b.clientTimestampMs;
    }
    return a.sequenceIndex - b.sequenceIndex;
  });
}

export function computeSessionMetricsAndIncidents(params: {
  session: PlaybackSessionRecord;
  events: ValidatedPlaybackEvent[];
  capabilities: TelemetryCapabilityDeclaration;
}): {
  orderedEvents: ValidatedPlaybackEvent[];
  metrics: SessionQoEMetrics;
  incidents: PlaybackIncident[];
  warnings: string[];
} {
  const ordered = sortEventsCanonically(params.events);
  const warnings: string[] = [];
  const mech = params.capabilities.mechanism;

  // 1. Startup Delay: first play_requested -> first playback_started | first_frame
  const playReqEv = ordered.find((e) => e.type === 'play_requested');
  const firstFrameEv = playReqEv
    ? ordered.find(
        (e) =>
          (e.type === 'playback_started' || e.type === 'first_frame') &&
          e.clientTimestampMs >= playReqEv.clientTimestampMs
      )
    : ordered.find((e) => e.type === 'playback_started' || e.type === 'first_frame');

  let startupDelayVal: number | null = null;
  let startupStatus: 'measured' | 'unavailable' = 'unavailable';
  let startupMissing: string | undefined;
  const startupEvIds: string[] = [];

  if (playReqEv && firstFrameEv) {
    startupDelayVal = Math.max(0, firstFrameEv.clientTimestampMs - playReqEv.clientTimestampMs);
    startupStatus = 'measured';
    startupEvIds.push(playReqEv.eventId, firstFrameEv.eventId);
  } else {
    startupMissing =
      'Startup delay requires both a play_requested event and a subsequent playback_started/first_frame event.';
  }

  // 2. Active Playing Duration, Mid-stream Buffering Events & Duration
  let isPlaying = false;
  let playIntervalStartMs: number | null = null;
  let watchedDurationMs = 0;
  const watchedEvIds: string[] = [];

  let isBuffering = false;
  let activeBufferStartMs: number | null = null;
  let bufferingEventCount = 0;
  let totalBufferingDurationMs = 0;
  const bufferingEvIds: string[] = [];

  let hasStartedPlayback = false;
  let playbackInterruptionCount = 0;
  const interruptionEvIds: string[] = [];

  let lastQualityLabel: string | undefined;
  let qualitySwitchCount = 0;
  const qualityEvIds: string[] = [];

  let maxPositionSec = 0;
  let maxDurationSec = params.session.mediaDurationSec ?? 0;
  const completionEvIds: string[] = [];

  let maxDroppedFrames: number | null = null;
  let maxTotalFrames: number | null = null;
  const droppedEvIds: string[] = [];

  const incidents: PlaybackIncident[] = [];

  for (const ev of ordered) {
    if (typeof ev.positionSec === 'number' && Number.isFinite(ev.positionSec)) {
      if (ev.positionSec >= maxPositionSec) {
        maxPositionSec = ev.positionSec;
      }
      completionEvIds.push(ev.eventId);
    }
    if (typeof ev.durationSec === 'number' && Number.isFinite(ev.durationSec) && ev.durationSec > 0) {
      maxDurationSec = Math.max(maxDurationSec, ev.durationSec);
    }

    if (params.capabilities.exposesDroppedFrames && typeof ev.droppedFrames === 'number') {
      maxDroppedFrames =
        maxDroppedFrames === null ? ev.droppedFrames : Math.max(maxDroppedFrames, ev.droppedFrames);
      droppedEvIds.push(ev.eventId);
    }
    if (params.capabilities.exposesDroppedFrames && typeof ev.totalFrames === 'number') {
      maxTotalFrames =
        maxTotalFrames === null ? ev.totalFrames : Math.max(maxTotalFrames, ev.totalFrames);
    }

    switch (ev.type) {
      case 'playback_started':
      case 'first_frame':
      case 'playback_resumed': {
        if (isBuffering && activeBufferStartMs !== null) {
          totalBufferingDurationMs += Math.max(0, ev.clientTimestampMs - activeBufferStartMs);
          isBuffering = false;
          activeBufferStartMs = null;
          bufferingEvIds.push(ev.eventId);
        }
        hasStartedPlayback = true;
        if (!isPlaying) {
          isPlaying = true;
          playIntervalStartMs = ev.clientTimestampMs;
          watchedEvIds.push(ev.eventId);
        }
        break;
      }
      case 'buffering_start': {
        if (isPlaying && playIntervalStartMs !== null) {
          watchedDurationMs += Math.max(0, ev.clientTimestampMs - playIntervalStartMs);
          isPlaying = false;
          playIntervalStartMs = null;
          watchedEvIds.push(ev.eventId);
        }
        if (hasStartedPlayback && !isBuffering) {
          isBuffering = true;
          activeBufferStartMs = ev.clientTimestampMs;
          bufferingEventCount += 1;
          bufferingEvIds.push(ev.eventId);
        }
        break;
      }
      case 'buffering_end': {
        if (isBuffering && activeBufferStartMs !== null) {
          const dur = Math.max(0, ev.clientTimestampMs - activeBufferStartMs);
          totalBufferingDurationMs += dur;
          isBuffering = false;
          activeBufferStartMs = null;
          bufferingEvIds.push(ev.eventId);
        }
        if (hasStartedPlayback && !isPlaying) {
          isPlaying = true;
          playIntervalStartMs = ev.clientTimestampMs;
          watchedEvIds.push(ev.eventId);
        }
        break;
      }
      case 'playback_paused':
      case 'playback_stopped':
      case 'playback_ended': {
        if (isPlaying && playIntervalStartMs !== null) {
          watchedDurationMs += Math.max(0, ev.clientTimestampMs - playIntervalStartMs);
          isPlaying = false;
          playIntervalStartMs = null;
          watchedEvIds.push(ev.eventId);
        }
        if (isBuffering && activeBufferStartMs !== null) {
          totalBufferingDurationMs += Math.max(0, ev.clientTimestampMs - activeBufferStartMs);
          isBuffering = false;
          activeBufferStartMs = null;
          bufferingEvIds.push(ev.eventId);
        }
        break;
      }
      case 'playback_error': {
        playbackInterruptionCount += 1;
        interruptionEvIds.push(ev.eventId);
        if (isPlaying && playIntervalStartMs !== null) {
          watchedDurationMs += Math.max(0, ev.clientTimestampMs - playIntervalStartMs);
          isPlaying = false;
          playIntervalStartMs = null;
        }
        incidents.push({
          id: `inc_${incidents.length + 1}`,
          code: 'PLAYBACK_ERROR',
          severity: 'Critical',
          title: `Playback Error (${ev.errorCode || 'PLAYER_ERROR'})`,
          description: ev.errorMessage || 'Player emitted an error event during session.',
          timestampMs: ev.clientTimestampMs,
          positionSec: ev.positionSec,
          evidenceEventIds: [ev.eventId]
        });
        break;
      }
      case 'playback_interruption': {
        playbackInterruptionCount += 1;
        interruptionEvIds.push(ev.eventId);
        incidents.push({
          id: `inc_${incidents.length + 1}`,
          code: 'PLAYBACK_INTERRUPTION',
          severity: 'Warning',
          title: 'Playback Interruption',
          description: ev.errorMessage || 'Unexpected playback interruption recorded.',
          timestampMs: ev.clientTimestampMs,
          positionSec: ev.positionSec,
          evidenceEventIds: [ev.eventId]
        });
        break;
      }
      case 'quality_change': {
        const nextLabel = ev.qualityLabel || ev.resolution;
        if (nextLabel) {
          if (lastQualityLabel !== undefined && nextLabel !== lastQualityLabel) {
            qualitySwitchCount += 1;
            qualityEvIds.push(ev.eventId);
          }
          lastQualityLabel = nextLabel;
        }
        break;
      }
      default:
        break;
    }
  }

  // Close open playing or buffering intervals cleanly at session end or last event timestamp
  const lastEventTs = ordered.length > 0 ? ordered[ordered.length - 1].clientTimestampMs : null;
  const closeTs = params.session.endedAt
    ? Math.max(new Date(params.session.endedAt).getTime(), lastEventTs ?? 0)
    : lastEventTs;

  if (isPlaying && playIntervalStartMs !== null && closeTs !== null) {
    watchedDurationMs += Math.max(0, closeTs - playIntervalStartMs);
  }
  if (isBuffering && activeBufferStartMs !== null && closeTs !== null) {
    totalBufferingDurationMs += Math.max(0, closeTs - activeBufferStartMs);
    warnings.push(
      'Session ended or reported while a mid-stream buffering interval was still open; duration closed at latest session timestamp.'
    );
  }

  // Fallback watched time estimate from maxPositionSec if heartbeats exist without play/pause transitions
  let watchedCalcMethod = 'Sum of active playing state intervals (playback_started/resumed to pause/buffer/end).';
  if (watchedDurationMs === 0 && maxPositionSec > 0 && ordered.length > 0) {
    watchedDurationMs = Math.round(maxPositionSec * 1000);
    watchedCalcMethod =
      'Estimated from maximum observed playback positionSec due to missing start/pause transitions.';
    warnings.push('Playback state transitions were incomplete; watched duration derived from position heartbeats.');
  }

  // 3. Rebuffer Ratio
  const rebufferDenomMs = watchedDurationMs + totalBufferingDurationMs;
  const bufferingExposed = params.capabilities.exposesBufferingEvents;
  let rebufferRatioVal: number | null = null;
  let rebufferStatus: 'measured' | 'unavailable' = 'unavailable';
  let rebufferMissing: string | undefined;

  if (!bufferingExposed) {
    rebufferMissing = `Connector "${params.session.sourceType}" (${mech}) does not expose mid-stream buffering events.`;
  } else if (rebufferDenomMs > 0) {
    rebufferRatioVal = Number((totalBufferingDurationMs / rebufferDenomMs).toFixed(4));
    rebufferStatus = 'measured';
  } else {
    rebufferMissing = 'Zero active playback or buffering time observed; rebuffer ratio denominator is 0.';
  }

  // 4. Average Buffering Duration
  let avgBufferVal: number | null = null;
  let avgBufferStatus: 'measured' | 'unavailable' | 'not_applicable' = 'unavailable';
  let avgBufferMissing: string | undefined;
  if (!bufferingExposed) {
    avgBufferMissing = `Connector "${params.session.sourceType}" does not expose buffering intervals.`;
  } else if (bufferingEventCount > 0) {
    avgBufferVal = Math.round(totalBufferingDurationMs / bufferingEventCount);
    avgBufferStatus = 'measured';
  } else {
    avgBufferStatus = 'not_applicable';
    avgBufferMissing = 'No mid-stream buffering events occurred during this session.';
  }

  // 5. Completion Ratio
  let completionVal: number | null = null;
  let completionStatus: 'measured' | 'unavailable' | 'not_applicable' = 'unavailable';
  let completionMissing: string | undefined;
  if (params.session.isLive) {
    completionStatus = 'not_applicable';
    completionMissing = 'Completion ratio is not applicable for live streams without finite duration.';
  } else if (maxDurationSec > 0 && completionEvIds.length > 0) {
    completionVal = Number(Math.min(1, Math.max(0, maxPositionSec / maxDurationSec)).toFixed(4));
    completionStatus = 'measured';
  } else {
    completionMissing = 'Media duration or playback position telemetry was not observed.';
  }

  // 6. Incidents from aggregated metrics
  if (startupDelayVal !== null && startupDelayVal > 3000) {
    incidents.push({
      id: `inc_${incidents.length + 1}`,
      code: 'EXCESSIVE_STARTUP_DELAY',
      severity: startupDelayVal > 6000 ? 'Critical' : 'Warning',
      title: `Elevated Startup Delay (${startupDelayVal} ms)`,
      description: `Time from play_requested to first frame reached ${startupDelayVal} ms (> 3000 ms threshold).`,
      evidenceEventIds: startupEvIds
    });
  }

  if (bufferingEventCount > 0) {
    incidents.push({
      id: `inc_${incidents.length + 1}`,
      code: 'MIDSTREAM_REBUFFERING',
      severity: bufferingEventCount >= 3 ? 'Critical' : 'Warning',
      title: `Mid-Stream Buffering (${bufferingEventCount} event${bufferingEventCount > 1 ? 's' : ''})`,
      description: `Observed ${bufferingEventCount} mid-stream buffering event(s) totaling ${totalBufferingDurationMs} ms.`,
      evidenceEventIds: Array.from(new Set(bufferingEvIds))
    });
  }

  if (rebufferRatioVal !== null && rebufferRatioVal >= 0.05) {
    incidents.push({
      id: `inc_${incidents.length + 1}`,
      code: 'HIGH_REBUFFER_RATIO',
      severity: rebufferRatioVal >= 0.15 ? 'Critical' : 'Warning',
      title: `High Rebuffer Ratio (${(rebufferRatioVal * 100).toFixed(2)}%)`,
      description: `Rebuffer ratio reached ${(rebufferRatioVal * 100).toFixed(2)}% of active session time.`,
      evidenceEventIds: Array.from(new Set([...bufferingEvIds, ...watchedEvIds]))
    });
  }

  if (params.capabilities.exposesQualityChanges && qualitySwitchCount >= 3) {
    incidents.push({
      id: `inc_${incidents.length + 1}`,
      code: 'FREQUENT_QUALITY_SWITCHES',
      severity: 'Warning',
      title: `Frequent Quality Switches (${qualitySwitchCount})`,
      description: `Observed ${qualitySwitchCount} player quality/resolution changes during playback.`,
      evidenceEventIds: qualityEvIds
    });
  }

  if (maxDroppedFrames !== null && maxDroppedFrames >= 30) {
    incidents.push({
      id: `inc_${incidents.length + 1}`,
      code: 'DROPPED_FRAMES_SPIKE',
      severity: 'Warning',
      title: `Dropped Frames Observed (${maxDroppedFrames})`,
      description: `Browser media element reported ${maxDroppedFrames} dropped video frames.`,
      evidenceEventIds: droppedEvIds
    });
  }

  // 7. StudioPulse Session Stability Score (0-100, strictly distinct from ITU-T P.1203 MOS)
  let stabilityValue: number | null = null;
  let stabilityMissing: string | undefined;
  const stabilityEvidenceIds = Array.from(
    new Set([...startupEvIds, ...bufferingEvIds, ...interruptionEvIds, ...watchedEvIds])
  );

  if (watchedDurationMs > 0 || playbackInterruptionCount > 0) {
    const rebufferPct = (rebufferRatioVal ?? 0) * 100;
    const rebufferPenalty = Math.min(50, rebufferPct * 2.5);
    const countPenalty = Math.min(20, bufferingEventCount * 3);
    const startupPenalty =
      startupDelayVal !== null && startupDelayVal > 2000
        ? Math.min(15, ((startupDelayVal - 2000) / 1000) * 2.5)
        : 0;
    const interruptionPenalty = Math.min(25, playbackInterruptionCount * 10);

    const rawScore = 100 - rebufferPenalty - countPenalty - startupPenalty - interruptionPenalty;
    stabilityValue = Number(Math.max(0, Math.min(100, rawScore)).toFixed(1));
  } else {
    stabilityMissing = 'Insufficient playback telemetry observed to compute session stability score.';
  }

  const metrics: SessionQoEMetrics = {
    startupDelayMs: {
      value: startupDelayVal,
      unit: 'ms',
      formula: 't(first playback_started|first_frame) - t(first play_requested)',
      denominator: 'Single startup transition',
      collectionSource: mech,
      calculationMethod: 'Server-side timestamp delta between play request and first rendered frame.',
      status: startupStatus,
      missingReason: startupMissing,
      evidenceEventIds: startupEvIds
    },
    bufferingEventCount: {
      value: bufferingExposed ? bufferingEventCount : null,
      unit: 'events',
      formula: 'count(mid-stream buffering_start after playback_started)',
      denominator: 'Session',
      collectionSource: mech,
      calculationMethod: 'Count of mid-stream buffering_start events excluding pre-roll startup.',
      status: bufferingExposed ? 'measured' : 'unavailable',
      missingReason: bufferingExposed
        ? undefined
        : `Connector "${params.session.sourceType}" does not expose mid-stream buffering events.`,
      evidenceEventIds: Array.from(new Set(bufferingEvIds))
    },
    totalBufferingDurationMs: {
      value: bufferingExposed ? totalBufferingDurationMs : null,
      unit: 'ms',
      formula: 'sum(t(buffering_end) - t(buffering_start))',
      denominator: 'Session',
      collectionSource: mech,
      calculationMethod: 'Sum of paired mid-stream buffering interval durations.',
      status: bufferingExposed ? 'measured' : 'unavailable',
      missingReason: bufferingExposed
        ? undefined
        : `Connector "${params.session.sourceType}" does not expose mid-stream buffering durations.`,
      evidenceEventIds: Array.from(new Set(bufferingEvIds))
    },
    rebufferRatio: {
      value: rebufferRatioVal,
      unit: 'ratio (0-1)',
      formula: 'totalBufferingDurationMs / (watchedDurationMs + totalBufferingDurationMs)',
      denominator: `watchedDurationMs (${watchedDurationMs} ms) + totalBufferingDurationMs (${totalBufferingDurationMs} ms)`,
      collectionSource: mech,
      calculationMethod: 'Ratio of mid-stream rebuffering time to total active session time.',
      status: rebufferStatus,
      missingReason: rebufferMissing,
      evidenceEventIds: Array.from(new Set([...bufferingEvIds, ...watchedEvIds]))
    },
    averageBufferingDurationMs: {
      value: avgBufferVal,
      unit: 'ms',
      formula: 'totalBufferingDurationMs / bufferingEventCount',
      denominator: `bufferingEventCount (${bufferingEventCount})`,
      collectionSource: mech,
      calculationMethod: 'Arithmetic mean duration across observed mid-stream buffering events.',
      status: avgBufferStatus,
      missingReason: avgBufferMissing,
      evidenceEventIds: Array.from(new Set(bufferingEvIds))
    },
    playbackInterruptionCount: {
      value: playbackInterruptionCount,
      unit: 'events',
      formula: 'count(playback_error) + count(playback_interruption)',
      denominator: 'Session',
      collectionSource: mech,
      calculationMethod: 'Count of fatal errors and unexpected playback interruptions.',
      status: 'measured',
      evidenceEventIds: interruptionEvIds
    },
    playbackCompletionRatio: {
      value: completionVal,
      unit: 'ratio (0-1)',
      formula: 'min(1, maxObservedPositionSec / mediaDurationSec)',
      denominator: maxDurationSec > 0 ? `mediaDurationSec (${maxDurationSec}s)` : 'unknown',
      collectionSource: mech,
      calculationMethod: 'Maximum observed playback position divided by verified media duration.',
      status: completionStatus,
      missingReason: completionMissing,
      evidenceEventIds: Array.from(new Set(completionEvIds))
    },
    qualitySwitchCount: {
      value: params.capabilities.exposesQualityChanges ? qualitySwitchCount : null,
      unit: 'switches',
      formula: 'count(quality_change where label/resolution != previous)',
      denominator: 'Session',
      collectionSource: mech,
      calculationMethod: 'Count of distinct quality/resolution transitions excluding initial baseline.',
      status: params.capabilities.exposesQualityChanges ? 'measured' : 'unavailable',
      missingReason: params.capabilities.exposesQualityChanges
        ? undefined
        : `Connector "${params.session.sourceType}" does not expose quality switches.`,
      evidenceEventIds: qualityEvIds
    },
    droppedFramesCount: {
      value: params.capabilities.exposesDroppedFrames ? maxDroppedFrames : null,
      unit: 'frames',
      formula: 'max(reported droppedVideoFrames)',
      denominator: maxTotalFrames ? `totalFrames (${maxTotalFrames})` : 'Browser playback quality API',
      collectionSource: mech,
      calculationMethod: 'Maximum cumulative dropped frames reported by browser getVideoPlaybackQuality().',
      status:
        params.capabilities.exposesDroppedFrames && maxDroppedFrames !== null
          ? 'measured'
          : 'unavailable',
      missingReason: !params.capabilities.exposesDroppedFrames
        ? `Connector "${params.session.sourceType}" does not expose dropped frame counters.`
        : maxDroppedFrames === null
        ? 'Browser did not report getVideoPlaybackQuality().droppedVideoFrames in this session.'
        : undefined,
      evidenceEventIds: droppedEvIds
    },
    watchedDurationMs: {
      value: watchedDurationMs,
      unit: 'ms',
      formula: 'sum(active playing intervals)',
      denominator: 'Session',
      collectionSource: mech,
      calculationMethod: watchedCalcMethod,
      status: watchedDurationMs > 0 || hasStartedPlayback ? 'measured' : 'unavailable',
      missingReason:
        watchedDurationMs === 0 && !hasStartedPlayback
          ? 'No active playback interval recorded.'
          : undefined,
      evidenceEventIds: Array.from(new Set(watchedEvIds))
    },
    studioPulseStabilityScore: {
      value: stabilityValue,
      scale: '0-100',
      scoreLabel: 'StudioPulse Session Stability Indicator (Analytical, 0–100)',
      isOfficialItuP1203Mos: false,
      provenanceTier: 'CALCULATED VALUE',
      formula:
        '100 - min(50, rebufferRatioPct*2.5) - min(20, bufferingEvents*3) - min(15, max(0, startupMs-2000)/1000*2.5) - min(25, interruptions*10)',
      disclaimer:
        'Analytical indicator derived strictly from observed client session events. Not an official ITU-T P.1203 MOS score.',
      evidenceEventIds: stabilityEvidenceIds,
      missingReason: stabilityMissing
    }
  };

  return {
    orderedEvents: ordered,
    metrics,
    incidents,
    warnings
  };
}
