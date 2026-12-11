import crypto from 'node:crypto';
import type { VercelRequest } from '@vercel/node';
import { ApiError } from '../security/gateway.ts';
import {
  getAllowedCorsOrigins,
  getHeader,
  isSecureRequestContext,
  isTrustedProxyRequest
} from '../security/httpSecurity.ts';
import type { VerifiedUserIdentity } from './context.ts';
import type { SessionPublicProjection, SessionResolutionResult } from './sessions.ts';

const EPHEMERAL_CSRF_SECRET_SYMBOL = Symbol.for('studiopulse.auth.csrfEphemeralSecret');
const MIN_CSRF_SECRET_LENGTH = 32;
const NONCE_BYTES = 16;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const MAC_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export class CsrfConfigurationError extends Error {
  readonly code = 'CSRF_SECRET_NOT_CONFIGURED';
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'CsrfConfigurationError';
  }
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV?.trim().toLowerCase() === 'production';
}

function isValidConfiguredCsrfSecret(secret: string | undefined): secret is string {
  if (!secret || secret.length < MIN_CSRF_SECRET_LENGTH) {
    return false;
  }
  if (/^\s+$/.test(secret) || new Set(secret).size < 4) {
    return false;
  }
  const lower = secret.toLowerCase();
  if (lower.startsWith('replace-with') || lower.startsWith('changeme')) {
    return false;
  }
  return true;
}

function getConfiguredCsrfSecret(): string | undefined {
  return process.env.CSRF_SECRET?.trim() || process.env.STUDIOPULSE_CSRF_SECRET?.trim();
}

function getCsrfSecret(): Buffer {
  const configured = getConfiguredCsrfSecret();
  if (isValidConfiguredCsrfSecret(configured)) {
    return Buffer.from(configured, 'utf8');
  }

  if (isProductionRuntime()) {
    throw new CsrfConfigurationError(
      'CSRF_SECRET (or STUDIOPULSE_CSRF_SECRET) with at least 32 diverse characters is required in production.'
    );
  }

  const holder = globalThis as Record<symbol, Buffer | undefined>;
  let fallback = holder[EPHEMERAL_CSRF_SECRET_SYMBOL];
  if (!fallback) {
    fallback = crypto.randomBytes(32);
    holder[EPHEMERAL_CSRF_SECRET_SYMBOL] = fallback;
  }
  return fallback;
}

export function assertCsrfSecretConfiguredForProduction(): void {
  void getCsrfSecret();
}

export function isCsrfSecretConfigured(): boolean {
  return isValidConfiguredCsrfSecret(getConfiguredCsrfSecret());
}

export interface CsrfBindingContext {
  sessionId: string;
  userId: string;
}

function computeCsrfMac(binding: CsrfBindingContext, nonce: string): string {
  return crypto
    .createHmac('sha256', getCsrfSecret())
    .update(`v1:${binding.sessionId}:${binding.userId}:${nonce}`, 'utf8')
    .digest('base64url');
}

export function issueCsrfToken(binding: CsrfBindingContext): string {
  if (!binding.sessionId || !binding.userId) {
    throw new ApiError(
      401,
      'AUTH_SESSION_MISSING',
      'Authenticated session context is required to issue a CSRF token.'
    );
  }
  const nonce = crypto.randomBytes(NONCE_BYTES).toString('base64url');
  const mac = computeCsrfMac(binding, nonce);
  return `${nonce}.${mac}`;
}

export type CsrfTokenValidationResult =
  | { valid: true }
  | { valid: false; reason: 'missing' | 'malformed' | 'mismatch' };

export function verifyCsrfToken(
  rawToken: string | undefined | null,
  binding: CsrfBindingContext
): CsrfTokenValidationResult {
  if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
    return { valid: false, reason: 'missing' };
  }
  const trimmed = rawToken.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'malformed' };
  }

  const [nonce, providedMac] = parts;
  if (!NONCE_PATTERN.test(nonce) || !MAC_PATTERN.test(providedMac)) {
    return { valid: false, reason: 'malformed' };
  }
  const nonceBuf = Buffer.from(nonce, 'base64url');
  if (nonceBuf.length !== NONCE_BYTES) {
    return { valid: false, reason: 'malformed' };
  }

  const expectedMac = computeCsrfMac(binding, nonce);
  const expectedBuf = Buffer.from(expectedMac, 'utf8');
  const providedBuf = Buffer.from(providedMac, 'utf8');

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return { valid: false, reason: 'mismatch' };
  }

  return { valid: true };
}

export interface CsrfOriginValidationResult {
  valid: boolean;
  source?: 'origin' | 'referer';
  origin?: string;
  reason?: 'missing' | 'malformed' | 'forbidden';
}

function isLocalHostHeader(hostHeader: string): boolean {
  const lower = hostHeader.trim().toLowerCase();
  return (
    lower === 'localhost' ||
    lower.startsWith('localhost:') ||
    lower === '127.0.0.1' ||
    lower.startsWith('127.0.0.1:') ||
    lower === '[::1]' ||
    lower.startsWith('[::1]:')
  );
}

function isOriginAllowedForRequest(req: VercelRequest, candidateOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(candidateOrigin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const normalized = parsed.origin;

  const hostHeader = getHeader(req, 'host')?.trim().toLowerCase();
  if (hostHeader && parsed.host.toLowerCase() === hostHeader) {
    if (isTrustedProxyRequest(req)) {
      const forwardedProto = getHeader(req, 'x-forwarded-proto')
        ?.split(',')[0]
        ?.trim()
        .toLowerCase();
      if (forwardedProto) {
        if (parsed.protocol === `${forwardedProto}:`) {
          return true;
        }
      } else if (parsed.protocol === (isSecureRequestContext(req) ? 'https:' : 'http:')) {
        return true;
      }
    } else {
      const socketEncrypted = Boolean(
        (req.socket as { encrypted?: boolean } | undefined)?.encrypted
      );
      if (socketEncrypted || (isProductionRuntime() && !isLocalHostHeader(hostHeader))) {
        if (parsed.protocol === 'https:') {
          return true;
        }
      } else if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return true;
      }
    }
  }

  // Wildcard '*' is never accepted for credentialed / CSRF origin checks
  const explicitAllowlist = getAllowedCorsOrigins().filter((o) => o !== '*');
  return explicitAllowlist.includes(normalized);
}

export function validateCsrfOrigin(
  req: VercelRequest,
  options: { allowMissingOriginAndReferer?: boolean } = {}
): CsrfOriginValidationResult {
  const rawOrigin = getHeader(req, 'origin')?.trim();
  if (rawOrigin !== undefined && rawOrigin !== '') {
    if (rawOrigin.toLowerCase() === 'null') {
      return { valid: false, source: 'origin', reason: 'forbidden' };
    }
    let parsed: URL;
    try {
      parsed = new URL(rawOrigin);
    } catch {
      return { valid: false, source: 'origin', reason: 'malformed' };
    }
    if (!isOriginAllowedForRequest(req, parsed.origin)) {
      return { valid: false, source: 'origin', origin: parsed.origin, reason: 'forbidden' };
    }
    return { valid: true, source: 'origin', origin: parsed.origin };
  }

  const rawReferer = getHeader(req, 'referer')?.trim();
  if (rawReferer) {
    let parsed: URL;
    try {
      parsed = new URL(rawReferer);
    } catch {
      return { valid: false, source: 'referer', reason: 'malformed' };
    }
    if (!isOriginAllowedForRequest(req, parsed.origin)) {
      return { valid: false, source: 'referer', origin: parsed.origin, reason: 'forbidden' };
    }
    return { valid: true, source: 'referer', origin: parsed.origin };
  }

  if (options.allowMissingOriginAndReferer) {
    return { valid: true };
  }
  return { valid: false, reason: 'missing' };
}

export function assertValidCsrfRequest(
  req: VercelRequest,
  sessionInput:
    | SessionResolutionResult
    | SessionPublicProjection
    | VerifiedUserIdentity
    | null
    | undefined,
  options: {
    allowMissingOriginAndReferer?: boolean;
    enforceOnSafeMethod?: boolean;
  } = {}
): void {
  if (!sessionInput) {
    throw new ApiError(401, 'AUTH_SESSION_MISSING', 'An active session is required.');
  }

  let binding: CsrfBindingContext;
  if ('valid' in sessionInput) {
    if (!sessionInput.valid) {
      if (sessionInput.status === 'expired' || sessionInput.status === 'absolute_expired') {
        throw new ApiError(401, 'AUTH_SESSION_EXPIRED', 'Session has expired.');
      }
      if (sessionInput.status === 'revoked') {
        throw new ApiError(401, 'AUTH_SESSION_REVOKED', 'Session has been revoked.');
      }
      if (sessionInput.status === 'missing') {
        throw new ApiError(401, 'AUTH_SESSION_MISSING', 'An active session is required.');
      }
      throw new ApiError(401, 'AUTH_SESSION_INVALID', 'Session is invalid.');
    }
    binding = {
      sessionId: sessionInput.session.sessionId,
      userId: sessionInput.session.userId
    };
  } else {
    binding = {
      sessionId: sessionInput.sessionId,
      userId: sessionInput.userId
    };
  }

  const method = (req.method || 'GET').toUpperCase();
  if (SAFE_HTTP_METHODS.has(method) && !options.enforceOnSafeMethod) {
    return;
  }

  const originCheck = validateCsrfOrigin(req, {
    allowMissingOriginAndReferer: options.allowMissingOriginAndReferer
  });
  if (!originCheck.valid) {
    if (originCheck.reason === 'missing') {
      throw new ApiError(
        403,
        'CSRF_ORIGIN_MISSING',
        'A valid Origin or Referer header is required for state-changing requests.'
      );
    }
    throw new ApiError(
      403,
      'CSRF_ORIGIN_FORBIDDEN',
      'Cross-origin state-changing request origin is not permitted.'
    );
  }

  const providedToken = getHeader(req, 'x-csrf-token');
  const tokenCheck = verifyCsrfToken(providedToken, binding);
  if (!tokenCheck.valid) {
    if ('reason' in tokenCheck && tokenCheck.reason === 'missing') {
      throw new ApiError(403, 'CSRF_TOKEN_MISSING', 'X-CSRF-Token header is required.');
    }
    throw new ApiError(
      403,
      'CSRF_TOKEN_INVALID',
      'CSRF token is invalid or does not match the active session.'
    );
  }
}
