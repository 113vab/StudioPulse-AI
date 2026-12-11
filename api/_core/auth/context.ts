import type { VercelRequest } from '@vercel/node';
import type { PoolClient } from 'pg';
import { getGlobalPostgresDb, type PostgresDatabase } from '../db/postgresDb.ts';
import type { AccountStatus } from '../db/postgresIdentity.ts';
import { ApiError } from '../security/gateway.ts';
import {
  CookieParseError,
  extractUserSessionCookieToken,
  getHeader
} from '../security/httpSecurity.ts';
import { resolveUserSession } from './sessions.ts';

const VERIFIED_IDENTITY_BRAND = Symbol('studiopulse.verifiedUserIdentity');
const ISSUED_VERIFIED_IDENTITIES = new WeakSet<object>();

const FORGED_IDENTITY_HEADER_NAMES = [
  'x-user-id',
  'x-authenticated-user',
  'x-authenticated-user-id',
  'x-forwarded-user',
  'x-remote-user',
  'x-tenant-user-id'
] as const;

export interface VerifiedUserIdentity {
  readonly [VERIFIED_IDENTITY_BRAND]: true;
  readonly sessionId: string;
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly emailVerified: boolean;
  readonly accountStatus: AccountStatus;
  readonly expiresAt: string;
  readonly absoluteExpiresAt: string;
}

export function isVerifiedUserIdentity(candidate: unknown): candidate is VerifiedUserIdentity {
  if (!candidate || typeof candidate !== 'object') return false;
  if (!ISSUED_VERIFIED_IDENTITIES.has(candidate) || !Object.isFrozen(candidate)) {
    return false;
  }
  const tagged = candidate as {
    [VERIFIED_IDENTITY_BRAND]?: unknown;
    userId?: unknown;
    sessionId?: unknown;
  };
  return (
    tagged[VERIFIED_IDENTITY_BRAND] === true &&
    typeof tagged.userId === 'string' &&
    typeof tagged.sessionId === 'string'
  );
}

export function assertVerifiedUserIdentity(candidate: unknown): VerifiedUserIdentity {
  if (!isVerifiedUserIdentity(candidate)) {
    throw new ApiError(
      401,
      'FORGED_IDENTITY_REJECTED',
      'User identity must originate from a validated server-side session.'
    );
  }
  return candidate;
}

function hasSpoofedUserIdentityClaim(req: VercelRequest): boolean {
  for (const name of FORGED_IDENTITY_HEADER_NAMES) {
    if (getHeader(req, name)) {
      return true;
    }
  }
  const query = req.query as Record<string, unknown> | undefined;
  if (query && (query.currentUserId !== undefined || query.actAsUserId !== undefined)) {
    return true;
  }
  return false;
}

/**
 * Resolves verified user identity strictly from a server-side session token in an HttpOnly cookie.
 * Explicitly rejects client-supplied user IDs, correlation headers, and legacy machine API tokens.
 */
export async function resolveAuthenticatedIdentity(
  req: VercelRequest,
  options: {
    db?: PostgresDatabase;
    cookieName?: string;
    touch?: boolean;
    correlationId?: string;
    rejectSpoofedHeadersEvenIfValidSession?: boolean;
  } = {}
): Promise<VerifiedUserIdentity> {
  const db = options.db ?? getGlobalPostgresDb();
  const rejectSpoofedHeaders = options.rejectSpoofedHeadersEvenIfValidSession ?? true;

  // Legacy machine API token (X-StudioPulse-Token / non-session Bearer) NEVER supplies a user identity.
  let sessionToken: string | undefined;
  try {
    sessionToken = extractUserSessionCookieToken(req, options.cookieName);
  } catch (err) {
    if (err instanceof CookieParseError) {
      throw new ApiError(400, err.code, err.message);
    }
    throw err;
  }

  if (!sessionToken) {
    throw new ApiError(401, 'AUTH_SESSION_MISSING', 'An authenticated user session is required.');
  }

  if (rejectSpoofedHeaders && hasSpoofedUserIdentityClaim(req)) {
    throw new ApiError(
      401,
      'FORGED_IDENTITY_REJECTED',
      'Client-supplied user identity claims are forbidden.'
    );
  }

  const resolution = await resolveUserSession(db, sessionToken, {
    touch: options.touch ?? true,
    correlationId: options.correlationId
  });

  if (!resolution.valid) {
    if (resolution.status === 'revoked') {
      throw new ApiError(401, 'AUTH_SESSION_REVOKED', 'Session has been revoked.');
    }
    if (resolution.status === 'expired' || resolution.status === 'absolute_expired') {
      throw new ApiError(401, 'AUTH_SESSION_EXPIRED', 'Session has expired.');
    }
    if (resolution.status === 'inactive_account') {
      throw new ApiError(403, 'ACCOUNT_INACTIVE', 'Account is not active.');
    }
    throw new ApiError(401, 'AUTH_SESSION_INVALID', 'Invalid authentication session.');
  }

  const s = resolution.session;
  const identity = {
    [VERIFIED_IDENTITY_BRAND]: true as const,
    sessionId: s.sessionId,
    userId: s.userId,
    email: s.email,
    displayName: s.displayName,
    emailVerified: s.emailVerified,
    accountStatus: s.accountStatus,
    expiresAt: s.expiresAt,
    absoluteExpiresAt: s.absoluteExpiresAt
  };
  Object.freeze(identity);
  ISSUED_VERIFIED_IDENTITIES.add(identity);
  return identity;
}

/**
 * Executes a callback inside a PostgreSQL transaction bound to the server-verified identity GUC
 * (`set_config('app.current_user_id', ..., true)`). Clients cannot inject arbitrary GUC values.
 */
export async function runInAuthenticatedTenantTransaction<T>(
  db: PostgresDatabase,
  identity: VerifiedUserIdentity,
  fn: (client: PoolClient) => Promise<T>,
  options: { workspaceId?: string; correlationId?: string } = {}
): Promise<T> {
  const verified = assertVerifiedUserIdentity(identity);
  return db.withTenantTransaction(
    { userId: verified.userId, workspaceId: options.workspaceId },
    fn,
    { correlationId: options.correlationId }
  );
}
