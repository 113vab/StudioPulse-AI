import crypto from 'node:crypto';
import net from 'node:net';
import type { VercelRequest } from '@vercel/node';
import type { PostgresDatabase } from '../db/postgresDb.ts';
import { globalLogger } from '../observability/logger.ts';
import { extractClientIp } from '../security/httpSecurity.ts';

const MIN_RATE_LIMIT_PEPPER_LENGTH = 32;

export class AuthRateLimitConfigurationError extends Error {
  readonly code = 'RATE_LIMIT_PEPPER_NOT_CONFIGURED';
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'AuthRateLimitConfigurationError';
  }
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV?.trim().toLowerCase() === 'production';
}

function isValidPepper(pepper: string | undefined): pepper is string {
  if (!pepper || pepper.length < MIN_RATE_LIMIT_PEPPER_LENGTH) {
    return false;
  }
  if (/^\s+$/.test(pepper) || new Set(pepper).size < 4) {
    return false;
  }
  return true;
}

export function isRateLimitPepperConfigured(): boolean {
  return isValidPepper(process.env.AUTH_RATE_LIMIT_PEPPER?.trim());
}

export function assertRateLimitConfiguredForProduction(): void {
  if (!isProductionRuntime()) return;
  if (!isRateLimitPepperConfigured()) {
    throw new AuthRateLimitConfigurationError(
      'AUTH_RATE_LIMIT_PEPPER with at least 32 diverse characters is required in production.'
    );
  }
}

export function normalizeRateLimitSubject(rawSubject: string): string {
  return rawSubject.normalize('NFC').trim().toLowerCase();
}

export type AuthRateLimitFlow =
  | 'register'
  | 'login'
  | 'password_reset'
  | 'verify_email';

export interface AuthRateLimitPolicy {
  bucket: string;
  limit: number;
  windowMs: number;
}

export interface AuthRateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
  resetAtEpochSec: number;
  failClosed?: boolean;
  backoffMs?: number;
  stepUpRequired?: boolean;
}

function parseBoundedEnvInt(
  envKey: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = process.env[envKey]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

/**
 * Default authentication rate-limit thresholds (configurable via env without exposing secrets):
 * - register IP: 5 attempts / 15m (AUTH_RL_REGISTER_IP_LIMIT / _WINDOW_MS)
 * - register account: 3 attempts / 15m (AUTH_RL_REGISTER_ACCOUNT_LIMIT / _WINDOW_MS)
 * - login IP: 15 attempts / 15m (AUTH_RL_LOGIN_IP_LIMIT / _WINDOW_MS)
 * - login account: 8 attempts / 15m (AUTH_RL_LOGIN_ACCOUNT_LIMIT / _WINDOW_MS)
 * - password_reset IP: 5 attempts / 15m (AUTH_RL_RESET_IP_LIMIT / _WINDOW_MS)
 * - password_reset account: 3 attempts / 15m (AUTH_RL_RESET_ACCOUNT_LIMIT / _WINDOW_MS)
 * - verify_email IP: 10 attempts / 15m (AUTH_RL_VERIFY_IP_LIMIT / _WINDOW_MS)
 * - verify_email account: 5 attempts / 15m (AUTH_RL_VERIFY_ACCOUNT_LIMIT / _WINDOW_MS)
 */
export function getAuthRateLimitPolicies(): Record<
  AuthRateLimitFlow,
  { ip: AuthRateLimitPolicy; account: AuthRateLimitPolicy }
> {
  const fifteenMinMs = 15 * 60 * 1000;
  return {
    register: {
      ip: {
        bucket: 'auth_register_ip',
        limit: parseBoundedEnvInt('AUTH_RL_REGISTER_IP_LIMIT', 5, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_REGISTER_IP_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      },
      account: {
        bucket: 'auth_register_account',
        limit: parseBoundedEnvInt('AUTH_RL_REGISTER_ACCOUNT_LIMIT', 3, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_REGISTER_ACCOUNT_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      }
    },
    login: {
      ip: {
        bucket: 'auth_login_ip',
        limit: parseBoundedEnvInt('AUTH_RL_LOGIN_IP_LIMIT', 15, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_LOGIN_IP_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      },
      account: {
        bucket: 'auth_login_account',
        limit: parseBoundedEnvInt('AUTH_RL_LOGIN_ACCOUNT_LIMIT', 25, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_LOGIN_ACCOUNT_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      }
    },
    password_reset: {
      ip: {
        bucket: 'auth_password_reset_ip',
        limit: parseBoundedEnvInt('AUTH_RL_RESET_IP_LIMIT', 5, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_RESET_IP_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      },
      account: {
        bucket: 'auth_password_reset_account',
        limit: parseBoundedEnvInt('AUTH_RL_RESET_ACCOUNT_LIMIT', 3, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_RESET_ACCOUNT_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      }
    },
    verify_email: {
      ip: {
        bucket: 'auth_verify_email_ip',
        limit: parseBoundedEnvInt('AUTH_RL_VERIFY_IP_LIMIT', 10, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_VERIFY_IP_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      },
      account: {
        bucket: 'auth_verify_email_account',
        limit: parseBoundedEnvInt('AUTH_RL_VERIFY_ACCOUNT_LIMIT', 5, 1, 1000),
        windowMs: parseBoundedEnvInt('AUTH_RL_VERIFY_ACCOUNT_WINDOW_MS', fifteenMinMs, 1000, 86_400_000)
      }
    }
  };
}

/**
 * Produces a deterministic 64-char hex digest of a bucket + subject identifier so
 * plaintext emails, tokens, and client IPs are never persisted in auth_rate_limit_events.
 */
export function hashRateLimitSubject(bucket: string, rawSubject: string): string {
  const normalized = normalizeRateLimitSubject(rawSubject);
  const pepper = process.env.AUTH_RATE_LIMIT_PEPPER?.trim();
  if (isValidPepper(pepper)) {
    return crypto
      .createHmac('sha256', pepper)
      .update(`studiopulse:rl:v1:${bucket}:${normalized}`, 'utf8')
      .digest('hex');
  }
  if (isProductionRuntime()) {
    throw new AuthRateLimitConfigurationError(
      'AUTH_RATE_LIMIT_PEPPER with at least 32 diverse characters is required in production.'
    );
  }
  return crypto
    .createHash('sha256')
    .update(`studiopulse:rl:v1:${bucket}:${normalized}`, 'utf8')
    .digest('hex');
}

function normalizeClientIpCandidate(rawIp?: string | null): string | null {
  if (!rawIp) return null;
  let cleaned = rawIp.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('::ffff:')) {
    cleaned = cleaned.slice(7);
  }
  return net.isIP(cleaned) !== 0 ? cleaned : null;
}

export class PostgresAuthRateLimiter {
  private readonly db: PostgresDatabase;

  constructor(db: PostgresDatabase) {
    this.db = db;
  }

  async consume(
    policy: AuthRateLimitPolicy,
    rawSubject: string,
    correlationId?: string
  ): Promise<AuthRateLimitCheckResult> {
    assertRateLimitConfiguredForProduction();
    const subjectHash = hashRateLimitSubject(policy.bucket, rawSubject);

    if (!this.db.isConfigured()) {
      globalLogger.error('auth.rate_limit.backend_unconfigured', {
        correlationId,
        errorCode: 'RATE_LIMIT_BACKEND_UNAVAILABLE',
        details: { bucket: policy.bucket }
      });
      return {
        allowed: false,
        limit: policy.limit,
        remaining: 0,
        retryAfterSec: 60,
        resetAtEpochSec: Math.ceil((Date.now() + 60_000) / 1000),
        failClosed: true
      };
    }

    try {
      const res = await this.db.query<{
        allowed: boolean;
        limit_value: number;
        remaining: number;
        retry_after_sec: number;
        reset_at_epoch_sec: string | number;
      }>('SELECT * FROM sp_consume_auth_rate_limit($1, $2, $3, $4)', [
        policy.bucket,
        subjectHash,
        policy.limit,
        policy.windowMs
      ]);

      const row = res.rows[0];
      if (!row) {
        return {
          allowed: false,
          limit: policy.limit,
          remaining: 0,
          retryAfterSec: 60,
          resetAtEpochSec: Math.ceil((Date.now() + 60_000) / 1000),
          failClosed: true
        };
      }

      return {
        allowed: Boolean(row.allowed),
        limit: Number(row.limit_value),
        remaining: Number(row.remaining),
        retryAfterSec: Number(row.retry_after_sec),
        resetAtEpochSec: Number(row.reset_at_epoch_sec)
      };
    } catch (err) {
      globalLogger.error('auth.rate_limit.backend_error', {
        correlationId,
        errorCode: 'RATE_LIMIT_BACKEND_UNAVAILABLE',
        details: {
          bucket: policy.bucket,
          error: err instanceof Error ? err.message : 'Unknown error'
        }
      });
      // Fail closed on backend failure so credential stuffing cannot bypass limits during DB outage
      return {
        allowed: false,
        limit: policy.limit,
        remaining: 0,
        retryAfterSec: 60,
        resetAtEpochSec: Math.ceil((Date.now() + 60_000) / 1000),
        failClosed: true
      };
    }
  }

  /**
   * Enforces BOTH IP and optional account-identifier buckets uniformly regardless of whether
   * an account exists, preventing email/account enumeration side-channels.
   * Missing client IP never collapses unrelated users into one shared global bucket.
   */
  async checkAuthFlow(params: {
    flow: AuthRateLimitFlow;
    clientIp?: string | null;
    req?: VercelRequest;
    accountIdentifier?: string | null;
    correlationId?: string;
    policyOverrides?: Partial<{ ip: AuthRateLimitPolicy; account: AuthRateLimitPolicy }>;
  }): Promise<AuthRateLimitCheckResult> {
    assertRateLimitConfiguredForProduction();

    if (params.flow === 'login') {
      return this.checkLoginFlow(params);
    }

    const basePolicies = getAuthRateLimitPolicies()[params.flow];
    const ipPolicy = params.policyOverrides?.ip ?? basePolicies.ip;
    const accountPolicy = params.policyOverrides?.account ?? basePolicies.account;

    const acctNorm = params.accountIdentifier
      ? normalizeRateLimitSubject(params.accountIdentifier)
      : '';
    const resolvedIp =
      normalizeClientIpCandidate(params.clientIp) ??
      (params.req ? normalizeClientIpCandidate(extractClientIp(params.req)) : null);

    let ipRes: AuthRateLimitCheckResult | null = null;
    if (resolvedIp) {
      ipRes = await this.consume(ipPolicy, resolvedIp, params.correlationId);
      if (!ipRes.allowed) {
        return ipRes;
      }
    } else if (!acctNorm) {
      // Neither valid IP nor account identifier available: fail closed without a shared bucket.
      globalLogger.warn('auth.rate_limit.missing_subject', {
        correlationId: params.correlationId,
        errorCode: 'RATE_LIMIT_SUBJECT_UNAVAILABLE',
        details: { bucket: ipPolicy.bucket }
      });
      return {
        allowed: false,
        limit: ipPolicy.limit,
        remaining: 0,
        retryAfterSec: 60,
        resetAtEpochSec: Math.ceil((Date.now() + 60_000) / 1000),
        failClosed: true
      };
    }

    if (acctNorm) {
      const acctRes = await this.consume(accountPolicy, acctNorm, params.correlationId);
      if (!acctRes.allowed) {
        return acctRes;
      }
      if (!ipRes) {
        return acctRes;
      }
      return {
        allowed: true,
        limit: Math.min(ipRes.limit, acctRes.limit),
        remaining: Math.min(ipRes.remaining, acctRes.remaining),
        retryAfterSec: 0,
        resetAtEpochSec: Math.max(ipRes.resetAtEpochSec, acctRes.resetAtEpochSec)
      };
    }

    return ipRes!;
  }

  /**
   * Distributed-attack-resistant login rate limiting:
   * 1. Enforces per-IP limit (`auth_login_ip`) against credential stuffing.
   * 2. Enforces per-(IP, account) pair limit (`auth_login_pair`) so attacker IP rotation
   *    saturating foreign IPs does not immediately lock out the victim's legitimate IP.
   * 3. Tracks distributed account pressure (`auth_login_account`) with progressive backoff
   *    and step-up advisory once soft threshold is crossed, before reaching the high global cap.
   */
  async checkLoginFlow(params: {
    clientIp?: string | null;
    req?: VercelRequest;
    accountIdentifier?: string | null;
    correlationId?: string;
    policyOverrides?: Partial<{
      ip: AuthRateLimitPolicy;
      pair: AuthRateLimitPolicy;
      account: AuthRateLimitPolicy;
    }>;
  }): Promise<AuthRateLimitCheckResult> {
    assertRateLimitConfiguredForProduction();

    const baseLogin = getAuthRateLimitPolicies().login;
    const ipPolicy = params.policyOverrides?.ip ?? baseLogin.ip;
    const pairPolicy: AuthRateLimitPolicy = params.policyOverrides?.pair ?? {
      bucket: 'auth_login_pair',
      limit: parseBoundedEnvInt('AUTH_RL_LOGIN_PAIR_LIMIT', 5, 1, 1000),
      windowMs: baseLogin.ip.windowMs
    };
    const acctPolicy = params.policyOverrides?.account ?? baseLogin.account;

    const acctNorm = params.accountIdentifier
      ? normalizeRateLimitSubject(params.accountIdentifier)
      : '';
    const resolvedIp =
      normalizeClientIpCandidate(params.clientIp) ??
      (params.req ? normalizeClientIpCandidate(extractClientIp(params.req)) : null);

    let ipRes: AuthRateLimitCheckResult | null = null;
    if (resolvedIp) {
      ipRes = await this.consume(ipPolicy, resolvedIp, params.correlationId);
      if (!ipRes.allowed) {
        return ipRes;
      }
    } else if (!acctNorm) {
      globalLogger.warn('auth.rate_limit.missing_subject', {
        correlationId: params.correlationId,
        errorCode: 'RATE_LIMIT_SUBJECT_UNAVAILABLE',
        details: { bucket: ipPolicy.bucket }
      });
      return {
        allowed: false,
        limit: ipPolicy.limit,
        remaining: 0,
        retryAfterSec: 60,
        resetAtEpochSec: Math.ceil((Date.now() + 60_000) / 1000),
        failClosed: true
      };
    }

    if (!acctNorm) {
      return ipRes!;
    }

    let pairRes: AuthRateLimitCheckResult | null = null;
    if (resolvedIp) {
      pairRes = await this.consume(pairPolicy, `${resolvedIp}|${acctNorm}`, params.correlationId);
      if (!pairRes.allowed) {
        return {
          ...pairRes,
          retryAfterSec: Math.max(2, pairRes.retryAfterSec)
        };
      }
    }

    const acctRes = await this.consume(acctPolicy, acctNorm, params.correlationId);
    const softThreshold = parseBoundedEnvInt(
      'AUTH_RL_LOGIN_STEPUP_THRESHOLD',
      Math.max(1, Math.min(8, Math.floor(acctPolicy.limit / 3))),
      1,
      1000
    );
    const acctUsed = Math.max(0, acctPolicy.limit - acctRes.remaining);
    const stepUpRequired = acctUsed >= softThreshold;

    if (!acctRes.allowed) {
      return {
        ...acctRes,
        stepUpRequired: true
      };
    }

    const backoffBaseMs = parseBoundedEnvInt('AUTH_RL_LOGIN_BACKOFF_BASE_MS', 75, 0, 1000);
    const backoffMs = stepUpRequired
      ? Math.min(1500, (acctUsed - softThreshold + 1) * backoffBaseMs)
      : 0;

    const minLimit = Math.min(
      acctRes.limit,
      ipRes?.limit ?? acctRes.limit,
      pairRes?.limit ?? acctRes.limit
    );
    const minRemaining = Math.min(
      acctRes.remaining,
      ipRes?.remaining ?? acctRes.remaining,
      pairRes?.remaining ?? acctRes.remaining
    );
    const maxReset = Math.max(
      acctRes.resetAtEpochSec,
      ipRes?.resetAtEpochSec ?? 0,
      pairRes?.resetAtEpochSec ?? 0
    );

    return {
      allowed: true,
      limit: minLimit,
      remaining: minRemaining,
      retryAfterSec: 0,
      resetAtEpochSec: maxReset,
      backoffMs,
      stepUpRequired
    };
  }

  async cleanupExpired(olderThan?: Date): Promise<number> {
    if (!this.db.isConfigured()) return 0;
    const cutoffIso = (olderThan ?? new Date()).toISOString();
    const res = await this.db.query<{ deleted_count: number }>(
      'SELECT sp_cleanup_auth_rate_limits($1::timestamptz) AS deleted_count',
      [cutoffIso]
    );
    return Number(res.rows[0]?.deleted_count ?? 0);
  }
}
