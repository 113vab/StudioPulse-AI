import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import type { VercelRequest, VercelResponse } from '@vercel/node';

import {
  LocalObjectStorageProvider,
  normalizeStorageKey
} from '../api/_core/storage/objectStorage.ts';
import {
  MediaProcessingError,
  buildFfmpegAudioArgs,
  buildFfmpegKeyframeArgs,
  buildFfmpegSceneArgs,
  parseFfprobeJsonOutput,
  runSandboxedMediaPipeline,
  type SubprocessRunner
} from '../api/_core/media/mediaProcessor.ts';
import { InMemoryJobQueue, globalJobQueue } from '../api/_core/jobs/jobQueue.ts';
import { executeMediaIngestionJob } from '../api/_core/jobs/mediaWorker.ts';
import { VideoAssetStore, globalVideoAssetStore } from '../api/_core/storage/videoAssetStore.ts';
import { resetGlobalMetadataDbForTests } from '../api/_core/db/metadataDb.ts';
import { validateAndStageVideoUpload } from '../api/_core/storage/uploadValidator.ts';
import { globalIdempotencyStore } from '../api/_core/security/idempotency.ts';
import { globalRateLimiter } from '../api/_core/security/rateLimiter.ts';
import { localUploadConnector, youtubeConnector } from '../api/_core/connectors/definitions.ts';
import { getRuntimeCapabilitiesSnapshot } from '../api/_core/capabilities.ts';
import analyzeHandler from '../api/videos/[id]/analyze.ts';
import jobByIdHandler from '../api/jobs/[id].ts';
import uploadHandler from '../api/videos/upload.ts';

function buildFtypBuffer(majorBrand = 'isom', compatibleBrands = ['isom', 'mp42']): Buffer {
  const boxSize = 16 + compatibleBrands.length * 4;
  const buf = Buffer.alloc(boxSize + 32, 0);
  buf.writeUInt32BE(boxSize, 0);
  buf.write('ftyp', 4, 'latin1');
  buf.write(majorBrand.padEnd(4, ' ').slice(0, 4), 8, 'latin1');
  buf.writeUInt32BE(512, 12);
  compatibleBrands.forEach((b, idx) => {
    buf.write(b.padEnd(4, ' ').slice(0, 4), 16 + idx * 4, 'latin1');
  });
  return buf;
}

function createMockReq(overrides: Partial<VercelRequest> = {}): VercelRequest {
  return {
    method: 'POST',
    url: '/api/videos/vid_1/analyze',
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
  const headers: Record<string, string | string[]> = {};

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
      return res;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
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
    getBody: () => jsonBody as Record<string, unknown>,
    getHeaders: () => headers
  };
}

const SAMPLE_FFPROBE_JSON = JSON.stringify({
  format: {
    format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
    duration: '42.500',
    size: '4194304',
    bit_rate: '789516'
  },
  streams: [
    {
      index: 0,
      codec_type: 'video',
      codec_name: 'h264',
      profile: 'High',
      width: 1280,
      height: 720,
      avg_frame_rate: '30000/1001',
      bit_rate: '650000',
      pix_fmt: 'yuv420p'
    },
    {
      index: 1,
      codec_type: 'audio',
      codec_name: 'aac',
      sample_rate: '48000',
      channels: 2,
      bit_rate: '128000',
      tags: { language: 'eng' }
    }
  ]
});

function createMockMediaRunner(ffprobePayload = SAMPLE_FFPROBE_JSON): SubprocessRunner {
  return async (file, args) => {
    if (file.includes('ffprobe')) {
      return { stdout: ffprobePayload, stderr: '' };
    }

    // Simulate FFmpeg output artifact generation safely in the target temp dir
    const outArg = args[args.length - 1];
    if (outArg.endsWith('audio.wav')) {
      await fs.writeFile(outArg, Buffer.from('RIFF_MOCK_WAV_DATA'));
    } else if (outArg.includes('kf_%03d.jpg')) {
      const dir = path.dirname(outArg);
      await fs.writeFile(path.join(dir, 'kf_001.jpg'), Buffer.from('JPG_KF_1'));
      await fs.writeFile(path.join(dir, 'kf_002.jpg'), Buffer.from('JPG_KF_2'));
    } else if (outArg.includes('scene_%03d.jpg')) {
      const dir = path.dirname(outArg);
      await fs.writeFile(path.join(dir, 'scene_001.jpg'), Buffer.from('JPG_SCENE_1'));
    }
    return { stdout: '', stderr: '' };
  };
}

describe('Phase 3 — Object Storage Abstraction', () => {
  let storageDir: string;

  before(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p3-obj-'));
  });

  after(async () => {
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('stores, reads, lists, heads, and deletes objects while blocking path traversal', async () => {
    const store = new LocalObjectStorageProvider(storageDir);
    const saved = await store.putObject({
      key: 'artifacts/vid_1/job_1/kf_001.jpg',
      body: Buffer.from('FAKE_JPEG_BYTES'),
      contentType: 'image/jpeg'
    });
    assert.equal(saved.key, 'artifacts/vid_1/job_1/kf_001.jpg');
    assert.equal(saved.sizeBytes, 15);

    const head = await store.headObject(saved.key);
    assert.equal(head?.sha256, saved.sha256);

    const fetched = await store.getObject(saved.key);
    assert.equal(fetched?.toString(), 'FAKE_JPEG_BYTES');

    const listed = await store.listObjects('artifacts/vid_1');
    assert.equal(listed.length, 1);

    assert.equal(await store.deleteObject(saved.key), true);
    assert.equal(await store.getObject(saved.key), null);

    assert.throws(() => normalizeStorageKey('../../etc/passwd'));
    assert.throws(() => normalizeStorageKey('bad\\windows\\key'));
  });
});

describe('Phase 3 — Sandboxed FFprobe & FFmpeg Media Processing', () => {
  let workTempDir: string;
  let storageDir: string;

  before(async () => {
    workTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p3-media-'));
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p3-art-'));
  });

  after(async () => {
    await fs.rm(workTempDir, { recursive: true, force: true });
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('parses FFprobe JSON accurately and never infers missing fields', () => {
    const parsed = parseFfprobeJsonOutput(SAMPLE_FFPROBE_JSON);
    assert.equal(parsed.containerFormat, 'mov,mp4,m4a,3gp,3g2,mj2');
    assert.equal(parsed.durationSec, 42.5);
    assert.equal(parsed.bitrateKbps, 790);
    assert.equal(parsed.videoStreams[0].codec, 'h264');
    assert.equal(parsed.videoStreams[0].resolution, '1280x720');
    assert.equal(parsed.videoStreams[0].fps, 29.97);
    assert.equal(parsed.audioStreams[0].codec, 'aac');
    assert.equal(parsed.audioStreams[0].sampleRateHz, 48000);
    assert.equal(parsed.audioStreams[0].language, 'eng');

    // Missing bitrate and 0/0 fps must stay undefined
    const sparse = parseFfprobeJsonOutput(
      JSON.stringify({
        format: { format_name: 'mp4' },
        streams: [{ index: 0, codec_type: 'video', codec_name: 'vp9', avg_frame_rate: '0/0' }]
      })
    );
    assert.equal(sparse.bitrateKbps, undefined);
    assert.equal(sparse.durationSec, undefined);
    assert.equal(sparse.videoStreams[0].fps, undefined);
    assert.equal(sparse.videoStreams[0].resolution, undefined);
  });

  it('rejects malformed FFprobe JSON, audio-only files, and duration/size violations', async () => {
    assert.throws(
      () => parseFfprobeJsonOutput('not-json'),
      (err: MediaProcessingError) => err.code === 'MALFORMED_FFPROBE_OUTPUT'
    );

    assert.throws(
      () =>
        parseFfprobeJsonOutput(
          JSON.stringify({ format: {}, streams: [{ index: 0, codec_type: 'audio', codec_name: 'aac' }] })
        ),
      (err: MediaProcessingError) => err.code === 'NO_VIDEO_STREAM'
    );

    const sampleFile = path.join(workTempDir, 'sample.mp4');
    await fs.writeFile(sampleFile, buildFtypBuffer());

    await assert.rejects(
      () =>
        runSandboxedMediaPipeline({
          videoId: 'vid_1',
          jobId: 'job_1',
          inputPath: sampleFile,
          config: {
            maxInputBytes: 16,
            forceBinariesAvailable: { ffprobe: true, ffmpeg: true },
            subprocessRunner: createMockMediaRunner()
          }
        }),
      (err: MediaProcessingError) => err.code === 'MEDIA_TOO_LARGE'
    );

    await assert.rejects(
      () =>
        runSandboxedMediaPipeline({
          videoId: 'vid_1',
          jobId: 'job_2',
          inputPath: sampleFile,
          config: {
            maxDurationSec: 10,
            forceBinariesAvailable: { ffprobe: true, ffmpeg: true },
            subprocessRunner: createMockMediaRunner()
          }
        }),
      (err: MediaProcessingError) => err.code === 'MEDIA_DURATION_EXCEEDED'
    );
  });

  it('builds safe fixed-argv FFmpeg commands and stores extracted artifacts', async () => {
    const audioArgs = buildFfmpegAudioArgs('/in.mp4', '/out.wav', 60);
    assert.ok(audioArgs.includes('pcm_s16le') && audioArgs.includes('16000'));
    const kfArgs = buildFfmpegKeyframeArgs('/in.mp4', '/kf_%03d.jpg', 999, 999);
    assert.ok(kfArgs.includes('fps=1/60,scale=\'min(960,iw)\':-2'));
    assert.ok(kfArgs[kfArgs.indexOf('-frames:v') + 1] === '12');
    const sceneArgs = buildFfmpegSceneArgs('/in.mp4', '/sc_%03d.jpg', 5);
    assert.ok(sceneArgs.includes("select='gt(scene,0.35)',scale='min(960,iw)':-2"));

    const sampleFile = path.join(workTempDir, 'video.mp4');
    await fs.writeFile(sampleFile, buildFtypBuffer());
    const storage = new LocalObjectStorageProvider(storageDir);

    const summary = await runSandboxedMediaPipeline({
      videoId: 'vid_p3',
      jobId: 'job_p3',
      inputPath: sampleFile,
      config: {
        storage,
        forceBinariesAvailable: { ffprobe: true, ffmpeg: true },
        subprocessRunner: createMockMediaRunner()
      }
    });

    assert.equal(summary.ffprobeStatus, 'completed');
    assert.equal(summary.ffmpegStatus, 'completed');
    assert.equal(summary.probedMetadata?.videoStreams[0].codec, 'h264');
    assert.ok(summary.audioArtifact);
    assert.equal(summary.keyframes.length, 2);
    assert.equal(summary.sceneFrames.length, 1);

    const storedKf = await storage.getObject(summary.keyframes[0].storageKey);
    assert.equal(storedKf?.toString(), 'JPG_KF_1');
  });

  it('degrades honestly without fabricating metadata when FFprobe/FFmpeg are unavailable', async () => {
    const sampleFile = path.join(workTempDir, 'no_bin.mp4');
    await fs.writeFile(sampleFile, buildFtypBuffer());

    const summary = await runSandboxedMediaPipeline({
      videoId: 'vid_nobin',
      jobId: 'job_nobin',
      inputPath: sampleFile,
      config: {
        forceBinariesAvailable: { ffprobe: false, ffmpeg: false }
      }
    });

    assert.equal(summary.ffprobeStatus, 'unavailable');
    assert.equal(summary.ffmpegStatus, 'unavailable');
    assert.equal(summary.probedMetadata, null);
    assert.equal(summary.keyframes.length, 0);
    assert.ok(summary.limitations.length >= 1);
  });
});

describe('Phase 3 — Async Job Queue & Worker Execution', () => {
  let storageDir: string;

  before(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p3-worker-'));
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
  });

  after(async () => {
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('deduplicates idempotent jobs and enforces retry bounds', () => {
    const queue = new InMemoryJobQueue();
    const first = queue.enqueue({
      videoId: 'vid_1',
      jobType: 'media_ingestion',
      idempotencyKey: 'job-idem-001'
    });
    const dup = queue.enqueue({
      videoId: 'vid_1',
      jobType: 'media_ingestion',
      idempotencyKey: 'job-idem-001'
    });
    const activeDedup = queue.enqueue({
      videoId: 'vid_1',
      jobType: 'media_ingestion'
    });

    assert.equal(first.deduplicated, false);
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.job.id, first.job.id);
    assert.equal(activeDedup.deduplicated, true);

    queue.markProcessing(first.job.id);
    queue.failJob(first.job.id, {
      code: 'TRANSIENT',
      message: 'Temporary failure',
      retryable: true
    });
    const retried = queue.retryJob(first.job.id);
    assert.equal(retried?.status, 'queued');

    queue.markProcessing(first.job.id);
    queue.failJob(first.job.id, {
      code: 'TRANSIENT',
      message: 'Second failure',
      retryable: true
    });
    // maxAttempts is 2, so 3rd attempt must be denied
    assert.equal(queue.retryJob(first.job.id), undefined);
  });

  it('completes local upload job with mocked FFprobe/FFmpeg and degrades gracefully for non-downloadable embeds', async () => {
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
    const queue = new InMemoryJobQueue();
    const assets = new VideoAssetStore();
    const storage = new LocalObjectStorageProvider(storageDir);
    const snapshot = await getRuntimeCapabilitiesSnapshot();

    const uploadInfo = await validateAndStageVideoUpload({
      filename: 'worker_demo.mp4',
      declaredMimeType: 'video/mp4',
      buffer: buildFtypBuffer('isom', ['isom', 'mp42']),
      storageDir
    });
    // Also place into provider root using exact storageKey
    const uploadAsset = assets.createFromUpload({
      uploadInfo,
      userConsent: true,
      inspection: {
        inspectedAt: new Date().toISOString(),
        sourceType: 'local_upload',
        availability: 'partial',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: {
          title: uploadInfo.sanitizedFilename,
          mimeType: uploadInfo.detectedMimeType,
          fileSizeBytes: uploadInfo.sizeBytes,
          sourceMetadataMethod: 'client_upload'
        },
        capabilities: localUploadConnector.descriptor,
        runtimeStatus: localUploadConnector.getRuntimeStatus(snapshot),
        limitations: localUploadConnector.descriptor.knownLimitations,
        warnings: [],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: true,
          ffmpegAvailable: true,
          message: 'Pending'
        }
      }
    });

    const { job: uploadJob } = queue.enqueue({
      videoId: uploadAsset.id,
      jobType: 'media_ingestion'
    });

    const completed = await executeMediaIngestionJob(uploadJob.id, {
      jobQueue: queue,
      assetStore: assets,
      storage,
      processorConfig: {
        forceBinariesAvailable: { ffprobe: true, ffmpeg: true },
        subprocessRunner: createMockMediaRunner()
      }
    });

    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.result?.keyframes.length, 2);
    const updatedUploadAsset = assets.getById(uploadAsset.id);
    assert.equal(updatedUploadAsset?.status, 'processed');
    assert.equal(updatedUploadAsset?.probedMetadata?.videoStreams[0].codec, 'h264');
    assert.equal(updatedUploadAsset?.inspection.metadata?.durationSec, 42.5);

    // Non-downloadable YouTube asset -> degraded (no stream download)
    const ytAsset = assets.createFromInspection({
      userConsent: true,
      inspection: {
        inspectedAt: new Date().toISOString(),
        sourceType: 'youtube',
        externalId: 'dQw4w9WgXcQ',
        normalizedUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        availability: 'partial',
        accessible: true,
        authRequired: false,
        drmProtected: false,
        metadata: { title: 'YT Video', sourceMetadataMethod: 'oembed' },
        capabilities: youtubeConnector.descriptor,
        runtimeStatus: youtubeConnector.getRuntimeStatus(snapshot),
        limitations: youtubeConnector.descriptor.knownLimitations,
        warnings: [],
        unavailableReasons: [],
        mediaProcessingStatus: {
          phase: 'not_started',
          ffprobeAvailable: false,
          ffmpegAvailable: false,
          message: 'Pending'
        }
      }
    });

    const { job: ytJob } = queue.enqueue({ videoId: ytAsset.id, jobType: 'media_ingestion' });
    const ytCompleted = await executeMediaIngestionJob(ytJob.id, {
      jobQueue: queue,
      assetStore: assets,
      storage
    });
    assert.equal(ytCompleted?.status, 'degraded');
    assert.equal(ytCompleted?.result?.ffprobeStatus, 'skipped');
    assert.equal(assets.getById(ytAsset.id)?.status, 'degraded');
  });
});

describe('Phase 3 — API Endpoints & End-to-End Pipeline Regression', () => {
  let storageDir: string;

  before(async () => {
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-p3-api-'));
    process.env.ARTIFACT_STORAGE_DIR = storageDir;
    process.env.UPLOAD_STORAGE_DIR = storageDir;
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    resetGlobalMetadataDbForTests();
  });

  beforeEach(() => {
    globalJobQueue.clear();
    globalVideoAssetStore.clear();
    globalIdempotencyStore.clear();
    globalRateLimiter.clear();
  });

  after(async () => {
    resetGlobalMetadataDbForTests();
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    delete process.env.ARTIFACT_STORAGE_DIR;
    delete process.env.UPLOAD_STORAGE_DIR;
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  it('blocks custom FFmpeg arguments and invalid options on POST /api/videos/:id/analyze', async () => {
    const badCmd = createMockRes();
    await analyzeHandler(
      createMockReq({
        query: { id: 'vid_demo123' },
        body: { ffmpegArgs: ['-vf', 'evil'] }
      }),
      badCmd.res
    );
    assert.equal(badCmd.getStatus(), 400);
    assert.equal((badCmd.getBody().error as { code: string }).code, 'DISALLOWED_ARGUMENTS');

    const missingVideo = createMockRes();
    await analyzeHandler(
      createMockReq({ query: { id: 'vid_missing123' }, body: {} }),
      missingVideo.res
    );
    assert.equal(missingVideo.getStatus(), 404);

    const missingJob = createMockRes();
    await jobByIdHandler(
      createMockReq({ method: 'GET', url: '/api/jobs/job_missing123', query: { id: 'job_missing123' } }),
      missingJob.res
    );
    assert.equal(missingJob.getStatus(), 404);
  });

  it('queues analyze job asynchronously and settles cleanly over Vite HTTP server', async () => {
    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      optimizeDeps: { noDiscovery: true }
    });
    await httpServer.listen();

    try {
      const address = httpServer.httpServer?.address();
      assert.ok(address && typeof address === 'object');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      // 1. Upload valid MP4
      const form = new FormData();
      form.set('userConsent', 'true');
      form.set('file', new File([new Uint8Array(buildFtypBuffer())], 'pipeline.mp4', { type: 'video/mp4' }));

      const upResp = await fetch(`${baseUrl}/api/videos/upload`, { method: 'POST', body: form });
      assert.equal(upResp.status, 201);
      const upData = (await upResp.json()) as { video: { id: string } };

      // 2. Trigger POST /api/videos/:id/analyze
      const analyzeResp = await fetch(`${baseUrl}/api/videos/${upData.video.id}/analyze`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'analyze-p3-001'
        },
        body: JSON.stringify({ samplingIntervalSec: 5, maxFrames: 4 })
      });
      assert.equal(analyzeResp.status, 202);
      const analyzeData = (await analyzeResp.json()) as { job: { id: string; status: string } };
      assert.ok(analyzeData.job.id.startsWith('job_'));

      // 3. Poll GET /api/jobs/:id until worker settles
      let settledStatus = analyzeData.job.status;
      for (let attempt = 0; attempt < 20; attempt++) {
        const jobResp = await fetch(`${baseUrl}/api/jobs/${analyzeData.job.id}`);
        assert.equal(jobResp.status, 200);
        const jobJson = (await jobResp.json()) as {
          job: { status: string; result?: { ffprobeStatus: string } };
        };
        settledStatus = jobJson.job.status;
        if (settledStatus === 'completed' || settledStatus === 'degraded' || settledStatus === 'failed') {
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(settledStatus === 'completed' || settledStatus === 'degraded');

      // 4. Existing /api/analytics preserved
      const analyticsResp = await fetch(`${baseUrl}/api/analytics`);
      assert.equal(analyticsResp.status, 200);
    } finally {
      await httpServer.close();
    }
  });

  it('handles direct handler upload + analyze flow cleanly', async () => {
    const form = new FormData();
    form.set('userConsent', 'true');
    form.set('file', new File([new Uint8Array(buildFtypBuffer())], 'direct.mp4', { type: 'video/mp4' }));
    const reqInit = new Request('http://localhost/api/videos/upload', { method: 'POST', body: form });
    const rawBuf = Buffer.from(await reqInit.arrayBuffer());

    const upMock = createMockRes();
    await uploadHandler(
      createMockReq({
        url: '/api/videos/upload',
        headers: { 'content-type': reqInit.headers.get('content-type')! },
        body: rawBuf
      }),
      upMock.res
    );
    assert.equal(upMock.getStatus(), 201);
    const vidId = (upMock.getBody().video as { id: string }).id;

    const anMock = createMockRes();
    await analyzeHandler(
      createMockReq({
        url: `/api/videos/${vidId}/analyze`,
        query: { id: vidId },
        body: { maxFrames: 4 }
      }),
      anMock.res
    );
    assert.equal(anMock.getStatus(), 202);
    const jobId = (anMock.getBody().job as { id: string }).id;

    // Wait briefly for inline worker tick
    await new Promise((r) => setTimeout(r, 50));
    const jobMock = createMockRes();
    await jobByIdHandler(
      createMockReq({ method: 'GET', url: `/api/jobs/${jobId}`, query: { id: jobId } }),
      jobMock.res
    );
    assert.equal(jobMock.getStatus(), 200);
  });
});
