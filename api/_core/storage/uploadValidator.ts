import crypto from 'node:crypto';
import path from 'node:path';
import type { UploadValidationInfo } from '../../../src/types/video.ts';
import { ApiError } from '../security/gateway.ts';
import {
  LocalObjectStorageProvider,
  getDefaultObjectStorageDir,
  globalObjectStorage
} from './objectStorage.ts';

const ALLOWED_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov']);

const ALLOWED_DECLARED_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'application/mp4',
  'application/octet-stream'
]);

const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'hev1',
  'hvc1',
  'M4V ',
  'mmp4',
  'f4v ',
  'dash'
]);

const MOV_BRANDS = new Set(['qt  ']);

export function getMaxUploadBytes(): number {
  const envVal = Number(process.env.MAX_UPLOAD_BYTES);
  if (Number.isFinite(envVal) && envVal > 0) {
    return envVal;
  }
  return 100 * 1024 * 1024; // 100 MB default
}

export function getUploadStorageDir(): string {
  return getDefaultObjectStorageDir();
}

export function sanitizeFilename(rawName: string): {
  originalFilename: string;
  sanitizedFilename: string;
  extension: string;
} {
  const cleaned = Array.from(rawName || 'upload.mp4')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('');
  const base = path.basename(cleaned || 'upload.mp4');
  const ext = path.extname(base).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new ApiError(
      400,
      'UNSUPPORTED_FILE_EXTENSION',
      `File extension "${ext || '(none)'}" is not supported. Only .mp4, .m4v, and .mov uploads are allowed.`
    );
  }

  const stem = base.slice(0, base.length - ext.length).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const safeStem = (stem || 'video').slice(0, 64);

  return {
    originalFilename: base,
    sanitizedFilename: `${safeStem}${ext}`,
    extension: ext
  };
}

export interface InspectMagicBytesResult {
  signatureFormat: 'mp4' | 'mov';
  detectedMimeType: 'video/mp4' | 'video/quicktime';
  majorBrand: string;
  compatibleBrands: string[];
}

export function inspectMp4MovSignature(buffer: Buffer): InspectMagicBytesResult {
  if (buffer.length < 16) {
    throw new ApiError(
      400,
      'INVALID_MEDIA_SIGNATURE',
      'Uploaded file is too small to contain a valid MP4/MOV header.'
    );
  }

  // Reject obvious non-video signatures early
  const headAscii = buffer.subarray(0, Math.min(32, buffer.length)).toString('latin1');
  if (
    headAscii.startsWith('%PDF') ||
    headAscii.startsWith('MZ') ||
    headAscii.startsWith('\x7fELF') ||
    headAscii.startsWith('\x89PNG') ||
    /^\s*<(?:!doctype|html|script|svg|xml)/i.test(headAscii)
  ) {
    throw new ApiError(
      400,
      'INVALID_MEDIA_SIGNATURE',
      'File signature does not match MP4 or MOV media container.'
    );
  }

  const boxSize = buffer.readUInt32BE(0);
  const boxType = buffer.subarray(4, 8).toString('latin1');
  if (boxType !== 'ftyp') {
    throw new ApiError(
      400,
      'INVALID_MEDIA_SIGNATURE',
      'Missing ISO Base Media File Format "ftyp" header box.'
    );
  }

  if (boxSize < 16 || boxSize > buffer.length || boxSize > 4096) {
    throw new ApiError(
      400,
      'INVALID_MEDIA_SIGNATURE',
      'Invalid "ftyp" header box length.'
    );
  }

  const majorBrand = buffer.subarray(8, 12).toString('latin1');
  const compatibleBrands: string[] = [];
  for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
    compatibleBrands.push(buffer.subarray(offset, offset + 4).toString('latin1'));
  }

  const allBrands = [majorBrand, ...compatibleBrands];
  const isMov = MOV_BRANDS.has(majorBrand) || (majorBrand === 'qt  ');
  const hasMovBrand = allBrands.some((b) => MOV_BRANDS.has(b));
  const hasMp4Brand = allBrands.some((b) => MP4_BRANDS.has(b));

  if (!hasMovBrand && !hasMp4Brand) {
    throw new ApiError(
      400,
      'INVALID_MEDIA_SIGNATURE',
      `Unrecognized MP4/MOV container brand "${majorBrand}".`
    );
  }

  if (isMov || (hasMovBrand && !hasMp4Brand)) {
    return {
      signatureFormat: 'mov',
      detectedMimeType: 'video/quicktime',
      majorBrand,
      compatibleBrands
    };
  }

  return {
    signatureFormat: 'mp4',
    detectedMimeType: 'video/mp4',
    majorBrand,
    compatibleBrands
  };
}

export interface ValidateUploadInput {
  filename: string;
  declaredMimeType?: string;
  buffer: Buffer;
  storageDir?: string;
  maxUploadBytes?: number;
}

export interface ValidatedUploadBuffer {
  originalFilename: string;
  sanitizedFilename: string;
  extension: string;
  declaredMimeType?: string;
  detectedMimeType: 'video/mp4' | 'video/quicktime';
  signatureFormat: 'mp4' | 'mov';
  majorBrand: string;
  compatibleBrands: string[];
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

export function validateVideoUploadBuffer(
  input: Omit<ValidateUploadInput, 'storageDir'>
): ValidatedUploadBuffer {
  const maxBytes = input.maxUploadBytes ?? getMaxUploadBytes();
  if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) {
    throw new ApiError(400, 'EMPTY_UPLOAD', 'Uploaded video file is empty.');
  }

  if (input.buffer.length > maxBytes) {
    throw new ApiError(
      413,
      'UPLOAD_TOO_LARGE',
      `Uploaded file (${input.buffer.length} bytes) exceeds maximum allowed limit of ${maxBytes} bytes.`
    );
  }

  const { originalFilename, sanitizedFilename, extension } = sanitizeFilename(input.filename);

  const normalizedDeclaredMime = input.declaredMimeType
    ? input.declaredMimeType.split(';')[0].trim().toLowerCase()
    : undefined;

  if (normalizedDeclaredMime && !ALLOWED_DECLARED_MIMES.has(normalizedDeclaredMime)) {
    throw new ApiError(
      400,
      'UNSUPPORTED_MIME_TYPE',
      `Declared MIME type "${normalizedDeclaredMime}" is not permitted for MP4/MOV uploads.`
    );
  }

  const sig = inspectMp4MovSignature(input.buffer);

  if (extension === '.mov' && sig.signatureFormat !== 'mov' && !sig.compatibleBrands.includes('qt  ')) {
    throw new ApiError(
      400,
      'EXTENSION_SIGNATURE_MISMATCH',
      'File extension .mov does not match detected MP4 container signature.'
    );
  }
  if ((extension === '.mp4' || extension === '.m4v') && sig.signatureFormat === 'mov') {
    throw new ApiError(
      400,
      'EXTENSION_SIGNATURE_MISMATCH',
      `File extension ${extension} does not match detected QuickTime MOV signature.`
    );
  }

  if (normalizedDeclaredMime === 'video/quicktime' && sig.signatureFormat !== 'mov') {
    throw new ApiError(
      400,
      'MIME_SIGNATURE_MISMATCH',
      'Declared MIME video/quicktime does not match detected MP4 signature.'
    );
  }
  if (
    (normalizedDeclaredMime === 'video/mp4' || normalizedDeclaredMime === 'application/mp4') &&
    sig.signatureFormat !== 'mp4'
  ) {
    throw new ApiError(
      400,
      'MIME_SIGNATURE_MISMATCH',
      `Declared MIME ${normalizedDeclaredMime} does not match detected QuickTime MOV signature.`
    );
  }

  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');

  return {
    originalFilename,
    sanitizedFilename,
    extension,
    declaredMimeType: normalizedDeclaredMime,
    detectedMimeType: sig.detectedMimeType,
    signatureFormat: sig.signatureFormat,
    majorBrand: sig.majorBrand,
    compatibleBrands: sig.compatibleBrands,
    sizeBytes: input.buffer.length,
    sha256,
    buffer: input.buffer
  };
}

export async function stageValidatedUpload(
  validated: ValidatedUploadBuffer,
  storageDir?: string
): Promise<UploadValidationInfo> {
  const storageKey = `uploads/${crypto.randomUUID()}${validated.extension}`;
  const provider = storageDir
    ? new LocalObjectStorageProvider(storageDir)
    : globalObjectStorage;

  const stored = await provider.putObject({
    key: storageKey,
    body: validated.buffer,
    contentType: validated.detectedMimeType
  });

  return {
    originalFilename: validated.originalFilename,
    sanitizedFilename: validated.sanitizedFilename,
    extension: validated.extension,
    declaredMimeType: validated.declaredMimeType,
    detectedMimeType: validated.detectedMimeType,
    signatureFormat: validated.signatureFormat,
    majorBrand: validated.majorBrand,
    compatibleBrands: validated.compatibleBrands,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
    storageKey: stored.key
  };
}

export async function validateAndStageVideoUpload(
  input: ValidateUploadInput
): Promise<UploadValidationInfo> {
  const validated = validateVideoUploadBuffer(input);
  return stageValidatedUpload(validated, input.storageDir);
}
