import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  globalLogger,
  globalObservability,
  redactPathsAndSecretsInString,
  redactValue,
  resolveCorrelationId
} from '../observability/logger.ts';
import {
  applySecurityAndCorsHeaders,
  extractClientIp,
  extractSessionToken,
  getHeader,
  handlePreflightIfOptions
} from './httpSecurity.ts';

export { extractClientIp };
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
  allowCredentials?: boolean;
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

export function assertAdminAuthorized(req: VercelRequest): void {
  const authHeader = getHeader(req, 'authorization') || '';
  const adminHeader = getHeader(req, 'x-admin-token') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const provided = adminHeader.trim() || bearer;

  if (!provided) {
    throw new ApiError(
      401,
      'ADMIN_UNAUTHORIZED',
      'Admin credentials are required for destructive maintenance operations (X-Admin-Token or Authorization Bearer).'
    );
  }

  const configuredAdminToken = process.env.STUDIOPULSE_ADMIN_TOKEN?.trim();
  if (!configuredAdminToken) {
    throw new ApiError(
      403,
      'ADMIN_FORBIDDEN',
      'Admin maintenance is disabled because STUDIOPULSE_ADMIN_TOKEN is not configured.'
    );
  }

  const expectedBuf = Buffer.from(configuredAdminToken);
  const providedBuf = Buffer.from(provided);
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    throw new ApiError(403, 'ADMIN_FORBIDDEN', 'Invalid admin authorization token.');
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

function setSecurityHeaders(
  req: VercelRequest,
  res: VercelResponse,
  requestId: string,
  allowedMethods: string[],
  allowCredentials?: boolean
): void {
  applySecurityAndCorsHeaders(req, res, requestId, allowedMethods, { allowCredentials });
}

export function withApiGateway(
  options: ApiGatewayOptions,
  handler: (
    ctx: GatewayContext,
    req: VercelRequest,
    res: VercelResponse
  ) => Promise<{
    status?: number;
    body: unknown;
    rawDownload?: { content: Buffer | string; contentType: string; filename?: string };
  }>
) {
  return async function gatewayHandler(req: VercelRequest, res: VercelResponse) {
    const startedMs = performance.now();
    const incomingCorrelation =
      getHeader(req, 'x-request-id') ?? getHeader(req, 'x-correlation-id');
    const requestId = resolveCorrelationId(incomingCorrelation);

    const method = (req.method || 'GET').toUpperCase();
    const path = (req.url || '/api').split('?')[0];
    const clientIp = extractClientIp(req);

    if (
      handlePreflightIfOptions(req, res, requestId, options.methods, {
        allowCredentials: options.allowCredentials
      })
    ) {
      return;
    }

    setSecurityHeaders(req, res, requestId, options.methods, options.allowCredentials);

    const finishWithTelemetry = (status: number, errorCode?: string, details?: Record<string, unknown>) => {
      const durationMs = performance.now() - startedMs;
      globalObservability.recordHttpRequest({ status, durationMs });
      if (status >= 500) {
        globalLogger.error('http.request.error', {
          requestId,
          correlationId: requestId,
          method,
          path,
          status,
          durationMs,
          errorCode,
          details
        });
      } else if (status >= 400) {
        globalLogger.warn('http.request.rejected', {
          requestId,
          correlationId: requestId,
          method,
          path,
          status,
          durationMs,
          errorCode,
          details
        });
      } else {
        globalLogger.info('http.request.completed', {
          requestId,
          correlationId: requestId,
          method,
          path,
          status,
          durationMs
        });
      }
    };

    if (!options.methods.includes(method as ApiGatewayOptions['methods'][number])) {
      res.setHeader('Allow', options.methods.join(', '));
      finishWithTelemetry(405, 'METHOD_NOT_ALLOWED');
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
          finishWithTelemetry(429, 'RATE_LIMIT_EXCEEDED', { bucket: policy.bucket });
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
          const authMaterial =
            extractSessionToken(req) ||
            getHeader(req, 'x-admin-token')?.trim() ||
            getHeader(req, 'x-studiopulse-token')?.trim() ||
            '';
          const authDiscriminator = authMaterial
            ? crypto.createHash('sha256').update(authMaterial).digest('hex').slice(0, 16)
            : 'anon';
          const candidateScope = `${method}:${path}:${clientIp}:${authDiscriminator}`;
          const candidateHash = computeRequestFingerprint(method, path, body);

          const acquired = globalIdempotencyStore.acquire(
            candidateScope,
            keyCheck.key,
            candidateHash
          );

          if (acquired.state === 'in_flight') {
            throw new ApiError(
              409,
              'IDEMPOTENCY_IN_FLIGHT',
              'A request with this Idempotency-Key is currently being processed.'
            );
          }
          if (acquired.state === 'conflict') {
            throw new ApiError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'Idempotency-Key was already used with a different request payload.'
            );
          }
          if (acquired.state === 'hit') {
            res.setHeader('X-Idempotency-Replayed', 'true');
            finishWithTelemetry(acquired.record.status);
            return res.status(acquired.record.status).json(acquired.record.body);
          }

          idempotencyKey = keyCheck.key;
          idempotencyScope = candidateScope;
          idempotencyHash = candidateHash;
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

      finishWithTelemetry(status);
      if (result.rawDownload) {
        res.setHeader('Content-Type', result.rawDownload.contentType);
        if (result.rawDownload.filename) {
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${result.rawDownload.filename.replace(/"/g, '')}"`
          );
        }
        return res.status(status).send(result.rawDownload.content);
      }
      return res.status(status).json(result.body);
    } catch (error) {
      if (idempotencyKey) {
        globalIdempotencyStore.abort(idempotencyScope, idempotencyKey);
      }

      if (error instanceof ApiError) {
        const safeMessage = redactPathsAndSecretsInString(error.message);
        const safeDetails =
          error.details !== undefined ? redactValue(error.details) : undefined;
        finishWithTelemetry(error.status, error.code, { message: safeMessage });
        return res.status(error.status).json({
          error: {
            code: error.code,
            message: safeMessage,
            ...(safeDetails !== undefined ? { details: safeDetails } : {}),
            requestId
          }
        });
      }

      const rawMsg = error instanceof Error ? error.message : 'Internal Server Error';
      finishWithTelemetry(500, 'INTERNAL_SERVER_ERROR', { message: rawMsg });
      return res.status(500).json({
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected internal server error occurred.',
          requestId
        }
      });
    }
  };
}
