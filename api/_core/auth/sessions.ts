import crypto from 'node:crypto';
import type { PostgresDatabase } from '../db/postgresDb.ts';
import {
  createAuthSession,
  resolveAuthSessionByTokenHash,
  type AccountStatus,
  type ResolvedAuthSession
} from '../db/postgresIdentity.ts';

export const SESSION_POLICY = {
  tokenBytes: 32,
  idleTtlMs: 7 * 24 * 60 * 60 * 1000,
  absoluteTtlMs: 30 * 24 * 60 * 60 * 1000,
  touchThresholdMs: 5 * 60 * 1000,
  defaultCleanupRetentionMs: 7 * 24 * 60 * 60 * 1000
} as const;

const RAW_SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export interface GeneratedSessionToken {
  rawToken: string;
  tokenHash: string;
}

export interface SessionPublicProjection {
  sessionId: string;
  userId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  accountStatus: AccountStatus;
  createdAt: string;
  expiresAt: string;
  absoluteExpiresAt: string;
  lastSeenAt: string;
}

export interface CreatedSessionResult {
  rawToken: string;
  session: {
    sessionId: string;
    userId: string;
    createdAt: string;
    expiresAt: string;
    absoluteExpiresAt: string;
  };
}

export type SessionResolutionStatus =
  | 'valid'
  | 'missing'
  | 'malformed'
  | 'not_found'
  | 'revoked'
  | 'expired'
  | 'absolute_expired'
  | 'inactive_account';

export type SessionResolutionResult =
  | {
      valid: true;
      status: 'valid';
      session: SessionPublicProjection;
    }
  | {
      valid: false;
      status: Exclude<SessionResolutionStatus, 'valid'>;
      accountStatus?: AccountStatus;
    };

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function generateOpaqueSessionToken(): GeneratedSessionToken {
  const rawToken = crypto.randomBytes(SESSION_POLICY.tokenBytes).toString('base64url');
  return {
    rawToken,
    tokenHash: hashSessionToken(rawToken)
  };
}

export function isWellFormedSessionToken(rawToken: unknown): rawToken is string {
  return typeof rawToken === 'string' && RAW_SESSION_TOKEN_PATTERN.test(rawToken.trim());
}

export function toSessionPublicProjection(
  resolved: ResolvedAuthSession,
  overrides?: { expiresAt?: string; lastSeenAt?: string }
): SessionPublicProjection {
  return {
    sessionId: resolved.sessionId,
    userId: resolved.userId,
    email: resolved.email,
    displayName: resolved.displayName,
    emailVerified: resolved.emailVerified,
    accountStatus: resolved.accountStatus,
    createdAt: resolved.createdAt,
    expiresAt: overrides?.expiresAt ?? resolved.expiresAt,
    absoluteExpiresAt: resolved.absoluteExpiresAt,
    lastSeenAt: overrides?.lastSeenAt ?? resolved.lastSeenAt
  };
}

export async function createUserSession(
  db: PostgresDatabase,
  params: {
    userId: string;
    userAgent?: string | null;
    ipAddress?: string | null;
    now?: Date;
    idleTtlMs?: number;
    absoluteTtlMs?: number;
  }
): Promise<CreatedSessionResult> {
  const now = params.now ?? new Date();
  const absoluteTtl = Math.max(1000, params.absoluteTtlMs ?? SESSION_POLICY.absoluteTtlMs);
  const idleTtl = Math.min(absoluteTtl, Math.max(1000, params.idleTtlMs ?? SESSION_POLICY.idleTtlMs));
  const absoluteExpiresAt = new Date(now.getTime() + absoluteTtl);
  const expiresAt = new Date(Math.min(now.getTime() + idleTtl, absoluteExpiresAt.getTime()));

  const { rawToken, tokenHash } = generateOpaqueSessionToken();
  const created = await createAuthSession(db, {
    userId: params.userId,
    tokenHash,
    expiresAt,
    absoluteExpiresAt,
    userAgent: params.userAgent,
    ipAddress: params.ipAddress
  });

  return {
    rawToken,
    session: {
      sessionId: created.sessionId,
      userId: created.userId,
      createdAt: created.createdAt,
      expiresAt: created.expiresAt,
      absoluteExpiresAt: created.absoluteExpiresAt
    }
  };
}

export async function resolveUserSession(
  db: PostgresDatabase,
  rawToken: unknown,
  options: {
    now?: Date;
    touch?: boolean;
    idleTtlMs?: number;
    correlationId?: string;
  } = {}
): Promise<SessionResolutionResult> {
  if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
    return { valid: false, status: 'missing' };
  }
  const trimmed = rawToken.trim();
  if (!RAW_SESSION_TOKEN_PATTERN.test(trimmed)) {
    return { valid: false, status: 'malformed' };
  }

  const tokenHash = hashSessionToken(trimmed);
  const resolved = await resolveAuthSessionByTokenHash(db, tokenHash);
  if (!resolved) {
    return { valid: false, status: 'not_found' };
  }

  const nowMs = (options.now ?? new Date()).getTime();
  if (resolved.revokedAt !== null) {
    return { valid: false, status: 'revoked', accountStatus: resolved.accountStatus };
  }

  const absExpMs = Date.parse(resolved.absoluteExpiresAt);
  if (!Number.isFinite(absExpMs) || absExpMs <= nowMs) {
    return { valid: false, status: 'absolute_expired', accountStatus: resolved.accountStatus };
  }

  const idleExpMs = Date.parse(resolved.expiresAt);
  if (!Number.isFinite(idleExpMs) || idleExpMs <= nowMs) {
    return { valid: false, status: 'expired', accountStatus: resolved.accountStatus };
  }

  if (resolved.accountStatus !== 'active' || !resolved.isValid) {
    return { valid: false, status: 'inactive_account', accountStatus: resolved.accountStatus };
  }

  let updatedExpiresAt: string | undefined;
  let updatedLastSeenAt: string | undefined;

  if (options.touch) {
    const lastSeenMs = Date.parse(resolved.lastSeenAt);
    const shouldTouch =
      !Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= SESSION_POLICY.touchThresholdMs;

    if (shouldTouch) {
      const idleTtl = Math.max(1000, options.idleTtlMs ?? SESSION_POLICY.idleTtlMs);
      const nextIdleExpMs = Math.min(nowMs + idleTtl, absExpMs);
      const nowIso = new Date(nowMs).toISOString();
      const nextExpIso = new Date(nextIdleExpMs).toISOString();

      await db.withTenantTransaction(
        { userId: resolved.userId },
        async (client) => {
          await client.query(
            `UPDATE auth_sessions
             SET last_seen_at = $1::timestamptz,
                 expires_at = LEAST(absolute_expires_at, $2::timestamptz)
             WHERE id = $3
               AND user_id = sp_current_user_uuid()
               AND revoked_at IS NULL`,
            [nowIso, nextExpIso, resolved.sessionId]
          );
        },
        { correlationId: options.correlationId }
      );

      updatedLastSeenAt = nowIso;
      updatedExpiresAt = nextExpIso;
    }
  }

  return {
    valid: true,
    status: 'valid',
    session: toSessionPublicProjection(resolved, {
      ...(updatedExpiresAt ? { expiresAt: updatedExpiresAt } : {}),
      ...(updatedLastSeenAt ? { lastSeenAt: updatedLastSeenAt } : {})
    })
  };
}

export async function revokeUserSession(
  db: PostgresDatabase,
  params: { userId: string; sessionId: string; correlationId?: string }
): Promise<boolean> {
  return db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      const res = await client.query(
        `UPDATE auth_sessions
         SET revoked_at = NOW()
         WHERE id = $1
           AND user_id = sp_current_user_uuid()
           AND revoked_at IS NULL`,
        [params.sessionId]
      );
      return (res.rowCount ?? 0) > 0;
    },
    { correlationId: params.correlationId }
  );
}

export async function revokeAllUserSessions(
  db: PostgresDatabase,
  params: { userId: string; exceptSessionId?: string; correlationId?: string }
): Promise<number> {
  return db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      const res = params.exceptSessionId
        ? await client.query(
            `UPDATE auth_sessions
             SET revoked_at = NOW()
             WHERE user_id = sp_current_user_uuid()
               AND revoked_at IS NULL
               AND id <> $1`,
            [params.exceptSessionId]
          )
        : await client.query(
            `UPDATE auth_sessions
             SET revoked_at = NOW()
             WHERE user_id = sp_current_user_uuid()
               AND revoked_at IS NULL`
          );
      return res.rowCount ?? 0;
    },
    { correlationId: params.correlationId }
  );
}

export async function rotateUserSession(
  db: PostgresDatabase,
  params: {
    userId: string;
    currentSessionId: string;
    userAgent?: string | null;
    ipAddress?: string | null;
    now?: Date;
    idleTtlMs?: number;
    correlationId?: string;
  }
): Promise<CreatedSessionResult | null> {
  const now = params.now ?? new Date();
  const idleTtl = Math.max(1000, params.idleTtlMs ?? SESSION_POLICY.idleTtlMs);
  const { rawToken, tokenHash } = generateOpaqueSessionToken();

  return db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      const existing = await client.query<{
        id: string;
        absolute_expires_at: Date | string;
      }>(
        `SELECT id, absolute_expires_at
         FROM auth_sessions
         WHERE id = $1
           AND user_id = sp_current_user_uuid()
           AND revoked_at IS NULL
           AND expires_at > $2::timestamptz
           AND absolute_expires_at > $2::timestamptz
         FOR UPDATE`,
        [params.currentSessionId, now.toISOString()]
      );

      if (existing.rowCount === 0) {
        return null;
      }

      const origAbs =
        existing.rows[0].absolute_expires_at instanceof Date
          ? existing.rows[0].absolute_expires_at
          : new Date(String(existing.rows[0].absolute_expires_at));

      const nextIdleExp = new Date(Math.min(now.getTime() + idleTtl, origAbs.getTime()));
      if (nextIdleExp.getTime() <= now.getTime()) {
        return null;
      }

      // Create replacement session before revoking prior session in the same atomic transaction
      const replacement = await createAuthSession(client, {
        userId: params.userId,
        tokenHash,
        expiresAt: nextIdleExp,
        absoluteExpiresAt: origAbs,
        userAgent: params.userAgent,
        ipAddress: params.ipAddress
      });

      await client.query(
        `UPDATE auth_sessions
         SET revoked_at = NOW()
         WHERE id = $1
           AND user_id = sp_current_user_uuid()
           AND revoked_at IS NULL`,
        [params.currentSessionId]
      );

      return {
        rawToken,
        session: {
          sessionId: replacement.sessionId,
          userId: replacement.userId,
          createdAt: replacement.createdAt,
          expiresAt: replacement.expiresAt,
          absoluteExpiresAt: replacement.absoluteExpiresAt
        }
      };
    },
    { correlationId: params.correlationId }
  );
}

export async function cleanupUserOwnedSessions(
  db: PostgresDatabase,
  params: { userId: string; olderThan?: Date; correlationId?: string }
): Promise<number> {
  const defaultCutoffMs = Date.now() - SESSION_POLICY.defaultCleanupRetentionMs;
  const requestedMs = params.olderThan ? params.olderThan.getTime() : defaultCutoffMs;
  const clampedMs = Math.min(Date.now(), Number.isFinite(requestedMs) ? requestedMs : defaultCutoffMs);
  const cutoffIso = new Date(clampedMs).toISOString();

  return db.withTenantTransaction(
    { userId: params.userId },
    async (client) => {
      const res = await client.query(
        `WITH doomed AS (
           SELECT id
           FROM auth_sessions
           WHERE user_id = sp_current_user_uuid()
             AND (
               expires_at <= LEAST(clock_timestamp(), $1::timestamptz)
               OR absolute_expires_at <= LEAST(clock_timestamp(), $1::timestamptz)
               OR (
                 revoked_at IS NOT NULL
                 AND revoked_at <= LEAST(clock_timestamp(), $1::timestamptz)
               )
             )
           ORDER BY expires_at ASC
           LIMIT 5000
           FOR UPDATE SKIP LOCKED
         )
         DELETE FROM auth_sessions s
         USING doomed d
         WHERE s.id = d.id`,
        [cutoffIso]
      );
      return res.rowCount ?? 0;
    },
    { correlationId: params.correlationId }
  );
}

export async function cleanupExpiredSessionsSystem(
  db: PostgresDatabase,
  olderThan?: Date
): Promise<number> {
  const cutoffIso = (
    olderThan ?? new Date(Date.now() - SESSION_POLICY.defaultCleanupRetentionMs)
  ).toISOString();
  const res = await db.query<{ deleted_count: number }>(
    'SELECT sp_cleanup_expired_auth_sessions($1::timestamptz) AS deleted_count',
    [cutoffIso]
  );
  return Number(res.rows[0]?.deleted_count ?? 0);
}
