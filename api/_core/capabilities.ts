import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeCapabilitiesSnapshot } from '../../src/types/video.ts';

const execFileAsync = promisify(execFile);

interface BinaryProbeCache {
  checkedAtMs: number;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
}

const BINARY_CACHE_TTL_MS = 30_000;
let binaryCache: BinaryProbeCache | null = null;

function hasEnv(name: string): boolean {
  const val = process.env[name];
  return Boolean(val && val.trim() !== '' && !val.trim().startsWith('your_'));
}

async function checkBinaryExists(binaryName: string): Promise<boolean> {
  try {
    await execFileAsync(binaryName, ['-version'], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

export async function probeMediaBinaries(forceRefresh = false): Promise<{
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
}> {
  const now = Date.now();
  if (!forceRefresh && binaryCache && now - binaryCache.checkedAtMs < BINARY_CACHE_TTL_MS) {
    return {
      ffmpegAvailable: binaryCache.ffmpegAvailable,
      ffprobeAvailable: binaryCache.ffprobeAvailable
    };
  }

  const [ffmpegAvailable, ffprobeAvailable] = await Promise.all([
    checkBinaryExists(process.env.FFMPEG_PATH || 'ffmpeg'),
    checkBinaryExists(process.env.FFPROBE_PATH || 'ffprobe')
  ]);

  binaryCache = {
    checkedAtMs: now,
    ffmpegAvailable,
    ffprobeAvailable
  };

  return { ffmpegAvailable, ffprobeAvailable };
}

export function resetCapabilityProbeCache(): void {
  binaryCache = null;
}

export async function getRuntimeCapabilitiesSnapshot(): Promise<RuntimeCapabilitiesSnapshot> {
  const clickhouseConfigured = hasEnv('CLICKHOUSE_HOST');
  const geminiConfigured = hasEnv('GEMINI_API_KEY');
  const { ffmpegAvailable, ffprobeAvailable } = await probeMediaBinaries();

  const youtubeApiConfigured = hasEnv('YOUTUBE_API_KEY');
  const vimeoTokenConfigured = hasEnv('VIMEO_ACCESS_TOKEN');
  const twitchConfigured = hasEnv('TWITCH_CLIENT_ID') && hasEnv('TWITCH_CLIENT_SECRET');
  const cloudStorageConfigured =
    hasEnv('CLOUD_STORAGE_ALLOWED_DOMAINS') ||
    (hasEnv('S3_BUCKET') && hasEnv('AWS_ACCESS_KEY_ID'));

  return {
    checkedAt: new Date().toISOString(),
    database: {
      clickhouseConfigured,
      fallbackActive: !clickhouseConfigured
    },
    ai: {
      geminiConfigured,
      model: process.env.GEMINI_MODEL || 'gemini-1.5-flash',
      fallbackActive: !geminiConfigured
    },
    mediaProcessing: {
      ffmpegAvailable,
      ffprobeAvailable,
      sandboxMode: ffmpegAvailable && ffprobeAvailable ? 'local_subprocess' : 'unavailable',
      notes:
        ffmpegAvailable && ffprobeAvailable
          ? 'FFmpeg and FFprobe binaries detected for sandboxed media inspection and extraction.'
          : 'FFmpeg/FFprobe binaries are not installed in this runtime; server-side media probing and frame/audio extraction are unavailable.'
    },
    connectors: {
      youtubeApiConfigured,
      vimeoTokenConfigured,
      twitchConfigured,
      cloudStorageConfigured
    },
    security: {
      authTokenEnforced: hasEnv('STUDIOPULSE_API_TOKEN'),
      ssrfProtectionEnabled: true,
      rateLimitingEnabled: true,
      idempotencyEnabled: true
    }
  };
}
