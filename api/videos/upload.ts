import type { VercelRequest } from '@vercel/node';
import type { VideoInspectionResult } from '../../src/types/video.ts';
import { getRuntimeCapabilitiesSnapshot } from '../_core/capabilities.ts';
import { localUploadConnector } from '../_core/connectors/definitions.ts';
import { ApiError, withApiGateway } from '../_core/security/gateway.ts';
import {
  computeRequestFingerprint,
  globalIdempotencyStore,
  validateIdempotencyKeyFormat
} from '../_core/security/idempotency.ts';
import {
  getMaxUploadBytes,
  stageValidatedUpload,
  validateVideoUploadBuffer
} from '../_core/storage/uploadValidator.ts';
import { globalVideoAssetStore } from '../_core/storage/videoAssetStore.ts';

export const config = {
  api: {
    bodyParser: false
  }
};

function headerValue(req: VercelRequest, name: string): string | undefined {
  const val = req.headers?.[name.toLowerCase()] ?? req.headers?.[name];
  if (Array.isArray(val)) return val[0];
  return typeof val === 'string' ? val : undefined;
}

async function readRawBodyBuffer(req: VercelRequest, maxBytes: number): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) {
      throw new ApiError(413, 'UPLOAD_TOO_LARGE', `Upload exceeds maximum limit of ${maxBytes} bytes.`);
    }
    return req.body;
  }
  if (typeof req.body === 'string') {
    const buf = Buffer.from(req.body, 'utf8');
    if (buf.length > maxBytes) {
      throw new ApiError(413, 'UPLOAD_TOO_LARGE', `Upload exceeds maximum limit of ${maxBytes} bytes.`);
    }
    return buf;
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(new ApiError(413, 'UPLOAD_TOO_LARGE', `Upload exceeds maximum limit of ${maxBytes} bytes.`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

interface ParsedUploadPayload {
  filename: string;
  declaredMimeType?: string;
  buffer: Buffer;
  userConsent: boolean;
}

async function parseUploadRequest(
  req: VercelRequest,
  maxBytes: number
): Promise<ParsedUploadPayload> {
  const contentType = (headerValue(req, 'content-type') || '').toLowerCase();
  // Allow slight overhead for multipart headers/boundaries
  const rawBuffer = await readRawBodyBuffer(req, maxBytes + 256 * 1024);

  if (contentType.includes('multipart/form-data')) {
    let formData: FormData;
    try {
      const response = new Response(new Uint8Array(rawBuffer), {
        headers: { 'content-type': headerValue(req, 'content-type') || '' }
      });
      formData = await response.formData();
    } catch {
      throw new ApiError(400, 'INVALID_MULTIPART', 'Malformed multipart/form-data upload payload.');
    }

    const consentField = formData.get('userConsent');
    const headerConsent = headerValue(req, 'x-user-consent');
    const userConsent = consentField === 'true' || headerConsent === 'true';

    const fileEntry = formData.get('file');
    if (!fileEntry || typeof fileEntry === 'string') {
      throw new ApiError(400, 'MISSING_FILE', 'Multipart field "file" containing an MP4 or MOV video is required.');
    }

    const arrayBuf = await fileEntry.arrayBuffer();
    return {
      filename: fileEntry.name || 'upload.mp4',
      declaredMimeType: fileEntry.type || undefined,
      buffer: Buffer.from(arrayBuf),
      userConsent
    };
  }

  if (
    contentType.startsWith('application/octet-stream') ||
    contentType.startsWith('video/mp4') ||
    contentType.startsWith('video/quicktime')
  ) {
    const filename = headerValue(req, 'x-file-name') || 'upload.mp4';
    const declaredMimeType =
      headerValue(req, 'x-declared-mime') || contentType.split(';')[0].trim();
    const userConsent = headerValue(req, 'x-user-consent') === 'true';

    return {
      filename,
      declaredMimeType,
      buffer: rawBuffer,
      userConsent
    };
  }

  throw new ApiError(
    415,
    'UNSUPPORTED_CONTENT_TYPE',
    'Upload endpoint requires multipart/form-data or application/octet-stream (MP4/MOV).'
  );
}

export default withApiGateway(
  {
    methods: ['POST'],
    rateLimitBucket: 'ingest',
    parseJsonBody: false,
    supportsIdempotency: false
  },
  async (ctx, req, res) => {
    const maxBytes = getMaxUploadBytes();
    const parsed = await parseUploadRequest(req, maxBytes);

    if (!parsed.userConsent) {
      throw new ApiError(
        400,
        'CONSENT_REQUIRED',
        'Explicit userConsent ("true" field or X-User-Consent: true) is required for video uploads.'
      );
    }

    // Validate upload first so we can compute a verified SHA-256 fingerprint for idempotency
    const rawKey = headerValue(req, 'idempotency-key');
    const keyCheck = validateIdempotencyKeyFormat(rawKey);
    if (!keyCheck.valid) {
      throw new ApiError(400, 'INVALID_IDEMPOTENCY_KEY', keyCheck.error!);
    }

    const validated = validateVideoUploadBuffer({
      filename: parsed.filename,
      declaredMimeType: parsed.declaredMimeType,
      buffer: parsed.buffer,
      maxUploadBytes: maxBytes
    });

    const idemScope = `POST:/api/videos/upload:${ctx.clientIp}`;
    const idemHash = computeRequestFingerprint('POST', '/api/videos/upload', {
      sha256: validated.sha256,
      sanitizedFilename: validated.sanitizedFilename,
      sizeBytes: validated.sizeBytes
    });

    if (keyCheck.key) {
      const lookup = globalIdempotencyStore.lookup(idemScope, keyCheck.key, idemHash);
      if (lookup.state === 'conflict') {
        throw new ApiError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'Idempotency-Key was already used with a different uploaded file.'
        );
      }
      if (lookup.state === 'hit') {
        res.setHeader('X-Idempotency-Replayed', 'true');
        return {
          status: lookup.record.status,
          body: lookup.record.body
        };
      }
    }

    const uploadInfo = await stageValidatedUpload(validated);

    const snapshot = await getRuntimeCapabilitiesSnapshot();
    const runtimeStatus = localUploadConnector.getRuntimeStatus(snapshot);

    const inspection: VideoInspectionResult = {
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
      runtimeStatus,
      limitations: localUploadConnector.descriptor.knownLimitations,
      warnings: [
        'Upload signature, MIME, extension, and size verified server-side. Client-provided duration/codec/resolution hints are not trusted; container probing requires Phase 3 FFprobe.'
      ],
      unavailableReasons: [],
      mediaProcessingStatus: {
        phase: 'not_started',
        ffprobeAvailable: snapshot.mediaProcessing.ffprobeAvailable,
        ffmpegAvailable: snapshot.mediaProcessing.ffmpegAvailable,
        message:
          'Upload validated and staged. FFprobe/FFmpeg media processing starts in Phase 3.'
      }
    };

    const video = globalVideoAssetStore.createFromUpload({
      uploadInfo,
      inspection,
      userConsent: true
    });

    const responseBody = { video };
    if (keyCheck.key) {
      globalIdempotencyStore.complete(idemScope, keyCheck.key, idemHash, 201, responseBody);
    }

    return {
      status: 201,
      body: responseBody
    };
  }
);
