import { deriveEmailToken, issueEmailCode, OTP_TTL_MS, type Purpose } from './emailOtp.ts';
import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getGlobalPostgresDb, PostgresDatabaseError, type PostgresDatabase } from '../db/postgresDb.ts';
import {
  completePasswordReset,
  createEmailVerificationToken,
  createPasswordResetToken,
  lookupLoginAccount,
  registerUserWithPersonalWorkspace,
  verifyEmailToken,
  type AccountStatus
} from '../db/postgresIdentity.ts';
import {
  EmailDeliveryError,
  resolveAuthEmailProvider,
  type AuthEmailProvider
} from '../email/emailProvider.ts';
import { globalLogger } from '../observability/logger.ts';
import { ApiError, type GatewayContext } from '../security/gateway.ts';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  CookieParseError,
  extractUserSessionCookieToken,
  getSessionCookieName,
  HOST_SESSION_COOKIE_NAME,
  isSecureRequestContext,
  SESSION_COOKIE_NAME
} from '../security/httpSecurity.ts';
import {
  assertVerifiedUserIdentity,
  resolveAuthenticatedIdentity,
  type VerifiedUserIdentity
} from './context.ts';
import {
  assertValidCsrfRequest,
  CsrfConfigurationError,
  issueCsrfToken,
  validateCsrfOrigin
} from './csrf.ts';
import { hashPassword, PasswordHashError, verifyPassword } from './password.ts';
import {
  AuthRateLimitConfigurationError,
  PostgresAuthRateLimiter,
  type AuthRateLimitCheckResult
} from './rateLimit.ts';
import {
  createUserSession,
  hashSessionToken,
  resolveUserSession,
  revokeAllUserSessions,
  revokeUserSession
} from './sessions.ts';

export const AUTH_TOKEN_POLICY = {
  verificationTtlMs: OTP_TTL_MS,
  passwordResetTtlMs: OTP_TTL_MS
} as const;

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OPAQUE_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedDummyHashPromise: Promise<string> | null = null;

async function getDummyPasswordHash(): Promise<string> {
  if (!cachedDummyHashPromise) {
    cachedDummyHashPromise = hashPassword('StudioPulse-Timing-Dummy-Secret-2026!');
  }
  return cachedDummyHashPromise;
}

export interface AuthServiceDeps {
  db?: PostgresDatabase;
  emailProvider?: AuthEmailProvider;
}

function getDb(deps: AuthServiceDeps = {}): PostgresDatabase {
  const db = deps.db ?? getGlobalPostgresDb();
  if (!db.isConfigured()) {
    throw new ApiError(
      503,
      'AUTH_BACKEND_UNAVAILABLE',
      'Authentication PostgreSQL backend is not configured.'
    );
  }
  return db;
}

function mapKnownAuthError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CookieParseError) {
    throw new ApiError(400, err.code, err.message);
  }
  if (err instanceof EmailDeliveryError) {
    throw new ApiError(err.status, err.code, err.message);
  }
  if (err instanceof CsrfConfigurationError || err instanceof AuthRateLimitConfigurationError) {
    throw new ApiError(500, err.code, 'Server security configuration is incomplete.');
  }
  if (err instanceof PasswordHashError) {
    if (err.code === 'SCRYPT_CONCURRENCY_BUSY' || err.code === 'SCRYPT_QUEUE_TIMEOUT') {
      throw new ApiError(503, err.code, 'Authentication service is temporarily busy.');
    }
    throw new ApiError(400, err.code, err.message);
  }
  throw err;
}

function normalizeEmailInput(rawEmail: unknown): string {
  if (typeof rawEmail !== 'string') {
    throw new ApiError(400, 'INVALID_EMAIL', 'A valid email address is required.');
  }
  const normalized = rawEmail.normalize('NFC').trim().toLowerCase();
  if (
    normalized.length < 3 ||
    normalized.length > 320 ||
    !EMAIL_FORMAT_REGEX.test(normalized)
  ) {
    throw new ApiError(400, 'INVALID_EMAIL', 'A valid email address is required.');
  }
  return normalized;
}

function normalizeDisplayNameInput(rawDisplayName: unknown, normalizedEmail: string): string {
  if (rawDisplayName === undefined || rawDisplayName === null || rawDisplayName === '') {
    const derived = normalizedEmail.split('@')[0]?.trim() || 'StudioPulse User';
    return derived.slice(0, 120);
  }
  if (typeof rawDisplayName !== 'string') {
    throw new ApiError(400, 'INVALID_DISPLAY_NAME', 'displayName must be a string.');
  }
  const trimmed = rawDisplayName.normalize('NFC').trim();
  if (trimmed.length < 1 || trimmed.length > 120) {
    throw new ApiError(
      400,
      'INVALID_DISPLAY_NAME',
      'displayName must be between 1 and 120 characters.'
    );
  }
  return trimmed;
}

function normalizeRawOneTimeToken(rawToken: unknown): string | null {
  if (typeof rawToken !== 'string') return null;
  const trimmed = rawToken.trim();
  if (!OPAQUE_TOKEN_REGEX.test(trimmed)) return null;
  return trimmed;
}

function generateOneTimeToken(purpose: Purpose) {
  const data = issueEmailCode(purpose);
  return { ...data, tokenHash: hashSessionToken(data.rawToken) };
}

function applyRateLimitResponseHeaders(res: VercelResponse, rl: AuthRateLimitCheckResult): void {
  res.setHeader('X-RateLimit-Limit', String(rl.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
  res.setHeader('X-RateLimit-Reset', String(rl.resetAtEpochSec));
  if (rl.backoffMs && rl.backoffMs > 0) {
    res.setHeader('X-Auth-Backoff-Ms', String(rl.backoffMs));
  }
  if (rl.stepUpRequired) {
    res.setHeader('X-Auth-StepUp', 'recommended');
  }
}

function assertRateLimitAllowed(res: VercelResponse, rl: AuthRateLimitCheckResult): void {
  applyRateLimitResponseHeaders(res, rl);
  if (rl.allowed) return;

  if (rl.failClosed) {
    throw new ApiError(
      503,
      'AUTH_RATE_LIMIT_UNAVAILABLE',
      'Authentication rate limiting is temporarily unavailable. Try again shortly.'
    );
  }
  res.setHeader('Retry-After', String(rl.retryAfterSec));
  throw new ApiError(
    429,
    'RATE_LIMIT_EXCEEDED',
    `Too many authentication attempts. Try again in ${rl.retryAfterSec}s.`,
    {
      retryAfterSec: rl.retryAfterSec,
      ...(rl.stepUpRequired ? { stepUpRecommended: true } : {})
    }
  );
}

function assertPublicOriginIfPresent(req: VercelRequest): void {
  const originCheck = validateCsrfOrigin(req, { allowMissingOriginAndReferer: true });
  if (!originCheck.valid) {
    throw new ApiError(
      403,
      'CSRF_ORIGIN_FORBIDDEN',
      'Cross-origin authentication request origin is not permitted.'
    );
  }
}

function setClearSessionCookies(req: VercelRequest, res: VercelResponse): void {
  const secure = isSecureRequestContext(req);
  if (secure) {
    res.setHeader('Set-Cookie', [
      buildClearSessionCookieHeader({ req, cookieName: HOST_SESSION_COOKIE_NAME, secure: true }),
      buildClearSessionCookieHeader({ req, cookieName: SESSION_COOKIE_NAME, secure: false })
    ]);
    return;
  }
  res.setHeader(
    'Set-Cookie',
    buildClearSessionCookieHeader({ req, cookieName: getSessionCookieName({ req, secure }) })
  );
}

function toSafeUserProjection(identity: {
  userId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  accountStatus: AccountStatus;
}) {
  return {
    userId: identity.userId,
    email: identity.email,
    displayName: identity.displayName,
    emailVerified: identity.emailVerified,
    accountStatus: identity.accountStatus
  };
}

function tryExtractCookieTokenStrict(req: VercelRequest): string | undefined {
  try {
    return extractUserSessionCookieToken(req);
  } catch (err) {
    mapKnownAuthError(err);
  }
}

async function sleepBoundedBackoff(backoffMs?: number): Promise<void> {
  if (!backoffMs || backoffMs <= 0) return;
  const bounded = Math.min(1500, Math.max(0, Math.floor(backoffMs)));
  await new Promise((resolve) => setTimeout(resolve, bounded));
}

export async function handleRegister(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    assertPublicOriginIfPresent(req);
    const db = getDb(deps);
    const emailProvider = deps.emailProvider ?? resolveAuthEmailProvider();
    if (!emailProvider.isConfigured()) {
      throw new ApiError(
        503,
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        'Transactional email delivery is required for account registration.'
      );
    }

    const email = normalizeEmailInput(ctx.body.email);
    const displayName = normalizeDisplayNameInput(ctx.body.displayName, email);

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.checkAuthFlow({
      flow: 'register',
      req,
      clientIp: ctx.clientIp,
      accountIdentifier: email,
      correlationId: ctx.requestId
    });
    assertRateLimitAllowed(res, rl);

    const passwordHash = await hashPassword(ctx.body.password as string);
    const { rawToken: verifyRawToken, tokenHash: verifyTokenHash, otp, challenge } = generateOneTimeToken('verify_email');
    const verifyExpiresAt = new Date(Date.now() + AUTH_TOKEN_POLICY.verificationTtlMs);
    const wsSlug = `p-${crypto.randomBytes(8).toString('hex')}`;
    const projSlug = `default-${crypto.randomBytes(6).toString('hex')}`;

    try {
      const registered = await registerUserWithPersonalWorkspace(db, {
        email,
        displayName,
        passwordHash,
        workspaceName: 'Personal Workspace',
        workspaceSlug: wsSlug,
        projectName: 'Default Project',
        projectSlug: projSlug,
        verifyTokenHash,
        verifyExpiresAt
      });

      await emailProvider.sendVerificationEmail({
        to: registered.email,
        displayName: registered.displayName,
        rawToken: verifyRawToken, otp,
        expiresAt: verifyExpiresAt.toISOString(),
        correlationId: ctx.requestId
      });

      globalLogger.info('auth.register.completed', {
        correlationId: ctx.requestId,
        requestId: ctx.requestId,
        details: { outcome: 'created' }
      });
    } catch (err) {
      if (err instanceof PostgresDatabaseError && err.code === 'POSTGRES_UNIQUE_VIOLATION') {
        // Uniform enumeration-safe response: do not reveal existing account or issue session.
        globalLogger.info('auth.register.completed', {
          correlationId: ctx.requestId,
          requestId: ctx.requestId,
          details: { outcome: 'duplicate_suppressed' }
        });
      } else {
        throw err;
      }
    }

    return {
      status: 202,
      body: {
        accepted: true,
        challenge,
        emailVerificationRequired: true,
        message: 'If this email is eligible for registration, verification instructions have been sent.'
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handleLogin(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    assertPublicOriginIfPresent(req);
    const db = getDb(deps);
    const email = normalizeEmailInput(ctx.body.email);
    const rawPassword = ctx.body.password;
    if (typeof rawPassword !== 'string' || rawPassword.length === 0) {
      throw new ApiError(400, 'INVALID_CREDENTIALS_INPUT', 'Email and password are required.');
    }

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.checkLoginFlow({
      req,
      clientIp: ctx.clientIp,
      accountIdentifier: email,
      correlationId: ctx.requestId
    });
    assertRateLimitAllowed(res, rl);
    await sleepBoundedBackoff(rl.backoffMs);

    const account = await lookupLoginAccount(db, email);
    const hashToVerify = account?.passwordHash || (await getDummyPasswordHash());
    const passwordMatches = await verifyPassword(rawPassword, hashToVerify);

    if (!account || account.status !== 'active' || !account.passwordHash || !passwordMatches) {
      globalLogger.warn('auth.login.failed', {
        correlationId: ctx.requestId,
        requestId: ctx.requestId,
        errorCode: 'INVALID_CREDENTIALS'
      });
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (!account.emailVerified && process.env.ALLOW_UNVERIFIED_PERSONAL_LOGIN !== 'true') {
      throw new ApiError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before signing in.');
    }

    const userAgent =
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].slice(0, 512)
        : null;

    const created = await createUserSession(db, {
      userId: account.userId,
      userAgent,
      ipAddress: ctx.clientIp
    });

    const resolved = await resolveUserSession(db, created.rawToken, {
      touch: false,
      correlationId: ctx.requestId
    });
    if (!resolved.valid) {
      throw new ApiError(500, 'SESSION_CREATION_FAILED', 'Unable to initialize session.');
    }

    const cookieHeader = buildSessionCookieHeader(created.rawToken, { req });
    res.setHeader('Set-Cookie', cookieHeader);

    const csrfToken = issueCsrfToken({
      sessionId: resolved.session.sessionId,
      userId: resolved.session.userId
    });

    globalLogger.info('auth.login.succeeded', {
      correlationId: ctx.requestId,
      requestId: ctx.requestId,
      sessionId: resolved.session.sessionId,
      details: { emailVerified: resolved.session.emailVerified }
    });

    return {
      status: 200,
      body: {
        authenticated: true,
        user: toSafeUserProjection(resolved.session),
        session: {
          sessionId: resolved.session.sessionId,
          createdAt: resolved.session.createdAt,
          expiresAt: resolved.session.expiresAt,
          absoluteExpiresAt: resolved.session.absoluteExpiresAt
        },
        csrfToken
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handleLogout(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await resolveAuthenticatedIdentity(req, {
      db,
      touch: false,
      correlationId: ctx.requestId
    });
    assertValidCsrfRequest(req, identity);

    await revokeUserSession(db, {
      userId: identity.userId,
      sessionId: identity.sessionId,
      correlationId: ctx.requestId
    });
    setClearSessionCookies(req, res);

    globalLogger.info('auth.logout.succeeded', {
      correlationId: ctx.requestId,
      requestId: ctx.requestId,
      sessionId: identity.sessionId
    });

    return {
      status: 200,
      body: {
        loggedOut: true
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handleGetMe(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await resolveAuthenticatedIdentity(req, {
      db,
      touch: true,
      correlationId: ctx.requestId
    });
    const verified = assertVerifiedUserIdentity(identity);
    const csrfToken = issueCsrfToken({
      sessionId: verified.sessionId,
      userId: verified.userId
    });

    return {
      status: 200,
      body: {
        authenticated: true,
        user: toSafeUserProjection(verified),
        session: {
          sessionId: verified.sessionId,
          expiresAt: verified.expiresAt,
          absoluteExpiresAt: verified.absoluteExpiresAt
        },
        csrfToken
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handleGetCsrf(
  ctx: GatewayContext,
  req: VercelRequest,
  _res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await resolveAuthenticatedIdentity(req, {
      db,
      touch: false,
      correlationId: ctx.requestId
    });
    const csrfToken = issueCsrfToken({
      sessionId: identity.sessionId,
      userId: identity.userId
    });
    return {
      status: 200,
      body: {
        csrfToken,
        sessionId: identity.sessionId
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handleVerifyEmailRequest(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const emailProvider = deps.emailProvider ?? resolveAuthEmailProvider();
    if (!emailProvider.isConfigured()) {
      throw new ApiError(
        503,
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        'Transactional email delivery is required for email verification.'
      );
    }

    const cookieToken = tryExtractCookieTokenStrict(req);
    let identity: VerifiedUserIdentity | null = null;
    if (cookieToken) {
      identity = await resolveAuthenticatedIdentity(req, {
        db,
        touch: false,
        correlationId: ctx.requestId
      });
      assertValidCsrfRequest(req, identity);
    } else {
      assertPublicOriginIfPresent(req);
    }

    const email = identity
      ? identity.email
      : normalizeEmailInput(ctx.body.email);

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.checkAuthFlow({
      flow: 'verify_email',
      req,
      clientIp: ctx.clientIp,
      accountIdentifier: email,
      correlationId: ctx.requestId
    });
    assertRateLimitAllowed(res, rl);

    const { rawToken, tokenHash, otp, challenge } = generateOneTimeToken('verify_email');
    if (identity) {
      if (!identity.emailVerified) {
        const expiresAt = new Date(Date.now() + AUTH_TOKEN_POLICY.verificationTtlMs);
        await createEmailVerificationToken(db, {
          userId: identity.userId,
          tokenHash,
          expiresAt
        });
        await emailProvider.sendVerificationEmail({
          to: identity.email,
          displayName: identity.displayName,
          rawToken, otp,
          expiresAt: expiresAt.toISOString(),
          correlationId: ctx.requestId
        });
      }
    } else {
      const acct = await lookupLoginAccount(db, email);
      if (acct && acct.status === 'active' && !acct.emailVerified) {
        const expiresAt = new Date(Date.now() + AUTH_TOKEN_POLICY.verificationTtlMs);
        const created = await createEmailVerificationToken(db, {
          userId: acct.userId,
          tokenHash,
          expiresAt
        });
        await emailProvider.sendVerificationEmail({
          to: created.email,
          displayName: created.email.split('@')[0] || 'User',
          rawToken, otp,
          expiresAt: created.expiresAt,
          correlationId: ctx.requestId
        });
      }
    }

    return {
      status: 202,
      body: {
        accepted: true,
        challenge,
        message: 'If the account is eligible for verification, a verification link has been sent.'
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handleVerifyEmailConfirm(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const cookieToken = tryExtractCookieTokenStrict(req);
    if (cookieToken) {
      let activeIdentity: VerifiedUserIdentity | null = null;
      try {
        activeIdentity = await resolveAuthenticatedIdentity(req, {
          db,
          touch: false,
          correlationId: ctx.requestId
        });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'FORGED_IDENTITY_REJECTED') {
          throw err;
        }
        // Ignore stale/expired session cookies during emailed token confirmation.
      }
      if (activeIdentity) {
        assertValidCsrfRequest(req, activeIdentity);
      } else {
        assertPublicOriginIfPresent(req);
      }
    } else {
      assertPublicOriginIfPresent(req);
    }

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.checkAuthFlow({
      flow: 'verify_email',
      req,
      clientIp: ctx.clientIp,
      ...(typeof ctx.body.challenge === 'string' && /^[a-f0-9]{48}$/.test(ctx.body.challenge) ? {
        accountIdentifier: ctx.body.challenge,
        policyOverrides: { account: { bucket: 'auth_otp_verify_email', limit: 5, windowMs: OTP_TTL_MS } }
      } : {}),
      correlationId: ctx.requestId
    });
    assertRateLimitAllowed(res, rl);

    const rawToken = ctx.body.otp === undefined
      ? normalizeRawOneTimeToken(ctx.body.token)
      : deriveEmailToken('verify_email', ctx.body.challenge, ctx.body.otp);
    if (!rawToken) {
      throw new ApiError(
        400,
        'INVALID_OR_EXPIRED_TOKEN',
        'Verification token is invalid or has expired.'
      );
    }

    const verified = await verifyEmailToken(db, hashSessionToken(rawToken));
    if (!verified.verified) {
      throw new ApiError(
        400,
        'INVALID_OR_EXPIRED_TOKEN',
        'Verification token is invalid or has expired.'
      );
    }

    globalLogger.info('auth.verify_email.confirmed', {
      correlationId: ctx.requestId,
      requestId: ctx.requestId,
      details: { verified: true }
    });

    return {
      status: 200,
      body: {
        verified: true,
        emailVerified: true
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handlePasswordResetRequest(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const emailProvider = deps.emailProvider ?? resolveAuthEmailProvider();
    if (!emailProvider.isConfigured()) {
      throw new ApiError(
        503,
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        'Transactional email delivery is required for password recovery.'
      );
    }

    const cookieToken = tryExtractCookieTokenStrict(req);
    if (cookieToken) {
      let activeIdentity: VerifiedUserIdentity | null = null;
      try {
        activeIdentity = await resolveAuthenticatedIdentity(req, {
          db,
          touch: false,
          correlationId: ctx.requestId
        });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'FORGED_IDENTITY_REJECTED') {
          throw err;
        }
        // Ignore stale/expired session cookies during emailed token confirmation.
      }
      if (activeIdentity) {
        assertValidCsrfRequest(req, activeIdentity);
      } else {
        assertPublicOriginIfPresent(req);
      }
    } else {
      assertPublicOriginIfPresent(req);
    }

    const email = normalizeEmailInput(ctx.body.email);

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.checkAuthFlow({
      flow: 'password_reset',
      req,
      clientIp: ctx.clientIp,
      accountIdentifier: email,
      correlationId: ctx.requestId
    });
    assertRateLimitAllowed(res, rl);

    const { rawToken, tokenHash, otp, challenge } = generateOneTimeToken('password_reset');
    const expiresAt = new Date(Date.now() + AUTH_TOKEN_POLICY.passwordResetTtlMs);

    const issued = await createPasswordResetToken(db, {
      email,
      tokenHash,
      expiresAt,
      requestedIp: ctx.clientIp
    });

    if (issued.issued && issued.expiresAt) {
      await emailProvider.sendPasswordResetEmail({
        to: email,
        displayName: issued.displayName || 'User',
        rawToken, otp,
        expiresAt: issued.expiresAt,
        correlationId: ctx.requestId
      });
    }

    return {
      status: 202,
      body: {
        accepted: true,
        challenge,
        message: 'If an account matches that email, password reset instructions have been sent.'
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handlePasswordResetConfirm(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const cookieToken = tryExtractCookieTokenStrict(req);
    if (cookieToken) {
      let activeIdentity: VerifiedUserIdentity | null = null;
      try {
        activeIdentity = await resolveAuthenticatedIdentity(req, {
          db,
          touch: false,
          correlationId: ctx.requestId
        });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'FORGED_IDENTITY_REJECTED') {
          throw err;
        }
        // Ignore stale/expired session cookies during emailed token confirmation.
      }
      if (activeIdentity) {
        assertValidCsrfRequest(req, activeIdentity);
      } else {
        assertPublicOriginIfPresent(req);
      }
    } else {
      assertPublicOriginIfPresent(req);
    }

    const limiter = new PostgresAuthRateLimiter(db);
    const rl = await limiter.checkAuthFlow({
      flow: 'password_reset',
      req,
      clientIp: ctx.clientIp,
      ...(typeof ctx.body.challenge === 'string' && /^[a-f0-9]{48}$/.test(ctx.body.challenge) ? {
        accountIdentifier: ctx.body.challenge,
        policyOverrides: { account: { bucket: 'auth_otp_password_reset', limit: 5, windowMs: OTP_TTL_MS } }
      } : {}),
      correlationId: ctx.requestId
    });
    assertRateLimitAllowed(res, rl);

    const rawToken = ctx.body.otp === undefined
      ? normalizeRawOneTimeToken(ctx.body.token)
      : deriveEmailToken('password_reset', ctx.body.challenge, ctx.body.otp);
    if (!rawToken) {
      throw new ApiError(
        400,
        'INVALID_OR_EXPIRED_TOKEN',
        'Password reset token is invalid or has expired.'
      );
    }

    // Validate and hash newPassword BEFORE attempting to burn the single-use reset token.
    const newPasswordHash = await hashPassword(ctx.body.newPassword as string);
    const completion = await completePasswordReset(db, {
      tokenHash: hashSessionToken(rawToken),
      newPasswordHash
    });

    if (!completion.resetCompleted) {
      throw new ApiError(
        400,
        'INVALID_OR_EXPIRED_TOKEN',
        'Password reset token is invalid or has expired.'
      );
    }

    if (cookieToken) {
      setClearSessionCookies(req, res);
    }

    globalLogger.info('auth.password_reset.confirmed', {
      correlationId: ctx.requestId,
      requestId: ctx.requestId,
      details: { sessionsRevoked: completion.sessionsRevoked }
    });

    return {
      status: 200,
      body: {
        resetCompleted: true,
        sessionsRevoked: completion.sessionsRevoked
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}

export async function handleRevokeSessions(
  ctx: GatewayContext,
  req: VercelRequest,
  res: VercelResponse,
  deps: AuthServiceDeps = {}
): Promise<{ status: number; body: unknown }> {
  try {
    const db = getDb(deps);
    const identity = await resolveAuthenticatedIdentity(req, {
      db,
      touch: false,
      correlationId: ctx.requestId
    });
    assertValidCsrfRequest(req, identity);

    const mode = typeof ctx.body.mode === 'string' ? ctx.body.mode.trim().toLowerCase() : '';
    const requestedSessionId =
      typeof ctx.body.sessionId === 'string' ? ctx.body.sessionId.trim() : '';

    if (mode === 'all') {
      const revokedCount = await revokeAllUserSessions(db, {
        userId: identity.userId,
        correlationId: ctx.requestId
      });
      setClearSessionCookies(req, res);
      return {
        status: 200,
        body: {
          revoked: revokedCount > 0,
          revokedCount,
          currentSessionRevoked: true
        }
      };
    }

    if (mode === 'others') {
      const revokedCount = await revokeAllUserSessions(db, {
        userId: identity.userId,
        exceptSessionId: identity.sessionId,
        correlationId: ctx.requestId
      });
      return {
        status: 200,
        body: {
          revoked: revokedCount > 0,
          revokedCount,
          currentSessionRevoked: false
        }
      };
    }

    if (mode === 'current' || (!mode && !requestedSessionId)) {
      const revoked = await revokeUserSession(db, {
        userId: identity.userId,
        sessionId: identity.sessionId,
        correlationId: ctx.requestId
      });
      setClearSessionCookies(req, res);
      return {
        status: 200,
        body: {
          revoked,
          revokedCount: revoked ? 1 : 0,
          currentSessionRevoked: revoked
        }
      };
    }

    if (!UUID_REGEX.test(requestedSessionId)) {
      throw new ApiError(400, 'INVALID_SESSION_ID', 'sessionId must be a valid UUID.');
    }

    // Tenant RLS (user_id = sp_current_user_uuid()) prevents revoking any other user's sessionId.
    const revoked = await revokeUserSession(db, {
      userId: identity.userId,
      sessionId: requestedSessionId,
      correlationId: ctx.requestId
    });
    const currentRevoked = revoked && requestedSessionId === identity.sessionId;
    if (currentRevoked) {
      setClearSessionCookies(req, res);
    }

    return {
      status: 200,
      body: {
        revoked,
        revokedCount: revoked ? 1 : 0,
        currentSessionRevoked: currentRevoked
      }
    };
  } catch (err) {
    mapKnownAuthError(err);
  }
}
