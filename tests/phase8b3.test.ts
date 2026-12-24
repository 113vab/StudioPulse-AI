import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createServer } from 'vite';

import registerHandler from '../api/auth/register.ts';
import loginHandler from '../api/auth/login.ts';
import logoutHandler from '../api/auth/logout.ts';
import meHandler from '../api/auth/me.ts';
import csrfHandler from '../api/auth/csrf.ts';
import verifyRequestHandler from '../api/auth/verify-email/request.ts';
import verifyConfirmHandler from '../api/auth/verify-email/confirm.ts';
import resetRequestHandler from '../api/auth/password-reset/request.ts';
import resetConfirmHandler from '../api/auth/password-reset/confirm.ts';
import revokeSessionsHandler from '../api/auth/sessions/revoke.ts';
import { studioPulseLocalApiPlugin } from '../api/_dev/viteApiMiddleware.ts';
import { PostgresDatabase, resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import { acceptWorkspaceInvitation } from '../api/_core/db/postgresIdentity.ts';
import {
  POSTGRES_ROLE_PROVISIONING_SQL,
  runPostgresMigrations
} from '../api/_core/db/postgresMigrations.ts';
import { hashPassword } from '../api/_core/auth/password.ts';
import { hashSessionToken } from '../api/_core/auth/sessions.ts';
import {
  clearDevEmailOutbox,
  EmailDeliveryError,
  getDevEmailOutbox,
  ResendEmailProvider,
  resolveAuthEmailProvider
} from '../api/_core/email/emailProvider.ts';
import {
  resetObservabilityForTests,
  setStructuredLogSink,
  type StructuredLogEntry
} from '../api/_core/observability/logger.ts';
import {
  HOST_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME
} from '../api/_core/security/httpSecurity.ts';

const execFileAsync = promisify(execFile);

interface EphemeralPgCluster {
  port: number;
  dataDir: string;
  process: ChildProcess;
  adminUrl: string;
  migratorUrl: string;
  appUrl: string;
  stop: () => Promise<void>;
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
      await fs.access(path.join(dir, `postgres${ext}`));
      return dir;
    } catch {
      // Try next binary location
    }
  }
  throw new Error('PostgreSQL binaries (initdb/postgres) were not found.');
}

async function startThreeRolePostgresCluster(): Promise<EphemeralPgCluster> {
  const binDir = await resolvePostgresBinDir();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const initdbBin = path.join(binDir, `initdb${ext}`);
  const postgresBin = path.join(binDir, `postgres${ext}`);

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-pg8b3-'));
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

  await bootstrapAdmin.query('CREATE DATABASE studiopulse_test');
  await bootstrapAdmin.close();

  const adminDb = new PostgresDatabase({
    connectionString: `postgresql://postgres@127.0.0.1:${port}/studiopulse_test`,
    sslMode: 'disable'
  });

  const roleSetupSql = POSTGRES_ROLE_PROVISIONING_SQL.slice(
    0,
    POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
  )
    .replace('REPLACE_WITH_MIGRATOR_SECRET', 'migrator_8b3_pass')
    .replace('REPLACE_WITH_APP_SECRET', 'app_8b3_pass');

  await adminDb.query(roleSetupSql);
  await adminDb.query('ALTER SCHEMA public OWNER TO studiopulse_migrator');
  await adminDb.close();

  return {
    port,
    dataDir,
    process: pgProc,
    adminUrl: `postgresql://postgres@127.0.0.1:${port}/studiopulse_test`,
    migratorUrl: `postgresql://studiopulse_migrator:migrator_8b3_pass@127.0.0.1:${port}/studiopulse_test`,
    appUrl: `postgresql://studiopulse_app:app_8b3_pass@127.0.0.1:${port}/studiopulse_test`,
    async stop() {
      if (pgProc.exitCode === null) {
        pgProc.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (pgProc.exitCode === null) pgProc.kill('SIGKILL');
            resolve();
          }, 5000);
          pgProc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

function createMockReq(overrides: {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[]>;
  body?: unknown;
  query?: Record<string, string | string[]>;
  remoteAddress?: string;
} = {}): VercelRequest {
  return {
    method: overrides.method ?? 'POST',
    url: overrides.url ?? '/api/auth/login',
    headers: {
      host: 'app.studiopulse.test',
      ...(overrides.headers ?? {})
    },
    query: overrides.query ?? {},
    body: overrides.body ?? {},
    socket: {
      remoteAddress: overrides.remoteAddress ?? '198.51.100.10'
    } as VercelRequest['socket']
  } as unknown as VercelRequest;
}

function createMockRes() {
  let statusCode = 200;
  let parsedBody: Record<string, unknown> = {};
  const headers = new Map<string, string | string[]>();

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    json(data: unknown) {
      parsedBody = (data ?? {}) as Record<string, unknown>;
      return res;
    },
    send(data: unknown) {
      if (typeof data === 'string') {
        try {
          parsedBody = JSON.parse(data) as Record<string, unknown>;
        } catch {
          parsedBody = { raw: data };
        }
      } else {
        parsedBody = (data ?? {}) as Record<string, unknown>;
      }
      return res;
    }
  } as unknown as VercelResponse;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => parsedBody,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    extractSessionCookie(): string | undefined {
      const setCookie = headers.get('set-cookie');
      const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      if (!raw) return undefined;
      return raw.split(';')[0];
    }
  };
}

function extractCookiePair(setCookieHeader: string | null): string | undefined {
  if (!setCookieHeader) return undefined;
  return setCookieHeader.split(';')[0]?.trim() || undefined;
}

describe('Phase 8B — Stage 8B.3: Authentication HTTP API Implementation', () => {
  let cluster: EphemeralPgCluster;
  let adminDb: PostgresDatabase;
  let migratorDb: PostgresDatabase;
  let appDb: PostgresDatabase;

  const savedEnv: Record<string, string | undefined> = {};

  function rememberAndSetEnv(updates: Record<string, string | undefined>): void {
    for (const [k, v] of Object.entries(updates)) {
      if (!(k in savedEnv)) {
        savedEnv[k] = process.env[k];
      }
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  before(async () => {
    cluster = await startThreeRolePostgresCluster();
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    migratorDb = new PostgresDatabase({ connectionString: cluster.migratorUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });

    const mig = await runPostgresMigrations(migratorDb, { correlationId: 'req-8b3-init' });
    assert.deepEqual(mig.appliedVersions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const grantBlock = POSTGRES_ROLE_PROVISIONING_SQL.slice(
      POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
    );
    await adminDb.query(grantBlock);

    rememberAndSetEnv({
      DATABASE_URL: cluster.appUrl,
      PG_SSL: 'disable',
      NODE_ENV: 'test',
      ALLOW_UNVERIFIED_PERSONAL_LOGIN: 'true', // exercise legacy unverified-user permissions
      CSRF_SECRET: 'phase8b3-test-csrf-signing-secret-at-least-32-chars',
      AUTH_RATE_LIMIT_PEPPER: 'phase8b3-test-rate-limit-pepper-at-least-32-chars',
      TRUST_PROXY: 'false'
    });
    await resetGlobalPostgresDbForTests();
    clearDevEmailOutbox();
  });

  after(async () => {
    clearDevEmailOutbox();
    resetObservabilityForTests();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await resetGlobalPostgresDbForTests();
    await appDb?.close().catch(() => undefined);
    await migratorDb?.close().catch(() => undefined);
    await adminDb?.close().catch(() => undefined);
    await cluster?.stop();
  });

  it('[Unit] enforces email provider abstraction (Resend adapter mock, dev outbox, production fail-closed) and DB fail-closed behavior', async () => {
    clearDevEmailOutbox();
    const capturedLogs: StructuredLogEntry[] = [];
    setStructuredLogSink((entry) => capturedLogs.push(entry));

    try {
      // 1. Test environment uses DevOutboxEmailProvider (never outbound network even if RESEND_API_KEY exists)
      const prevResend = process.env.RESEND_API_KEY;
      const prevFrom = process.env.EMAIL_FROM;
      const prevNodeEnv = process.env.NODE_ENV;
      const prevDbUrl = process.env.DATABASE_URL;

      try {
        process.env.NODE_ENV = 'test';
        process.env.RESEND_API_KEY = 're_test_key_should_not_send_in_tests';
        process.env.EMAIL_FROM = 'StudioPulse <no-reply@studiopulse.test>';
        const testProvider = resolveAuthEmailProvider();
        assert.equal(testProvider.name, 'dev_outbox');

        const devSend = await testProvider.sendVerificationEmail({
          to: 'unit@studiopulse.test',
          displayName: 'Unit Tester',
          rawToken: 'secret-verify-token-never-logged-123456',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          correlationId: 'corr-unit-email-1'
        });
        assert.equal(devSend.provider, 'dev_outbox');
        assert.equal(getDevEmailOutbox().length, 1);
        assert.ok(
          !JSON.stringify(capturedLogs).includes('secret-verify-token-never-logged-123456'),
          'Dev outbox telemetry must never log raw verification token'
        );

        // 2. ResendEmailProvider dispatches expected JSON payload & fails on non-2xx
        const resendCalls: Array<{ url: string; init: RequestInit }> = [];
        const okResend = new ResendEmailProvider({
          apiKey: 're_live_mock_1234567890',
          fromEmail: 'StudioPulse <auth@studiopulse.test>',
          fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
            resendCalls.push({ url: String(url), init: init ?? {} });
            return new Response(JSON.stringify({ id: 'resend-msg-42' }), { status: 200 });
          }) as typeof fetch
        });
        const rOut = await okResend.sendPasswordResetEmail({
          to: 'alice@example.com',
          displayName: 'Alice',
          rawToken: 'reset-secret-token-xyz-123456',
          expiresAt: '2026-12-31T00:00:00.000Z'
        });
        assert.equal(rOut.provider, 'resend');
        assert.equal(rOut.messageId, 'resend-msg-42');
        assert.equal(resendCalls[0]?.url, 'https://api.resend.com/emails');
        assert.ok(String((resendCalls[0]?.init.headers as Record<string, string>)?.Authorization).startsWith('Bearer '));
        assert.ok(!JSON.stringify(capturedLogs).includes('reset-secret-token-xyz-123456'));

        const failingResend = new ResendEmailProvider({
          apiKey: 're_live_mock_1234567890',
          fromEmail: 'StudioPulse <auth@studiopulse.test>',
          fetchImpl: (async () => new Response('rate limited', { status: 429 })) as typeof fetch
        });
        await assert.rejects(
          () =>
            failingResend.sendVerificationEmail({
              to: 'fail@example.com',
              displayName: 'Fail',
              rawToken: 'tok-fail-1234',
              expiresAt: '2026-12-31T00:00:00.000Z'
            }),
          (err: Error) => err instanceof EmailDeliveryError && err.code === 'EMAIL_DELIVERY_FAILED'
        );

        // 3. Production without Resend config fails CLOSED (never silently reports delivery success)
        process.env.NODE_ENV = 'production';
        delete process.env.RESEND_API_KEY;
        delete process.env.EMAIL_FROM;
        const prodUnconfigured = resolveAuthEmailProvider();
        assert.equal(prodUnconfigured.name, 'unconfigured');
        assert.equal(prodUnconfigured.isConfigured(), false);

        const regFailRes = createMockRes();
        await registerHandler(
          createMockReq({
            url: '/api/auth/register',
            body: {
              email: 'prod-unconfigured@example.com',
              password: 'Production-Passphrase-2026!'
            }
          }),
          regFailRes.res
        );
        assert.equal(regFailRes.getStatus(), 503);
        assert.equal(
          (regFailRes.getBody().error as { code: string }).code,
          'EMAIL_PROVIDER_NOT_CONFIGURED'
        );

        // 4. Production without PostgreSQL configured fails CLOSED (no SQLite/memory fallback)
        delete process.env.DATABASE_URL;
        await resetGlobalPostgresDbForTests();
        const loginNoDbRes = createMockRes();
        await loginHandler(
          createMockReq({
            url: '/api/auth/login',
            body: { email: 'alice@example.com', password: 'Password-123456!' }
          }),
          loginNoDbRes.res
        );
        assert.equal(loginNoDbRes.getStatus(), 503);
        assert.equal(
          (loginNoDbRes.getBody().error as { code: string }).code,
          'AUTH_BACKEND_UNAVAILABLE'
        );
      } finally {
        if (prevResend === undefined) delete process.env.RESEND_API_KEY;
        else process.env.RESEND_API_KEY = prevResend;
        if (prevFrom === undefined) delete process.env.EMAIL_FROM;
        else process.env.EMAIL_FROM = prevFrom;
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = prevDbUrl;
        await resetGlobalPostgresDbForTests();
      }
    } finally {
      setStructuredLogSink(null);
    }
  });

  it('[Local Real-PostgreSQL] enforces full Stage 8B.3 auth endpoints, CSRF, enumeration resistance, lockout controls, unverified invite block & restricted role invariants', async () => {
    clearDevEmailOutbox();

    // Confirm studiopulse_app role remains NOSUPERUSER NOBYPASSRLS
    const roleCheck = await adminDb.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'studiopulse_app'"
    );
    assert.equal(roleCheck.rows[0]?.rolsuper, false);
    assert.equal(roleCheck.rows[0]?.rolbypassrls, false);

    // 1. POST /api/auth/register — uniform 202 response, atomic personal provisioning, email queued to dev outbox
    const regAliceRes = createMockRes();
    await registerHandler(
      createMockReq({
        url: '/api/auth/register',
        remoteAddress: '203.0.113.10',
        body: {
          email: '  Alice.Phase8B3@Example.COM  ',
          displayName: 'Alice 8B3',
          password: 'Alice-Strong-Password-2026!'
        }
      }),
      regAliceRes.res
    );
    assert.equal(regAliceRes.getStatus(), 202);
    assert.equal(regAliceRes.getBody().accepted, true);
    assert.equal(regAliceRes.getHeader('set-cookie'), undefined);
    const regJson = JSON.stringify(regAliceRes.getBody());
    assert.ok(!regJson.includes('passwordHash') && !regJson.includes('tokenHash'));

    // Verification token stored hashed in PG and delivered cleanly to DevOutbox
    const outboxAfterReg = getDevEmailOutbox();
    assert.equal(outboxAfterReg.length, 1);
    assert.equal(outboxAfterReg[0].kind, 'verify_email');
    assert.equal(outboxAfterReg[0].to, 'alice.phase8b3@example.com');
    const initialVerifyToken = outboxAfterReg[0].rawToken;

    // Duplicate registration returns identical uniform 202 shape without leaking existence or creating duplicate row
    const regDupRes = createMockRes();
    await registerHandler(
      createMockReq({
        url: '/api/auth/register',
        remoteAddress: '203.0.113.11',
        body: {
          email: 'alice.phase8b3@example.com',
          displayName: 'Duplicate Alice',
          password: 'Different-Password-2026!'
        }
      }),
      regDupRes.res
    );
    assert.equal(regDupRes.getStatus(), 202);
    assert.deepEqual({ ...regDupRes.getBody(), challenge: null }, { ...regAliceRes.getBody(), challenge: null });
    assert.equal(regDupRes.getHeader('set-cookie'), undefined);
    assert.equal(getDevEmailOutbox().length, 1, 'Duplicate registration must not send duplicate email');

    // 2. Unverified account MAY log in and receives emailVerified: false
    const loginUnverifiedRes = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '203.0.113.10',
        body: {
          email: 'ALICE.PHASE8B3@example.com',
          password: 'Alice-Strong-Password-2026!'
        }
      }),
      loginUnverifiedRes.res
    );
    assert.equal(loginUnverifiedRes.getStatus(), 200);
    const loginBody = loginUnverifiedRes.getBody() as {
      authenticated: boolean;
      user: { userId: string; email: string; displayName: string; emailVerified: boolean; accountStatus: string };
      session: { sessionId: string };
      csrfToken: string;
    };
    assert.equal(loginBody.authenticated, true);
    assert.equal(loginBody.user.email, 'alice.phase8b3@example.com');
    assert.equal(loginBody.user.emailVerified, false);
    assert.ok(loginBody.csrfToken.length > 20);
    assert.ok(!JSON.stringify(loginBody).includes('passwordHash'));
    assert.ok(!JSON.stringify(loginBody).includes('tokenHash'));

    const aliceCookie = loginUnverifiedRes.extractSessionCookie();
    assert.ok(aliceCookie && aliceCookie.startsWith(`${SESSION_COOKIE_NAME}=`));

    // Verify unverified Alice CANNOT accept shared workspace invitations (DB invariant check)
    // Register Bob as owner of a shared workspace and invite alice.phase8b3@example.com
    const bobHash = await hashPassword('Bob-Strong-Password-2026!');
    const bobReg = await adminDb.query<{ user_id: string }>(
      `SELECT user_id FROM sp_register_user_with_personal_workspace($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        'bob.owner@example.com',
        'Bob Owner',
        bobHash,
        'Bob Personal',
        `bob-p-${crypto.randomBytes(4).toString('hex')}`,
        'Bob Project',
        `bob-proj-${crypto.randomBytes(4).toString('hex')}`,
        hashSessionToken('bob-ver-raw'),
        new Date(Date.now() + 3600_000).toISOString()
      ]
    );
    const bobId = bobReg.rows[0].user_id;
    const sharedWs = await appDb.withTenantTransaction({ userId: bobId }, async (c) => {
      const wsRes = await c.query<{ id: string }>(
        `INSERT INTO workspaces (name, slug, workspace_type, created_by_user_id)
         VALUES ('Bob Shared Team', $1, 'shared', $2) RETURNING id`,
        [`bob-shared-${crypto.randomBytes(4).toString('hex')}`, bobId]
      );
      await c.query(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
         VALUES ($1, $2, 'OWNER', $2)`,
        [wsRes.rows[0].id, bobId]
      );
      const invRawTok = 'invite-raw-token-' + crypto.randomBytes(16).toString('hex');
      await c.query(
        `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
         VALUES ($1, 'alice.phase8b3@example.com', 'ANALYST', $2, $3, NOW() + INTERVAL '2 days')`,
        [wsRes.rows[0].id, hashSessionToken(invRawTok), bobId]
      );
      return { workspaceId: wsRes.rows[0].id, invTokenHash: hashSessionToken(invRawTok) };
    });

    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: loginBody.user.userId }, (c) =>
          acceptWorkspaceInvitation(c, sharedWs.invTokenHash)
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // 3. Reject wrong login password & non-existent email uniformly with 401 INVALID_CREDENTIALS
    const badPwRes = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '203.0.113.12',
        body: { email: 'alice.phase8b3@example.com', password: 'WrongPassword123!' }
      }),
      badPwRes.res
    );
    const unknownEmailRes = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '203.0.113.13',
        body: { email: 'nobody-here@example.com', password: 'WrongPassword123!' }
      }),
      unknownEmailRes.res
    );
    assert.equal(badPwRes.getStatus(), 401);
    assert.equal(unknownEmailRes.getStatus(), 401);
    assert.equal((badPwRes.getBody().error as { code: string }).code, 'INVALID_CREDENTIALS');
    assert.equal((unknownEmailRes.getBody().error as { code: string }).code, 'INVALID_CREDENTIALS');

    // 4. GET /api/auth/me & GET /api/auth/csrf + forged/spoofed auth rejection
    const meRes = createMockRes();
    await meHandler(
      createMockReq({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: aliceCookie }
      }),
      meRes.res
    );
    assert.equal(meRes.getStatus(), 200);
    assert.equal((meRes.getBody().user as { emailVerified: boolean }).emailVerified, false);

    // Reject forged X-User-Id even alongside valid cookie
    const forgedMeRes = createMockRes();
    await meHandler(
      createMockReq({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: aliceCookie, 'x-user-id': bobId }
      }),
      forgedMeRes.res
    );
    assert.equal(forgedMeRes.getStatus(), 401);
    assert.equal((forgedMeRes.getBody().error as { code: string }).code, 'FORGED_IDENTITY_REJECTED');

    // Reject legacy machine API token as user identity
    process.env.STUDIOPULSE_API_TOKEN = 'legacy-machine-token-secret';
    const machineMeRes = createMockRes();
    await meHandler(
      createMockReq({
        method: 'GET',
        url: '/api/auth/me',
        headers: {
          authorization: 'Bearer legacy-machine-token-secret',
          'x-studiopulse-token': 'legacy-machine-token-secret',
          'x-request-id': bobId
        }
      }),
      machineMeRes.res
    );
    assert.equal(machineMeRes.getStatus(), 401);
    assert.equal((machineMeRes.getBody().error as { code: string }).code, 'AUTH_SESSION_MISSING');
    delete process.env.STUDIOPULSE_API_TOKEN;

    const csrfRes = createMockRes();
    await csrfHandler(
      createMockReq({
        method: 'GET',
        url: '/api/auth/csrf',
        headers: { cookie: aliceCookie }
      }),
      csrfRes.res
    );
    assert.equal(csrfRes.getStatus(), 200);
    const freshCsrf = String(csrfRes.getBody().csrfToken);

    // 5. Email verification request (cookie + CSRF enforced) & confirm (single-use)
    const verifyReqNoCsrf = createMockRes();
    await verifyRequestHandler(
      createMockReq({
        url: '/api/auth/verify-email/request',
        headers: {
          origin: 'https://app.studiopulse.test',
          cookie: aliceCookie
        }
      }),
      verifyReqNoCsrf.res
    );
    assert.equal(verifyReqNoCsrf.getStatus(), 403);
    assert.equal((verifyReqNoCsrf.getBody().error as { code: string }).code, 'CSRF_TOKEN_MISSING');

    const verifyReqOk = createMockRes();
    await verifyRequestHandler(
      createMockReq({
        url: '/api/auth/verify-email/request',
        headers: {
          origin: 'https://app.studiopulse.test',
          cookie: aliceCookie,
          'x-csrf-token': freshCsrf
        }
      }),
      verifyReqOk.res
    );
    assert.equal(verifyReqOk.getStatus(), 202);
    const outboxAfterResend = getDevEmailOutbox();
    assert.equal(outboxAfterResend.length, 2);
    const secondVerifyToken = outboxAfterResend[1].rawToken;

    // Initial verification token was superseded when second verification token was requested
    const confirmSuperseded = createMockRes();
    await verifyConfirmHandler(
      createMockReq({
        url: '/api/auth/verify-email/confirm',
        body: { token: initialVerifyToken }
      }),
      confirmSuperseded.res
    );
    assert.equal(confirmSuperseded.getStatus(), 400);

    // Valid token confirms verification, single-use prevents replay
    const confirmOk = createMockRes();
    await verifyConfirmHandler(
      createMockReq({
        url: '/api/auth/verify-email/confirm',
        body: { token: secondVerifyToken }
      }),
      confirmOk.res
    );
    assert.equal(confirmOk.getStatus(), 200);
    assert.equal(confirmOk.getBody().emailVerified, true);

    const confirmReplay = createMockRes();
    await verifyConfirmHandler(
      createMockReq({
        url: '/api/auth/verify-email/confirm',
        body: { token: secondVerifyToken }
      }),
      confirmReplay.res
    );
    assert.equal(confirmReplay.getStatus(), 400);

    // /api/auth/me now reflects verified status, and workspace invitation acceptance succeeds
    const meVerifiedRes = createMockRes();
    await meHandler(
      createMockReq({ method: 'GET', url: '/api/auth/me', headers: { cookie: aliceCookie } }),
      meVerifiedRes.res
    );
    assert.equal((meVerifiedRes.getBody().user as { emailVerified: boolean }).emailVerified, true);

    const acceptedInvite = await appDb.withTenantTransaction({ userId: loginBody.user.userId }, (c) =>
      acceptWorkspaceInvitation(c, sharedWs.invTokenHash)
    );
    assert.equal(acceptedInvite.workspaceId, sharedWs.workspaceId);

    // 6. Create second Alice session, test /api/auth/sessions/revoke cross-user isolation + mode='others'
    const secondLogin = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '203.0.113.10',
        body: { email: 'alice.phase8b3@example.com', password: 'Alice-Strong-Password-2026!' }
      }),
      secondLogin.res
    );
    const aliceSecondCookie = secondLogin.extractSessionCookie()!;
    const aliceSecondCsrf = String(secondLogin.getBody().csrfToken);

    // Create a real session for Bob to attempt cross-user revocation
    const bobLogin = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '203.0.113.50',
        body: { email: 'bob.owner@example.com', password: 'Bob-Strong-Password-2026!' }
      }),
      bobLogin.res
    );
    const bobSessionId = (bobLogin.getBody().session as { sessionId: string }).sessionId;
    const bobCookie = bobLogin.extractSessionCookie()!;

    // Alice tries to revoke Bob's session UUID -> RLS prevents revocation
    const crossRevoke = createMockRes();
    await revokeSessionsHandler(
      createMockReq({
        url: '/api/auth/sessions/revoke',
        headers: {
          origin: 'https://app.studiopulse.test',
          cookie: aliceSecondCookie,
          'x-csrf-token': aliceSecondCsrf
        },
        body: { sessionId: bobSessionId }
      }),
      crossRevoke.res
    );
    assert.equal(crossRevoke.getStatus(), 200);
    assert.equal(crossRevoke.getBody().revokedCount, 0);

    // Bob's session remains active
    const bobStillActive = createMockRes();
    await meHandler(
      createMockReq({ method: 'GET', url: '/api/auth/me', headers: { cookie: bobCookie } }),
      bobStillActive.res
    );
    assert.equal(bobStillActive.getStatus(), 200);

    // Alice revokes her 'others' sessions -> first session revoked, second remains valid
    const revokeOthers = createMockRes();
    await revokeSessionsHandler(
      createMockReq({
        url: '/api/auth/sessions/revoke',
        headers: {
          origin: 'https://app.studiopulse.test',
          cookie: aliceSecondCookie,
          'x-csrf-token': aliceSecondCsrf
        },
        body: { mode: 'others' }
      }),
      revokeOthers.res
    );
    assert.equal(revokeOthers.getStatus(), 200);
    assert.equal(revokeOthers.getBody().revokedCount, 1);

    const oldAliceMe = createMockRes();
    await meHandler(
      createMockReq({ method: 'GET', url: '/api/auth/me', headers: { cookie: aliceCookie } }),
      oldAliceMe.res
    );
    assert.equal(oldAliceMe.getStatus(), 401);
    assert.equal((oldAliceMe.getBody().error as { code: string }).code, 'AUTH_SESSION_REVOKED');

    // 7. Password reset request (enumeration safe), weak password does not burn token,
    //    reset revokes ALL active sessions, single-use enforced
    clearDevEmailOutbox();
    const resetMissingRes = createMockRes();
    await resetRequestHandler(
      createMockReq({
        url: '/api/auth/password-reset/request',
        remoteAddress: '203.0.113.20',
        body: { email: 'nonexistent-reset@example.com' }
      }),
      resetMissingRes.res
    );
    const resetAliceRes = createMockRes();
    await resetRequestHandler(
      createMockReq({
        url: '/api/auth/password-reset/request',
        remoteAddress: '203.0.113.21',
        body: { email: 'alice.phase8b3@example.com' }
      }),
      resetAliceRes.res
    );
    assert.equal(resetMissingRes.getStatus(), 202);
    assert.equal(resetAliceRes.getStatus(), 202);
    assert.deepEqual({ ...resetMissingRes.getBody(), challenge: null }, { ...resetAliceRes.getBody(), challenge: null });

    const resetOutbox = getDevEmailOutbox();
    assert.equal(resetOutbox.length, 1);
    assert.equal(resetOutbox[0].kind, 'password_reset');
    const resetRawToken = resetOutbox[0].rawToken;

    // Weak password rejected without burning reset token
    const weakResetConfirm = createMockRes();
    await resetConfirmHandler(
      createMockReq({
        url: '/api/auth/password-reset/confirm',
        remoteAddress: '203.0.113.22',
        body: { token: resetRawToken, newPassword: 'short' }
      }),
      weakResetConfirm.res
    );
    assert.equal(weakResetConfirm.getStatus(), 400);
    assert.equal((weakResetConfirm.getBody().error as { code: string }).code, 'PASSWORD_TOO_SHORT');

    // Valid reset completes and revokes Alice's remaining active session
    const confirmResetRes = createMockRes();
    await resetConfirmHandler(
      createMockReq({
        url: '/api/auth/password-reset/confirm',
        remoteAddress: '203.0.113.22',
        body: { token: resetRawToken, newPassword: 'Alice-BrandNew-Password-2026!' }
      }),
      confirmResetRes.res
    );
    assert.equal(confirmResetRes.getStatus(), 200);
    assert.equal(confirmResetRes.getBody().resetCompleted, true);
    assert.equal(confirmResetRes.getBody().sessionsRevoked, 1);

    // Reusing reset token fails
    const replayResetRes = createMockRes();
    await resetConfirmHandler(
      createMockReq({
        url: '/api/auth/password-reset/confirm',
        remoteAddress: '203.0.113.22',
        body: { token: resetRawToken, newPassword: 'Another-Valid-Password-2026!' }
      }),
      replayResetRes.res
    );
    assert.equal(replayResetRes.getStatus(), 400);

    // Alice's second session is now revoked
    const afterResetMe = createMockRes();
    await meHandler(
      createMockReq({ method: 'GET', url: '/api/auth/me', headers: { cookie: aliceSecondCookie } }),
      afterResetMe.res
    );
    assert.equal(afterResetMe.getStatus(), 401);
    assert.equal((afterResetMe.getBody().error as { code: string }).code, 'AUTH_SESSION_REVOKED');

    // Old password rejected, new password succeeds
    const oldPwLogin = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '203.0.113.23',
        body: { email: 'alice.phase8b3@example.com', password: 'Alice-Strong-Password-2026!' }
      }),
      oldPwLogin.res
    );
    assert.equal(oldPwLogin.getStatus(), 401);

    const newPwLogin = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '203.0.113.23',
        body: { email: 'alice.phase8b3@example.com', password: 'Alice-BrandNew-Password-2026!' }
      }),
      newPwLogin.res
    );
    assert.equal(newPwLogin.getStatus(), 200);
    const aliceNewCookie = newPwLogin.extractSessionCookie()!;
    const aliceNewCsrf = String(newPwLogin.getBody().csrfToken);

    // 8. Logout rejects cross-origin & missing CSRF; valid CSRF revokes and clears cookie
    const logoutWrongOrigin = createMockRes();
    await logoutHandler(
      createMockReq({
        url: '/api/auth/logout',
        headers: {
          origin: 'https://evil-attacker.test',
          cookie: aliceNewCookie,
          'x-csrf-token': aliceNewCsrf
        }
      }),
      logoutWrongOrigin.res
    );
    assert.equal(logoutWrongOrigin.getStatus(), 403);

    const logoutOk = createMockRes();
    await logoutHandler(
      createMockReq({
        url: '/api/auth/logout',
        headers: {
          origin: 'https://app.studiopulse.test',
          cookie: aliceNewCookie,
          'x-csrf-token': aliceNewCsrf
        }
      }),
      logoutOk.res
    );
    assert.equal(logoutOk.getStatus(), 200);
    assert.ok(String(logoutOk.getHeader('set-cookie')).includes('Max-Age=0'));

    // 9. Distributed targeted account-lockout mitigation: attacker exhausting two foreign IPs
    //    triggers step-up/backoff headers without locking out Alice's own clean IP
    for (let i = 0; i < 6; i += 1) {
      const bot1Res = createMockRes();
      await loginHandler(
        createMockReq({
          url: '/api/auth/login',
          remoteAddress: '198.51.100.201',
          body: { email: 'alice.phase8b3@example.com', password: 'WrongPassword123!' }
        }),
        bot1Res.res
      );
      if (i < 5) assert.equal(bot1Res.getStatus(), 401);
      else {
        assert.equal(bot1Res.getStatus(), 429);
        assert.ok(Number(bot1Res.getHeader('retry-after')) >= 2);
      }
    }
    for (let i = 0; i < 6; i += 1) {
      const bot2Res = createMockRes();
      await loginHandler(
        createMockReq({
          url: '/api/auth/login',
          remoteAddress: '198.51.100.202',
          body: { email: 'alice.phase8b3@example.com', password: 'WrongPassword123!' }
        }),
        bot2Res.res
      );
      if (i < 5) assert.equal(bot2Res.getStatus(), 401);
      else assert.equal(bot2Res.getStatus(), 429);
    }

    // Legitimate Alice from clean IP 192.0.2.50 still succeeds even while bots are blocked,
    // receiving step-up advisory and progressive backoff headers
    const aliceCleanIpLogin = createMockRes();
    await loginHandler(
      createMockReq({
        url: '/api/auth/login',
        remoteAddress: '192.0.2.50',
        body: { email: 'alice.phase8b3@example.com', password: 'Alice-BrandNew-Password-2026!' }
      }),
      aliceCleanIpLogin.res
    );
    assert.equal(aliceCleanIpLogin.getStatus(), 200);
    assert.equal(aliceCleanIpLogin.getHeader('x-auth-stepup'), 'recommended');
    assert.ok(Number(aliceCleanIpLogin.getHeader('x-auth-backoff-ms')) > 0);

    // 10. Production HTTPS session uses __Host-sp_session with Secure, Path=/, HttpOnly, SameSite=Lax, no Domain
    const prevNodeEnv = process.env.NODE_ENV;
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      process.env.NODE_ENV = 'production';
      process.env.TRUST_PROXY = 'true';
      const httpsLoginRes = createMockRes();
      await loginHandler(
        createMockReq({
          url: '/api/auth/login',
          remoteAddress: '10.0.0.5',
          headers: {
            host: 'app.studiopulse.test',
            origin: 'https://app.studiopulse.test',
            'x-forwarded-proto': 'https',
            'x-forwarded-for': '192.0.2.88'
          },
          body: { email: 'alice.phase8b3@example.com', password: 'Alice-BrandNew-Password-2026!' }
        }),
        httpsLoginRes.res
      );
      assert.equal(httpsLoginRes.getStatus(), 200);
      const prodCookie = String(httpsLoginRes.getHeader('set-cookie'));
      assert.ok(prodCookie.startsWith(`${HOST_SESSION_COOKIE_NAME}=`));
      assert.ok(prodCookie.includes('Secure'));
      assert.ok(prodCookie.includes('HttpOnly'));
      assert.ok(prodCookie.includes('Path=/'));
      assert.ok(prodCookie.includes('SameSite=Lax'));
      assert.ok(!prodCookie.includes('Domain='));
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it('[Local Real-Service Integration] executes full HTTP cookie + CSRF + PostgreSQL restricted-role auth lifecycle over Vite HTTP server', async () => {
    clearDevEmailOutbox();
    process.env.CORS_ALLOWED_ORIGINS = 'https://app.studiopulse.test';

    const httpServer = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      appType: 'custom',
      plugins: [studioPulseLocalApiPlugin()],
      logLevel: 'silent'
    });
    await httpServer.listen();

    try {
      const addr = httpServer.httpServer?.address();
      assert.ok(addr && typeof addr !== 'string');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // 1. Register via real HTTP POST /api/auth/register
      const regResp = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://app.studiopulse.test'
        },
        body: JSON.stringify({
          email: 'http.user@example.com',
          displayName: 'HTTP User',
          password: 'Http-EndToEnd-Password-2026!'
        })
      });
      assert.equal(regResp.status, 202);
      assert.equal(regResp.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(regResp.headers.get('cache-control'), 'no-store');
      assert.equal(regResp.headers.get('access-control-allow-origin'), 'https://app.studiopulse.test');
      assert.equal(regResp.headers.get('access-control-allow-credentials'), 'true');
      const verifyEmailTok = getDevEmailOutbox().find((m) => m.kind === 'verify_email')?.rawToken;
      assert.ok(verifyEmailTok);

      // 2. Login via real HTTP POST /api/auth/login
      const loginResp = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'http.user@example.com',
          password: 'Http-EndToEnd-Password-2026!'
        })
      });
      assert.equal(loginResp.status, 200);
      const cookiePair = extractCookiePair(loginResp.headers.get('set-cookie'));
      assert.ok(cookiePair);
      const loginJson = (await loginResp.json()) as {
        user: { emailVerified: boolean; email: string };
        csrfToken: string;
      };
      assert.equal(loginJson.user.emailVerified, false);

      // 3. GET /api/auth/me over HTTP
      const meResp = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: cookiePair }
      });
      assert.equal(meResp.status, 200);

      // 4. POST /api/auth/verify-email/confirm
      const verifyResp = await fetch(`${baseUrl}/api/auth/verify-email/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://app.studiopulse.test',
          Cookie: cookiePair,
          'X-CSRF-Token': loginJson.csrfToken
        },
        body: JSON.stringify({ token: verifyEmailTok })
      });
      assert.equal(verifyResp.status, 200);

      // 5. GET /api/auth/csrf & POST /api/auth/logout over HTTP
      const csrfResp = await fetch(`${baseUrl}/api/auth/csrf`, {
        headers: { Cookie: cookiePair }
      });
      assert.equal(csrfResp.status, 200);
      const csrfJson = (await csrfResp.json()) as { csrfToken: string };

      const logoutResp = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: 'https://app.studiopulse.test',
          Cookie: cookiePair,
          'X-CSRF-Token': csrfJson.csrfToken
        }
      });
      assert.equal(logoutResp.status, 200);

      const postLogoutMe = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: cookiePair }
      });
      assert.equal(postLogoutMe.status, 401);
    } finally {
      delete process.env.CORS_ALLOWED_ORIGINS;
      await httpServer.close();
    }
  });
});
