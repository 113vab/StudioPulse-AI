import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { VercelRequest, VercelResponse } from '@vercel/node';

import {
  benchmarkPasswordHashing,
  getScryptConcurrencyMetrics,
  hashPassword,
  needsPasswordRehash,
  parsePasswordHash,
  PasswordHashError,
  resetScryptConcurrencyMetricsForTest,
  SCRYPT_DEFAULTS,
  verifyPassword
} from '../api/_core/auth/password.ts';
import {
  cleanupExpiredSessionsSystem,
  cleanupUserOwnedSessions,
  createUserSession,
  generateOpaqueSessionToken,
  resolveUserSession,
  revokeAllUserSessions,
  revokeUserSession,
  rotateUserSession,
  SESSION_POLICY
} from '../api/_core/auth/sessions.ts';
import {
  assertVerifiedUserIdentity,
  isVerifiedUserIdentity,
  resolveAuthenticatedIdentity,
  runInAuthenticatedTenantTransaction
} from '../api/_core/auth/context.ts';
import {
  assertCsrfSecretConfiguredForProduction,
  assertValidCsrfRequest,
  CsrfConfigurationError,
  issueCsrfToken,
  validateCsrfOrigin,
  verifyCsrfToken
} from '../api/_core/auth/csrf.ts';
import {
  AuthRateLimitConfigurationError,
  hashRateLimitSubject,
  normalizeRateLimitSubject,
  PostgresAuthRateLimiter
} from '../api/_core/auth/rateLimit.ts';
import { PostgresDatabase, resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import {
  registerUserWithPersonalWorkspace
} from '../api/_core/db/postgresIdentity.ts';
import {
  computeMigrationChecksum,
  getPostgresMigrationStatus,
  POSTGRES_MIGRATIONS,
  POSTGRES_ROLE_PROVISIONING_SQL,
  rollbackPostgresMigrations,
  runPostgresMigrations
} from '../api/_core/db/postgresMigrations.ts';
import {
  globalLogger,
  resetObservabilityForTests,
  setStructuredLogSink,
  type StructuredLogEntry
} from '../api/_core/observability/logger.ts';
import {
  applySecurityAndCorsHeaders,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  CookieParseError,
  evaluateCors,
  extractUserSessionCookieToken,
  HOST_SESSION_COOKIE_NAME,
  isSecureRequestContext,
  parseCookies,
  SESSION_COOKIE_NAME
} from '../api/_core/security/httpSecurity.ts';

const execFileAsync = promisify(execFile);

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function createMockReq(overrides: Partial<VercelRequest> = {}): VercelRequest {
  return {
    method: 'POST',
    url: '/api/protected/action',
    headers: {
      host: 'app.studiopulse.test',
      origin: 'https://app.studiopulse.test',
      'x-forwarded-proto': 'https'
    },
    query: {},
    body: {},
    socket: { remoteAddress: '127.0.0.1' } as VercelRequest['socket'],
    ...overrides
  } as VercelRequest;
}

function createMockRes() {
  const headers = new Map<string, string | string[]>();
  const res = {
    status() {
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    json() {
      return res;
    },
    send() {
      return res;
    }
  } as unknown as VercelResponse;
  return {
    res,
    getHeader: (name: string) => headers.get(name.toLowerCase())
  };
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to resolve free port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

async function resolvePostgresBinDir(): Promise<string> {
  const candidates = [
    process.env.PG_BIN_DIR,
    'C:\\Program Files\\PostgreSQL\\18\\bin',
    'C:\\Program Files\\PostgreSQL\\17\\bin',
    'C:\\Program Files\\PostgreSQL\\16\\bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin'
  ].filter((x): x is string => Boolean(x));

  for (const dir of candidates) {
    const ext = process.platform === 'win32' ? '.exe' : '';
    try {
      await fs.access(path.join(dir, `initdb${ext}`));
      await fs.access(path.join(dir, `pg_ctl${ext}`));
      return dir;
    } catch {
      // Try next candidate
    }
  }
  throw new Error('PostgreSQL binaries (initdb/pg_ctl) not found.');
}

interface EphemeralPgCluster {
  adminUrl: string;
  migratorUrl: string;
  appUrl: string;
  stop: () => Promise<void>;
}

async function startThreeRolePostgresCluster(): Promise<EphemeralPgCluster> {
  const binDir = await resolvePostgresBinDir();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const initdbBin = path.join(binDir, `initdb${ext}`);
  const postgresBin = path.join(binDir, `postgres${ext}`);
  const pgCtlBin = path.join(binDir, `pg_ctl${ext}`);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-pg8b2-'));
  const logFile = path.join(dataDir, 'postgres.log');
  const port = await findFreePort();

  await execFileAsync(initdbBin, [
    '-D',
    dataDir,
    '-U',
    'postgres',
    '-A',
    'trust',
    '--encoding=UTF8',
    '--locale=C'
  ]);

  const logHandle = await fs.open(logFile, 'a');
  const pgProc = spawn(postgresBin, ['-D', dataDir, '-p', String(port), '-h', '127.0.0.1'], {
    stdio: ['ignore', logHandle.fd, logHandle.fd],
    windowsHide: true
  });
  await logHandle.close();

  const bootstrapAdmin = new PostgresDatabase({
    connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres`,
    sslMode: 'disable',
    connectionTimeoutMs: 1000
  });

  const deadline = Date.now() + 20_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (pgProc.exitCode !== null) {
      const logText = await fs.readFile(logFile, 'utf8').catch(() => '');
      throw new Error(`postgres exited early (${pgProc.exitCode}): ${logText}`);
    }
    const probe = await bootstrapAdmin.validateConnection();
    if (probe.ok) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) {
    pgProc.kill('SIGKILL');
    const logText = await fs.readFile(logFile, 'utf8').catch(() => '');
    throw new Error(`Timed out waiting for ephemeral PostgreSQL: ${logText}`);
  }

  await bootstrapAdmin.query('CREATE DATABASE studiopulse_8b2_test');
  await bootstrapAdmin.close();

  const adminUrl = `postgresql://postgres@127.0.0.1:${port}/studiopulse_8b2_test`;
  const adminDb = new PostgresDatabase({ connectionString: adminUrl, sslMode: 'disable' });

  await adminDb.query(`
    CREATE ROLE studiopulse_migrator LOGIN PASSWORD 'migrator_test_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE studiopulse_auth_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;
    CREATE ROLE studiopulse_app LOGIN PASSWORD 'app_test_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

    GRANT studiopulse_auth_definer TO studiopulse_migrator;
    ALTER SCHEMA public OWNER TO studiopulse_migrator;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    GRANT USAGE, CREATE ON SCHEMA public TO studiopulse_migrator;
    GRANT USAGE ON SCHEMA public TO studiopulse_auth_definer;
    GRANT USAGE ON SCHEMA public TO studiopulse_app;
  `);
  await adminDb.close();

  return {
    adminUrl,
    migratorUrl: `postgresql://studiopulse_migrator:migrator_test_pw@127.0.0.1:${port}/studiopulse_8b2_test`,
    appUrl: `postgresql://studiopulse_app:app_test_pw@127.0.0.1:${port}/studiopulse_8b2_test`,
    stop: async () => {
      try {
        await execFileAsync(pgCtlBin, ['-D', dataDir, '-m', 'immediate', '-w', 'stop'], {
          timeout: 5000
        });
      } catch {
        pgProc.kill();
      }
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

describe('Phase 8B.2 — Authentication Core Infrastructure', () => {
  let cluster: EphemeralPgCluster;
  let adminDb: PostgresDatabase;
  let migratorDb: PostgresDatabase;
  let appDb: PostgresDatabase;
  let appDbPeer: PostgresDatabase;

  before(async () => {
    cluster = await startThreeRolePostgresCluster();
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    migratorDb = new PostgresDatabase({ connectionString: cluster.migratorUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });
    appDbPeer = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });

    const migRes = await runPostgresMigrations(migratorDb, { correlationId: 'req-8b2-init' });
    assert.deepEqual(migRes.appliedVersions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const grantBlock = POSTGRES_ROLE_PROVISIONING_SQL.slice(
      POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
    );
    await adminDb.query(grantBlock);
  });

  after(async () => {
    resetObservabilityForTests();
    delete process.env.CSRF_SECRET;
    delete process.env.CORS_ALLOWED_ORIGINS;
    delete process.env.STUDIOPULSE_API_TOKEN;
    await resetGlobalPostgresDbForTests();
    await appDbPeer?.close().catch(() => undefined);
    await appDb?.close().catch(() => undefined);
    await migratorDb?.close().catch(() => undefined);
    await adminDb?.close().catch(() => undefined);
    await cluster?.stop();
  });

  it('[Unit] scrypt password hashing enforces N=32768,r=8,p=1,dklen=64, random salts, parameter validation, and benchmarks cleanly', async () => {
    const passA = 'StudioPulse-Valid-Passphrase-2026!';
    const hash1 = await hashPassword(passA);
    const hash2 = await hashPassword(passA);

    assert.notEqual(hash1, hash2, 'Unique random 16-byte salts must yield distinct hashes');
    assert.ok(hash1.startsWith('$sp-scrypt$v=1$n=32768,r=8,p=1,dklen=64$'));

    const parsed = parsePasswordHash(hash1);
    assert.equal(parsed.N, SCRYPT_DEFAULTS.N);
    assert.equal(parsed.r, SCRYPT_DEFAULTS.r);
    assert.equal(parsed.p, SCRYPT_DEFAULTS.p);
    assert.equal(parsed.keyLength, SCRYPT_DEFAULTS.keyLength);
    assert.equal(parsed.salt.length, 16);
    assert.equal(parsed.digest.length, 64);

    assert.equal(await verifyPassword(passA, hash1), true);
    assert.equal(await verifyPassword('Wrong-Passphrase-2026!', hash1), false);
    assert.equal(await verifyPassword('', hash1), false);
    assert.equal(needsPasswordRehash(hash1), false);

    // Reject weak or overlong passwords at hash creation
    await assert.rejects(
      () => hashPassword('shortpw'),
      (err: Error & { code?: string }) =>
        err instanceof PasswordHashError && err.code === 'PASSWORD_TOO_SHORT'
    );
    await assert.rejects(
      () => hashPassword('A'.repeat(200)),
      (err: Error & { code?: string }) =>
        err instanceof PasswordHashError && err.code === 'PASSWORD_TOO_LONG'
    );

    // Malformed / unsupported hash formats fail clearly without mutating anything
    const badHashes = [
      '',
      'not-a-hash',
      '$argon2id$v=19$m=19456,t=2,p=1$salt$hash',
      '$sp-scrypt$v=99$n=32768,r=8,p=1,dklen=64$abcdefghijklmnop$digest',
      `$sp-scrypt$v=1$n=1024,r=8,p=1,dklen=64$${parsed.salt.toString('base64url')}$${parsed.digest.toString('base64url')}`,
      `$sp-scrypt$v=1$n=32768,r=8,p=1,dklen=64$short$${parsed.digest.toString('base64url')}`
    ];
    for (const bad of badHashes) {
      await assert.rejects(
        () => verifyPassword(passA, bad),
        (err: unknown) => err instanceof PasswordHashError
      );
    }

    // Legacy/valid N=16384 encoded hash verifies with its encoded parameters and flags needsPasswordRehash=true
    const salt16 = crypto.randomBytes(16);
    const derived16384 = await new Promise<Buffer>((resolve, reject) =>
      crypto.scrypt(passA, salt16, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, d) =>
        e ? reject(e) : resolve(d)
      )
    );
    const validLowerHash = `$sp-scrypt$v=1$n=16384,r=8,p=1,dklen=64$${salt16.toString('base64url')}$${derived16384.toString('base64url')}`;
    assert.equal(await verifyPassword(passA, validLowerHash), true);
    assert.equal(needsPasswordRehash(validLowerHash), true);

    // Measure actual runtime benchmark (exposed for test telemetry verification)
    const bench = await benchmarkPasswordHashing(2);
    assert.equal(bench.iterations, 2);
    assert.ok(bench.avgHashMs >= 0 && bench.avgVerifyMs >= 0);
    // Log diagnostic timing to structured sink without secrets
    globalLogger.info('test.password.benchmark', {
      details: { avgHashMs: bench.avgHashMs, avgVerifyMs: bench.avgVerifyMs }
    });
  });

  it('[Unit] CSRF binding, Origin/Referer enforcement, SameSite=Lax cookies, wildcard CORS protection & defensive logger redaction', async () => {
    process.env.CSRF_SECRET = 'test-csrf-signing-secret-at-least-32-chars';

    const bindingA = { sessionId: 'sess-1111', userId: 'user-aaaa' };
    const bindingB = { sessionId: 'sess-2222', userId: 'user-aaaa' };
    const bindingC = { sessionId: 'sess-1111', userId: 'user-bbbb' };

    const csrfA = issueCsrfToken(bindingA);
    assert.equal(verifyCsrfToken(csrfA, bindingA).valid, true);
    assert.equal(verifyCsrfToken(csrfA, bindingB).valid, false);
    assert.equal(verifyCsrfToken(csrfA, bindingC).valid, false);
    const csrfMissing = verifyCsrfToken(undefined, bindingA);
    assert.equal(csrfMissing.valid, false);
    if ('reason' in csrfMissing) assert.equal(csrfMissing.reason, 'missing');
    const csrfMalformed = verifyCsrfToken('invalid-no-dot', bindingA);
    assert.equal(csrfMalformed.valid, false);
    if ('reason' in csrfMalformed) assert.equal(csrfMalformed.reason, 'malformed');

    // Cookie attributes: HttpOnly, SameSite=Lax, Path=/, Secure & __Host- prefix when HTTPS
    const httpsReq = createMockReq();
    const setCookie = buildSessionCookieHeader('raw-tok-abc', { req: httpsReq, secure: true });
    assert.ok(setCookie.startsWith(`${HOST_SESSION_COOKIE_NAME}=raw-tok-abc`));
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Lax'));
    assert.ok(setCookie.includes('Path=/'));
    assert.ok(setCookie.includes('Secure'));
    assert.ok(!setCookie.includes('Domain='));
    assert.ok(!setCookie.includes('SameSite=None'));

    const localHttpReq = createMockReq({
      headers: { host: 'localhost:3000' }
    });
    const localSetCookie = buildSessionCookieHeader('raw-tok-local', { req: localHttpReq });
    assert.ok(localSetCookie.startsWith(`${SESSION_COOKIE_NAME}=raw-tok-local`));
    assert.ok(!localSetCookie.includes('Secure'));

    const clearCookie = buildClearSessionCookieHeader({ req: httpsReq, secure: true });
    assert.ok(clearCookie.startsWith(`${HOST_SESSION_COOKIE_NAME}=`));
    assert.ok(clearCookie.includes('Max-Age=0'));
    assert.ok(clearCookie.includes('HttpOnly'));
    assert.ok(clearCookie.includes('SameSite=Lax'));
    assert.ok(clearCookie.includes('Secure'));

    const parsedCookies = parseCookies(
      createMockReq({ headers: { cookie: `other=1; ${SESSION_COOKIE_NAME}=tok%2D123` } })
    );
    assert.equal(parsedCookies[SESSION_COOKIE_NAME], 'tok-123');

    // Wildcard '*' is forbidden for credentialed CORS
    process.env.CORS_ALLOWED_ORIGINS = '*';
    const corsWildcard = evaluateCors(
      createMockReq({ headers: { host: 'api.studiopulse.test', origin: 'https://evil.example.com' } }),
      { allowCredentials: true }
    );
    assert.equal(corsWildcard.allowedOriginHeader, undefined);
    assert.equal(corsWildcard.allowCredentialsHeader, undefined);

    process.env.CORS_ALLOWED_ORIGINS = 'https://app.studiopulse.test';
    const resMock = createMockRes();
    applySecurityAndCorsHeaders(
      createMockReq({
        headers: {
          host: 'api.studiopulse.test',
          origin: 'https://app.studiopulse.test'
        }
      }),
      resMock.res,
      'req-cors-check-1',
      ['POST'],
      { allowCredentials: true }
    );
    assert.equal(resMock.getHeader('access-control-allow-origin'), 'https://app.studiopulse.test');
    assert.equal(resMock.getHeader('access-control-allow-credentials'), 'true');
    assert.ok(String(resMock.getHeader('access-control-allow-headers')).includes('X-CSRF-Token'));

    // Origin & Referer fallback validation
    assert.equal(
      validateCsrfOrigin(createMockReq({ headers: { host: 'app.test', origin: 'null' } })).reason,
      'forbidden'
    );
    assert.equal(
      validateCsrfOrigin(
        createMockReq({ headers: { host: 'app.test', origin: 'https://attacker.test' } })
      ).reason,
      'forbidden'
    );
    const refererOk = validateCsrfOrigin(
      createMockReq({
        headers: {
          host: 'app.studiopulse.test',
          'x-forwarded-proto': 'https',
          referer: 'https://app.studiopulse.test/settings'
        }
      })
    );
    assert.equal(refererOk.valid, true);
    assert.equal(refererOk.source, 'referer');
    assert.equal(
      validateCsrfOrigin(createMockReq({ headers: { host: 'app.studiopulse.test' } })).reason,
      'missing'
    );

    // Distinguish expired / revoked / missing session vs missing / invalid CSRF token
    assert.throws(
      () =>
        assertValidCsrfRequest(createMockReq(), { valid: false, status: 'expired' }),
      (err: Error & { code?: string; status?: number }) =>
        err.status === 401 && err.code === 'AUTH_SESSION_EXPIRED'
    );
    assert.throws(
      () =>
        assertValidCsrfRequest(createMockReq(), { valid: false, status: 'revoked' }),
      (err: Error & { code?: string; status?: number }) =>
        err.status === 401 && err.code === 'AUTH_SESSION_REVOKED'
    );
    assert.throws(
      () =>
        assertValidCsrfRequest(
          createMockReq({
            headers: {
              host: 'app.studiopulse.test',
              origin: 'https://app.studiopulse.test',
              'x-forwarded-proto': 'https'
            }
          }),
          {
            valid: true,
            status: 'valid',
            session: {
              sessionId: bindingA.sessionId,
              userId: bindingA.userId,
              email: 'a@test.io',
              displayName: 'A',
              emailVerified: true,
              accountStatus: 'active',
              createdAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              absoluteExpiresAt: new Date(Date.now() + 120_000).toISOString(),
              lastSeenAt: new Date().toISOString()
            }
          }
        ),
      (err: Error & { code?: string; status?: number }) =>
        err.status === 403 && err.code === 'CSRF_TOKEN_MISSING'
    );
    assert.throws(
      () =>
        assertValidCsrfRequest(
          createMockReq({
            headers: {
              host: 'app.studiopulse.test',
              origin: 'https://app.studiopulse.test',
              'x-forwarded-proto': 'https',
              'x-csrf-token': 'tampered.mac'
            }
          }),
          {
            valid: true,
            status: 'valid',
            session: {
              sessionId: bindingA.sessionId,
              userId: bindingA.userId,
              email: 'a@test.io',
              displayName: 'A',
              emailVerified: true,
              accountStatus: 'active',
              createdAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              absoluteExpiresAt: new Date(Date.now() + 120_000).toISOString(),
              lastSeenAt: new Date().toISOString()
            }
          }
        ),
      (err: Error & { code?: string; status?: number }) =>
        err.status === 403 && err.code === 'CSRF_TOKEN_INVALID'
    );

    // Valid CSRF + valid Origin passes
    assertValidCsrfRequest(
      createMockReq({
        headers: {
          host: 'app.studiopulse.test',
          origin: 'https://app.studiopulse.test',
          'x-forwarded-proto': 'https',
          'x-csrf-token': csrfA
        }
      }),
      {
        valid: true,
        status: 'valid',
        session: {
          sessionId: bindingA.sessionId,
          userId: bindingA.userId,
          email: 'a@test.io',
          displayName: 'A',
          emailVerified: true,
          accountStatus: 'active',
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          absoluteExpiresAt: new Date(Date.now() + 120_000).toISOString(),
          lastSeenAt: new Date().toISOString()
        }
      }
    );

    // Logger security: verify nested, flat, header, and stringified secrets are never logged
    const captured: StructuredLogEntry[] = [];
    setStructuredLogSink((entry) => {
      captured.push(entry);
    });
    try {
      const secretSamples = [
        'PlainPassword!999',
        '$sp-scrypt$v=1$n=32768,r=8,p=1,dklen=64$c2FsdA$ZGlnZXN0',
        'raw_session_secret_value_abc',
        'deadbeef'.repeat(8),
        'csrf_secret_tok_987',
        'verify_secret_tok_654',
        'reset_secret_tok_321',
        'invite_secret_tok_111',
        'Bearer top-secret-bearer-val',
        'sp_session=cookie-secret-val'
      ];
      globalLogger.warn('auth.security.redaction_probe', {
        requestId: 'req-redact-001',
        correlationId: 'corr-redact-001',
        sessionId: 'sess-safe-uuid',
        errorCode: 'AUTH_CHECK',
        durationMs: 12.34,
        details: {
          nested: {
            password: secretSamples[0],
            newPassword: secretSamples[0],
            passwordHash: secretSamples[1],
            rawToken: secretSamples[2],
            tokenHash: secretSamples[3],
            csrfToken: secretSamples[4],
            verificationToken: secretSamples[5],
            resetToken: secretSamples[6],
            invitationToken: secretSamples[7],
            salt: 'random-salt-val',
            headers: {
              authorization: secretSamples[8],
              cookie: secretSamples[9],
              'x-csrf-token': secretSamples[4]
            },
            requestBody: { email: 'user@test.io', password: secretSamples[0] }
          },
          inlineErr: `Error parsing {"password":"${secretSamples[0]}","resetToken":"${secretSamples[6]}"} cookie: ${secretSamples[9]} hash=${secretSamples[1]}`
        }
      });

      const loggedLine = JSON.stringify(captured[0]);
      for (const secret of secretSamples) {
        assert.ok(!loggedLine.includes(secret), `Log output leaked secret substring: ${secret}`);
      }
      assert.ok(!loggedLine.includes('random-salt-val'));
      assert.equal(captured[0].correlationId, 'corr-redact-001');
      assert.equal(captured[0].sessionId, 'sess-safe-uuid');
      assert.equal(captured[0].durationMs, 12.34);
    } finally {
      setStructuredLogSink(null);
    }
  });

  it('[Unit] enforces Stage 8B.2 security remediation adversarial invariants (H-1, M-2, M-3, M-4, M-5, L-3)', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevCsrfSecret = process.env.CSRF_SECRET;
    const prevSpCsrfSecret = process.env.STUDIOPULSE_CSRF_SECRET;
    const prevPepper = process.env.AUTH_RATE_LIMIT_PEPPER;
    const prevScryptConc = process.env.AUTH_SCRYPT_CONCURRENCY;
    const prevTrustProxy = process.env.TRUST_PROXY;
    const prevTrustedIps = process.env.TRUSTED_PROXY_IPS;

    try {
      // H-1: 1. Production CSRF secret missing -> explicit configuration failure
      process.env.NODE_ENV = 'production';
      delete process.env.CSRF_SECRET;
      delete process.env.STUDIOPULSE_CSRF_SECRET;
      assert.throws(
        () => assertCsrfSecretConfiguredForProduction(),
        (err: Error & { code?: string; retryable?: boolean }) =>
          err instanceof CsrfConfigurationError &&
          err.code === 'CSRF_SECRET_NOT_CONFIGURED' &&
          err.retryable === false
      );
      assert.throws(
        () => issueCsrfToken({ sessionId: 's-1', userId: 'u-1' }),
        CsrfConfigurationError
      );

      // H-1: 2. Production CSRF secret invalid (too short, whitespace, or low-diversity) -> explicit failure
      for (const invalidSecret of ['too-short-secret', '   ', 'a'.repeat(32), 'changeme-000000000000000000000000']) {
        process.env.CSRF_SECRET = invalidSecret;
        assert.throws(() => issueCsrfToken({ sessionId: 's-1', userId: 'u-1' }), CsrfConfigurationError);
      }

      // H-1: 3. Development/test fallback remains functional when secret unset outside production
      process.env.NODE_ENV = 'test';
      delete process.env.CSRF_SECRET;
      delete process.env.STUDIOPULSE_CSRF_SECRET;
      const devToken = issueCsrfToken({ sessionId: 's-dev-1', userId: 'u-dev-1' });
      assert.equal(verifyCsrfToken(devToken, { sessionId: 's-dev-1', userId: 'u-dev-1' }).valid, true);

      // M-2: 7. Production rate limiter rejects missing/invalid pepper
      process.env.NODE_ENV = 'production';
      delete process.env.AUTH_RATE_LIMIT_PEPPER;
      assert.throws(
        () => hashRateLimitSubject('auth_login_ip', '198.51.100.10'),
        AuthRateLimitConfigurationError
      );
      process.env.AUTH_RATE_LIMIT_PEPPER = 'short-pepper';
      assert.throws(
        () => hashRateLimitSubject('auth_login_ip', '198.51.100.10'),
        AuthRateLimitConfigurationError
      );

      const mockDb = new PostgresDatabase({ connectionString: undefined });
      const rlNoPepper = new PostgresAuthRateLimiter(mockDb);
      await assert.rejects(
        () => rlNoPepper.consume({ bucket: 'auth_login_ip', limit: 5, windowMs: 60_000 }, '198.51.100.10'),
        AuthRateLimitConfigurationError
      );

      // M-2: 9. Unicode NFC normalization produces consistent account identifiers
      process.env.NODE_ENV = 'test';
      process.env.AUTH_RATE_LIMIT_PEPPER = 'test-rate-limit-pepper-at-least-32-chars';
      const nfdEmail = '  Jose\u0301.Example@DOMAIN.Test ';
      const nfcEmail = 'jos\u00e9.example@domain.test';
      assert.equal(normalizeRateLimitSubject(nfdEmail), nfcEmail);
      assert.equal(
        hashRateLimitSubject('auth_login_account', nfdEmail),
        hashRateLimitSubject('auth_login_account', nfcEmail)
      );

      // M-3: 10. Concurrent scrypt calls respect the configured concurrency limit
      process.env.AUTH_SCRYPT_CONCURRENCY = '2';
      resetScryptConcurrencyMetricsForTest();
      const hashedBatch = await Promise.all(
        Array.from({ length: 8 }, (_, idx) => hashPassword(`Concurrent-Passphrase-${idx}-Valid!`))
      );
      assert.equal(hashedBatch.length, 8);
      const metrics = getScryptConcurrencyMetrics();
      assert.equal(metrics.limit, 2);
      assert.ok(metrics.peakActive <= 2, `Expected peakActive <= 2, got ${metrics.peakActive}`);
      assert.equal(metrics.active, 0);
      assert.equal(metrics.queued, 0);

      // M-4: 11. Duplicate Cookie headers are rejected; single array cookie + unrelated cookies work
      assert.throws(
        () =>
          parseCookies(
            createMockReq({
              headers: {
                cookie: [`${SESSION_COOKIE_NAME}=tokA`, 'theme=dark'] as unknown as string
              }
            })
          ),
        (err: Error & { code?: string }) =>
          err instanceof CookieParseError && err.code === 'DUPLICATE_COOKIE_HEADER'
      );
      assert.throws(
        () =>
          extractUserSessionCookieToken(
            createMockReq({
              headers: {
                cookie: [`${SESSION_COOKIE_NAME}=tokA`, `${SESSION_COOKIE_NAME}=tokB`] as unknown as string
              }
            })
          ),
        (err: Error & { code?: string }) =>
          err instanceof CookieParseError && err.code === 'DUPLICATE_COOKIE_HEADER'
      );
      const singleArrayCookies = parseCookies(
        createMockReq({
          headers: {
            cookie: [`theme=dark; ${SESSION_COOKIE_NAME}=singleArrTok; locale=en`] as unknown as string
          }
        })
      );
      assert.equal(singleArrayCookies.theme, 'dark');
      assert.equal(singleArrayCookies.locale, 'en');
      assert.equal(singleArrayCookies[SESSION_COOKIE_NAME], 'singleArrTok');

      // M-4: 12. Duplicate session cookie names are rejected; unrelated cookies allowed
      for (const badCookieHeader of [
        `${SESSION_COOKIE_NAME}=tok1; ${SESSION_COOKIE_NAME}=tok2`,
        `${HOST_SESSION_COOKIE_NAME}=tok1; ${HOST_SESSION_COOKIE_NAME}=tok2`,
        `${HOST_SESSION_COOKIE_NAME}=tok1; other=1; ${SESSION_COOKIE_NAME}=tok2`
      ]) {
        assert.throws(
          () =>
            extractUserSessionCookieToken(
              createMockReq({ headers: { cookie: badCookieHeader } })
            ),
          (err: Error & { code?: string }) =>
            err instanceof CookieParseError && err.code === 'DUPLICATE_SESSION_COOKIE'
        );
      }

      // M-5: 13/14/15. URL fragments, partial sensitive field names, and Buffer contents never leak
      const advCaptured: StructuredLogEntry[] = [];
      setStructuredLogSink((entry) => advCaptured.push(entry));
      try {
        globalLogger.warn('auth.remediation.redaction_test', {
          correlationId: 'corr-remed-001',
          sessionId: 'sess-public-id-001',
          requestId: 'req-remed-001',
          details: {
            oauthRedirectUrl:
              'https://app.studiopulse.test/callback#access_token=frag-secret-abc&token_type=bearer',
            relativeResetLink: '/reset-password#token=frag-reset-999&csrf_token=frag-csrf-888',
            passwordConfirmation: 'ConfirmSecret!123',
            passwordInput: 'InputSecret!456',
            tokenValue: 'raw-token-val-789',
            csrfHeader: 'csrf-hdr-val-321',
            cookieValue: 'cookie-val-654',
            rawBuffer: Buffer.from('binary-session-secret-payload'),
            nestedArray: [new Uint8Array([0xde, 0xad, 0xbe, 0xef])]
          }
        });
        const entry = advCaptured[0];
        const serialized = JSON.stringify(entry);
        for (const forbidden of [
          'frag-secret-abc',
          'frag-reset-999',
          'frag-csrf-888',
          'ConfirmSecret!123',
          'InputSecret!456',
          'raw-token-val-789',
          'csrf-hdr-val-321',
          'cookie-val-654',
          'binary-session-secret-payload'
        ]) {
          assert.ok(!serialized.includes(forbidden), `Leaked secret in logger output: ${forbidden}`);
        }
        assert.equal(entry.correlationId, 'corr-remed-001');
        assert.equal(entry.sessionId, 'sess-public-id-001');
        assert.equal(entry.requestId, 'req-remed-001');
        const details = entry.details as Record<string, unknown>;
        assert.equal(details.passwordConfirmation, '[REDACTED]');
        assert.equal(details.passwordInput, '[REDACTED]');
        assert.equal(details.tokenValue, '[REDACTED]');
        assert.equal(details.csrfHeader, '[REDACTED]');
        assert.equal(details.cookieValue, '[REDACTED]');
        assert.equal(details.rawBuffer, '[BUFFER]');
        assert.deepEqual(details.nestedArray, ['[BUFFER]']);
      } finally {
        setStructuredLogSink(null);
      }

      // L-3: 17. Trusted-proxy protocol handling follows configured trust boundaries
      process.env.NODE_ENV = 'production';
      delete process.env.TRUST_PROXY;
      delete process.env.TRUSTED_PROXY_IPS;

      // Without TRUST_PROXY: spoofed x-forwarded-proto cannot downgrade production HTTPS or mark HTTP secure
      const untrustedLocalReq = createMockReq({
        headers: {
          host: 'localhost:3000',
          'x-forwarded-proto': 'https'
        },
        socket: { remoteAddress: '127.0.0.1' } as VercelRequest['socket']
      });
      assert.equal(isSecureRequestContext(untrustedLocalReq), false);

      const spoofedDowngradeReq = createMockReq({
        headers: {
          host: 'app.studiopulse.test',
          origin: 'http://app.studiopulse.test',
          'x-forwarded-proto': 'http'
        }
      });
      assert.equal(validateCsrfOrigin(spoofedDowngradeReq).valid, false);

      // Untrusted proxy IP with TRUST_PROXY=true + TRUSTED_PROXY_IPS cannot spoof x-forwarded-proto
      process.env.TRUST_PROXY = 'true';
      process.env.TRUSTED_PROXY_IPS = '10.0.0.1';
      const untrustedHopReq = createMockReq({
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          'x-forwarded-proto': 'https'
        },
        socket: { remoteAddress: '192.168.1.99' } as VercelRequest['socket']
      });
      assert.equal(isSecureRequestContext(untrustedHopReq), false);

      // Trusted proxy IP honors x-forwarded-proto consistently across cookie security and Origin checks
      const trustedHopReq = createMockReq({
        headers: {
          host: 'app.studiopulse.test',
          origin: 'https://app.studiopulse.test',
          'x-forwarded-proto': 'https'
        },
        socket: { remoteAddress: '10.0.0.1' } as VercelRequest['socket']
      });
      assert.equal(isSecureRequestContext(trustedHopReq), true);
      assert.equal(validateCsrfOrigin(trustedHopReq).valid, true);
      assert.equal(
        validateCsrfOrigin(
          createMockReq({
            headers: {
              host: 'app.studiopulse.test',
              origin: 'http://app.studiopulse.test',
              'x-forwarded-proto': 'https'
            },
            socket: { remoteAddress: '10.0.0.1' } as VercelRequest['socket']
          })
        ).valid,
        false
      );
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevCsrfSecret === undefined) delete process.env.CSRF_SECRET;
      else process.env.CSRF_SECRET = prevCsrfSecret;
      if (prevSpCsrfSecret === undefined) delete process.env.STUDIOPULSE_CSRF_SECRET;
      else process.env.STUDIOPULSE_CSRF_SECRET = prevSpCsrfSecret;
      if (prevPepper === undefined) delete process.env.AUTH_RATE_LIMIT_PEPPER;
      else process.env.AUTH_RATE_LIMIT_PEPPER = prevPepper;
      if (prevScryptConc === undefined) delete process.env.AUTH_SCRYPT_CONCURRENCY;
      else process.env.AUTH_SCRYPT_CONCURRENCY = prevScryptConc;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
      if (prevTrustedIps === undefined) delete process.env.TRUSTED_PROXY_IPS;
      else process.env.TRUSTED_PROXY_IPS = prevTrustedIps;
    }
  });

  it('[Local Real-PostgreSQL] enforces opaque sessions, expiry/rotation, forged identity rejection, cross-tenant boundaries & shared PG rate limiting', async () => {
    // 1. Register Alice & Bob in real PostgreSQL under studiopulse_app
    const pwHash = await hashPassword('Alice-Secure-Password-2026!');
    const alice = await registerUserWithPersonalWorkspace(appDb, {
      email: 'stage8b2-alice@example.com',
      displayName: 'Stage8B2 Alice',
      passwordHash: pwHash,
      workspaceName: 'Alice 8B2 Personal',
      workspaceSlug: 'alice-8b2-personal',
      projectName: 'Alice 8B2 Project',
      projectSlug: 'alice-8b2-project',
      verifyTokenHash: sha256Hex('alice-8b2-ver'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });
    const bob = await registerUserWithPersonalWorkspace(appDb, {
      email: 'stage8b2-bob@example.com',
      displayName: 'Stage8B2 Bob',
      passwordHash: pwHash,
      workspaceName: 'Bob 8B2 Personal',
      workspaceSlug: 'bob-8b2-personal',
      projectName: 'Bob 8B2 Project',
      projectSlug: 'bob-8b2-project',
      verifyTokenHash: sha256Hex('bob-8b2-ver'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });

    // 2. Opaque token entropy & hash storage + 7d idle / 30d absolute cap
    const tokSample = generateOpaqueSessionToken();
    assert.equal(Buffer.from(tokSample.rawToken, 'base64url').length, 32);
    assert.notEqual(tokSample.rawToken, tokSample.tokenHash);
    assert.match(tokSample.tokenHash, /^[0-9a-f]{64}$/);

    const baseNow = new Date();
    const createdSess = await createUserSession(appDb, {
      userId: alice.userId,
      userAgent: 'Stage8B2-Agent',
      ipAddress: '198.51.100.5',
      now: baseNow
    });
    assert.equal(
      Date.parse(createdSess.session.expiresAt) - baseNow.getTime(),
      SESSION_POLICY.idleTtlMs
    );
    assert.equal(
      Date.parse(createdSess.session.absoluteExpiresAt) - baseNow.getTime(),
      SESSION_POLICY.absoluteTtlMs
    );

    const resolvedOk = await resolveUserSession(appDb, createdSess.rawToken, {
      now: baseNow,
      touch: false
    });
    assert.equal(resolvedOk.valid, true);
    if (!resolvedOk.valid) throw new Error('Expected valid session');
    assert.equal(resolvedOk.session.userId, alice.userId);
    assert.equal((resolvedOk.session as unknown as Record<string, unknown>).tokenHash, undefined);
    assert.equal((resolvedOk.session as unknown as Record<string, unknown>).passwordHash, undefined);

    // Idle expiry rejection when unresolved past 7-day idle window (even though within 30-day absolute window)
    const pastIdleDate = new Date(baseNow.getTime() + SESSION_POLICY.idleTtlMs + 60_000);
    const idleExpiredRes = await resolveUserSession(appDb, createdSess.rawToken, {
      now: pastIdleDate
    });
    assert.equal(idleExpiredRes.valid, false);
    if (!idleExpiredRes.valid) {
      assert.equal(idleExpiredRes.status, 'expired');
    }

    // Past 30-day absolute expiry returns absolute_expired
    const pastAbsDate = new Date(baseNow.getTime() + SESSION_POLICY.absoluteTtlMs + 60_000);
    const absExpiredRes = await resolveUserSession(appDb, createdSess.rawToken, {
      now: pastAbsDate
    });
    assert.equal(absExpiredRes.valid, false);
    if (!absExpiredRes.valid) {
      assert.equal(absExpiredRes.status, 'absolute_expired');
    }

    // Sliding idle touch near absolute cap extends expiresAt ONLY up to absoluteExpiresAt
    const boundedSess = await createUserSession(appDb, {
      userId: alice.userId,
      now: baseNow,
      idleTtlMs: SESSION_POLICY.idleTtlMs,
      absoluteTtlMs: 10 * 24 * 60 * 60 * 1000
    });
    const daySix = new Date(baseNow.getTime() + 6 * 24 * 60 * 60 * 1000);
    const touchedNearEnd = await resolveUserSession(appDb, boundedSess.rawToken, {
      now: daySix,
      touch: true
    });
    assert.equal(touchedNearEnd.valid, true);
    if (touchedNearEnd.valid) {
      assert.equal(
        touchedNearEnd.session.expiresAt,
        touchedNearEnd.session.absoluteExpiresAt,
        'Sliding idle expiry must cap cleanly at absoluteExpiresAt'
      );
    }
    const pastBoundedAbs = new Date(baseNow.getTime() + 10 * 24 * 60 * 60 * 1000 + 60_000);
    const pastBoundedRes = await resolveUserSession(appDb, boundedSess.rawToken, {
      now: pastBoundedAbs
    });
    assert.equal(pastBoundedRes.valid, false);
    if (!pastBoundedRes.valid) {
      assert.equal(pastBoundedRes.status, 'absolute_expired');
    }

    // 3. Atomic gap-free session rotation & logout revocation
    const rotated = await rotateUserSession(appDb, {
      userId: alice.userId,
      currentSessionId: createdSess.session.sessionId,
      userAgent: 'Stage8B2-Agent-Rotated',
      ipAddress: '198.51.100.6'
    });
    assert.ok(rotated);
    assert.notEqual(rotated.rawToken, createdSess.rawToken);
    assert.equal(rotated.session.absoluteExpiresAt, createdSess.session.absoluteExpiresAt);

    // Old token immediately revoked; new token valid
    const oldAfterRotate = await resolveUserSession(appDb, createdSess.rawToken);
    assert.equal(oldAfterRotate.valid, false);
    if (!oldAfterRotate.valid) assert.equal(oldAfterRotate.status, 'revoked');

    const newAfterRotate = await resolveUserSession(appDb, rotated.rawToken);
    assert.equal(newAfterRotate.valid, true);

    // Single revocation (logout), revokeAllUserSessions, and cleanup
    const s2 = await createUserSession(appDb, { userId: alice.userId });
    const s3 = await createUserSession(appDb, { userId: alice.userId });
    assert.equal(
      await revokeUserSession(appDb, {
        userId: alice.userId,
        sessionId: s2.session.sessionId
      }),
      true
    );
    assert.equal((await resolveUserSession(appDb, s2.rawToken)).valid, false);
    assert.equal(
      await revokeAllUserSessions(appDb, {
        userId: alice.userId,
        exceptSessionId: rotated.session.sessionId
      }),
      2
    );
    assert.equal((await resolveUserSession(appDb, s3.rawToken)).valid, false);
    assert.equal((await resolveUserSession(appDb, boundedSess.rawToken)).valid, false);
    assert.equal((await resolveUserSession(appDb, rotated.rawToken)).valid, true);

    // M-1 Adversarial tests 4 & 6: future cleanup cutoff CANNOT delete active sessions,
    // and cleanup strictly deletes expired/old-revoked rows in batches of <= 5,000.
    const activeBeforeCleanup = await resolveUserSession(appDb, rotated.rawToken, { touch: false });
    assert.equal(activeBeforeCleanup.valid, true);
    await cleanupUserOwnedSessions(appDb, {
      userId: alice.userId,
      olderThan: new Date(Date.now() + 30 * 86_400_000)
    });
    const cleanedSystemWithFutureCutoff = await cleanupExpiredSessionsSystem(
      appDb,
      new Date(Date.now() + 30 * 86_400_000)
    );
    // Revoked sessions whose revoked_at is already <= clock_timestamp() are cleaned cleanly,
    // while active unexpired sessions remain completely untouched!
    assert.ok(cleanedSystemWithFutureCutoff >= 0);
    const activeAfterFutureCleanup = await resolveUserSession(appDb, rotated.rawToken, {
      touch: false
    });
    assert.equal(activeAfterFutureCleanup.valid, true);

    // Seed 5,005 expired sessions directly as adminDb and verify 5,000-row batch bound
    await adminDb.query(
      `INSERT INTO auth_sessions (user_id, token_hash, created_at, expires_at, absolute_expires_at)
       SELECT $1, md5(g::text) || md5((g * 31)::text), NOW() - INTERVAL '3 days', NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day'
       FROM generate_series(1, 5005) AS g`,
      [alice.userId]
    );
    const batch1Sessions = await cleanupExpiredSessionsSystem(appDb, new Date());
    assert.equal(batch1Sessions, 5000);
    const batch2Sessions = await cleanupExpiredSessionsSystem(appDb, new Date());
    assert.equal(batch2Sessions, 5);
    assert.equal((await resolveUserSession(appDb, rotated.rawToken, { touch: false })).valid, true);

    // 4. Identity context & forged identity rejection + cross-tenant boundary
    process.env.STUDIOPULSE_API_TOKEN = 'machine-api-token-only';
    await assert.rejects(
      () =>
        resolveAuthenticatedIdentity(
          createMockReq({
            headers: {
              authorization: 'Bearer machine-api-token-only',
              'x-studiopulse-token': 'machine-api-token-only',
              'x-user-id': bob.userId,
              'x-request-id': bob.userId
            },
            query: { userId: bob.userId }
          }),
          { db: appDb }
        ),
      (err: Error & { code?: string; status?: number }) =>
        err.status === 401 && err.code === 'AUTH_SESSION_MISSING'
    );

    // L-2: Valid Alice cookie paired with forged x-user-id header is rejected by DEFAULT
    await assert.rejects(
      () =>
        resolveAuthenticatedIdentity(
          createMockReq({
            headers: {
              cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(rotated.rawToken)}`,
              'x-user-id': bob.userId
            }
          }),
          { db: appDb }
        ),
      (err: Error & { code?: string }) => err.code === 'FORGED_IDENTITY_REJECTED'
    );

    // Duplicate Cookie headers / duplicate session cookies rejected at auth context boundary
    await assert.rejects(
      () =>
        resolveAuthenticatedIdentity(
          createMockReq({
            headers: {
              cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(rotated.rawToken)}; ${SESSION_COOKIE_NAME}=forged`
            }
          }),
          { db: appDb }
        ),
      (err: Error & { status?: number; code?: string }) =>
        err.status === 400 && err.code === 'DUPLICATE_SESSION_COOKIE'
    );

    const spoofedObj = { userId: bob.userId, sessionId: rotated.session.sessionId };
    assert.throws(
      () => assertVerifiedUserIdentity(spoofedObj),
      (err: Error & { code?: string }) => err.code === 'FORGED_IDENTITY_REJECTED'
    );
    await assert.rejects(
      () =>
        runInAuthenticatedTenantTransaction(
          appDb,
          spoofedObj as never,
          async () => 'should-never-execute'
        ),
      (err: Error & { code?: string }) => err.code === 'FORGED_IDENTITY_REJECTED'
    );

    // Authentic identity runs strictly as Alice, is frozen + WeakSet-tracked, and cannot see Bob's private workspace/project
    const verifiedAlice = await resolveAuthenticatedIdentity(
      createMockReq({
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(rotated.rawToken)}`
        }
      }),
      { db: appDb }
    );
    assert.equal(verifiedAlice.userId, alice.userId);
    assert.equal(Object.isFrozen(verifiedAlice), true);

    // L-1 Adversarial test 16: Object spread / shallow clone / mutation invalidates verified identity
    const spreadForged = { ...verifiedAlice, userId: bob.userId };
    assert.equal(isVerifiedUserIdentity(spreadForged), false);
    assert.throws(
      () => assertVerifiedUserIdentity(spreadForged),
      (err: Error & { code?: string }) => err.code === 'FORGED_IDENTITY_REJECTED'
    );
    await assert.rejects(
      () =>
        runInAuthenticatedTenantTransaction(appDb, spreadForged as never, async () => 'forged'),
      (err: Error & { code?: string }) => err.code === 'FORGED_IDENTITY_REJECTED'
    );
    const clonedSameProps = Object.assign({}, verifiedAlice);
    assert.equal(isVerifiedUserIdentity(clonedSameProps), false);
    assert.throws(() => {
      (verifiedAlice as { userId: string }).userId = bob.userId;
    }, TypeError);

    const aliceProjects = await runInAuthenticatedTenantTransaction(appDb, verifiedAlice, (client) =>
      client.query<{ id: string }>('SELECT id FROM projects WHERE id = $1', [bob.projectId])
    );
    assert.equal(aliceProjects.rowCount, 0);

    // 5. Shared PostgreSQL rate limiter: buckets, PII digest, concurrency across separate pools, fail-closed
    const rlPrimary = new PostgresAuthRateLimiter(appDb);
    const rlPeer = new PostgresAuthRateLimiter(appDbPeer);

    // Verify no plaintext PII is persisted and studiopulse_app cannot query auth_rate_limit_events
    await assert.rejects(
      () => appDb.query('SELECT * FROM auth_rate_limit_events'),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    const customPolicy = { bucket: 'auth_login_account', limit: 5, windowMs: 60_000 };
    const raceResults = await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        (idx % 2 === 0 ? rlPrimary : rlPeer).consume(
          customPolicy,
          'Target.User@Example.com',
          `corr-rl-race-${idx}`
        )
      )
    );
    const allowedCount = raceResults.filter((r) => r.allowed).length;
    const blockedCount = raceResults.filter((r) => !r.allowed).length;
    assert.equal(allowedCount, 5, 'Exactly 5 concurrent attempts across two DB pools should pass');
    assert.equal(blockedCount, 10, 'Exactly 10 concurrent excess attempts should be rate-limited');
    assert.ok(raceResults.find((r) => !r.allowed)!.retryAfterSec >= 1);

    // Check auth_rate_limit_events holds ONLY hashed digests (zero plaintext email/IP)
    const expectedHash = hashRateLimitSubject('auth_login_account', 'Target.User@Example.com');
    const storedRows = await adminDb.query<{ subject_hash: string }>(
      "SELECT subject_hash FROM auth_rate_limit_events WHERE bucket = 'auth_login_account'"
    );
    assert.equal(storedRows.rowCount, 5);
    assert.ok(storedRows.rows.every((r) => r.subject_hash === expectedHash));

    // Enumeration-safe uniform checkAuthFlow across existing vs nonexistent email
    const flowNonexistent = await rlPrimary.checkAuthFlow({
      flow: 'password_reset',
      clientIp: '198.51.100.77',
      accountIdentifier: 'does-not-exist@example.com'
    });
    const flowExisting = await rlPrimary.checkAuthFlow({
      flow: 'password_reset',
      clientIp: '198.51.100.78',
      accountIdentifier: 'stage8b2-alice@example.com'
    });
    assert.equal(flowNonexistent.allowed, true);
    assert.equal(flowExisting.allowed, true);
    assert.equal(flowNonexistent.remaining, flowExisting.remaining);

    // Backend unavailability fails CLOSED safely (never allows unlimited auth traffic)
    const unavailableDb = new PostgresDatabase({ connectionString: undefined });
    const unavailableLimiter = new PostgresAuthRateLimiter(unavailableDb);
    const unavailableRes = await unavailableLimiter.consume(customPolicy, '198.51.100.1');
    assert.equal(unavailableRes.allowed, false);
    assert.equal(unavailableRes.failClosed, true);
    assert.ok(unavailableRes.retryAfterSec >= 1);

    // M-2 Adversarial test 8: Missing client IP does NOT collapse unrelated users into one shared bucket
    const noIpAccountOverrides = {
      ip: { bucket: 'auth_login_ip', limit: 2, windowMs: 60_000 },
      account: { bucket: 'auth_login_account', limit: 2, windowMs: 60_000 }
    };
    const aliceNoIp1 = await rlPrimary.checkAuthFlow({
      flow: 'login',
      clientIp: '',
      accountIdentifier: 'noip-alice@example.com',
      policyOverrides: noIpAccountOverrides
    });
    const aliceNoIp2 = await rlPrimary.checkAuthFlow({
      flow: 'login',
      clientIp: '',
      accountIdentifier: 'noip-alice@example.com',
      policyOverrides: noIpAccountOverrides
    });
    const aliceNoIpBlocked = await rlPrimary.checkAuthFlow({
      flow: 'login',
      clientIp: '',
      accountIdentifier: 'noip-alice@example.com',
      policyOverrides: noIpAccountOverrides
    });
    assert.equal(aliceNoIp1.allowed, true);
    assert.equal(aliceNoIp2.allowed, true);
    assert.equal(aliceNoIpBlocked.allowed, false);

    // Unrelated user with missing IP is NOT blocked by Alice's exhausted quota
    const bobNoIp1 = await rlPrimary.checkAuthFlow({
      flow: 'login',
      clientIp: '',
      accountIdentifier: 'noip-bob@example.com',
      policyOverrides: noIpAccountOverrides
    });
    assert.equal(bobNoIp1.allowed, true);

    // Missing both IP and account identifier fails closed cleanly
    const neitherSubject = await rlPrimary.checkAuthFlow({
      flow: 'login',
      clientIp: '',
      accountIdentifier: ''
    });
    assert.equal(neitherSubject.allowed, false);
    assert.equal(neitherSubject.failClosed, true);

    // M-1 Adversarial tests 5 & 6: future cutoff CANNOT delete active rate-limit windows;
    // bounded batch deletion enforces 5,000 rows per call on expired rate-limit events
    const activeRlCountBefore = Number(
      (await adminDb.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM auth_rate_limit_events')).rows[0].c
    );
    assert.ok(activeRlCountBefore > 0);
    const futurePruned = await rlPrimary.cleanupExpired(new Date(Date.now() + 120_000));
    assert.equal(futurePruned, 0, 'Future cutoff must not delete still-active rate limit windows');
    const activeRlCountAfterFuture = Number(
      (await adminDb.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM auth_rate_limit_events')).rows[0].c
    );
    assert.equal(activeRlCountAfterFuture, activeRlCountBefore);

    await adminDb.query(
      `INSERT INTO auth_rate_limit_events (bucket, subject_hash, created_at, expires_at)
       SELECT 'auth_login_ip', md5(g::text) || md5((g * 17)::text), NOW() - INTERVAL '2 hours', NOW() - INTERVAL '1 hour'
       FROM generate_series(1, 5005) AS g`
    );
    const rlBatch1 = await rlPrimary.cleanupExpired(new Date());
    assert.equal(rlBatch1, 5000);
    const rlBatch2 = await rlPrimary.cleanupExpired(new Date());
    assert.equal(rlBatch2, 5);

    // 6. Verify v1..v6 historical checksums, v7 checksum, clean v7 -> v6 -> v5 rollback & reapplication
    assert.equal(
      computeMigrationChecksum(POSTGRES_MIGRATIONS[0]),
      '914741bad3395981ef4c9269817bb97bf2b566a160d6997c9f1efb7ec9c66366'
    );
    assert.equal(
      computeMigrationChecksum(POSTGRES_MIGRATIONS[1]),
      '5110b0f06aa5e6cd2dae5465eef0578780a1214628775a343e78bf4076fe4ef3'
    );
    assert.equal(
      computeMigrationChecksum(POSTGRES_MIGRATIONS[2]),
      '9ed1406dcdb31c7d6edd2bf0957a61e223a81a1871b12eba7e4dadaf68be54f6'
    );
    assert.equal(
      computeMigrationChecksum(POSTGRES_MIGRATIONS[3]),
      '254d2496ae892848908cf73ca10ef44f108150853dbeb724a50c062093e4eca8'
    );
    assert.equal(
      computeMigrationChecksum(POSTGRES_MIGRATIONS[4]),
      '9c62587f78dcd63c162757fb5df4ead3ecfe05b3d10b5440d7a8a612b603775d'
    );
    assert.equal(
      computeMigrationChecksum(POSTGRES_MIGRATIONS[5]),
      '5edf5f9caa655d12936d90e28980e8a54b4774c58753b6a9e3f8f3512e94ad5f'
    );
    assert.equal(computeMigrationChecksum(POSTGRES_MIGRATIONS[6]).length, 64);

    // Verify studiopulse_app role security and v7 SECURITY DEFINER owners/grants
    const appRoleAttrs = await adminDb.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'studiopulse_app'"
    );
    assert.equal(appRoleAttrs.rows[0]?.rolsuper, false);
    assert.equal(appRoleAttrs.rows[0]?.rolbypassrls, false);

    const definerProcs = await adminDb.query<{
      proname: string;
      owner: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      pub_exec: boolean;
      app_exec: boolean;
    }>(
      `SELECT p.proname,
              r.rolname AS owner,
              p.prosecdef,
              p.proconfig,
              has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
              has_function_privilege('studiopulse_app', p.oid, 'EXECUTE') AS app_exec
       FROM pg_proc p
       JOIN pg_roles r ON r.oid = p.proowner
       WHERE p.proname IN ('sp_cleanup_auth_rate_limits', 'sp_cleanup_expired_auth_sessions')
       ORDER BY p.proname`
    );
    assert.equal(definerProcs.rowCount, 2);
    for (const proc of definerProcs.rows) {
      assert.equal(proc.owner, 'studiopulse_auth_definer');
      assert.equal(proc.prosecdef, true);
      assert.ok(proc.proconfig?.includes('search_path=pg_catalog, public'));
      assert.equal(proc.pub_exec, false);
      assert.equal(proc.app_exec, true);
    }

    // Rollback latest -> v7 -> v6 -> v5, then reapply -> latest
    const rb7 = await rollbackPostgresMigrations(migratorDb, 7);
    assert.deepEqual(rb7.rolledBackVersions, [10, 9, 8]);
    assert.equal((await getPostgresMigrationStatus(migratorDb)).currentVersion, 7);

    const rb6 = await rollbackPostgresMigrations(migratorDb, 6);
    assert.deepEqual(rb6.rolledBackVersions, [7]);
    assert.equal((await getPostgresMigrationStatus(migratorDb)).currentVersion, 6);

    const rb5 = await rollbackPostgresMigrations(migratorDb, 5);
    assert.deepEqual(rb5.rolledBackVersions, [6]);
    const rlTableReg = await adminDb.query<{ reg: string | null }>(
      "SELECT to_regclass('public.auth_rate_limit_events')::text AS reg"
    );
    assert.equal(rlTableReg.rows[0]?.reg, null);

    const reapply = await runPostgresMigrations(migratorDb);
    assert.deepEqual(reapply.appliedVersions, [6, 7, 8, 9, 10]);
    assert.equal((await getPostgresMigrationStatus(migratorDb)).currentVersion, POSTGRES_MIGRATIONS.length);
    const grantBlockReapply = POSTGRES_ROLE_PROVISIONING_SQL.slice(
      POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
    );
    await adminDb.query(grantBlockReapply);
  });
});
