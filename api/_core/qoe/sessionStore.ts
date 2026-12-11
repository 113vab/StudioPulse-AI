import crypto from 'node:crypto';
import { getTelemetryCapabilities } from '../../../src/lib/playback/capabilities.ts';
import type {
  BufferedRangeSample,
  PlaybackEventType,
  PlaybackSessionRecord,
  SessionQoEReport,
  ValidatedPlaybackEvent
} from '../../../src/types/qoe.ts';
import type { VideoSourceType } from '../../../src/types/video.ts';
import {
  globalClickHouseSink,
  type ClickHouseAnalyticalSink
} from '../db/clickhouseMigrations.ts';
import {
  getGlobalMetadataDb,
  type SqliteMetadataDatabase
} from '../db/metadataDb.ts';
import { EvidenceGraphStore } from '../evidence/evidenceGraph.ts';
import { ApiError } from '../security/gateway.ts';
import {
  ContentAnalysisStore,
  globalContentAnalysisStore
} from '../storage/contentAnalysisStore.ts';
import {
  VideoAssetStore,
  globalVideoAssetStore
} from '../storage/videoAssetStore.ts';
import { computeSessionMetricsAndIncidents } from './metricsEngine.ts';

const VALID_EVENT_TYPES = new Set<PlaybackEventType>([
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
]);

const VALID_SOURCE_TYPES = new Set<VideoSourceType>([
  'youtube',
  'vimeo',
  'twitch',
  'html5',
  'local_upload',
  'cloud_storage'
]);

const MAX_EVENTS_PER_SESSION = 5000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_PAST_SKEW_BEFORE_SESSION_MS = 10 * 60 * 1000;

interface SessionRow {
  id: string;
  owner_token_hash: string;
  created_at_ms: number;
  next_sequence: number;
  deduplicated_count: number;
  payload_json: string;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export class PlaybackSessionStore {
  private readonly dbOverride?: SqliteMetadataDatabase;
  private readonly chSink: ClickHouseAnalyticalSink;

  constructor(
    db?: SqliteMetadataDatabase,
    chSink: ClickHouseAnalyticalSink = globalClickHouseSink
  ) {
    this.dbOverride = db;
    this.chSink = chSink;
  }

  private getDb(): SqliteMetadataDatabase {
    return this.dbOverride ?? getGlobalMetadataDb();
  }

  createSession(params: {
    videoId?: string;
    sourceType?: VideoSourceType;
    sourceUrl?: string;
    title?: string;
    isLive?: boolean;
    mediaDurationSec?: number;
    assetStore?: VideoAssetStore;
  }): { session: PlaybackSessionRecord; sessionToken: string } {
    const db = this.getDb();
    const assets =
      params.assetStore ??
      (this.dbOverride ? new VideoAssetStore(this.dbOverride, this.chSink) : globalVideoAssetStore);

    let resolvedSourceType = params.sourceType;
    let resolvedTitle = params.title?.trim();
    let resolvedUrl = params.sourceUrl?.trim();
    let resolvedDuration = params.mediaDurationSec;
    let resolvedLive = params.isLive;

    if (params.videoId) {
      const asset = assets.getById(params.videoId);
      if (!asset) {
        throw new ApiError(404, 'VIDEO_NOT_FOUND', `Video asset "${params.videoId}" was not found.`);
      }
      resolvedSourceType = asset.sourceType;
      resolvedTitle = resolvedTitle || asset.title;
      resolvedUrl = resolvedUrl || asset.sourceUrl;
      resolvedDuration =
        resolvedDuration ??
        asset.probedMetadata?.durationSec ??
        asset.inspection.metadata?.durationSec;
      resolvedLive = resolvedLive ?? asset.inspection.metadata?.isLive;
    }

    if (!resolvedSourceType || !VALID_SOURCE_TYPES.has(resolvedSourceType)) {
      throw new ApiError(
        400,
        'INVALID_SOURCE_TYPE',
        'A valid sourceType (youtube, vimeo, twitch, html5, local_upload, cloud_storage) or videoId is required.'
      );
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const id = `sess_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const capabilities = getTelemetryCapabilities(resolvedSourceType);

    const record: PlaybackSessionRecord = {
      id,
      videoId: params.videoId,
      sourceType: resolvedSourceType,
      sourceUrl: resolvedUrl,
      title: (resolvedTitle || `${resolvedSourceType} Playback Session`).slice(0, 200),
      isLive: Boolean(resolvedLive),
      mediaDurationSec:
        typeof resolvedDuration === 'number' && Number.isFinite(resolvedDuration) && resolvedDuration > 0
          ? Number(resolvedDuration.toFixed(2))
          : undefined,
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
      eventCount: 0,
      deduplicatedEventCount: 0,
      telemetryCapabilities: capabilities
    };

    db.runTransaction(() => {
      db.db
        .prepare(
          `INSERT INTO playback_sessions
            (id, video_id, source_type, owner_token_hash, status, created_at_ms, created_at, updated_at, ended_at, next_sequence, deduplicated_count, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          record.videoId ?? null,
          record.sourceType,
          hashToken(sessionToken),
          record.status,
          nowMs,
          record.createdAt,
          record.updatedAt,
          null,
          1,
          0,
          JSON.stringify(record)
        );
    });

    void this.chSink.syncRow({
      table: 'sp_playback_sessions',
      db,
      row: {
        id: record.id,
        video_id: record.videoId ?? null,
        source_type: record.sourceType,
        status: record.status,
        event_count: 0,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        ended_at: null,
        payload_json: JSON.stringify(record)
      }
    });

    return { session: record, sessionToken };
  }

  private assertAuthorized(
    sessionId: string,
    providedToken: string | undefined
  ): { row: SessionRow; record: PlaybackSessionRecord } {
    if (!providedToken || providedToken.trim() === '') {
      throw new ApiError(
        401,
        'SESSION_UNAUTHORIZED',
        'Missing X-Session-Token or Authorization Bearer session token.'
      );
    }

    const db = this.getDb();
    const row = db.db
      .prepare(
        'SELECT id, owner_token_hash, created_at_ms, next_sequence, deduplicated_count, payload_json FROM playback_sessions WHERE id = ?'
      )
      .get(sessionId) as unknown as SessionRow | undefined;

    if (!row) {
      throw new ApiError(404, 'SESSION_NOT_FOUND', `Playback session "${sessionId}" was not found.`);
    }

    const providedHash = Buffer.from(hashToken(providedToken.trim()));
    const expectedHash = Buffer.from(row.owner_token_hash);
    if (
      providedHash.length !== expectedHash.length ||
      !crypto.timingSafeEqual(providedHash, expectedHash)
    ) {
      throw new ApiError(
        403,
        'SESSION_FORBIDDEN',
        'Provided session token does not own this playback session.'
      );
    }

    return { row, record: JSON.parse(row.payload_json) as PlaybackSessionRecord };
  }

  verifySessionAccess(sessionId: string, providedToken: string | undefined): PlaybackSessionRecord {
    return this.assertAuthorized(sessionId, providedToken).record;
  }

  ingestEvents(params: {
    sessionId: string;
    sessionToken: string | undefined;
    events: unknown[];
    nowMs?: number;
  }): {
    acceptedCount: number;
    deduplicatedCount: number;
    session: PlaybackSessionRecord;
  } {
    const db = this.getDb();
    const nowMs = params.nowMs ?? Date.now();

    const result = db.runTransaction(() => {
      const { row, record } = this.assertAuthorized(params.sessionId, params.sessionToken);
      if (record.status === 'ended') {
        throw new ApiError(
          409,
          'SESSION_ALREADY_ENDED',
          'Cannot ingest events into an ended playback session.'
        );
      }

      if (!Array.isArray(params.events) || params.events.length === 0) {
        throw new ApiError(400, 'INVALID_EVENTS', 'A non-empty "events" array is required.');
      }
      if (params.events.length > 100) {
        throw new ApiError(
          400,
          'BATCH_TOO_LARGE',
          'Maximum 100 playback events may be ingested per request.'
        );
      }

      const existingCountRow = db.db
        .prepare('SELECT COUNT(*) as c FROM playback_events WHERE session_id = ?')
        .get(params.sessionId) as { c: number };
      const existingCount = Number(existingCountRow?.c || 0);

      if (existingCount + params.events.length > MAX_EVENTS_PER_SESSION) {
        throw new ApiError(
          429,
          'SESSION_EVENT_QUOTA_EXCEEDED',
          `Session reached maximum event capacity (${MAX_EVENTS_PER_SESSION}).`
        );
      }

      const caps = record.telemetryCapabilities;
      let acceptedCount = 0;
      let deduplicatedCount = 0;
      let nextSeq = row.next_sequence;
      const insertedEvents: ValidatedPlaybackEvent[] = [];

      const checkDupStmt = db.db.prepare(
        'SELECT 1 FROM playback_events WHERE session_id = ? AND event_id = ?'
      );
      const insertEvStmt = db.db.prepare(
        `INSERT INTO playback_events
          (session_id, event_id, event_type, client_timestamp_ms, sequence_index, received_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < params.events.length; i++) {
        const raw = params.events[i];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new ApiError(400, 'INVALID_EVENT_ITEM', `Event at index ${i} must be an object.`);
        }
        const ev = raw as Record<string, unknown>;

        const eventId = typeof ev.eventId === 'string' ? ev.eventId.trim() : '';
        if (!/^[A-Za-z0-9_.:-]{4,128}$/.test(eventId)) {
          throw new ApiError(
            400,
            'INVALID_EVENT_ID',
            `Event at index ${i} has invalid or missing eventId.`
          );
        }

        const type = ev.type as PlaybackEventType;
        if (typeof type !== 'string' || !VALID_EVENT_TYPES.has(type)) {
          throw new ApiError(
            400,
            'INVALID_EVENT_TYPE',
            `Event "${eventId}" has unsupported type "${String(ev.type)}".`
          );
        }

        const ts = Number(ev.clientTimestampMs);
        if (
          !Number.isFinite(ts) ||
          ts < row.created_at_ms - MAX_PAST_SKEW_BEFORE_SESSION_MS ||
          ts > nowMs + MAX_FUTURE_SKEW_MS
        ) {
          throw new ApiError(
            400,
            'INVALID_EVENT_TIMESTAMP',
            `Event "${eventId}" clientTimestampMs (${String(ev.clientTimestampMs)}) is outside valid session bounds.`
          );
        }

        const dup = checkDupStmt.get(params.sessionId, eventId);
        if (dup) {
          deduplicatedCount++;
          continue;
        }

        const validated: ValidatedPlaybackEvent = {
          eventId,
          type,
          clientTimestampMs: Math.round(ts),
          sequenceIndex: nextSeq++,
          receivedAt: new Date(nowMs).toISOString(),
          sourceType: record.sourceType,
          collectionSource: caps.mechanism
        };

        if (ev.positionSec !== undefined) {
          const p = Number(ev.positionSec);
          if (!Number.isFinite(p) || p < 0 || p > 86400 * 7) {
            throw new ApiError(400, 'INVALID_POSITION', `Invalid positionSec on event "${eventId}".`);
          }
          validated.positionSec = Number(p.toFixed(2));
        }

        if (ev.durationSec !== undefined) {
          const d = Number(ev.durationSec);
          if (!Number.isFinite(d) || d < 0 || d > 86400 * 7) {
            throw new ApiError(400, 'INVALID_DURATION', `Invalid durationSec on event "${eventId}".`);
          }
          validated.durationSec = Number(d.toFixed(2));
        }

        if (caps.exposesQualityChanges) {
          if (typeof ev.qualityLabel === 'string' && ev.qualityLabel.trim()) {
            validated.qualityLabel = ev.qualityLabel.trim().slice(0, 48);
          }
          if (typeof ev.resolution === 'string' && ev.resolution.trim()) {
            validated.resolution = ev.resolution.trim().slice(0, 32);
          }
        }

        if (caps.exposesBitrateKbps && ev.bitrateKbps !== undefined) {
          const br = Number(ev.bitrateKbps);
          if (Number.isFinite(br) && br > 0) {
            validated.bitrateKbps = Math.round(br);
          }
        }

        if (caps.exposesBufferedRanges && Array.isArray(ev.bufferedRanges)) {
          validated.bufferedRanges = ev.bufferedRanges
            .slice(0, 12)
            .filter(
              (r): r is BufferedRangeSample =>
                Boolean(r) &&
                typeof r === 'object' &&
                Number.isFinite(Number((r as { startSec?: unknown }).startSec)) &&
                Number.isFinite(Number((r as { endSec?: unknown }).endSec))
            )
            .map((r) => ({
              startSec: Number(Number(r.startSec).toFixed(2)),
              endSec: Number(Number(r.endSec).toFixed(2))
            }));
        }

        if (caps.exposesDroppedFrames && ev.droppedFrames !== undefined) {
          const df = Number(ev.droppedFrames);
          if (Number.isFinite(df) && df >= 0) {
            validated.droppedFrames = Math.round(df);
          }
        }
        if (caps.exposesDroppedFrames && ev.totalFrames !== undefined) {
          const tf = Number(ev.totalFrames);
          if (Number.isFinite(tf) && tf >= 0) {
            validated.totalFrames = Math.round(tf);
          }
        }

        if (typeof ev.errorCode === 'string' && ev.errorCode.trim()) {
          validated.errorCode = ev.errorCode.trim().slice(0, 64);
        }
        if (typeof ev.errorMessage === 'string' && ev.errorMessage.trim()) {
          validated.errorMessage = ev.errorMessage.trim().slice(0, 300);
        }

        insertEvStmt.run(
          params.sessionId,
          validated.eventId,
          validated.type,
          validated.clientTimestampMs,
          validated.sequenceIndex,
          validated.receivedAt,
          JSON.stringify(validated)
        );

        insertedEvents.push(validated);
        acceptedCount++;
      }

      record.eventCount = existingCount + acceptedCount;
      record.deduplicatedEventCount = (record.deduplicatedEventCount || 0) + deduplicatedCount;
      record.updatedAt = new Date(nowMs).toISOString();

      db.db
        .prepare(
          `UPDATE playback_sessions
           SET next_sequence = ?, deduplicated_count = ?, updated_at = ?, payload_json = ?
           WHERE id = ?`
        )
        .run(
          nextSeq,
          record.deduplicatedEventCount,
          record.updatedAt,
          JSON.stringify(record),
          record.id
        );

      return { acceptedCount, deduplicatedCount, session: record, insertedEvents };
    });

    for (const ev of result.insertedEvents) {
      void this.chSink.syncRow({
        table: 'sp_playback_events',
        db,
        row: {
          session_id: result.session.id,
          event_id: ev.eventId,
          event_type: ev.type,
          source_type: ev.sourceType,
          client_timestamp_ms: ev.clientTimestampMs,
          sequence_index: ev.sequenceIndex,
          position_sec: ev.positionSec ?? null,
          duration_sec: ev.durationSec ?? null,
          quality_label: ev.qualityLabel ?? null,
          dropped_frames: ev.droppedFrames ?? null,
          received_at: ev.receivedAt,
          payload_json: JSON.stringify(ev)
        }
      });
    }

    return {
      acceptedCount: result.acceptedCount,
      deduplicatedCount: result.deduplicatedCount,
      session: result.session
    };
  }

  endSession(params: {
    sessionId: string;
    sessionToken: string | undefined;
    status?: 'ended' | 'disconnected';
  }): PlaybackSessionRecord {
    const db = this.getDb();
    const record = db.runTransaction(() => {
      const { record: existing } = this.assertAuthorized(params.sessionId, params.sessionToken);
      if (existing.status === 'active') {
        const now = new Date().toISOString();
        existing.status = params.status === 'disconnected' ? 'disconnected' : 'ended';
        existing.endedAt = now;
        existing.updatedAt = now;
        db.db
          .prepare(
            `UPDATE playback_sessions
             SET status = ?, ended_at = ?, updated_at = ?, payload_json = ?
             WHERE id = ?`
          )
          .run(existing.status, now, now, JSON.stringify(existing), existing.id);
      }
      return existing;
    });

    void this.chSink.syncRow({
      table: 'sp_playback_sessions',
      db,
      row: {
        id: record.id,
        video_id: record.videoId ?? null,
        source_type: record.sourceType,
        status: record.status,
        event_count: record.eventCount,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        ended_at: record.endedAt ?? null,
        payload_json: JSON.stringify(record)
      }
    });

    return record;
  }

  generateReport(params: {
    sessionId: string;
    sessionToken: string | undefined;
    analysisStore?: ContentAnalysisStore;
    assetStore?: VideoAssetStore;
    eventLimit?: number;
    eventOffset?: number;
  }): SessionQoEReport {
    const db = this.getDb();
    const { record } = this.assertAuthorized(params.sessionId, params.sessionToken);

    const eventRows = db.db
      .prepare(
        'SELECT payload_json FROM playback_events WHERE session_id = ? ORDER BY client_timestamp_ms ASC, sequence_index ASC'
      )
      .all(params.sessionId) as Array<{ payload_json: string }>;

    const allEvents = eventRows.map((r) => JSON.parse(r.payload_json) as ValidatedPlaybackEvent);

    const computed = computeSessionMetricsAndIncidents({
      session: record,
      events: allEvents,
      capabilities: record.telemetryCapabilities
    });

    const contentStore =
      params.analysisStore ??
      (this.dbOverride
        ? new ContentAnalysisStore(this.dbOverride, this.chSink)
        : globalContentAnalysisStore);
    const contentAnalysis = record.videoId
      ? contentStore.getByVideoId(record.videoId)
      : undefined;

    const evLimit = Math.max(1, Math.min(500, params.eventLimit ?? 250));
    const evOffset = Math.max(0, params.eventOffset ?? 0);
    const paginatedEvents = computed.orderedEvents.slice(evOffset, evOffset + evLimit);

    const report: SessionQoEReport = {
      generatedAt: new Date().toISOString(),
      session: record,
      telemetryCapabilities: record.telemetryCapabilities,
      metrics: computed.metrics,
      incidents: computed.incidents,
      evidenceTimeline: paginatedEvents,
      warnings: computed.warnings,
      p1203Separation: {
        officialItuP1203DatasetUsed: false,
        sessionDerivedQoeLabel: 'StudioPulse Session-Derived Streaming QoE',
        analyticalLayers: {
          officialDatasetMos:
            'Official ITU-T P.1203 MOS (1.0–5.0) comes strictly from the p1203_profiles open research dataset.',
          studioPulseSessionQoe:
            'StudioPulse Session QoE metrics & Stability Indicator (0–100) are calculated deterministically from observed playback events.',
          aiInterpretation:
            'AI-generated explanations and recommendations synthesize evidence without altering measured telemetry.'
        }
      },
      investigationContext: {
        videoId: record.videoId,
        sourceType: record.sourceType,
        videoTitle: record.title,
        hasContentAnalysis: Boolean(contentAnalysis),
        contentOverview: contentAnalysis?.synthesis.overviewSummary,
        sceneCount: contentAnalysis?.scenes.length,
        chapterCount: contentAnalysis?.chapters.length,
        importantMomentTimestampsSec: contentAnalysis?.importantMoments.map((m) => m.timestampSec),
        playbackIncidentCount: computed.incidents.length,
        nonCausalNotice:
          'Co-occurring content findings and playback incidents indicate temporal alignment only, not confirmed causation.'
      }
    };

    db.runTransaction(() => {
      db.db
        .prepare(
          `INSERT OR REPLACE INTO qoe_reports (session_id, generated_at, stability_score, rebuffer_ratio, payload_json)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          report.generatedAt,
          report.metrics.studioPulseStabilityScore.value,
          report.metrics.rebufferRatio.value,
          JSON.stringify(report)
        );
    });

    new EvidenceGraphStore(db, this.chSink).materializeSessionReport({
      ...report,
      evidenceTimeline: computed.orderedEvents
    });

    void this.chSink.syncRow({
      table: 'sp_qoe_metrics',
      db,
      row: {
        id: `qoe_${record.id}`,
        session_id: record.id,
        source_type: record.sourceType,
        is_official_p1203: 0,
        startup_delay_ms: report.metrics.startupDelayMs.value,
        buffering_event_count: report.metrics.bufferingEventCount.value,
        total_buffering_duration_ms: report.metrics.totalBufferingDurationMs.value,
        rebuffer_ratio: report.metrics.rebufferRatio.value,
        completion_ratio: report.metrics.playbackCompletionRatio.value,
        stability_score: report.metrics.studioPulseStabilityScore.value,
        computed_at: report.generatedAt,
        payload_json: JSON.stringify(report.metrics)
      }
    });

    return report;
  }

  listSessions(limit = 50, offset = 0): PlaybackSessionRecord[] {
    const rows = this.getDb()
      .db.prepare(
        'SELECT payload_json FROM playback_sessions ORDER BY created_at DESC LIMIT ? OFFSET ?'
      )
      .all(Math.max(1, Math.min(200, limit)), Math.max(0, offset)) as Array<{
      payload_json: string;
    }>;
    return rows.map((r) => JSON.parse(r.payload_json) as PlaybackSessionRecord);
  }

  clear(): void {
    this.getDb().clearOperationalData();
  }
}

export const globalSessionStore = new PlaybackSessionStore();
