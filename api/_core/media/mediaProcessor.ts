import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AudioStreamInfo,
  ExtractedArtifact,
  MediaProcessingSummary,
  ProbedMediaMetadata,
  VideoStreamInfo
} from '../../../src/types/video.ts';
import { probeMediaBinaries } from '../capabilities.ts';
import {
  globalObjectStorage,
  type ObjectStorageProvider
} from '../storage/objectStorage.ts';

const defaultExecFile = promisify(execFile);

export type SubprocessRunner = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number }
) => Promise<{ stdout: string; stderr: string }>;

export interface MediaProcessorConfig {
  maxDurationSec?: number;
  maxInputBytes?: number;
  ffprobeTimeoutMs?: number;
  ffmpegTimeoutMs?: number;
  samplingIntervalSec?: number;
  maxFrames?: number;
  includeAudio?: boolean;
  includeScenes?: boolean;
  storage?: ObjectStorageProvider;
  subprocessRunner?: SubprocessRunner;
  forceBinariesAvailable?: { ffprobe: boolean; ffmpeg: boolean };
}

export class MediaProcessingError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly stage: string;

  constructor(code: string, message: string, stage: string, retryable = false) {
    super(message);
    this.name = 'MediaProcessingError';
    this.code = code;
    this.stage = stage;
    this.retryable = retryable;
  }
}

export function getMaxMediaDurationSec(): number {
  const val = Number(process.env.MAX_MEDIA_DURATION_SEC);
  return Number.isFinite(val) && val > 0 ? val : 1800; // 30 minutes default
}

export function getMaxIngestBytes(): number {
  const val = Number(process.env.MAX_INGEST_BYTES);
  return Number.isFinite(val) && val > 0 ? val : 100 * 1024 * 1024; // 100 MB default
}

function parseRationalFps(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return n > 0 && n <= 240 ? Number(n.toFixed(2)) : undefined;
  }
  const match = /^(\d+)\/(\d+)$/.exec(trimmed);
  if (!match) return undefined;
  const num = Number(match[1]);
  const den = Number(match[2]);
  if (!den || !num) return undefined;
  const fps = num / den;
  return fps > 0 && fps <= 240 ? Number(fps.toFixed(2)) : undefined;
}

function parsePositiveInt(val: unknown): number | undefined {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

function parsePositiveFloat(val: unknown): number | undefined {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(3)) : undefined;
}

export function parseFfprobeJsonOutput(rawJson: string): ProbedMediaMetadata {
  let parsed: {
    format?: {
      format_name?: string;
      duration?: string | number;
      size?: string | number;
      bit_rate?: string | number;
    };
    streams?: Array<{
      index?: number;
      codec_type?: string;
      codec_name?: string;
      profile?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      bit_rate?: string | number;
      pix_fmt?: string;
      sample_rate?: string | number;
      channels?: number;
      tags?: { language?: string };
    }>;
  };

  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new MediaProcessingError(
      'MALFORMED_FFPROBE_OUTPUT',
      'FFprobe returned malformed JSON metadata.',
      'ffprobe',
      false
    );
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.streams)) {
    throw new MediaProcessingError(
      'INVALID_MEDIA_CONTAINER',
      'FFprobe could not detect valid media streams.',
      'ffprobe',
      false
    );
  }

  const videoStreams: VideoStreamInfo[] = [];
  const audioStreams: AudioStreamInfo[] = [];

  for (const s of parsed.streams) {
    if (s.codec_type === 'video') {
      const width = parsePositiveInt(s.width);
      const height = parsePositiveInt(s.height);
      const bitrateRaw = parsePositiveInt(s.bit_rate);
      videoStreams.push({
        index: typeof s.index === 'number' ? s.index : videoStreams.length,
        codec: s.codec_name || undefined,
        profile: s.profile || undefined,
        width,
        height,
        resolution: width && height ? `${width}x${height}` : undefined,
        fps: parseRationalFps(s.avg_frame_rate) ?? parseRationalFps(s.r_frame_rate),
        bitrateKbps: bitrateRaw ? Math.round(bitrateRaw / 1000) : undefined,
        pixFmt: s.pix_fmt || undefined
      });
    } else if (s.codec_type === 'audio') {
      const bitrateRaw = parsePositiveInt(s.bit_rate);
      audioStreams.push({
        index: typeof s.index === 'number' ? s.index : audioStreams.length,
        codec: s.codec_name || undefined,
        sampleRateHz: parsePositiveInt(s.sample_rate),
        channels: parsePositiveInt(s.channels),
        bitrateKbps: bitrateRaw ? Math.round(bitrateRaw / 1000) : undefined,
        language: s.tags?.language || undefined
      });
    }
  }

  if (videoStreams.length === 0) {
    throw new MediaProcessingError(
      'NO_VIDEO_STREAM',
      'Media file does not contain any verifiable video stream.',
      'ffprobe',
      false
    );
  }

  const formatBitrate = parsePositiveInt(parsed.format?.bit_rate);

  return {
    containerFormat: parsed.format?.format_name || undefined,
    durationSec: parsePositiveFloat(parsed.format?.duration),
    fileSizeBytes: parsePositiveInt(parsed.format?.size),
    bitrateKbps: formatBitrate ? Math.round(formatBitrate / 1000) : undefined,
    videoStreams,
    audioStreams,
    probedAt: new Date().toISOString(),
    source: 'ffprobe'
  };
}

export function buildFfprobeArgs(inputPath: string): string[] {
  return [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    inputPath
  ];
}

export function buildFfmpegAudioArgs(
  inputPath: string,
  outputWavPath: string,
  maxDurationSec: number
): string[] {
  return [
    '-y',
    '-i',
    inputPath,
    '-vn',
    '-acodec',
    'pcm_s16le',
    '-ar',
    '16000',
    '-ac',
    '1',
    '-t',
    String(maxDurationSec),
    outputWavPath
  ];
}

export function buildFfmpegKeyframeArgs(
  inputPath: string,
  outputPattern: string,
  samplingIntervalSec: number,
  maxFrames: number
): string[] {
  const safeInterval = Math.max(2, Math.min(60, Math.round(samplingIntervalSec)));
  const safeMaxFrames = Math.max(1, Math.min(12, Math.round(maxFrames)));
  return [
    '-y',
    '-i',
    inputPath,
    '-vf',
    `fps=1/${safeInterval},scale='min(960,iw)':-2`,
    '-frames:v',
    String(safeMaxFrames),
    '-q:v',
    '4',
    outputPattern
  ];
}

export function buildFfmpegSceneArgs(
  inputPath: string,
  outputPattern: string,
  maxFrames: number
): string[] {
  const safeMaxFrames = Math.max(1, Math.min(12, Math.round(maxFrames)));
  return [
    '-y',
    '-i',
    inputPath,
    '-vf',
    "select='gt(scene,0.35)',scale='min(960,iw)':-2",
    '-vsync',
    'vfr',
    '-frames:v',
    String(safeMaxFrames),
    '-q:v',
    '4',
    outputPattern
  ];
}

async function storeArtifactFile(params: {
  storage: ObjectStorageProvider;
  key: string;
  filePath: string;
  kind: ExtractedArtifact['kind'];
  mimeType: string;
  timestampSec?: number;
}): Promise<ExtractedArtifact> {
  const info = await params.storage.putObjectFromFile({
    key: params.key,
    filePath: params.filePath,
    contentType: params.mimeType
  });
  return {
    id: `art_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
    kind: params.kind,
    storageKey: info.key,
    mimeType: info.contentType,
    sizeBytes: info.sizeBytes,
    timestampSec: params.timestampSec,
    sha256: info.sha256,
    createdAt: info.createdAt
  };
}

export async function runSandboxedMediaPipeline(params: {
  videoId: string;
  jobId: string;
  inputPath: string;
  config?: MediaProcessorConfig;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<MediaProcessingSummary> {
  const cfg = params.config || {};
  const maxDurationSec = cfg.maxDurationSec ?? getMaxMediaDurationSec();
  const maxInputBytes = cfg.maxInputBytes ?? getMaxIngestBytes();
  const ffprobeTimeoutMs = cfg.ffprobeTimeoutMs ?? 15_000;
  const ffmpegTimeoutMs = cfg.ffmpegTimeoutMs ?? 60_000;
  const samplingIntervalSec = Math.max(2, Math.min(60, cfg.samplingIntervalSec ?? 10));
  const maxFrames = Math.max(1, Math.min(12, cfg.maxFrames ?? 8));
  const includeAudio = cfg.includeAudio !== false;
  const includeScenes = cfg.includeScenes !== false;
  const storage = cfg.storage ?? globalObjectStorage;
  const runner: SubprocessRunner =
    cfg.subprocessRunner ??
    ((file, args, opts) => defaultExecFile(file, args, opts) as Promise<{ stdout: string; stderr: string }>);

  const stat = await fs.stat(params.inputPath);
  if (stat.size <= 0) {
    throw new MediaProcessingError('EMPTY_MEDIA', 'Media file is empty.', 'validation', false);
  }
  if (stat.size > maxInputBytes) {
    throw new MediaProcessingError(
      'MEDIA_TOO_LARGE',
      `Media size (${stat.size} bytes) exceeds limit (${maxInputBytes} bytes).`,
      'validation',
      false
    );
  }

  const binaries = cfg.forceBinariesAvailable
    ? {
        ffprobeAvailable: cfg.forceBinariesAvailable.ffprobe,
        ffmpegAvailable: cfg.forceBinariesAvailable.ffmpeg
      }
    : await probeMediaBinaries();

  const limitations: string[] = [];

  if (!binaries.ffprobeAvailable) {
    limitations.push(
      'FFprobe binary is unavailable in this runtime; container probing could not run.'
    );
    return {
      ffprobeStatus: 'unavailable',
      ffmpegStatus: binaries.ffmpegAvailable ? 'skipped' : 'unavailable',
      probedMetadata: null,
      keyframes: [],
      sceneFrames: [],
      limitations
    };
  }

  // Stage 1: FFprobe
  params.onProgress?.(20, 'probing_media');
  let probedMetadata: ProbedMediaMetadata;
  try {
    const ffprobeBin = process.env.FFPROBE_PATH || 'ffprobe';
    const { stdout } = await runner(ffprobeBin, buildFfprobeArgs(params.inputPath), {
      timeout: ffprobeTimeoutMs,
      maxBuffer: 2 * 1024 * 1024
    });
    probedMetadata = parseFfprobeJsonOutput(stdout);
  } catch (err) {
    if (err instanceof MediaProcessingError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /timed out|ETIMEDOUT/i.test(msg);
    throw new MediaProcessingError(
      isTimeout ? 'FFPROBE_TIMEOUT' : 'FFPROBE_FAILED',
      `FFprobe failed to inspect media: ${msg}`,
      'ffprobe',
      isTimeout
    );
  }

  if (probedMetadata.durationSec && probedMetadata.durationSec > maxDurationSec) {
    throw new MediaProcessingError(
      'MEDIA_DURATION_EXCEEDED',
      `Media duration (${probedMetadata.durationSec}s) exceeds maximum allowed limit (${maxDurationSec}s).`,
      'ffprobe',
      false
    );
  }

  if (!binaries.ffmpegAvailable) {
    limitations.push(
      'FFmpeg binary is unavailable in this runtime; audio, keyframe, and scene extraction were skipped.'
    );
    return {
      ffprobeStatus: 'completed',
      ffmpegStatus: 'unavailable',
      probedMetadata,
      keyframes: [],
      sceneFrames: [],
      limitations
    };
  }

  // Stage 2: FFmpeg sandboxed extraction in isolated temp workspace
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-proc-'));
  const ffmpegBin = process.env.FFMPEG_PATH || 'ffmpeg';

  try {
    let audioArtifact: ExtractedArtifact | undefined;
    const keyframes: ExtractedArtifact[] = [];
    const sceneFrames: ExtractedArtifact[] = [];

    if (includeAudio) {
      if (probedMetadata.audioStreams.length === 0) {
        limitations.push('Source media contains no audio stream; audio extraction skipped.');
      } else {
        params.onProgress?.(45, 'extracting_audio');
        const audioPath = path.join(workDir, 'audio.wav');
        try {
          await runner(
            ffmpegBin,
            buildFfmpegAudioArgs(params.inputPath, audioPath, maxDurationSec),
            { timeout: ffmpegTimeoutMs, maxBuffer: 2 * 1024 * 1024 }
          );
          const audioStat = await fs.stat(audioPath).catch(() => null);
          if (audioStat && audioStat.size > 0) {
            audioArtifact = await storeArtifactFile({
              storage,
              key: `artifacts/${params.videoId}/${params.jobId}/audio.wav`,
              filePath: audioPath,
              kind: 'audio_wav',
              mimeType: 'audio/wav'
            });
          }
        } catch (err) {
          limitations.push(
            `Audio extraction failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }

    // Keyframe sampling
    params.onProgress?.(65, 'extracting_keyframes');
    const keyframeDir = path.join(workDir, 'keyframes');
    await fs.mkdir(keyframeDir, { recursive: true });
    try {
      await runner(
        ffmpegBin,
        buildFfmpegKeyframeArgs(
          params.inputPath,
          path.join(keyframeDir, 'kf_%03d.jpg'),
          samplingIntervalSec,
          maxFrames
        ),
        { timeout: ffmpegTimeoutMs, maxBuffer: 2 * 1024 * 1024 }
      );
      const files = (await fs.readdir(keyframeDir))
        .filter((f) => f.endsWith('.jpg'))
        .sort()
        .slice(0, maxFrames);

      for (let i = 0; i < files.length; i++) {
        const artifact = await storeArtifactFile({
          storage,
          key: `artifacts/${params.videoId}/${params.jobId}/keyframes/${files[i]}`,
          filePath: path.join(keyframeDir, files[i]),
          kind: 'keyframe_jpg',
          mimeType: 'image/jpeg',
          timestampSec: i * samplingIntervalSec
        });
        keyframes.push(artifact);
      }
    } catch (err) {
      limitations.push(
        `Keyframe extraction failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // Scene transition preprocessing
    if (includeScenes) {
      params.onProgress?.(85, 'detecting_scenes');
      const sceneDir = path.join(workDir, 'scenes');
      await fs.mkdir(sceneDir, { recursive: true });
      try {
        await runner(
          ffmpegBin,
          buildFfmpegSceneArgs(
            params.inputPath,
            path.join(sceneDir, 'scene_%03d.jpg'),
            maxFrames
          ),
          { timeout: ffmpegTimeoutMs, maxBuffer: 2 * 1024 * 1024 }
        );
        const files = (await fs.readdir(sceneDir))
          .filter((f) => f.endsWith('.jpg'))
          .sort()
          .slice(0, maxFrames);

        for (const f of files) {
          const artifact = await storeArtifactFile({
            storage,
            key: `artifacts/${params.videoId}/${params.jobId}/scenes/${f}`,
            filePath: path.join(sceneDir, f),
            kind: 'scene_frame_jpg',
            mimeType: 'image/jpeg'
          });
          sceneFrames.push(artifact);
        }
      } catch (err) {
        limitations.push(
          `Scene frame extraction failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const ffmpegStatus =
      keyframes.length > 0 || sceneFrames.length > 0 || Boolean(audioArtifact)
        ? 'completed'
        : 'failed';

    return {
      ffprobeStatus: 'completed',
      ffmpegStatus,
      probedMetadata,
      audioArtifact,
      keyframes,
      sceneFrames,
      limitations
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
