import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createServer } from 'vite';
import { studioPulseLocalApiPlugin } from '../api/_dev/viteApiMiddleware.ts';
import { resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests
} from '../api/_core/email/emailProvider.ts';
import { handleAnalyzeProjectVideo, handleGetProjectVideo } from '../api/_core/video/projectVideoService.ts';
import path from 'node:path';
import fs from 'node:fs/promises';
import { startThreeRolePostgresCluster, type ThreeRolePgCluster } from './helpers/pgCluster.ts';

function buildMinimalMp4Buffer(): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write('isom', 8, 'ascii');
  buf.writeUInt32BE(512, 12);
  buf.write('iso2', 16, 'ascii');
  buf.write('mp41', 20, 'ascii');
  return buf;
}

describe('Stage D — Multi-Tenant PostgreSQL Video Intelligence & QoE Integration', () => {
  let cluster: ThreeRolePgCluster;
  let prevEnv: Record<string, string | undefined>;

  before(async () => {
    clearDevEmailOutbox();
    setAuthEmailProviderForTests(null);
    await resetGlobalPostgresDbForTests();
    cluster = await startThreeRolePostgresCluster('studiopulse-staged-');
    prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      PG_SSL: process.env.PG_SSL,
      NODE_ENV: process.env.NODE_ENV,
      CSRF_SECRET: process.env.CSRF_SECRET,
      AUTH_RATE_LIMIT_PEPPER: process.env.AUTH_RATE_LIMIT_PEPPER
    };
    process.env.DATABASE_URL = cluster.appUrl;
    process.env.PG_SSL = 'disable';
    process.env.NODE_ENV = 'test';
    process.env.CSRF_SECRET = `staged-csrf-${crypto.randomBytes(16).toString('hex')}`;
    process.env.AUTH_RATE_LIMIT_PEPPER = `staged-pepper-${crypto.randomBytes(16).toString('hex')}`;
  });

  after(async () => {
    setAuthEmailProviderForTests(null);
    clearDevEmailOutbox();
    await resetGlobalPostgresDbForTests();
    Object.entries(prevEnv).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    await cluster.stop();
  });

  it('[Local Real-PostgreSQL + HTTP] validates media uploads, blocks SSRF URLs, analyzes content & transcripts, records QoE sessions, and isolates tenants', async () => {
    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      appType: 'custom',
      plugins: [studioPulseLocalApiPlugin()],
      logLevel: 'silent'
    });
    await httpServer.listen();

    try {
      const addr = httpServer.httpServer?.address();
      assert.ok(addr && typeof addr !== 'string');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const registerLogin = async (email: string, ip: string) => {
        const r = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': ip },
          body: JSON.stringify({ email, password: 'StrongPassword!1234', displayName: 'Video User' })
        });
        assert.equal(r.status, 202);
        const tok = getDevEmailOutbox().find((m) => m.to === email && m.kind === 'verify_email')?.rawToken ?? '';
        await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify({ token: tok })
        });
        const l = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Real-Ip': ip },
          body: JSON.stringify({ email, password: 'StrongPassword!1234' })
        });
        assert.equal(l.status, 200);
        const json = (await l.json()) as { csrfToken: string };
        const cookie = (l.headers.get('set-cookie') ?? '').split(';')[0];
        const p = await fetch(`${baseUrl}/api/projects?scope=personal`, { headers: { Cookie: cookie } });
        const pJson = (await p.json()) as { projects: Array<{ id: string }> };
        return { cookie, csrfToken: json.csrfToken, projectId: pJson.projects[0].id };
      };

      const owner = await registerLogin('vid-owner@example.com', '198.51.100.31');
      const outsider = await registerLogin('vid-outsider@example.com', '198.51.100.32');

      // 1. Consent guard & bad magic signature rejected
      const noConsent = await fetch(`${baseUrl}/api/project-videos/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({ projectId: owner.projectId, userConsent: false, contentBase64: buildMinimalMp4Buffer().toString('base64') })
      });
      assert.equal(noConsent.status, 400);

      const badMagic = await fetch(`${baseUrl}/api/project-videos/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({ projectId: owner.projectId, userConsent: true, contentBase64: Buffer.from('not-an-mp4').toString('base64') })
      });
      assert.equal(badMagic.status, 400);

      // 2. SSRF local IP URL rejected
      const ssrfRes = await fetch(`${baseUrl}/api/project-videos/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({ projectId: owner.projectId, userConsent: true, sourceUrl: 'http://127.0.0.1/internal.mp4' })
      });
      assert.equal(ssrfRes.status, 403);

      // 3. Valid MP4 ingest into PostgreSQL video_assets
      const ingestRes = await fetch(`${baseUrl}/api/project-videos/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({
          projectId: owner.projectId,
          userConsent: true,
          title: 'CDN Adaptive Bitrate Sample',
          contentBase64: buildMinimalMp4Buffer().toString('base64')
        })
      });
      assert.equal(ingestRes.status, 201);
      const vid = ((await ingestRes.json()) as { video: { id: string } }).video;

      // 4. Analyze video via injected sandboxed media + speech/visual/synthesis providers + transcript search
      const analyzeOut = await handleAnalyzeProjectVideo(
        {
          requestId: 'req-staged-analyze',
          method: 'POST',
          path: `/api/project-videos/${vid.id}/analyze`,
          query: { id: vid.id },
          body: {},
          headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken, origin: baseUrl },
          clientIp: '198.51.100.31'
        },
        { headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken, origin: baseUrl } } as unknown as VercelRequest,
        {} as VercelResponse,
        {
          mediaConfig: {
            forceBinariesAvailable: { ffprobe: true, ffmpeg: true },
            subprocessRunner: async (binary, args) => {
              if (binary.includes('ffprobe')) {
                return {
                  stdout: JSON.stringify({
                    format: { format_name: 'mov,mp4', duration: '15.0', bit_rate: '1800000' },
                    streams: [
                      { index: 0, codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, r_frame_rate: '30/1' },
                      { index: 1, codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 }
                    ]
                  }),
                  stderr: ''
                };
              }
              const lastArg = args[args.length - 1] ?? '';
              if (lastArg.endsWith('.wav')) {
                await fs.mkdir(path.dirname(lastArg), { recursive: true });
                await fs.writeFile(lastArg, Buffer.from('RIFF0000WAVEfmt '));
              } else if (lastArg.includes('%')) {
                const dir = path.dirname(lastArg);
                await fs.mkdir(dir, { recursive: true });
                const resolvedName = lastArg.includes('scene') ? 'scene_001.jpg' : 'keyframe_001.jpg';
                await fs.writeFile(path.join(dir, resolvedName), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
              }
              return { stdout: '', stderr: '' };
            }
          },
          contentDeps: {
            speechProvider: {
              providerName: 'test-speech',
              transcribe: async () => ({
                status: 'completed',
                providerName: 'test-speech',
                segments: [
                  {
                    startSec: 0,
                    endSec: 12.5,
                    text: 'Adaptive player experienced severe rebuffer stall at 720p',
                    confidence: 0.98
                  }
                ],
                limitations: []
              })
            },
            visualProvider: {
              providerName: 'test-visual',
              analyzeFrames: async (frames) => ({
                status: 'completed',
                providerName: 'test-visual',
                frames: frames.map((f) => ({
                  frameArtifactId: f.frameArtifactId,
                  timestampSec: f.timestampSec,
                  ocrTexts: [{ text: 'BUFFERING 12.5s', confidence: 0.94 }],
                  findings: [{ category: 'ui_element' as const, label: 'Spinner overlay', details: 'Spinner shown', confidence: 0.92 }]
                })),
                limitations: []
              })
            },
            synthesisProvider: {
              synthesize: async () => ({
                mode: 'deterministic_fallback',
                modelUsed: 'test-synth',
                result: {
                  overviewSummary: 'Transient stall detected at 720p.',
                  observedFindings: [{ statement: 'Severe rebuffer stall at 720p', evidenceRefIds: ['ev_meta_1'] }],
                  interpretations: [{ hypothesis: 'Bitrate ladder mismatch', confidence: 'medium', uncertainty: 'Needs trace', evidenceRefIds: ['ev_meta_1'] }],
                  unknowns: [],
                  chapters: [
                    { title: 'Initial Buffering Check', startSec: 0, endSec: 15, description: 'Initial stall detected', evidenceRefIds: ['ev_meta_1'] }
                  ],
                  importantMoments: [
                    { timestampSec: 4, title: 'Buffering Spinner', reason: 'OCR detected spinner', category: 'ocr_signal' as const, evidenceRefIds: ['ev_meta_1'] }
                  ]
                },
                limitations: []
              })
            }
          }
        }
      );
      assert.equal(analyzeOut.status, 200);

      // Search transcript for "rebuffer"
      const searched = await handleGetProjectVideo(
        {
          requestId: 'req-staged-search',
          method: 'GET',
          path: `/api/project-videos/${vid.id}`,
          query: { id: vid.id, q: 'rebuffer' },
          body: {},
          headers: { cookie: owner.cookie },
          clientIp: '198.51.100.31'
        },
        { headers: { cookie: owner.cookie } } as unknown as VercelRequest,
        {} as VercelResponse
      );
      assert.equal(searched.status, 200);
      const analyses = ((searched.body as { video: { analyses: Array<{ transcriptSearchMatches: unknown[] }> } }).video.analyses);
      assert.equal(analyses[0].transcriptSearchMatches.length, 1);

      // 5. Record real client QoE telemetry session linked to project + videoAssetId
      const qoeRes = await fetch(`${baseUrl}/api/project-videos/qoe-sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: JSON.stringify({
          projectId: owner.projectId,
          videoAssetId: vid.id,
          sourceType: 'local_upload',
          title: 'Stage D Mobile Playback',
          events: [
            { eventId: 'e1', type: 'play_requested', clientTimestampMs: 1000 },
            { eventId: 'e2', type: 'playback_started', clientTimestampMs: 1450 },
            { eventId: 'e3', type: 'buffering_start', clientTimestampMs: 4000, positionSec: 2.5 },
            { eventId: 'e4', type: 'buffering_end', clientTimestampMs: 6500, positionSec: 2.5 },
            { eventId: 'e5', type: 'playback_ended', clientTimestampMs: 12000, durationSec: 10 }
          ]
        })
      });
      assert.equal(qoeRes.status, 201);
      const qoeJson = (await qoeRes.json()) as {
        playbackSession: {
          stabilityScore: number;
          metrics: { startupDelayMs: { value: number }; bufferingEventCount: { value: number } };
        };
      };
      assert.equal(qoeJson.playbackSession.metrics.startupDelayMs.value, 450);
      assert.equal(qoeJson.playbackSession.metrics.bufferingEventCount.value, 1);
      assert.ok(qoeJson.playbackSession.stabilityScore >= 0 && qoeJson.playbackSession.stabilityScore <= 100);

      // 6. Outsider cannot view owner's project video (404 via PostgreSQL RLS)
      const crossTenant = await fetch(`${baseUrl}/api/project-videos/${vid.id}`, {
        headers: { Cookie: outsider.cookie }
      });
      assert.equal(crossTenant.status, 404);
    } finally {
      await httpServer.close();
    }
  });
});
