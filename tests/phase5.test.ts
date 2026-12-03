import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { resetGlobalMetadataDbForTests } from '../api/_core/db/metadataDb.ts';

import {
  Html5PlaybackAdapter,
  StudioPulseLocalPlayerAdapter,
  TwitchEmbedPlaybackAdapter,
  VimeoPlayerPlaybackAdapter,
  YouTubeIframePlaybackAdapter,
  type Html5VideoLike,
  type TwitchPlayerLike,
  type VimeoPlayerLike,
  type YouTubeBridgeTarget
} from '../src/lib/playback/adapters.ts';
import type { ClientPlaybackEventInput } from '../src/types/qoe.ts';
import { PlaybackSessionStore, globalSessionStore } from '../api/_core/qoe/sessionStore.ts';
import { globalIdempotencyStore } from '../api/_core/security/idempotency.ts';
import { globalRateLimiter } from '../api/_core/security/rateLimiter.ts';
import sessionsIndexHandler from '../api/sessions/index.ts';
import sessionEventsHandler from '../api/sessions/[id]/events.ts';
import sessionEndHandler from '../api/sessions/[id]/end.ts';
import sessionReportHandler from '../api/sessions/[id]/report.ts';

function createMockReq(overrides: Partial<VercelRequest> = {}): VercelRequest {
  return {
    method: 'POST',
    url: '/api/sessions',
    headers: {},
    query: {},
    body: undefined,
    socket: { remoteAddress: '127.0.0.1' } as VercelRequest['socket'],
    ...overrides
  } as VercelRequest;
}

function createMockRes() {
  let statusCode = 200;
  let jsonBody: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader() {
      return res;
    },
    getHeader() {
      return undefined;
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
    send(body: unknown) {
      jsonBody = body;
      return res;
    }
  } as unknown as VercelResponse;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody as Record<string, unknown>
  };
}

describe('Phase 5 — Mocked Playback Telemetry Adapters', () => {
  it('captures HTML5 and StudioPulse local player DOM events, buffered ranges, and dropped frames', () => {
    const listeners = new Map<string, Array<(ev?: unknown) => void>>();
    const mockVideo: Html5VideoLike = {
      currentTime: 0,
      duration: 120,
      videoWidth: 1280,
      videoHeight: 720,
      buffered: {
        length: 1,
        start: () => 0,
        end: () => 25
      },
      getVideoPlaybackQuality: () => ({
        droppedVideoFrames: 4,
        totalVideoFrames: 1200
      }),
      addEventListener(type, fn) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type) ?? [];
        listeners.set(
          type,
          list.filter((l) => l !== fn)
        );
      }
    };
    const trigger = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };

    const captured: ClientPlaybackEventInput[] = [];
    const html5Adapter = new Html5PlaybackAdapter('html5');
    const detach = html5Adapter.attach(mockVideo, (ev) => captured.push(ev));

    trigger('loadedmetadata');
    trigger('play');
    trigger('playing');
    mockVideo.currentTime = 15;
    trigger('waiting');
    trigger('playing');
    mockVideo.videoWidth = 1920;
    mockVideo.videoHeight = 1080;
    trigger('resize');
    mockVideo.currentTime = 120;
    trigger('ended');
    detach();

    const types = captured.map((e) => e.type);
    assert.deepEqual(types, [
      'player_ready',
      'play_requested',
      'playback_started',
      'buffering_start',
      'buffering_end',
      'quality_change',
      'playback_ended'
    ]);
    assert.equal(captured[2].bufferedRanges?.[0].endSec, 25);
    assert.equal(captured[2].droppedFrames, 4);
    assert.equal(captured[5].resolution, '1920x1080');

    const localAdapter = new StudioPulseLocalPlayerAdapter();
    assert.equal(localAdapter.sourceType, 'local_upload');
    assert.equal(localAdapter.telemetryCapabilities.exposesQualityChanges, false);
  });

  it('captures YouTube IFrame state transitions, quality changes, and errors', () => {
    let stateCb: ((code: number) => void) | undefined;
    let qualCb: ((q: string) => void) | undefined;
    let errCb: ((c: number) => void) | undefined;

    const target: YouTubeBridgeTarget = {
      player: {
        getCurrentTime: () => 20,
        getDuration: () => 200,
        getPlaybackQuality: () => 'hd720'
      },
      onStateChangeHandler: (cb) => {
        stateCb = cb;
        return () => undefined;
      },
      onQualityChangeHandler: (cb) => {
        qualCb = cb;
        return () => undefined;
      },
      onErrorHandler: (cb) => {
        errCb = cb;
        return () => undefined;
      }
    };

    const captured: ClientPlaybackEventInput[] = [];
    const ytAdapter = new YouTubeIframePlaybackAdapter();
    const detach = ytAdapter.attach(target, (ev) => captured.push(ev));

    stateCb?.(3); // initial buffering -> play_requested
    stateCb?.(1); // playing -> playback_started
    stateCb?.(3); // midstream buffering -> buffering_start
    stateCb?.(1); // playing -> buffering_end
    qualCb?.('hd1080');
    errCb?.(150);
    stateCb?.(0); // ended
    detach();

    assert.deepEqual(
      captured.map((e) => e.type),
      [
        'player_ready',
        'play_requested',
        'playback_started',
        'buffering_start',
        'buffering_end',
        'quality_change',
        'playback_error',
        'playback_ended'
      ]
    );
    assert.equal(ytAdapter.telemetryCapabilities.exposesDroppedFrames, false);
  });

  it('captures Vimeo SDK events and Twitch Embed API events honestly', () => {
    const vimeoHandlers = new Map<string, (d?: Record<string, unknown>) => void>();
    const mockVimeo: VimeoPlayerLike = {
      on(ev, cb) {
        vimeoHandlers.set(ev, cb);
      },
      off(ev) {
        vimeoHandlers.delete(ev);
      }
    };
    const vimeoEvents: ClientPlaybackEventInput[] = [];
    const vimeoAdapter = new VimeoPlayerPlaybackAdapter();
    const detachVimeo = vimeoAdapter.attach(mockVimeo, (e) => vimeoEvents.push(e));
    vimeoHandlers.get('loaded')?.({ duration: 90 });
    vimeoHandlers.get('play')?.({ seconds: 0, duration: 90 });
    vimeoHandlers.get('playing')?.({ seconds: 0, duration: 90 });
    vimeoHandlers.get('bufferstart')?.({ seconds: 10, duration: 90 });
    vimeoHandlers.get('bufferend')?.({ seconds: 12, duration: 90 });
    vimeoHandlers.get('qualitychange')?.({ quality: '1080p', seconds: 15, duration: 90 });
    vimeoHandlers.get('ended')?.({ seconds: 90, duration: 90 });
    detachVimeo();
    assert.equal(vimeoEvents.length, 7);

    const twitchHandlers = new Map<string, () => void>();
    const mockTwitch: TwitchPlayerLike = {
      getCurrentTime: () => 30,
      getDuration: () => 0,
      getQuality: () => '720p60',
      addEventListener(ev, fn) {
        twitchHandlers.set(ev, fn);
      }
    };
    const twitchEvents: ClientPlaybackEventInput[] = [];
    const twitchAdapter = new TwitchEmbedPlaybackAdapter();
    const detachTwitch = twitchAdapter.attach(mockTwitch, (e) => twitchEvents.push(e));
    twitchHandlers.get('ready')?.();
    twitchHandlers.get('play')?.();
    twitchHandlers.get('playing')?.();
    twitchHandlers.get('offline')?.();
    detachTwitch();
    assert.deepEqual(
      twitchEvents.map((e) => e.type),
      ['player_ready', 'play_requested', 'playback_started', 'playback_interruption']
    );
    assert.equal(twitchAdapter.telemetryCapabilities.exposesBufferingEvents, false);
  });
});

describe('Phase 5 — Session Lifecycle, Ownership, Out-of-Order Events & Metrics Engine', () => {
  before(() => {
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
  });

  after(() => {
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
  });

  it('enforces session ownership tokens, deduplicates events, and rejects post-end ingestion', () => {
    const store = new PlaybackSessionStore();
    const { session, sessionToken } = store.createSession({
      sourceType: 'html5',
      title: 'Test Stream',
      mediaDurationSec: 100
    });

    assert.throws(
      () => store.ingestEvents({ sessionId: session.id, sessionToken: undefined, events: [] }),
      (err: Error & { status?: number }) => err.status === 401
    );

    assert.throws(
      () => store.ingestEvents({ sessionId: session.id, sessionToken: 'wrong-token', events: [] }),
      (err: Error & { status?: number }) => err.status === 403
    );

    const t0 = Date.now();
    assert.throws(
      () =>
        store.ingestEvents({
          sessionId: session.id,
          sessionToken,
          events: [{ eventId: 'e1', type: 'play_requested', clientTimestampMs: t0 }]
        }),
      (err: Error & { code?: string }) => err.code === 'INVALID_EVENT_ID'
    );

    const first = store.ingestEvents({
      sessionId: session.id,
      sessionToken,
      events: [
        { eventId: 'evt_1', type: 'play_requested', clientTimestampMs: t0, positionSec: 0 },
        { eventId: 'evt_1', type: 'play_requested', clientTimestampMs: t0, positionSec: 0 }
      ]
    });
    assert.equal(first.acceptedCount, 1);
    assert.equal(first.deduplicatedCount, 1);

    store.endSession({ sessionId: session.id, sessionToken });
    assert.throws(
      () =>
        store.ingestEvents({
          sessionId: session.id,
          sessionToken,
          events: [{ eventId: 'evt_2', type: 'playback_started', clientTimestampMs: t0 + 500 }]
        }),
      (err: Error & { status?: number }) => err.status === 409
    );
  });

  it('sorts out-of-order events and calculates exact QoE metrics + P.1203 separation', () => {
    const store = new PlaybackSessionStore();
    const { session, sessionToken } = store.createSession({
      sourceType: 'html5',
      title: 'Out of Order Stream',
      mediaDurationSec: 100
    });

    const base = Date.now() - 30_000;
    // Intentionally send events out of chronological order
    store.ingestEvents({
      sessionId: session.id,
      sessionToken,
      events: [
        { eventId: 'ev_end', type: 'playback_ended', clientTimestampMs: base + 24_000, positionSec: 50, durationSec: 100 },
        { eventId: 'ev_buf_end', type: 'buffering_end', clientTimestampMs: base + 14_000, positionSec: 10 },
        { eventId: 'ev_buf_start', type: 'buffering_start', clientTimestampMs: base + 10_000, positionSec: 10 },
        { eventId: 'ev_qual_1', type: 'quality_change', clientTimestampMs: base + 2_000, qualityLabel: '720p', resolution: '1280x720' },
        { eventId: 'ev_qual_2', type: 'quality_change', clientTimestampMs: base + 15_000, qualityLabel: '1080p', resolution: '1920x1080' },
        { eventId: 'ev_start', type: 'playback_started', clientTimestampMs: base + 1_500, positionSec: 0, droppedFrames: 12, totalFrames: 600 },
        { eventId: 'ev_req', type: 'play_requested', clientTimestampMs: base, positionSec: 0 }
      ]
    });

    const report = store.generateReport({ sessionId: session.id, sessionToken });

    // Startup: 1500 - 0 = 1500 ms
    assert.equal(report.metrics.startupDelayMs.value, 1500);
    // Buffering: 1 event, 14000 - 10000 = 4000 ms
    assert.equal(report.metrics.bufferingEventCount.value, 1);
    assert.equal(report.metrics.totalBufferingDurationMs.value, 4000);
    assert.equal(report.metrics.averageBufferingDurationMs.value, 4000);
    // Active watching: (10000 - 1500) + (24000 - 14000) = 8500 + 10000 = 18500 ms
    assert.equal(report.metrics.watchedDurationMs.value, 18500);
    // Rebuffer ratio: 4000 / (18500 + 4000) = 4000 / 22500 = 0.1778
    assert.equal(report.metrics.rebufferRatio.value, 0.1778);
    // Completion: 50 / 100 = 0.5
    assert.equal(report.metrics.playbackCompletionRatio.value, 0.5);
    // Quality switches: 720p -> 1080p = 1 switch
    assert.equal(report.metrics.qualitySwitchCount.value, 1);
    assert.equal(report.metrics.droppedFramesCount.value, 12);
    // P.1203 separation enforced
    assert.equal(report.metrics.studioPulseStabilityScore.isOfficialItuP1203Mos, false);
    assert.equal(report.p1203Separation.officialItuP1203DatasetUsed, false);
    assert.ok(report.incidents.some((i) => i.code === 'HIGH_REBUFFER_RATIO'));
  });

  it('reports unavailable telemetry honestly for Twitch and live streams without fabrication', () => {
    const store = new PlaybackSessionStore();
    const { session, sessionToken } = store.createSession({
      sourceType: 'twitch',
      title: 'Live Twitch Stream',
      isLive: true
    });

    const base = Date.now() - 10_000;
    store.ingestEvents({
      sessionId: session.id,
      sessionToken,
      events: [
        { eventId: 'tw_1', type: 'play_requested', clientTimestampMs: base },
        { eventId: 'tw_2', type: 'playback_started', clientTimestampMs: base + 800, positionSec: 0 },
        { eventId: 'tw_3', type: 'progress_heartbeat', clientTimestampMs: base + 5800, positionSec: 5 }
      ]
    });

    const report = store.generateReport({ sessionId: session.id, sessionToken });
    assert.equal(report.metrics.bufferingEventCount.status, 'unavailable');
    assert.equal(report.metrics.bufferingEventCount.value, null);
    assert.equal(report.metrics.rebufferRatio.status, 'unavailable');
    assert.equal(report.metrics.droppedFramesCount.status, 'unavailable');
    assert.equal(report.metrics.playbackCompletionRatio.status, 'not_applicable');
    assert.equal(report.metrics.playbackCompletionRatio.value, null);
  });
});

describe('Phase 5 — Session API Endpoints & HTTP Regression', () => {
  before(() => {
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
  });

  beforeEach(() => {
    globalSessionStore.clear();
    globalIdempotencyStore.clear();
    globalRateLimiter.clear();
  });

  after(() => {
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
  });

  it('rejects missing consent, invalid timestamps, and client-supplied metric summaries', async () => {
    const noConsent = createMockRes();
    await sessionsIndexHandler(
      createMockReq({ body: { sourceType: 'html5' } }),
      noConsent.res
    );
    assert.equal(noConsent.getStatus(), 400);

    const createdRes = createMockRes();
    await sessionsIndexHandler(
      createMockReq({ body: { sourceType: 'html5', userConsent: true } }),
      createdRes.res
    );
    assert.equal(createdRes.getStatus(), 201);
    const { session, sessionToken } = createdRes.getBody() as {
      session: { id: string };
      sessionToken: string;
    };

    const clientSummaryRejected = createMockRes();
    await sessionEventsHandler(
      createMockReq({
        url: `/api/sessions/${session.id}/events`,
        query: { id: session.id },
        headers: { 'x-session-token': sessionToken },
        body: {
          qoeScore: 99,
          events: [{ eventId: 'evt_1', type: 'play_requested', clientTimestampMs: Date.now() }]
        }
      }),
      clientSummaryRejected.res
    );
    assert.equal(clientSummaryRejected.getStatus(), 400);

    const badTimestamp = createMockRes();
    await sessionEventsHandler(
      createMockReq({
        url: `/api/sessions/${session.id}/events`,
        query: { id: session.id },
        headers: { 'x-session-token': sessionToken },
        body: {
          events: [{ eventId: 'evt_bad', type: 'play_requested', clientTimestampMs: Date.now() + 99_999_999 }]
        }
      }),
      badTimestamp.res
    );
    assert.equal(badTimestamp.getStatus(), 400);
  });

  it('executes full session lifecycle over Vite HTTP server and preserves /api/analytics', async () => {
    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      optimizeDeps: { noDiscovery: true }
    });
    await httpServer.listen();

    try {
      const address = httpServer.httpServer?.address();
      assert.ok(address && typeof address === 'object');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const createResp = await fetch(`${baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'local_upload',
          title: 'HTTP Session Clip',
          mediaDurationSec: 60,
          userConsent: true
        })
      });
      assert.equal(createResp.status, 201);
      const { session, sessionToken } = (await createResp.json()) as {
        session: { id: string };
        sessionToken: string;
      };

      const t = Date.now() - 8000;
      const evResp = await fetch(`${baseUrl}/api/sessions/${session.id}/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-session-token': sessionToken
        },
        body: JSON.stringify({
          events: [
            { eventId: 'http_e1', type: 'play_requested', clientTimestampMs: t, positionSec: 0 },
            { eventId: 'http_e2', type: 'playback_started', clientTimestampMs: t + 500, positionSec: 0 },
            { eventId: 'http_e3', type: 'playback_ended', clientTimestampMs: t + 6500, positionSec: 30, durationSec: 60 }
          ]
        })
      });
      assert.equal(evResp.status, 200);

      const endResp = await fetch(`${baseUrl}/api/sessions/${session.id}/end`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-session-token': sessionToken
        },
        body: JSON.stringify({ status: 'ended' })
      });
      assert.equal(endResp.status, 200);

      const repResp = await fetch(`${baseUrl}/api/sessions/${session.id}/report`, {
        headers: { 'x-session-token': sessionToken }
      });
      assert.equal(repResp.status, 200);
      const { report } = (await repResp.json()) as {
        report: {
          metrics: { startupDelayMs: { value: number }; playbackCompletionRatio: { value: number } };
        };
      };
      assert.equal(report.metrics.startupDelayMs.value, 500);
      assert.equal(report.metrics.playbackCompletionRatio.value, 0.5);

      const analyticsResp = await fetch(`${baseUrl}/api/analytics`);
      assert.equal(analyticsResp.status, 200);
    } finally {
      await httpServer.close();
    }
  });

  it('handles direct end + report handler calls cleanly', async () => {
    const createRes = createMockRes();
    await sessionsIndexHandler(
      createMockReq({ body: { sourceType: 'vimeo', userConsent: true } }),
      createRes.res
    );
    const { session, sessionToken } = createRes.getBody() as {
      session: { id: string };
      sessionToken: string;
    };

    const endRes = createMockRes();
    await sessionEndHandler(
      createMockReq({
        url: `/api/sessions/${session.id}/end`,
        query: { id: session.id },
        headers: { 'x-session-token': sessionToken },
        body: {}
      }),
      endRes.res
    );
    assert.equal(endRes.getStatus(), 200);

    const repRes = createMockRes();
    await sessionReportHandler(
      createMockReq({
        method: 'GET',
        url: `/api/sessions/${session.id}/report`,
        query: { id: session.id },
        headers: { 'x-session-token': sessionToken }
      }),
      repRes.res
    );
    assert.equal(repRes.getStatus(), 200);
  });
});
