import net from 'node:net';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  globalLogger,
  globalObservability,
  redactPathsAndSecretsInString,
  resolveCorrelationId
} from '../observability/logger.ts';

const VALID_METHODS_HEADER_ALLOWLIST = [
  'Content-Type',
  'Authorization',
  'X-Session-Token',
  'X-CSRF-Token',
  'X-StudioPulse-Token',
  'X-Admin-Token',
  'X-Request-Id',
  'X-Correlation-Id',
  'Idempotency-Key',
  'X-User-Consent',
  'X-File-Name',
  'X-Declared-Mime'
].join(', ');

export const SESSION_COOKIE_NAME = 'sp_session';
export const HOST_SESSION_COOKIE_NAME = '__Host-sp_session';

export type CookieParseErrorCode =
  | 'DUPLICATE_COOKIE_HEADER'
  | 'DUPLICATE_SESSION_COOKIE'
  | 'MALFORMED_COOKIE_HEADER';

export class CookieParseError extends Error {
  readonly statusCode = 400;
  readonly code: CookieParseErrorCode;

  constructor(code: CookieParseErrorCode, message: string) {
    super(message);
    this.name = 'CookieParseError';
    this.code = code;
  }
}

const EXPOSED_HEADERS = [
  'X-Request-Id',
  'X-Correlation-Id',
  'X-Idempotency-Replayed',
  'X-RateLimit-Limit',
  'X-RateLimit-Remaining',
  'X-RateLimit-Reset'
].join(', ');

export function getHeader(req: VercelRequest, name: string): string | undefined {
  const lower = name.toLowerCase();
  const value = req.headers?.[lower] ?? req.headers?.[name];
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' ? value : undefined;
}

function getRawCookieHeaderValue(req: VercelRequest): string | undefined {
  const value = req.headers?.cookie ?? req.headers?.Cookie;
  if (value === undefined || value === null) {
    return undefined;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    if (value.length > 1) {
      throw new CookieParseError(
        'DUPLICATE_COOKIE_HEADER',
        'Duplicate Cookie headers are not permitted.'
      );
    }
    return typeof value[0] === 'string' ? value[0] : undefined;
  }
  return typeof value === 'string' ? value : undefined;
}

export function parseCookies(
  req: VercelRequest,
  options: { strictSessionCookies?: boolean } = {}
): Record<string, string> {
  const raw = getRawCookieHeaderValue(req);
  if (!raw || !raw.trim()) return {};
  const strictSession = options.strictSessionCookies !== false;
  const result: Record<string, string> = {};
  let sessionCookieCount = 0;

  for (const part of raw.split(';')) {
    const trimmedPart = part.trim();
    if (!trimmedPart) continue;
    const eqIdx = trimmedPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = trimmedPart.slice(0, eqIdx).trim();
    const val = trimmedPart.slice(eqIdx + 1).trim();
    if (!name) continue;

    if (strictSession && (name === SESSION_COOKIE_NAME || name === HOST_SESSION_COOKIE_NAME)) {
      sessionCookieCount += 1;
      if (sessionCookieCount > 1) {
        throw new CookieParseError(
          'DUPLICATE_SESSION_COOKIE',
          'Ambiguous duplicate session cookies are not permitted.'
        );
      }
    }

    if (!(name in result)) {
      try {
        result[name] = decodeURIComponent(val);
      } catch {
        result[name] = val;
      }
    }
  }
  return result;
}

export function extractUserSessionCookieToken(
  req: VercelRequest,
  cookieName?: string
): string | undefined {
  const cookies = parseCookies(req, { strictSessionCookies: true });
  const raw = cookieName
    ? cookies[cookieName]
    : (cookies[HOST_SESSION_COOKIE_NAME] ?? cookies[SESSION_COOKIE_NAME]);
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return undefined;
}

function isLocalhostHostHeader(hostHeader?: string): boolean {
  if (!hostHeader) return false;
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

export function isSecureRequestContext(req?: VercelRequest): boolean {
  if (process.env.STUDIOPULSE_COOKIE_SECURE?.trim().toLowerCase() === 'true') {
    return true;
  }
  if (process.env.STUDIOPULSE_COOKIE_SECURE?.trim().toLowerCase() === 'false') {
    return false;
  }
  if (req) {
    const socketEncrypted = Boolean(
      (req.socket as { encrypted?: boolean } | undefined)?.encrypted
    );
    if (socketEncrypted) {
      return true;
    }
    if (isTrustedProxyRequest(req)) {
      const proto = getHeader(req, 'x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
      if (proto === 'https') return true;
      if (proto === 'http') return false;
    }
    const host = getHeader(req, 'host');
    if (isLocalhostHostHeader(host)) {
      return false;
    }
  }
  return process.env.NODE_ENV?.trim().toLowerCase() === 'production';
}

export function getSessionCookieName(
  options: { secure?: boolean; req?: VercelRequest } = {}
): string {
  const secure = options.secure ?? isSecureRequestContext(options.req);
  return secure ? HOST_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
}

export function buildSessionCookieHeader(
  rawSessionToken: string,
  options: {
    cookieName?: string;
    maxAgeSec?: number;
    secure?: boolean;
    req?: VercelRequest;
  } = {}
): string {
  const baseSecure = options.secure ?? isSecureRequestContext(options.req);
  const name = options.cookieName || getSessionCookieName({ secure: baseSecure, req: options.req });
  const secure = name.startsWith('__Host-') ? true : baseSecure;
  const maxAge = Math.max(0, Math.floor(options.maxAgeSec ?? 7 * 24 * 60 * 60));
  const parts = [
    `${name}=${encodeURIComponent(rawSessionToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(
  options: { cookieName?: string; secure?: boolean; req?: VercelRequest } = {}
): string {
  const baseSecure = options.secure ?? isSecureRequestContext(options.req);
  const name = options.cookieName || getSessionCookieName({ secure: baseSecure, req: options.req });
  const secure = name.startsWith('__Host-') ? true : baseSecure;
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function extractSessionToken(req: VercelRequest): string | undefined {
  // Never treat X-Request-Id, X-Correlation-Id, query params, or session IDs as identity credentials.
  const tokenHeader = getHeader(req, 'x-session-token');
  if (tokenHeader && tokenHeader.trim()) {
    return tokenHeader.trim();
  }
  const auth = getHeader(req, 'authorization');
  if (auth && auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer) return bearer;
  }
  return undefined;
}

export function isTrustProxyEnabled(): boolean {
  const val = process.env.TRUST_PROXY?.trim().toLowerCase();
  return val === 'true' || val === '1';
}

function normalizeIpToken(raw?: string | null): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('::ffff:')) {
    cleaned = cleaned.slice(7);
  }
  if (net.isIP(cleaned) !== 0) {
    return cleaned;
  }
  return null;
}

function getTrustedProxyIps(): Set<string> | null {
  const raw = process.env.TRUSTED_PROXY_IPS?.trim();
  if (!raw) return null;
  const set = new Set<string>();
  for (const part of raw.split(',')) {
    const ip = normalizeIpToken(part);
    if (ip) set.add(ip);
  }
  return set.size > 0 ? set : null;
}

export function isTrustedProxyRequest(req: VercelRequest): boolean {
  if (!isTrustProxyEnabled()) {
    return false;
  }
  const trustedProxies = getTrustedProxyIps();
  if (!trustedProxies) {
    return true;
  }
  const socketIp = normalizeIpToken(req.socket?.remoteAddress);
  return Boolean(socketIp && trustedProxies.has(socketIp));
}

export function extractClientIp(req: VercelRequest): string {
  const socketIp = normalizeIpToken(req.socket?.remoteAddress) || '127.0.0.1';

  if (!isTrustedProxyRequest(req)) {
    // Ignore spoofable proxy headers completely unless TRUST_PROXY is explicitly enabled and socket IP is trusted.
    return socketIp;
  }

  const forwarded = getHeader(req, 'x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((item) => normalizeIpToken(item))
      .filter((ip): ip is string => Boolean(ip));
    if (parts.length > 0) {
      return parts[0];
    }
  }

  const realIp = normalizeIpToken(getHeader(req, 'x-real-ip'));
  if (realIp) {
    return realIp;
  }

  return socketIp;
}

export function getAllowedCorsOrigins(): string[] {
  const raw = process.env.CORS_ALLOWED_ORIGINS?.trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export interface CorsEvaluation {
  hasOrigin: boolean;
  origin?: string;
  isSameOrigin: boolean;
  isCrossOriginAllowed: boolean;
  allowedOriginHeader?: string;
  allowCredentialsHeader?: boolean;
}

export function evaluateCors(
  req: VercelRequest,
  options: { allowCredentials?: boolean } = {}
): CorsEvaluation {
  const rawOrigin = getHeader(req, 'origin')?.trim();
  if (!rawOrigin) {
    return {
      hasOrigin: false,
      isSameOrigin: false,
      isCrossOriginAllowed: false
    };
  }

  const normalizedOrigin = rawOrigin.replace(/\/+$/, '');
  const hostHeader = getHeader(req, 'host')?.trim().toLowerCase();
  let isSameOrigin = false;
  if (hostHeader) {
    try {
      const originHost = new URL(normalizedOrigin).host.toLowerCase();
      isSameOrigin = originHost === hostHeader;
    } catch {
      isSameOrigin = false;
    }
  }

  const allowlist = getAllowedCorsOrigins();
  const allowCredentials = Boolean(options.allowCredentials);

  // Never permit wildcard '*' CORS when credentials/cookies are allowed
  if (!allowCredentials && allowlist.includes('*')) {
    return {
      hasOrigin: true,
      origin: normalizedOrigin,
      isSameOrigin,
      isCrossOriginAllowed: true,
      allowedOriginHeader: '*'
    };
  }

  const matchedExplicit = allowlist.filter((entry) => entry !== '*').includes(normalizedOrigin);
  const allowedOriginHeader = matchedExplicit || isSameOrigin ? normalizedOrigin : undefined;
  return {
    hasOrigin: true,
    origin: normalizedOrigin,
    isSameOrigin,
    isCrossOriginAllowed: matchedExplicit,
    allowedOriginHeader,
    ...(allowCredentials && allowedOriginHeader ? { allowCredentialsHeader: true } : {})
  };
}

export function applySecurityAndCorsHeaders(
  req: VercelRequest,
  res: VercelResponse,
  requestId: string,
  allowedMethods: string[] = ['GET', 'POST'],
  options: { allowCredentials?: boolean } = {}
): CorsEvaluation {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Correlation-Id', requestId);

  const cors = evaluateCors(req, options);
  if (cors.hasOrigin) {
    res.setHeader('Vary', 'Origin');
  }
  if (cors.allowedOriginHeader) {
    const methodsHeader = Array.from(new Set([...allowedMethods, 'OPTIONS'])).join(', ');
    res.setHeader('Access-Control-Allow-Origin', cors.allowedOriginHeader);
    res.setHeader('Access-Control-Allow-Methods', methodsHeader);
    res.setHeader('Access-Control-Allow-Headers', VALID_METHODS_HEADER_ALLOWLIST);
    res.setHeader('Access-Control-Expose-Headers', EXPOSED_HEADERS);
    res.setHeader('Access-Control-Max-Age', '600');
    if (cors.allowCredentialsHeader) {
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
  }
  return cors;
}

export function handlePreflightIfOptions(
  req: VercelRequest,
  res: VercelResponse,
  requestId: string,
  allowedMethods: string[],
  options: { allowCredentials?: boolean } = {}
): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'OPTIONS') return false;

  const path = (req.url || '/api').split('?')[0];
  const cors = applySecurityAndCorsHeaders(req, res, requestId, allowedMethods, options);

  if (cors.hasOrigin && !cors.isSameOrigin && !cors.isCrossOriginAllowed) {
    globalObservability.recordHttpRequest({ status: 403, durationMs: 0 });
    globalLogger.warn('http.cors.preflight_rejected', {
      requestId,
      correlationId: requestId,
      method,
      path,
      status: 403,
      errorCode: 'CORS_ORIGIN_FORBIDDEN',
      details: { origin: cors.origin }
    });
    res.status(403).json({
      error: {
        code: 'CORS_ORIGIN_FORBIDDEN',
        message: 'Cross-origin request origin is not allowed.',
        requestId
      }
    });
    return true;
  }

  res.setHeader('Allow', Array.from(new Set([...allowedMethods, 'OPTIONS'])).join(', '));
  globalObservability.recordHttpRequest({ status: 204, durationMs: 0 });
  globalLogger.info('http.cors.preflight_ok', {
    requestId,
    correlationId: requestId,
    method,
    path,
    status: 204
  });
  res.status(204).send('');
  return true;
}

export interface LegacyPreludeResult {
  handled: boolean;
  requestId: string;
  startedMs: number;
}

export function applyLegacyRoutePrelude(
  req: VercelRequest,
  res: VercelResponse,
  allowedMethods: string[]
): LegacyPreludeResult {
  const startedMs = performance.now();
  const incomingCorrelation =
    getHeader(req, 'x-request-id') ?? getHeader(req, 'x-correlation-id');
  const requestId = resolveCorrelationId(incomingCorrelation);

  if (handlePreflightIfOptions(req, res, requestId, allowedMethods)) {
    return { handled: true, requestId, startedMs };
  }

  applySecurityAndCorsHeaders(req, res, requestId, allowedMethods);
  return { handled: false, requestId, startedMs };
}

export function recordLegacyRouteSuccess(
  req: VercelRequest,
  prelude: LegacyPreludeResult,
  status = 200
): void {
  const durationMs = performance.now() - prelude.startedMs;
  globalObservability.recordHttpRequest({ status, durationMs });
  globalLogger.info('http.request.completed', {
    requestId: prelude.requestId,
    correlationId: prelude.requestId,
    method: (req.method || 'GET').toUpperCase(),
    path: (req.url || '/api').split('?')[0],
    status,
    durationMs
  });
}

export function sendSanitizedLegacyError(
  req: VercelRequest,
  res: VercelResponse,
  prelude: LegacyPreludeResult,
  error: unknown
) {
  const durationMs = performance.now() - prelude.startedMs;
  const rawMsg = error instanceof Error ? error.message : String(error);
  const redactedMsg = redactPathsAndSecretsInString(rawMsg);
  globalObservability.recordHttpRequest({ status: 500, durationMs });
  globalLogger.error('http.request.error', {
    requestId: prelude.requestId,
    correlationId: prelude.requestId,
    method: (req.method || 'GET').toUpperCase(),
    path: (req.url || '/api').split('?')[0],
    status: 500,
    durationMs,
    errorCode: 'INTERNAL_SERVER_ERROR',
    details: { message: redactedMsg }
  });
  return res.status(500).json({
    error: 'Internal Server Error',
    requestId: prelude.requestId
  });
}
