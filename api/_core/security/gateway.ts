import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  DEFAULT_RATE_POLICIES,
  globalRateLimiter,
  type RateLimitPolicy
} from './rateLimiter.ts';
import {
  computeRequestFingerprint,
  globalIdempotencyStore,
  validateIdempotencyKeyFormat
} from './idempotency.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiGatewayOptions {
  methods: Array<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>;
  rateLimitBucket?: keyof typeof DEFAULT_RATE_POLICIES | RateLimitPolicy;
  supportsIdempotency?: boolean;
  requireAuthIfConfigured?: boolean;
  requireConsent?: boolean;
  parseJsonBody?: boolean;
  maxBodyBytes?: number;
}

export interface GatewayContext {
  requestId: string;
  clientIp: string;
  method: string;
  path: string;
  body: Record<string, unknown>;
  query: Record<string, string | string[] | undefined>;
  idempotencyKey?: string;
}

function getHeader(req: VercelRequest, name: string): string | undefined {
  const lower = name.toLowerCase();
  const value = req.headers?.[lower] ?? req.headers?.[name];
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' ? value : undefined;
}

export function extractClientIp(req: VercelRequest): string {
  const forwarded = getHeader(req, 'x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = getHeader(req, 'x-real-ip');
  if (realIp) return realIp.trim();
  return req.socket?.remoteAddress || '127.0.0.1';
}

function assertAuthorizedIfConfigured(req: VercelRequest): void {
  const configuredToken = process.env.STUDIOPULSE_API_TOKEN?.trim();
  if (!configuredToken) return;

  const authHeader = getHeader(req, 'authorization') || '';
  const apiKeyHeader = getHeader(req, 'x-studiopulse-token') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const provided = bearer || apiKeyHeader.trim();

  if (!provided) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Authorization token is required for this API endpoint.');
  }

  const expectedBuf = Buffer.from(configuredToken);
  const providedBuf = Buffer.from(provided);
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    throw new ApiError(403, 'FORBIDDEN', 'Invalid authorization token.');
  }
}

function normalizeBody(rawBody: unknown, maxBytes: number): Record<string, unknown> {
  if (rawBody === undefined || rawBody === null || rawBody === '') {
    return {};
  }
  if (typeof rawBody === 'string') {
    if (Buffer.byteLength(rawBody, 'utf8') > maxBytes) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes limit.`);
    }
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new ApiError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
      }
      return parsed as Record<string, unknown>;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, 'INVALID_JSON', 'Malformed JSON request body.');
    }
  }
  if (typeof rawBody === 'object' && !Array.isArray(rawBody)) {
    const serializedSize = Buffer.byteLength(JSON.stringify(rawBody), 'utf8');
    if (serializedSize > maxBytes) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes limit.`);
    }
    return rawBody as Record<string, unknown>;
  }
  throw new ApiError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
}

function setSecurityHeaders(res: VercelResponse, requestId: string): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Request-Id', requestId);
}

export function withApiGateway(
  options: ApiGatewayOptions,
  handler: (
    ctx: GatewayContext,
    req: VercelRequest,
    res: VercelResponse
  ) => Promise<{ status?: number; body: unknown }>
) {
  return async function gatewayHandler(req: VercelRequest, res: VercelResponse) {
    const requestId = crypto.randomUUID();
    setSecurityHeaders(res, requestId);

    const method = (req.method || 'GET').toUpperCase();
    const path = (req.url || '/api').split('?')[0];
    const clientIp = extractClientIp(req);

    if (!options.methods.includes(method as ApiGatewayOptions['methods'][number])) {
      res.setHeader('Allow', options.methods.join(', '));
      return res.status(405).json({
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: `Method ${method} is not allowed on ${path}.`,
          requestId
        }
      });
    }

    // Rate limiting
    if (options.rateLimitBucket) {
      const policy =
        typeof options.rateLimitBucket === 'string'
          ? DEFAULT_RATE_POLICIES[options.rateLimitBucket]
          : options.rateLimitBucket;
      if (policy) {
        const limitResult = globalRateLimiter.check(clientIp, policy);
        res.setHeader('X-RateLimit-Limit', String(limitResult.limit));
        res.setHeader('X-RateLimit-Remaining', String(limitResult.remaining));
        res.setHeader('X-RateLimit-Reset', String(limitResult.resetAtEpochSec));
        if (!limitResult.allowed) {
          res.setHeader('Retry-After', String(limitResult.retryAfterSec));
          return res.status(429).json({
            error: {
              code: 'RATE_LIMIT_EXCEEDED',
              message: `Rate limit exceeded for ${policy.bucket}. Try again in ${limitResult.retryAfterSec}s.`,
              requestId
            }
          });
        }
      }
    }

    let idempotencyScope = '';
    let idempotencyKey: string | undefined;
    let idempotencyHash = '';

    try {
      if (options.requireAuthIfConfigured !== false) {
        assertAuthorizedIfConfigured(req);
      }

      const maxBytes = options.maxBodyBytes ?? 256 * 1024;
      const shouldParseJson = options.parseJsonBody !== false;
      const body =
        method === 'GET' || method === 'DELETE' || !shouldParseJson
          ? {}
          : normalizeBody(req.body, maxBytes);

      if (options.requireConsent && shouldParseJson && body.userConsent !== true) {
        throw new ApiError(
          400,
          'CONSENT_REQUIRED',
          'Explicit userConsent: true is required to register or process external media.'
        );
      }

      if (options.supportsIdempotency && shouldParseJson && method !== 'GET') {
        const rawKey = getHeader(req, 'idempotency-key');
        const keyCheck = validateIdempotencyKeyFormat(rawKey);
        if (!keyCheck.valid) {
          throw new ApiError(400, 'INVALID_IDEMPOTENCY_KEY', keyCheck.error!);
        }

        if (keyCheck.key) {
          idempotencyKey = keyCheck.key;
          idempotencyScope = `${method}:${path}:${clientIp}`;
          idempotencyHash = computeRequestFingerprint(method, path, body);

          const lookup = globalIdempotencyStore.lookup(
            idempotencyScope,
            idempotencyKey,
            idempotencyHash
          );

          if (lookup.state === 'in_flight') {
            throw new ApiError(
              409,
              'IDEMPOTENCY_IN_FLIGHT',
              'A request with this Idempotency-Key is currently being processed.'
            );
          }
          if (lookup.state === 'conflict') {
            throw new ApiError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'Idempotency-Key was already used with a different request payload.'
            );
          }
          if (lookup.state === 'hit') {
            res.setHeader('X-Idempotency-Replayed', 'true');
            return res.status(lookup.record.status).json(lookup.record.body);
          }

          globalIdempotencyStore.begin(idempotencyScope, idempotencyKey);
        }
      }

      const result = await handler(
        {
          requestId,
          clientIp,
          method,
          path,
          body,
          query: (req.query || {}) as Record<string, string | string[] | undefined>,
          idempotencyKey
        },
        req,
        res
      );

      const status = result.status ?? 200;
      if (idempotencyKey) {
        globalIdempotencyStore.complete(
          idempotencyScope,
          idempotencyKey,
          idempotencyHash,
          status,
          result.body
        );
      }

      return res.status(status).json(result.body);
    } catch (error) {
      if (idempotencyKey) {
        globalIdempotencyStore.abort(idempotencyScope, idempotencyKey);
      }

      if (error instanceof ApiError) {
        return res.status(error.status).json({
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
            requestId
          }
        });
      }

      const msg = error instanceof Error ? error.message : 'Internal Server Error';
      return res.status(500).json({
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: msg,
          requestId
        }
      });
    }
  };
}
