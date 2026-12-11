import crypto from 'node:crypto';

export const PASSWORD_HASH_PREFIX = '$sp-scrypt$v=1$';

export const SCRYPT_DEFAULTS = {
  N: 32768,
  r: 8,
  p: 1,
  keyLength: 64,
  saltLength: 16,
  // 128 * N * r for N=32768, r=8 requires ~32 MiB + allocator headroom (64 MiB cap).
  maxmem: 64 * 1024 * 1024
} as const;

export const PASSWORD_POLICY = {
  minLength: 12,
  maxLength: 128
} as const;

const MIN_ALLOWED_SCRYPT_N = 16384;
const MAX_ALLOWED_SCRYPT_N = 65536;
const MAX_ALLOWED_SCRYPT_MEMORY_BYTES = 64 * 1024 * 1024;
const MAX_VERIFY_INPUT_BYTES = 512;

export const DEFAULT_SCRYPT_CONCURRENCY = 4;
export const DEFAULT_SCRYPT_MAX_QUEUE = 64;
export const DEFAULT_SCRYPT_QUEUE_TIMEOUT_MS = 10_000;

export type PasswordHashErrorCode =
  | 'INVALID_PASSWORD_INPUT'
  | 'PASSWORD_TOO_SHORT'
  | 'PASSWORD_TOO_LONG'
  | 'MALFORMED_PASSWORD_HASH'
  | 'UNSUPPORTED_PASSWORD_HASH'
  | 'SCRYPT_CONCURRENCY_BUSY'
  | 'SCRYPT_QUEUE_TIMEOUT';

export class PasswordHashError extends Error {
  readonly code: PasswordHashErrorCode;

  constructor(code: PasswordHashErrorCode, message: string) {
    super(message);
    this.name = 'PasswordHashError';
    this.code = code;
  }
}

export interface ParsedScryptHash {
  version: number;
  N: number;
  r: number;
  p: number;
  keyLength: number;
  salt: Buffer;
  digest: Buffer;
}

function parseBoundedIntEnv(key: string, fallback: number, min: number, max: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

export function getScryptConcurrencyLimit(): number {
  return parseBoundedIntEnv('AUTH_SCRYPT_CONCURRENCY', DEFAULT_SCRYPT_CONCURRENCY, 1, 16);
}

interface ScryptWaiter {
  grant: () => void;
  timeoutId: ReturnType<typeof setTimeout>;
}

const scryptState = {
  active: 0,
  peakActive: 0,
  totalExecuted: 0,
  queue: [] as ScryptWaiter[]
};

export function getScryptConcurrencyMetrics(): {
  active: number;
  queued: number;
  peakActive: number;
  totalExecuted: number;
  limit: number;
} {
  return {
    active: scryptState.active,
    queued: scryptState.queue.length,
    peakActive: scryptState.peakActive,
    totalExecuted: scryptState.totalExecuted,
    limit: getScryptConcurrencyLimit()
  };
}

export function resetScryptConcurrencyMetricsForTest(): void {
  scryptState.peakActive = scryptState.active;
  scryptState.totalExecuted = 0;
}

async function acquireScryptSlot(): Promise<void> {
  const limit = getScryptConcurrencyLimit();
  if (scryptState.active < limit) {
    scryptState.active += 1;
    scryptState.peakActive = Math.max(scryptState.peakActive, scryptState.active);
    return;
  }

  const maxQueue = parseBoundedIntEnv('AUTH_SCRYPT_MAX_QUEUE', DEFAULT_SCRYPT_MAX_QUEUE, 1, 512);
  if (scryptState.queue.length >= maxQueue) {
    throw new PasswordHashError(
      'SCRYPT_CONCURRENCY_BUSY',
      'Password hashing worker queue is temporarily full.'
    );
  }

  const timeoutMs = parseBoundedIntEnv(
    'AUTH_SCRYPT_QUEUE_TIMEOUT_MS',
    DEFAULT_SCRYPT_QUEUE_TIMEOUT_MS,
    50,
    60_000
  );

  await new Promise<void>((resolve, reject) => {
    const waiter: ScryptWaiter = {
      grant: () => {
        clearTimeout(waiter.timeoutId);
        scryptState.active += 1;
        scryptState.peakActive = Math.max(scryptState.peakActive, scryptState.active);
        resolve();
      },
      timeoutId: setTimeout(() => {
        const idx = scryptState.queue.indexOf(waiter);
        if (idx >= 0) {
          scryptState.queue.splice(idx, 1);
        }
        reject(
          new PasswordHashError(
            'SCRYPT_QUEUE_TIMEOUT',
            'Timed out waiting for password hashing capacity.'
          )
        );
      }, timeoutMs)
    };
    scryptState.queue.push(waiter);
  });
}

function releaseScryptSlot(): void {
  scryptState.active = Math.max(0, scryptState.active - 1);
  scryptState.totalExecuted += 1;
  const limit = getScryptConcurrencyLimit();
  while (scryptState.active < limit && scryptState.queue.length > 0) {
    const next = scryptState.queue.shift();
    if (next) {
      next.grant();
      break;
    }
  }
}

async function deriveScryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number; maxmem: number }
): Promise<Buffer> {
  await acquireScryptSlot();
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, keyLength, options, (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      });
    });
  } finally {
    releaseScryptSlot();
  }
}

function isPowerOfTwo(value: number): boolean {
  return Number.isInteger(value) && value >= 2 && (value & (value - 1)) === 0;
}

function validatePasswordForHashing(rawPassword: string): string {
  if (typeof rawPassword !== 'string') {
    throw new PasswordHashError('INVALID_PASSWORD_INPUT', 'Password must be a string.');
  }
  const normalized = rawPassword.normalize('NFC');
  if (normalized.length < PASSWORD_POLICY.minLength) {
    throw new PasswordHashError(
      'PASSWORD_TOO_SHORT',
      `Password must be at least ${PASSWORD_POLICY.minLength} characters long.`
    );
  }
  if (
    normalized.length > PASSWORD_POLICY.maxLength ||
    Buffer.byteLength(normalized, 'utf8') > MAX_VERIFY_INPUT_BYTES
  ) {
    throw new PasswordHashError(
      'PASSWORD_TOO_LONG',
      `Password must not exceed ${PASSWORD_POLICY.maxLength} characters.`
    );
  }
  if (normalized.includes('\0')) {
    throw new PasswordHashError('INVALID_PASSWORD_INPUT', 'Password contains unsupported characters.');
  }
  return normalized;
}

export function parsePasswordHash(encoded: string): ParsedScryptHash {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > 512) {
    throw new PasswordHashError('MALFORMED_PASSWORD_HASH', 'Stored password hash is malformed.');
  }

  // Format: $sp-scrypt$v=1$n=32768,r=8,p=1,dklen=64$<base64url-salt>$<base64url-digest>
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== '') {
    throw new PasswordHashError('MALFORMED_PASSWORD_HASH', 'Stored password hash structure is invalid.');
  }

  const [, algorithm, versionPart, paramPart, saltB64, digestB64] = parts;
  if (algorithm !== 'sp-scrypt') {
    throw new PasswordHashError(
      'UNSUPPORTED_PASSWORD_HASH',
      'Unsupported password hashing algorithm.'
    );
  }
  if (versionPart !== 'v=1') {
    throw new PasswordHashError('UNSUPPORTED_PASSWORD_HASH', 'Unsupported password hash version.');
  }

  const paramEntries = new Map<string, number>();
  for (const segment of paramPart.split(',')) {
    const [rawKey, rawVal] = segment.split('=');
    if (!rawKey || !rawVal || !/^[1-9][0-9]{0,7}$/.test(rawVal)) {
      throw new PasswordHashError('MALFORMED_PASSWORD_HASH', 'Malformed scrypt parameter block.');
    }
    paramEntries.set(rawKey, Number(rawVal));
  }

  const N = paramEntries.get('n');
  const r = paramEntries.get('r');
  const p = paramEntries.get('p');
  const keyLength = paramEntries.get('dklen');

  if (
    paramEntries.size !== 4 ||
    N === undefined ||
    r === undefined ||
    p === undefined ||
    keyLength === undefined
  ) {
    throw new PasswordHashError('MALFORMED_PASSWORD_HASH', 'Incomplete scrypt parameter set.');
  }

  if (
    !isPowerOfTwo(N) ||
    N < MIN_ALLOWED_SCRYPT_N ||
    N > MAX_ALLOWED_SCRYPT_N ||
    r < 1 ||
    r > 16 ||
    p < 1 ||
    p > 4 ||
    keyLength < 32 ||
    keyLength > 128
  ) {
    throw new PasswordHashError(
      'UNSUPPORTED_PASSWORD_HASH',
      'Encoded scrypt work factor or key length is outside permitted bounds.'
    );
  }

  // Enforce safe memory ceiling 128 * N * r <= 64 MiB
  const estimatedBytes = 128 * N * r;
  if (estimatedBytes > MAX_ALLOWED_SCRYPT_MEMORY_BYTES) {
    throw new PasswordHashError(
      'UNSUPPORTED_PASSWORD_HASH',
      'Encoded scrypt memory requirement exceeds ceiling.'
    );
  }

  if (!/^[A-Za-z0-9_-]{22,128}$/.test(saltB64) || !/^[A-Za-z0-9_-]{43,256}$/.test(digestB64)) {
    throw new PasswordHashError('MALFORMED_PASSWORD_HASH', 'Malformed salt or digest encoding.');
  }

  const salt = Buffer.from(saltB64, 'base64url');
  const digest = Buffer.from(digestB64, 'base64url');

  if (salt.length < 16 || salt.length > 64 || digest.length !== keyLength) {
    throw new PasswordHashError(
      'MALFORMED_PASSWORD_HASH',
      'Encoded salt or digest byte length does not match parameters.'
    );
  }

  return {
    version: 1,
    N,
    r,
    p,
    keyLength,
    salt,
    digest
  };
}

export async function hashPassword(rawPassword: string): Promise<string> {
  const password = validatePasswordForHashing(rawPassword);
  const salt = crypto.randomBytes(SCRYPT_DEFAULTS.saltLength);
  const derived = await deriveScryptAsync(password, salt, SCRYPT_DEFAULTS.keyLength, {
    N: SCRYPT_DEFAULTS.N,
    r: SCRYPT_DEFAULTS.r,
    p: SCRYPT_DEFAULTS.p,
    maxmem: SCRYPT_DEFAULTS.maxmem
  });

  return (
    `${PASSWORD_HASH_PREFIX}` +
    `n=${SCRYPT_DEFAULTS.N},r=${SCRYPT_DEFAULTS.r},p=${SCRYPT_DEFAULTS.p},dklen=${SCRYPT_DEFAULTS.keyLength}` +
    `$${salt.toString('base64url')}$${derived.toString('base64url')}`
  );
}

export async function verifyPassword(rawPassword: string, storedHash: string): Promise<boolean> {
  const parsed = parsePasswordHash(storedHash);

  if (typeof rawPassword !== 'string' || rawPassword.length === 0) {
    return false;
  }
  const normalized = rawPassword.normalize('NFC');
  if (
    normalized.includes('\0') ||
    Buffer.byteLength(normalized, 'utf8') > MAX_VERIFY_INPUT_BYTES
  ) {
    return false;
  }

  const requiredMem = Math.min(
    96 * 1024 * 1024,
    Math.max(SCRYPT_DEFAULTS.maxmem, 128 * parsed.N * parsed.r + 8 * 1024 * 1024)
  );
  const derived = await deriveScryptAsync(normalized, parsed.salt, parsed.keyLength, {
    N: parsed.N,
    r: parsed.r,
    p: parsed.p,
    maxmem: requiredMem
  });

  if (derived.length !== parsed.digest.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, parsed.digest);
}

export function needsPasswordRehash(storedHash: string): boolean {
  const parsed = parsePasswordHash(storedHash);
  return (
    parsed.N !== SCRYPT_DEFAULTS.N ||
    parsed.r !== SCRYPT_DEFAULTS.r ||
    parsed.p !== SCRYPT_DEFAULTS.p ||
    parsed.keyLength !== SCRYPT_DEFAULTS.keyLength
  );
}

export async function benchmarkPasswordHashing(iterations = 3): Promise<{
  iterations: number;
  avgHashMs: number;
  avgVerifyMs: number;
  params: typeof SCRYPT_DEFAULTS;
}> {
  const count = Math.max(1, Math.min(20, Math.floor(iterations)));
  const sample = 'StudioPulse-Benchmark-Passphrase-9876!';
  let hashTotal = 0;
  let verifyTotal = 0;

  for (let i = 0; i < count; i += 1) {
    const t0 = performance.now();
    const h = await hashPassword(sample);
    const t1 = performance.now();
    const ok = await verifyPassword(sample, h);
    const t2 = performance.now();
    if (!ok) {
      throw new Error('Password benchmark verification invariant failed.');
    }
    hashTotal += t1 - t0;
    verifyTotal += t2 - t1;
  }

  return {
    iterations: count,
    avgHashMs: Number((hashTotal / count).toFixed(2)),
    avgVerifyMs: Number((verifyTotal / count).toFixed(2)),
    params: SCRYPT_DEFAULTS
  };
}
