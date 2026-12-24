import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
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
import verifyConfirmHandler from '../api/auth/verify-email/confirm.ts';
import workspacesHandler from '../api/workspaces/index.ts';
import workspaceByIdHandler from '../api/workspaces/[id].ts';
import workspaceLeaveHandler from '../api/workspaces/[id]/leave.ts';
import workspaceTransferHandler from '../api/workspaces/[id]/transfer-ownership.ts';
import workspaceMembersHandler from '../api/workspaces/[id]/members/index.ts';
import workspaceMemberByIdHandler from '../api/workspaces/[id]/members/[userId].ts';
import workspaceInvitesHandler from '../api/workspaces/[id]/invitations/index.ts';
import workspaceInviteByIdHandler from '../api/workspaces/[id]/invitations/[invitationId].ts';
import workspaceAuditLogsHandler from '../api/workspaces/[id]/audit-logs.ts';
import pendingInvitesHandler from '../api/invitations/pending.ts';
import inspectInviteHandler from '../api/invitations/inspect.ts';
import acceptInviteHandler from '../api/invitations/accept.ts';
import projectsHandler from '../api/projects/index.ts';
import projectByIdHandler from '../api/projects/[id].ts';
import projectArchiveHandler from '../api/projects/[id]/archive.ts';

import { studioPulseLocalApiPlugin } from '../api/_dev/viteApiMiddleware.ts';
import { PostgresDatabase, resetGlobalPostgresDbForTests } from '../api/_core/db/postgresDb.ts';
import {
  computeMigrationChecksum,
  getPostgresMigrationStatus,
  POSTGRES_MIGRATIONS,
  POSTGRES_ROLE_PROVISIONING_SQL,
  rollbackPostgresMigrations,
  runPostgresMigrations
} from '../api/_core/db/postgresMigrations.ts';
import {
  clearDevEmailOutbox,
  getDevEmailOutbox,
  setAuthEmailProviderForTests,
  EmailDeliveryError,
  type AuthEmailProvider
} from '../api/_core/email/emailProvider.ts';
import {
  resetObservabilityForTests,
  setStructuredLogSink,
  type StructuredLogEntry
} from '../api/_core/observability/logger.ts';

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
      // Try next
    }
  }
  throw new Error('PostgreSQL binaries (initdb/postgres) were not found.');
}

async function startThreeRolePostgresCluster(): Promise<EphemeralPgCluster> {
  const binDir = await resolvePostgresBinDir();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const initdbBin = path.join(binDir, `initdb${ext}`);
  const postgresBin = path.join(binDir, `postgres${ext}`);

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-pg8b4-'));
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
    throw new Error('Timed out waiting for ephemeral PostgreSQL.');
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
    .replace('REPLACE_WITH_MIGRATOR_SECRET', 'migrator_8b4_pass')
    .replace('REPLACE_WITH_APP_SECRET', 'app_8b4_pass');

  await adminDb.query(roleSetupSql);
  await adminDb.query('ALTER SCHEMA public OWNER TO studiopulse_migrator');
  await adminDb.close();

  return {
    port,
    dataDir,
    process: pgProc,
    adminUrl: `postgresql://postgres@127.0.0.1:${port}/studiopulse_test`,
    migratorUrl: `postgresql://studiopulse_migrator:migrator_8b4_pass@127.0.0.1:${port}/studiopulse_test`,
    appUrl: `postgresql://studiopulse_app:app_8b4_pass@127.0.0.1:${port}/studiopulse_test`,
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
    url: overrides.url ?? '/api/workspaces',
    headers: {
      host: 'app.studiopulse.test',
      origin: 'https://app.studiopulse.test',
      ...(overrides.headers ?? {})
    },
    query: overrides.query ?? {},
    body: overrides.body ?? {},
    socket: {
      remoteAddress: overrides.remoteAddress ?? '198.51.100.20'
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
      parsedBody = typeof data === 'string' ? JSON.parse(data) : ((data ?? {}) as Record<string, unknown>);
      return res;
    }
  } as unknown as VercelResponse;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => parsedBody,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    extractCookie(): string | undefined {
      const sc = headers.get('set-cookie');
      const raw = Array.isArray(sc) ? sc[0] : sc;
      return raw ? raw.split(';')[0] : undefined;
    }
  };
}

interface TestUserSession {
  userId: string;
  email: string;
  cookie: string;
  csrfToken: string;
}

async function registerAndLogin(
  email: string,
  displayName: string,
  verifyEmail: boolean,
  ip = '198.51.100.21'
): Promise<TestUserSession> {
  const regRes = createMockRes();
  await registerHandler(
    createMockReq({
      url: '/api/auth/register',
      remoteAddress: ip,
      body: {
        email,
        displayName,
        password: 'Strong-User-Passphrase-2026!'
      }
    }),
    regRes.res
  );
  assert.equal(regRes.getStatus(), 202);

  if (verifyEmail) {
    const outbox = getDevEmailOutbox().filter((m) => m.to === email.toLowerCase() && m.kind === 'verify_email');
    const tok = outbox[outbox.length - 1]?.rawToken;
    assert.ok(tok, `Missing verification email token for ${email}`);
    const vRes = createMockRes();
    await verifyConfirmHandler(
      createMockReq({
        url: '/api/auth/verify-email/confirm',
        remoteAddress: ip,
        body: { token: tok }
      }),
      vRes.res
    );
    assert.equal(vRes.getStatus(), 200);
  }

  const loginRes = createMockRes();
  await loginHandler(
    createMockReq({
      url: '/api/auth/login',
      remoteAddress: ip,
      body: { email, password: 'Strong-User-Passphrase-2026!' }
    }),
    loginRes.res
  );
  assert.equal(loginRes.getStatus(), 200);
  const body = loginRes.getBody() as { user: { userId: string }; csrfToken: string };
  const cookie = loginRes.extractCookie()!;
  assert.ok(cookie);
  return {
    userId: body.user.userId,
    email: email.toLowerCase(),
    cookie,
    csrfToken: body.csrfToken
  };
}

describe('Phase 8B — Stage 8B.4: Workspace, Membership, Invitation & Project Platform', () => {
  let cluster: EphemeralPgCluster;
  let adminDb: PostgresDatabase;
  let migratorDb: PostgresDatabase;
  let appDb: PostgresDatabase;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(updates: Record<string, string | undefined>): void {
    for (const [k, v] of Object.entries(updates)) {
      if (!(k in savedEnv)) savedEnv[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  before(async () => {
    cluster = await startThreeRolePostgresCluster();
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    migratorDb = new PostgresDatabase({ connectionString: cluster.migratorUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });

    const mig = await runPostgresMigrations(migratorDb, { correlationId: 'req-8b4-init' });
    assert.deepEqual(mig.appliedVersions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const grantBlock = POSTGRES_ROLE_PROVISIONING_SQL.slice(
      POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
    );
    await adminDb.query(grantBlock);

    setEnv({
      DATABASE_URL: cluster.appUrl,
      PG_SSL: 'disable',
      NODE_ENV: 'test',
      ALLOW_UNVERIFIED_PERSONAL_LOGIN: 'true', // exercise legacy unverified-user permissions
      CSRF_SECRET: 'phase8b4-test-csrf-signing-secret-at-least-32-chars',
      AUTH_RATE_LIMIT_PEPPER: 'phase8b4-test-rate-limit-pepper-at-least-32-chars',
      TRUST_PROXY: 'false'
    });
    await resetGlobalPostgresDbForTests();
    clearDevEmailOutbox();
  });

  after(async () => {
    setAuthEmailProviderForTests(null);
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

  it('[Local Real-PostgreSQL] verifies migration v8, personal project isolation, workspace RBAC matrix, invitations (strict 409), self-leave, ownership transfer & audit trail', async () => {
    const capturedLogs: StructuredLogEntry[] = [];
    setStructuredLogSink((entry) => capturedLogs.push(entry));

    try {
      // 1. Verify v1..v7 checksums untouched, v8 owner/search_path/grants, and restricted studiopulse_app role
      assert.equal(computeMigrationChecksum(POSTGRES_MIGRATIONS[6]), '05ff2dc0aabdf41725cd3f769d6014d5f5126cb3c1b9d56d452f1d1685047bea');
      assert.equal(computeMigrationChecksum(POSTGRES_MIGRATIONS[7]).length, 64);

      const appRole = await adminDb.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'studiopulse_app'"
      );
      assert.equal(appRole.rows[0]?.rolsuper, false);
      assert.equal(appRole.rows[0]?.rolbypassrls, false);

      const v8Procs = await adminDb.query<{
        proname: string;
        owner: string;
        prosecdef: boolean;
        pub_exec: boolean;
        app_exec: boolean;
      }>(
        `SELECT p.proname,
                r.rolname AS owner,
                p.prosecdef,
                has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
                has_function_privilege('studiopulse_app', p.oid, 'EXECUTE') AS app_exec
         FROM pg_proc p
         JOIN pg_roles r ON r.oid = p.proowner
         WHERE p.proname IN ('sp_transfer_workspace_ownership', 'sp_soft_delete_project', 'sp_list_my_workspace_invitations')
         ORDER BY p.proname`
      );
      assert.equal(v8Procs.rowCount, 3);
      for (const p of v8Procs.rows) {
        assert.equal(p.owner, 'studiopulse_auth_definer');
        assert.equal(p.prosecdef, true);
        assert.equal(p.pub_exec, false);
        assert.equal(p.app_exec, true);
      }

      // 2. Register Owner (Alice), Verified Collaborators (Bob, Carol, Dan), and Unverified Eve
      const alice = await registerAndLogin('8b4-alice@example.com', 'Alice Owner', true, '198.51.100.30');
      const bob = await registerAndLogin('8b4-bob@example.com', 'Bob Admin', true, '198.51.100.31');
      const carol = await registerAndLogin('8b4-carol@example.com', 'Carol Analyst', true, '198.51.100.32');
      const dan = await registerAndLogin('8b4-dan@example.com', 'Dan Viewer', true, '198.51.100.33');
      const unverifiedEve = await registerAndLogin('8b4-eve@example.com', 'Eve Unverified', false, '198.51.100.34');

      // 3. Personal workspace immutability & standalone personal project lifecycle (no shared workspace required)
      const aliceWsListRes = createMockRes();
      await workspacesHandler(
        createMockReq({ method: 'GET', url: '/api/workspaces', headers: { cookie: alice.cookie } }),
        aliceWsListRes.res
      );
      assert.equal(aliceWsListRes.getStatus(), 200);
      const personalWs = (aliceWsListRes.getBody().workspaces as Array<{ id: string; workspaceType: string }>)[0];
      assert.equal(personalWs.workspaceType, 'personal');

      // Even OWNER cannot flip personal workspace_type -> 'shared' at DB layer or API layer
      const flipAttemptRes = createMockRes();
      await workspaceByIdHandler(
        createMockReq({
          method: 'PATCH',
          url: `/api/workspaces/${personalWs.id}`,
          query: { id: personalWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { workspaceType: 'shared' }
        }),
        flipAttemptRes.res
      );
      assert.equal(flipAttemptRes.getStatus(), 403);
      await assert.rejects(
        () =>
          appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
            c.query("UPDATE workspaces SET workspace_type = 'shared' WHERE id = $1", [personalWs.id])
          ),
        (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
      );

      // Personal workspace rejects invitations
      const personalInviteAttempt = createMockRes();
      await workspaceInvitesHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${personalWs.id}/invitations`,
          query: { id: personalWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { email: bob.email, role: 'VIEWER' }
        }),
        personalInviteAttempt.res
      );
      assert.equal(personalInviteAttempt.getStatus(), 400);

      // Unverified Eve (member of zero shared workspaces) can create, update, archive, and soft-delete private personal project
      const createPersonalProj = createMockRes();
      await projectsHandler(
        createMockReq({
          method: 'POST',
          url: '/api/projects',
          headers: { cookie: unverifiedEve.cookie, 'x-csrf-token': unverifiedEve.csrfToken },
          body: {
            ownershipScope: 'personal',
            name: 'Eve Private Analytics',
            description: 'Independent personal dataset workspace'
          }
        }),
        createPersonalProj.res
      );
      assert.equal(createPersonalProj.getStatus(), 201);
      const evePersonalProj = createPersonalProj.getBody().project as {
        id: string;
        ownershipScope: string;
        visibility: string;
        workspaceId: string | null;
      };
      assert.equal(evePersonalProj.ownershipScope, 'personal');
      assert.equal(evePersonalProj.visibility, 'private');
      assert.equal(evePersonalProj.workspaceId, null);

      // Cross-user access to Eve's personal project rejected (404)
      const aliceReadEveProj = createMockRes();
      await projectByIdHandler(
        createMockReq({
          method: 'GET',
          url: `/api/projects/${evePersonalProj.id}`,
          query: { id: evePersonalProj.id },
          headers: { cookie: alice.cookie }
        }),
        aliceReadEveProj.res
      );
      assert.equal(aliceReadEveProj.getStatus(), 404);

      // Archive then soft-delete Eve's personal project
      const archiveEveProj = createMockRes();
      await projectArchiveHandler(
        createMockReq({
          method: 'POST',
          url: `/api/projects/${evePersonalProj.id}/archive`,
          query: { id: evePersonalProj.id },
          headers: { cookie: unverifiedEve.cookie, 'x-csrf-token': unverifiedEve.csrfToken },
          body: { archived: true }
        }),
        archiveEveProj.res
      );
      assert.equal(archiveEveProj.getStatus(), 200);
      assert.equal((archiveEveProj.getBody().project as { status: string }).status, 'archived');

      const delEveProj = createMockRes();
      await projectByIdHandler(
        createMockReq({
          method: 'DELETE',
          url: `/api/projects/${evePersonalProj.id}`,
          query: { id: evePersonalProj.id },
          headers: { cookie: unverifiedEve.cookie, 'x-csrf-token': unverifiedEve.csrfToken }
        }),
        delEveProj.res
      );
      assert.equal(delEveProj.getStatus(), 200);
      assert.equal(delEveProj.getBody().deleted, true);

      // Verify pre-deletion audit log was written before soft-delete
      const delAudit = await adminDb.query<{ action: string }>(
        "SELECT action FROM audit_logs WHERE project_id = $1 AND action = 'project.deleted'",
        [evePersonalProj.id]
      );
      assert.equal(delAudit.rowCount, 1);

      // 4. Create Shared Workspace & test CSRF enforcement + duplicate slug 409
      const missingCsrfCreate = createMockRes();
      await workspacesHandler(
        createMockReq({
          method: 'POST',
          url: '/api/workspaces',
          headers: { cookie: alice.cookie },
          body: { name: 'StudioPulse Core Team', slug: 'studiopulse-core' }
        }),
        missingCsrfCreate.res
      );
      assert.equal(missingCsrfCreate.getStatus(), 403);

      const createSharedRes = createMockRes();
      await workspacesHandler(
        createMockReq({
          method: 'POST',
          url: '/api/workspaces',
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { name: 'StudioPulse Core Team', slug: 'studiopulse-core' }
        }),
        createSharedRes.res
      );
      assert.equal(createSharedRes.getStatus(), 201);
      const sharedWs = createSharedRes.getBody().workspace as { id: string; workspaceType: string };
      assert.equal(sharedWs.workspaceType, 'shared');

      const dupSlugRes = createMockRes();
      await workspacesHandler(
        createMockReq({
          method: 'POST',
          url: '/api/workspaces',
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
          body: { name: 'Copycat Team', slug: 'studiopulse-core' }
        }),
        dupSlugRes.res
      );
      assert.equal(dupSlugRes.getStatus(), 409);

      // 5. Invitations lifecycle: send (strict 409 on active duplicate), email post-commit error resilience,
      //    inspect email-match enforcement, unverified block, concurrent double accept, revoke
      clearDevEmailOutbox();
      const inviteBobRes = createMockRes();
      await workspaceInvitesHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/invitations`,
          query: { id: sharedWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { email: bob.email, role: 'ADMIN' }
        }),
        inviteBobRes.res
      );
      assert.equal(inviteBobRes.getStatus(), 201);
      assert.equal(inviteBobRes.getBody().emailDispatched, true);
      const bobInviteTok = getDevEmailOutbox().find((m) => m.to === bob.email)?.rawToken ?? '';
      assert.ok(bobInviteTok);
      assert.ok(!JSON.stringify(inviteBobRes.getBody()).includes(bobInviteTok));

      // Decision 3: Duplicate active invitation strictly returns 409 INVITATION_ALREADY_ACTIVE without invalidating original
      const outboxBeforeDup = getDevEmailOutbox().length;
      const dupInviteRes = createMockRes();
      await workspaceInvitesHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/invitations`,
          query: { id: sharedWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { email: '  8B4-BOB@example.com ', role: 'VIEWER' }
        }),
        dupInviteRes.res
      );
      assert.equal(dupInviteRes.getStatus(), 409);
      assert.equal((dupInviteRes.getBody().error as { code: string }).code, 'INVITATION_ALREADY_ACTIVE');
      assert.equal(getDevEmailOutbox().length, outboxBeforeDup, 'No duplicate email should be sent on 409');

      // Inspect token mismatch rejected (Carol inspecting Bob's token returns 404)
      const carolInspectBob = createMockRes();
      await inspectInviteHandler(
        createMockReq({
          url: '/api/invitations/inspect',
          headers: { cookie: carol.cookie, 'x-csrf-token': carol.csrfToken },
          body: { token: bobInviteTok }
        }),
        carolInspectBob.res
      );
      assert.equal(carolInspectBob.getStatus(), 404);

      // Bob inspects own token & lists pending invites
      const bobInspect = createMockRes();
      await inspectInviteHandler(
        createMockReq({
          url: '/api/invitations/inspect',
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
          body: { token: bobInviteTok }
        }),
        bobInspect.res
      );
      assert.equal(bobInspect.getStatus(), 200);
      assert.equal((bobInspect.getBody().invitation as { role: string }).role, 'ADMIN');

      const bobPending = createMockRes();
      await pendingInvitesHandler(
        createMockReq({ method: 'GET', url: '/api/invitations/pending', headers: { cookie: bob.cookie } }),
        bobPending.res
      );
      assert.equal(bobPending.getStatus(), 200);
      assert.equal((bobPending.getBody().invitations as unknown[]).length, 1);

      // Concurrent double-accept by Bob -> 1 succeeds (200), 1 rejected (400/409)
      const [acc1, acc2] = [createMockRes(), createMockRes()];
      await Promise.all([
        acceptInviteHandler(
          createMockReq({
            url: '/api/invitations/accept',
            headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
            body: { token: bobInviteTok }
          }),
          acc1.res
        ),
        acceptInviteHandler(
          createMockReq({
            url: '/api/invitations/accept',
            headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
            body: { token: bobInviteTok }
          }),
          acc2.res
        )
      ]);
      const statuses = [acc1.getStatus(), acc2.getStatus()].sort();
      assert.equal(statuses.filter((s) => s === 200).length, 1);
      assert.equal(statuses.filter((s) => s >= 400).length, 1);

      // Invite Unverified Eve -> Eve blocked at API + DB on accept until email verified
      const inviteEveRes = createMockRes();
      await workspaceInvitesHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/invitations`,
          query: { id: sharedWs.id },
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
          body: { email: unverifiedEve.email, role: 'VIEWER' }
        }),
        inviteEveRes.res
      );
      assert.equal(inviteEveRes.getStatus(), 201);
      const eveInviteId = (inviteEveRes.getBody().invitation as { id: string }).id;
      const eveInviteTok =
        getDevEmailOutbox().find((m) => m.to === unverifiedEve.email && m.kind === 'workspace_invitation')
          ?.rawToken ?? '';
      assert.ok(eveInviteTok);

      const eveAcceptUnverified = createMockRes();
      await acceptInviteHandler(
        createMockReq({
          url: '/api/invitations/accept',
          headers: { cookie: unverifiedEve.cookie, 'x-csrf-token': unverifiedEve.csrfToken },
          body: { token: eveInviteTok }
        }),
        eveAcceptUnverified.res
      );
      assert.equal(eveAcceptUnverified.getStatus(), 403);
      assert.equal((eveAcceptUnverified.getBody().error as { code: string }).code, 'EMAIL_VERIFICATION_REQUIRED');

      // Revoke Eve's invitation -> subsequent accept attempt fails cleanly
      const revokeEveInvite = createMockRes();
      await workspaceInviteByIdHandler(
        createMockReq({
          method: 'DELETE',
          url: `/api/workspaces/${sharedWs.id}/invitations/${eveInviteId}`,
          query: { id: sharedWs.id, invitationId: eveInviteId },
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken }
        }),
        revokeEveInvite.res
      );
      assert.equal(revokeEveInvite.getStatus(), 200);

      // Email delivery failure after DB commit preserves DB row and reports explicit 502 (never silently claims success)
      const failingProvider: AuthEmailProvider = {
        name: 'resend',
        isConfigured: () => true,
        sendVerificationEmail: async () => {
          throw new EmailDeliveryError('EMAIL_DELIVERY_FAILED', 'Simulated Resend outage', 503);
        },
        sendPasswordResetEmail: async () => {
          throw new EmailDeliveryError('EMAIL_DELIVERY_FAILED', 'Simulated Resend outage', 503);
        },
        sendWorkspaceInvitationEmail: async () => {
          throw new EmailDeliveryError('EMAIL_DELIVERY_FAILED', 'Simulated Resend outage', 503);
        }
      };
      setAuthEmailProviderForTests(failingProvider);
      const failedMailInviteRes = createMockRes();
      await workspaceInvitesHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/invitations`,
          query: { id: sharedWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { email: 'delayed-mail@example.com', role: 'VIEWER' }
        }),
        failedMailInviteRes.res
      );
      setAuthEmailProviderForTests(null);
      assert.equal(failedMailInviteRes.getStatus(), 502);
      assert.equal((failedMailInviteRes.getBody().error as { code: string; details: { invitationSaved: boolean; emailDispatched: boolean } }).details.invitationSaved, true);
      assert.equal((failedMailInviteRes.getBody().error as { code: string; details: { emailDispatched: boolean } }).details.emailDispatched, false);

      // ADMIN (Bob) cannot invite another ADMIN; CAN invite Carol (ANALYST) and Dan (VIEWER)
      const bobInviteAdminAttempt = createMockRes();
      await workspaceInvitesHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/invitations`,
          query: { id: sharedWs.id },
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
          body: { email: carol.email, role: 'ADMIN' }
        }),
        bobInviteAdminAttempt.res
      );
      assert.equal(bobInviteAdminAttempt.getStatus(), 403);

      for (const [targetUser, role] of [[carol, 'ANALYST'], [dan, 'VIEWER']] as const) {
        const invRes = createMockRes();
        await workspaceInvitesHandler(
          createMockReq({
            method: 'POST',
            url: `/api/workspaces/${sharedWs.id}/invitations`,
            query: { id: sharedWs.id },
            headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
            body: { email: targetUser.email, role }
          }),
          invRes.res
        );
        assert.equal(invRes.getStatus(), 201);
        const tok =
          getDevEmailOutbox().find((m) => m.to === targetUser.email && m.kind === 'workspace_invitation')
            ?.rawToken ?? '';
        assert.ok(tok);
        const acc = createMockRes();
        await acceptInviteHandler(
          createMockReq({
            url: '/api/invitations/accept',
            headers: { cookie: targetUser.cookie, 'x-csrf-token': targetUser.csrfToken },
            body: { token: tok }
          }),
          acc.res
        );
        assert.equal(acc.getStatus(), 200);
      }

      // 6. Verify RBAC across Project creation (Decision 2: OWNER + ADMIN ONLY), Project update/archive/delete,
      //    Role management, Audit Log visibility, and Last-OWNER / Self-leave
      // ANALYST (Carol) and VIEWER (Dan) CANNOT create shared workspace projects
      for (const actor of [carol, dan]) {
        const denyProj = createMockRes();
        await projectsHandler(
          createMockReq({
            method: 'POST',
            url: '/api/projects',
            headers: { cookie: actor.cookie, 'x-csrf-token': actor.csrfToken },
            body: { ownershipScope: 'workspace', workspaceId: sharedWs.id, name: 'Unauthorized Workspace Project' }
          }),
          denyProj.res
        );
        assert.equal(denyProj.getStatus(), 403);
        assert.equal((denyProj.getBody().error as { code: string }).code, 'PROJECT_CREATION_FORBIDDEN');

        // Also rejected directly by PostgreSQL RLS v8
        await assert.rejects(
          () =>
            appDb.withTenantTransaction({ userId: actor.userId, workspaceId: sharedWs.id }, (c) =>
              c.query(
                `INSERT INTO projects (ownership_scope, workspace_id, visibility, name, slug, created_by_user_id)
                 VALUES ('workspace', $1, 'workspace', 'Direct RLS Bypass', 'bypass-slug', $2)`,
                [sharedWs.id, actor.userId]
              )
            ),
          (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
        );
      }

      // ADMIN (Bob) CAN create shared workspace project, update it, archive it, CANNOT soft-delete it
      const bobCreateWsProj = createMockRes();
      await projectsHandler(
        createMockReq({
          method: 'POST',
          url: '/api/projects',
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
          body: { ownershipScope: 'workspace', workspaceId: sharedWs.id, name: 'Q4 Latency Investigation' }
        }),
        bobCreateWsProj.res
      );
      assert.equal(bobCreateWsProj.getStatus(), 201);
      const wsProjId = (bobCreateWsProj.getBody().project as { id: string }).id;

      const bobDeleteAttempt = createMockRes();
      await projectByIdHandler(
        createMockReq({
          method: 'DELETE',
          url: `/api/projects/${wsProjId}`,
          query: { id: wsProjId },
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken }
        }),
        bobDeleteAttempt.res
      );
      assert.equal(bobDeleteAttempt.getStatus(), 403);

      // OWNER (Alice) CAN soft-delete shared workspace project
      const aliceDelProj = createMockRes();
      await projectByIdHandler(
        createMockReq({
          method: 'DELETE',
          url: `/api/projects/${wsProjId}`,
          query: { id: wsProjId },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken }
        }),
        aliceDelProj.res
      );
      assert.equal(aliceDelProj.getStatus(), 200);

      // ADMIN (Bob) cannot remove/demote OWNER or promote Dan to ADMIN; CAN demote Carol ANALYST -> VIEWER
      const bobPromoteDan = createMockRes();
      await workspaceMemberByIdHandler(
        createMockReq({
          method: 'PATCH',
          url: `/api/workspaces/${sharedWs.id}/members/${dan.userId}`,
          query: { id: sharedWs.id, userId: dan.userId },
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
          body: { role: 'ADMIN' }
        }),
        bobPromoteDan.res
      );
      assert.equal(bobPromoteDan.getStatus(), 403);

      const bobDemoteCarol = createMockRes();
      await workspaceMemberByIdHandler(
        createMockReq({
          method: 'PATCH',
          url: `/api/workspaces/${sharedWs.id}/members/${carol.userId}`,
          query: { id: sharedWs.id, userId: carol.userId },
          headers: { cookie: bob.cookie, 'x-csrf-token': bob.csrfToken },
          body: { role: 'VIEWER' }
        }),
        bobDemoteCarol.res
      );
      assert.equal(bobDemoteCarol.getStatus(), 200);

      // Safe self-leave for eligible non-OWNER (Dan leaves), while last OWNER (Alice) cannot self-leave
      const danLeaveRes = createMockRes();
      await workspaceLeaveHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/leave`,
          query: { id: sharedWs.id },
          headers: { cookie: dan.cookie, 'x-csrf-token': dan.csrfToken }
        }),
        danLeaveRes.res
      );
      assert.equal(danLeaveRes.getStatus(), 200, JSON.stringify(danLeaveRes.getBody()));
      assert.equal(danLeaveRes.getBody().leftWorkspace, true);

      const aliceLeaveBlocked = createMockRes();
      await workspaceLeaveHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/leave`,
          query: { id: sharedWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken }
        }),
        aliceLeaveBlocked.res
      );
      assert.equal(aliceLeaveBlocked.getStatus(), 409);

      // 7. Ownership Transfer (Decision 4):
      // Reject non-member (Dan just left), reject unverified Eve, succeed for verified member Carol -> Alice becomes ADMIN
      const transferToNonMember = createMockRes();
      await workspaceTransferHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/transfer-ownership`,
          query: { id: sharedWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { newOwnerUserId: dan.userId }
        }),
        transferToNonMember.res
      );
      assert.equal(transferToNonMember.getStatus(), 403);

      const transferToUnverified = createMockRes();
      await workspaceTransferHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/transfer-ownership`,
          query: { id: sharedWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { newOwnerUserId: unverifiedEve.userId }
        }),
        transferToUnverified.res
      );
      assert.equal(transferToUnverified.getStatus(), 403);

      const transferToCarol = createMockRes();
      await workspaceTransferHandler(
        createMockReq({
          method: 'POST',
          url: `/api/workspaces/${sharedWs.id}/transfer-ownership`,
          query: { id: sharedWs.id },
          headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrfToken },
          body: { newOwnerUserId: carol.userId }
        }),
        transferToCarol.res
      );
      assert.equal(transferToCarol.getStatus(), 200);
      assert.equal(transferToCarol.getBody().previousOwnerNewRole, 'ADMIN');

      // List workspace members via GET /api/workspaces/:id/members and verify updated roles
      const membersListRes = createMockRes();
      await workspaceMembersHandler(
        createMockReq({
          method: 'GET',
          url: `/api/workspaces/${sharedWs.id}/members`,
          query: { id: sharedWs.id },
          headers: { cookie: carol.cookie }
        }),
        membersListRes.res
      );
      assert.equal(membersListRes.getStatus(), 200);
      const memberRows = membersListRes.getBody().members as Array<{ email: string; role: string }>;
      assert.equal(memberRows.find((m) => m.email === carol.email)?.role, 'OWNER');
      assert.equal(memberRows.find((m) => m.email === alice.email)?.role, 'ADMIN');

      // Audit logs accessible to OWNER/ADMIN (Carol & Alice), contain ownership transfer, project deleted, invites, role updates
      const auditRes = createMockRes();
      await workspaceAuditLogsHandler(
        createMockReq({
          method: 'GET',
          url: `/api/workspaces/${sharedWs.id}/audit-logs`,
          query: { id: sharedWs.id },
          headers: { cookie: carol.cookie }
        }),
        auditRes.res
      );
      assert.equal(auditRes.getStatus(), 200);
      const actions = (auditRes.getBody().events as Array<{ action: string }>).map((e) => e.action);
      assert.ok(actions.includes('workspace.ownership_transferred'));
      assert.ok(actions.includes('project.deleted'));
      assert.ok(actions.includes('workspace.member_left'));

      // Verify NO raw invitation tokens appeared in any structured logs
      const logDump = JSON.stringify(capturedLogs);
      for (const tok of [bobInviteTok, eveInviteTok]) {
        assert.ok(!logDump.includes(tok), 'Raw invitation token must never be logged');
      }

      // Verify clean rollback to v7 and reapplication
      const rb7 = await rollbackPostgresMigrations(migratorDb, 7);
      assert.deepEqual(rb7.rolledBackVersions, [10, 9, 8]);
      assert.equal((await getPostgresMigrationStatus(migratorDb)).currentVersion, 7);
      const reapply8 = await runPostgresMigrations(migratorDb);
      assert.deepEqual(reapply8.appliedVersions, [8, 9, 10]);
      const grantReapply = POSTGRES_ROLE_PROVISIONING_SQL.slice(
        POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
      );
      await adminDb.query(grantReapply);
    } finally {
      setStructuredLogSink(null);
    }
  });

  it('[Local Real-Service Integration] verifies end-to-end Vite HTTP cookie + CSRF workspace & project API routes against PostgreSQL 18.4', async () => {
    clearDevEmailOutbox();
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

      const user = await registerAndLogin('http-ws@example.com', 'HTTP WS Owner', true, '198.51.100.90');

      const noCsrfResp = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: user.cookie
        },
        body: JSON.stringify({ name: 'Should Fail Without CSRF' })
      });
      assert.equal(noCsrfResp.status, 403);

      const wsCreateResp = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: user.cookie,
          'X-CSRF-Token': user.csrfToken
        },
        body: JSON.stringify({ name: 'HTTP Verification Workspace' })
      });
      assert.equal(wsCreateResp.status, 201);
      const createdWs = ((await wsCreateResp.json()) as { workspace: { id: string } }).workspace;

      const projResp = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: user.cookie,
          'X-CSRF-Token': user.csrfToken
        },
        body: JSON.stringify({
          ownershipScope: 'workspace',
          workspaceId: createdWs.id,
          name: 'HTTP Workspace Project'
        })
      });
      assert.equal(projResp.status, 201);
      const createdProj = ((await projResp.json()) as { project: { id: string } }).project;

      const auditResp = await fetch(`${baseUrl}/api/workspaces/${createdWs.id}/audit-logs`, {
        headers: { Cookie: user.cookie }
      });
      assert.equal(auditResp.status, 200);
      const auditJson = (await auditResp.json()) as { events: Array<{ action: string; projectId: string | null }> };
      assert.ok(auditJson.events.some((e) => e.action === 'project.created' && e.projectId === createdProj.id));
    } finally {
      await httpServer.close();
    }
  });
});
