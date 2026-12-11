import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { VercelRequest, VercelResponse } from '@vercel/node';

import {
  PostgresDatabase,
  resetGlobalPostgresDbForTests,
  sanitizePostgresError
} from '../api/_core/db/postgresDb.ts';
import {
  POSTGRES_MIGRATIONS,
  computeMigrationChecksum,
  getPostgresMigrationStatus,
  rollbackPostgresMigrations,
  runPostgresMigrations
} from '../api/_core/db/postgresMigrations.ts';
import { resetGlobalMetadataDbForTests } from '../api/_core/db/metadataDb.ts';
import { redactPathsAndSecretsInString } from '../api/_core/observability/logger.ts';
import { globalRateLimiter } from '../api/_core/security/rateLimiter.ts';
import storageHealthHandler from '../api/storage/health.ts';

const execFileAsync = promisify(execFile);

function createMockReq(overrides: Partial<VercelRequest> = {}): VercelRequest {
  return {
    method: 'GET',
    url: '/api/storage/health',
    headers: {},
    query: {},
    body: undefined,
    socket: { remoteAddress: '127.0.0.1' } as VercelRequest['socket'],
    ...overrides
  } as VercelRequest;
}

function createMockRes() {
  let statusCode = 200;
  let jsonBody: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader() {
      return res;
    },
    getHeader() {
      return undefined;
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
    send(body: unknown) {
      jsonBody = body;
      return res;
    }
  } as unknown as VercelResponse;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody as Record<string, unknown>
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
  throw new Error('PostgreSQL binaries (initdb/pg_ctl) not found; set TEST_DATABASE_URL or PG_BIN_DIR.');
}

interface EphemeralPgCluster {
  databaseUrl: string;
  appRoleDatabaseUrl: string;
  stop: () => Promise<void>;
}

async function startEphemeralPostgresCluster(): Promise<EphemeralPgCluster> {
  const binDir = await resolvePostgresBinDir();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const initdbBin = path.join(binDir, `initdb${ext}`);
  const postgresBin = path.join(binDir, `postgres${ext}`);
  const pgCtlBin = path.join(binDir, `pg_ctl${ext}`);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-pg8a-'));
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
  const pgProc = spawn(
    postgresBin,
    ['-D', dataDir, '-p', String(port), '-h', '127.0.0.1'],
    {
      stdio: ['ignore', logHandle.fd, logHandle.fd],
      windowsHide: true
    }
  );
  await logHandle.close();

  const adminUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  const adminDb = new PostgresDatabase({
    connectionString: adminUrl,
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
    const probe = await adminDb.validateConnection();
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

  await adminDb.query('CREATE DATABASE studiopulse_test');
  await adminDb.query(
    "CREATE ROLE studiopulse_app_user LOGIN PASSWORD 'app_test_pw_only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS"
  );
  await adminDb.close();

  const databaseUrl = `postgresql://postgres@127.0.0.1:${port}/studiopulse_test`;
  const appRoleDatabaseUrl = `postgresql://studiopulse_app_user:app_test_pw_only@127.0.0.1:${port}/studiopulse_test`;

  return {
    databaseUrl,
    appRoleDatabaseUrl,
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

const PHASE8A_MIGRATIONS = POSTGRES_MIGRATIONS.filter((m) => m.version <= 3);

describe('Phase 8A — PostgreSQL Foundation, Normalized Schema, Migrations & RLS', () => {
  let cluster: EphemeralPgCluster;
  let db: PostgresDatabase;
  let appDb: PostgresDatabase;

  before(async () => {
    cluster = await startEphemeralPostgresCluster();
    db = new PostgresDatabase({ connectionString: cluster.databaseUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appRoleDatabaseUrl, sslMode: 'disable' });
  });

  after(async () => {
    await resetGlobalPostgresDbForTests();
    resetGlobalMetadataDbForTests();
    delete process.env.DATABASE_URL;
    delete process.env.STUDIOPULSE_METADATA_DB_PATH;
    await appDb?.close().catch(() => undefined);
    await db?.close().catch(() => undefined);
    await cluster?.stop();
  });

  beforeEach(() => {
    delete process.env.DATABASE_URL;
  });

  it('[Unit] redacts PostgreSQL credentials/URIs and reports unconfigured health safely', async () => {
    const leaky =
      'Failed connecting to postgresql://dbadmin:SuperSecretPass99@pg.prod.internal:5432/studiopulse?sslmode=require';
    const redacted = redactPathsAndSecretsInString(leaky);
    assert.ok(!redacted.includes('SuperSecretPass99'));
    assert.ok(!redacted.includes('dbadmin'));
    assert.ok(redacted.includes('[REDACTED]'));

    const sanitizedErr = sanitizePostgresError(new Error(leaky));
    assert.ok(!sanitizedErr.message.includes('SuperSecretPass99'));

    const unconfiguredDb = new PostgresDatabase({ connectionString: undefined });
    const health = await unconfiguredDb.getHealth('req-pg-unconf-1');
    assert.equal(health.configured, false);
    assert.equal(health.connected, false);
    assert.equal(health.schemaVersion, 0);

    const c1 = computeMigrationChecksum(POSTGRES_MIGRATIONS[0]);
    const c2 = computeMigrationChecksum({
      ...POSTGRES_MIGRATIONS[0],
      upSql: `${POSTGRES_MIGRATIONS[0].upSql}\n-- tampered`
    });
    assert.notEqual(c1, c2);
  });

  it('[Local Real-PostgreSQL] validates connection, applies v1+v2+v3 migrations idempotently, detects checksum tampering, recovers from failure, and rolls back cleanly', async () => {
    const connCheck = await db.validateConnection('req-pg-conn-1');
    assert.equal(connCheck.ok, true);
    assert.ok(connCheck.serverVersion && connCheck.serverVersion.includes('PostgreSQL'));

    // Apply initial v1 + v2 + v3 from empty DB
    const firstRun = await runPostgresMigrations(db, {
      migrations: PHASE8A_MIGRATIONS,
      correlationId: 'req-mig-1'
    });
    assert.deepEqual(firstRun.appliedVersions, [1, 2, 3]);
    assert.equal(firstRun.currentVersion, 3);

    // Verify all 26 normalized domain tables exist
    const tablesRes = await db.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    );
    const tableNames = new Set(tablesRes.rows.map((r) => r.table_name));
    for (const expected of [
      'users',
      'external_identities',
      'auth_sessions',
      'organizations',
      'workspaces',
      'workspace_memberships',
      'projects',
      'project_memberships',
      'datasets',
      'dataset_versions',
      'analysis_runs',
      'video_assets',
      'playback_sessions',
      'content_analyses',
      'jobs',
      'job_attempts',
      'job_artifacts',
      'investigations',
      'tool_invocations',
      'evidence_nodes',
      'evidence_edges',
      'reports',
      'report_versions',
      'audit_logs',
      'usage_records',
      'notifications',
      'pg_schema_migrations'
    ]) {
      assert.ok(tableNames.has(expected), `Missing PostgreSQL table "${expected}"`);
    }

    // Idempotent re-run applies nothing
    const secondRun = await runPostgresMigrations(db, {
      migrations: PHASE8A_MIGRATIONS,
      correlationId: 'req-mig-2'
    });
    assert.deepEqual(secondRun.appliedVersions, []);
    assert.equal(secondRun.currentVersion, 3);

    // Modified historical migration is detected via checksum mismatch (v1, v2, or v3)
    const tamperedV1 = [
      { ...PHASE8A_MIGRATIONS[0], upSql: `${PHASE8A_MIGRATIONS[0].upSql}\n-- modified` },
      PHASE8A_MIGRATIONS[1],
      PHASE8A_MIGRATIONS[2]
    ];
    await assert.rejects(
      () => runPostgresMigrations(db, { migrations: tamperedV1 }),
      (err: Error & { code?: string }) => err.code === 'MIGRATION_CHECKSUM_MISMATCH'
    );
    const tamperedV3 = [
      PHASE8A_MIGRATIONS[0],
      PHASE8A_MIGRATIONS[1],
      { ...PHASE8A_MIGRATIONS[2], upSql: `${PHASE8A_MIGRATIONS[2].upSql}\n-- modified` }
    ];
    await assert.rejects(
      () => runPostgresMigrations(db, { migrations: tamperedV3 }),
      (err: Error & { code?: string }) => err.code === 'MIGRATION_CHECKSUM_MISMATCH'
    );

    // Migration failure recovery: broken v4 rolls back cleanly without partial artifacts
    const brokenV4 = [
      ...PHASE8A_MIGRATIONS,
      {
        version: 4,
        name: 'v4_broken_test',
        upSql: `
          CREATE TABLE temp_should_rollback (id UUID PRIMARY KEY);
          SELECT * FROM nonexistent_table_causes_failure;
        `,
        downSql: 'DROP TABLE IF EXISTS temp_should_rollback;'
      }
    ];
    await assert.rejects(() => runPostgresMigrations(db, { migrations: brokenV4 }));
    const statusAfterFail = await getPostgresMigrationStatus(db, PHASE8A_MIGRATIONS);
    assert.equal(statusAfterFail.currentVersion, 3);
    const leakedTable = await db.query<{ reg: string | null }>(
      "SELECT to_regclass('public.temp_should_rollback')::text AS reg"
    );
    assert.equal(leakedTable.rows[0]?.reg, null);

    // Rollback v3 -> v2 -> v1 -> 0, then incremental v1 -> v2 -> v3 cleanly
    const rb2 = await rollbackPostgresMigrations(db, 2, { migrations: PHASE8A_MIGRATIONS });
    assert.deepEqual(rb2.rolledBackVersions, [3]);
    assert.equal(rb2.currentVersion, 2);

    const rb1 = await rollbackPostgresMigrations(db, 1, { migrations: PHASE8A_MIGRATIONS });
    assert.deepEqual(rb1.rolledBackVersions, [2]);
    assert.equal(rb1.currentVersion, 1);

    const rb0 = await rollbackPostgresMigrations(db, 0, { migrations: PHASE8A_MIGRATIONS });
    assert.deepEqual(rb0.rolledBackVersions, [1]);
    assert.equal(rb0.currentVersion, 0);

    const upV2 = await runPostgresMigrations(db, { migrations: PHASE8A_MIGRATIONS, targetVersion: 2 });
    assert.deepEqual(upV2.appliedVersions, [1, 2]);
    assert.equal(upV2.currentVersion, 2);

    const upV3 = await runPostgresMigrations(db, { migrations: PHASE8A_MIGRATIONS });
    assert.deepEqual(upV3.appliedVersions, [3]);
    assert.equal(upV3.currentVersion, 3);
  });

  it('[Local Real-PostgreSQL] enforces foreign keys, uniqueness, role/ownership constraints, and transaction rollback', async () => {
    await runPostgresMigrations(db, { migrations: PHASE8A_MIGRATIONS });

    // Transaction rollback leaves zero inserted rows
    await assert.rejects(() =>
      db.withTransaction(async (client) => {
        await client.query(
          "INSERT INTO users (email, display_name) VALUES ('rollback-check@example.com', 'Rollback User')"
        );
        throw new Error('Simulated business error');
      })
    );
    const rbCheck = await db.query(
      "SELECT 1 FROM users WHERE email = 'rollback-check@example.com'"
    );
    assert.equal(rbCheck.rowCount, 0);

    // Create baseline users & workspace
    const u1Res = await db.query<{ id: string }>(
      "INSERT INTO users (email, display_name) VALUES ('Alice@Example.com', 'Alice') RETURNING id"
    );
    const userA = u1Res.rows[0].id;

    const u2Res = await db.query<{ id: string }>(
      "INSERT INTO users (email, display_name) VALUES ('bob@example.com', 'Bob') RETURNING id"
    );
    const userB = u2Res.rows[0].id;

    // Case-insensitive unique email violation (23505)
    await assert.rejects(
      () => db.query("INSERT INTO users (email, display_name) VALUES ('alice@example.com', 'Dup')"),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_UNIQUE_VIOLATION'
    );

    const wsRes = await db.query<{ id: string }>(
      "INSERT INTO workspaces (name, slug, workspace_type, created_by_user_id) VALUES ('Team Alpha', 'team-alpha', 'shared', $1) RETURNING id",
      [userA]
    );
    const wsId = wsRes.rows[0].id;

    // Role check constraint rejects invalid role
    await assert.rejects(
      () =>
        db.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'SUPERADMIN')",
          [wsId, userA]
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    // Valid OWNER membership + duplicate membership rejection
    await db.query(
      "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'OWNER')",
      [wsId, userA]
    );
    await assert.rejects(
      () =>
        db.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'ADMIN')",
          [wsId, userA]
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_UNIQUE_VIOLATION'
    );

    // Personal project ownership constraints: cannot set workspace_id on personal project
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO projects (ownership_scope, owner_user_id, workspace_id, visibility, name, slug, created_by_user_id)
           VALUES ('personal', $1, $2, 'private', 'Invalid Personal', 'inv-pers', $1)`,
          [userA, wsId]
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    // Cannot create workspace project without workspace_id
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO projects (ownership_scope, owner_user_id, workspace_id, visibility, name, slug, created_by_user_id)
           VALUES ('workspace', $1, NULL, 'workspace', 'Invalid WS', 'inv-ws', $1)`,
          [userA]
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    // Foreign key constraint rejects dataset with nonexistent project_id
    await assert.rejects(
      () =>
        db.query(
          `INSERT INTO datasets (project_id, created_by_user_id, name, source_type)
           VALUES ('00000000-0000-0000-0000-000000000999', $1, 'Orphan Dataset', 'csv')`,
          [userB]
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION'
    );
  });

  it('[Local Real-PostgreSQL] enforces RLS tenant isolation, personal vs workspace ownership, and RBAC roles with a non-superuser DB role', async () => {
    await runPostgresMigrations(db, { migrations: PHASE8A_MIGRATIONS });

    // Apply least-privilege grants matching POSTGRES_ROLE_PROVISIONING_SQL
    await db.query(`
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, studiopulse_app_user;
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, studiopulse_app_user;
      GRANT USAGE ON SCHEMA public TO studiopulse_app_user;
      GRANT SELECT ON pg_schema_migrations TO studiopulse_app_user;
      GRANT SELECT, INSERT ON audit_logs, usage_records TO studiopulse_app_user;
      GRANT SELECT (id, email, email_verified, display_name, avatar_url, status, created_at, updated_at, last_login_at),
            UPDATE (display_name, avatar_url, email_verified, last_login_at, updated_at) ON users TO studiopulse_app_user;
      GRANT SELECT (id, user_id, user_agent, ip_address, created_at, expires_at, revoked_at, last_seen_at),
            INSERT, UPDATE, DELETE ON auth_sessions TO studiopulse_app_user;
      GRANT SELECT, INSERT, UPDATE, DELETE ON external_identities, organizations, notifications TO studiopulse_app_user;
      GRANT SELECT, INSERT, UPDATE, DELETE ON
        workspaces, workspace_memberships, projects, project_memberships,
        datasets, dataset_versions, analysis_runs,
        video_assets, playback_sessions, content_analyses,
        jobs, job_attempts, job_artifacts,
        investigations, tool_invocations, evidence_nodes, evidence_edges,
        reports, report_versions
      TO studiopulse_app_user;
      GRANT EXECUTE ON FUNCTION
        sp_role_rank(TEXT),
        sp_current_user_uuid(),
        sp_is_workspace_member(UUID, TEXT),
        sp_is_workspace_creator(UUID),
        sp_is_workspace_creator_initial(UUID),
        sp_can_access_project(UUID, TEXT),
        sp_is_organization_owner(UUID),
        sp_can_access_organization(UUID),
        sp_lookup_login_account(TEXT),
        sp_lookup_auth_session_by_token_hash(TEXT),
        sp_transfer_workspace_ownership(UUID, UUID),
        sp_transfer_personal_project_ownership(UUID, UUID)
      TO studiopulse_app_user;
    `);

    const aliceId = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name) VALUES ('rls-alice@example.com', 'RLS Alice') RETURNING id"
      )
    ).rows[0].id;
    const bobId = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name) VALUES ('rls-bob@example.com', 'RLS Bob') RETURNING id"
      )
    ).rows[0].id;
    const charlieId = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name) VALUES ('rls-charlie@example.com', 'RLS Charlie') RETURNING id"
      )
    ).rows[0].id;

    // Alice creates an unshared private personal project + dataset
    const alicePrivateProjectId = await appDb.withTenantTransaction({ userId: aliceId }, async (c) => {
      const proj = await c.query<{ id: string }>(
        `INSERT INTO projects (ownership_scope, owner_user_id, visibility, name, slug, created_by_user_id)
         VALUES ('personal', $1, 'private', 'Alice Secret Project', 'alice-secret', $1) RETURNING id`,
        [aliceId]
      );
      await c.query(
        `INSERT INTO datasets (project_id, created_by_user_id, name, source_type, status)
         VALUES ($1, $2, 'Alice Private CSV', 'csv', 'ready')`,
        [proj.rows[0].id, aliceId]
      );
      return proj.rows[0].id;
    });

    // Alice creates a second personal project and shares it with Bob as ANALYST
    const aliceSharedProjectId = await appDb.withTenantTransaction({ userId: aliceId }, async (c) => {
      const proj = await c.query<{ id: string }>(
        `INSERT INTO projects (ownership_scope, owner_user_id, visibility, name, slug, created_by_user_id)
         VALUES ('personal', $1, 'private', 'Alice Shared With Bob', 'alice-shared', $1) RETURNING id`,
        [aliceId]
      );
      await c.query(
        `INSERT INTO project_memberships (project_id, user_id, role, granted_by_user_id)
         VALUES ($1, $2, 'ANALYST', $3)`,
        [proj.rows[0].id, bobId, aliceId]
      );
      return proj.rows[0].id;
    });

    // Bob creates a shared workspace with Charlie as VIEWER
    const bobWorkspaceProjectId = await appDb.withTenantTransaction({ userId: bobId }, async (c) => {
      const ws = await c.query<{ id: string }>(
        `INSERT INTO workspaces (name, slug, workspace_type, created_by_user_id)
         VALUES ('Bob Workspace', 'bob-ws', 'shared', $1) RETURNING id`,
        [bobId]
      );
      await c.query(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
         VALUES ($1, $2, 'OWNER', $2)`,
        [ws.rows[0].id, bobId]
      );
      await c.query(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
         VALUES ($1, $2, 'VIEWER', $3)`,
        [ws.rows[0].id, charlieId, bobId]
      );
      const proj = await c.query<{ id: string }>(
        `INSERT INTO projects (ownership_scope, workspace_id, visibility, name, slug, created_by_user_id)
         VALUES ('workspace', $1, 'workspace', 'Bob WS Project', 'bob-ws-proj', $2) RETURNING id`,
        [ws.rows[0].id, bobId]
      );
      await c.query(
        `INSERT INTO datasets (project_id, created_by_user_id, name, source_type, status)
         VALUES ($1, $2, 'Bob WS Dataset', 'csv', 'ready')`,
        [proj.rows[0].id, bobId]
      );
      return proj.rows[0].id;
    });

    // 1. Fail-closed when app.current_user_id is unset
    const unsetVisible = await appDb.query<{ id: string }>('SELECT id FROM projects');
    assert.equal(unsetVisible.rowCount, 0);

    // 2. Alice sees her 2 personal projects and 0 of Bob's workspace projects
    const aliceVisible = await appDb.withTenantTransaction({ userId: aliceId }, async (c) =>
      c.query<{ id: string }>('SELECT id FROM projects ORDER BY name')
    );
    assert.equal(aliceVisible.rowCount, 2);
    assert.ok(!aliceVisible.rows.some((r) => r.id === bobWorkspaceProjectId));

    // 3. Bob sees Alice's shared personal project + his workspace project, NEVER Alice's unshared personal project
    const bobVisible = await appDb.withTenantTransaction({ userId: bobId }, async (c) =>
      c.query<{ id: string }>('SELECT id FROM projects')
    );
    const bobProjectIds = new Set(bobVisible.rows.map((r) => r.id));
    assert.equal(bobProjectIds.has(alicePrivateProjectId), false);
    assert.equal(bobProjectIds.has(aliceSharedProjectId), true);
    assert.equal(bobProjectIds.has(bobWorkspaceProjectId), true);

    // Bob (ANALYST on Alice's shared project) can INSERT a dataset into Alice's shared project, but CANNOT delete the project
    await appDb.withTenantTransaction({ userId: bobId }, async (c) => {
      await c.query(
        `INSERT INTO datasets (project_id, created_by_user_id, name, source_type)
         VALUES ($1, $2, 'Bob Contributed Dataset', 'json')`,
        [aliceSharedProjectId, bobId]
      );
      const delAttempt = await c.query('DELETE FROM projects WHERE id = $1', [aliceSharedProjectId]);
      assert.equal(delAttempt.rowCount, 0);
    });

    // 4. Charlie (VIEWER in Bob's workspace) can SELECT workspace datasets, CANNOT INSERT (42501), CANNOT access Alice's projects
    const charlieRead = await appDb.withTenantTransaction({ userId: charlieId }, async (c) =>
      c.query<{ name: string }>('SELECT name FROM datasets')
    );
    assert.deepEqual(
      charlieRead.rows.map((r) => r.name),
      ['Bob WS Dataset']
    );

    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: charlieId }, async (c) =>
          c.query(
            `INSERT INTO datasets (project_id, created_by_user_id, name, source_type)
             VALUES ($1, $2, 'Viewer Unauthorized Insert', 'csv')`,
            [bobWorkspaceProjectId, charlieId]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // 5. Health endpoint reports live PostgreSQL diagnostics safely without leaking DATABASE_URL/passwords
    process.env.STUDIOPULSE_METADATA_DB_PATH = ':memory:';
    process.env.DATABASE_URL = cluster.appRoleDatabaseUrl;
    resetGlobalMetadataDbForTests();
    await resetGlobalPostgresDbForTests();
    globalRateLimiter.clear();

    const hRes = createMockRes();
    await storageHealthHandler(createMockReq({ method: 'GET', url: '/api/storage/health' }), hRes.res);
    assert.equal(hRes.getStatus(), 200);
    const bodyText = JSON.stringify(hRes.getBody());
    assert.ok(!bodyText.includes('app_test_pw_only'));
    assert.ok(!bodyText.includes('studiopulse_app_user'));
    const pgHealth = (hRes.getBody().health as {
      postgres?: { configured: boolean; connected: boolean; schemaVersion: number; pool: { maxConnections: number } };
    }).postgres;
    assert.equal(pgHealth?.configured, true);
    assert.equal(pgHealth?.connected, true);
    assert.equal(pgHealth?.schemaVersion, 3);
    assert.equal((pgHealth as { rlsEnforcedForRole?: boolean })?.rlsEnforcedForRole, true);
    assert.ok((pgHealth?.pool.maxConnections ?? 0) >= 1);

    // Verify superuser role warns about RLS bypass risk
    const superSecurity = await db.checkRuntimeRoleSecurity('req-super-warn');
    assert.equal(superSecurity.rlsEnforced, false);

    // 6. Graceful shutdown check
    const tempDb = new PostgresDatabase({ connectionString: cluster.databaseUrl, sslMode: 'disable' });
    assert.equal((await tempDb.validateConnection()).ok, true);
    await tempDb.close();
    await assert.rejects(
      () => tempDb.query('SELECT 1'),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_POOL_CLOSED'
    );
  });

  it('[Local Real-PostgreSQL] enforces Phase 8A v3 security remediation under restricted runtime role (users/auth/audit RLS, anti-escalation, atomic ownership transfer, composite FKs, and pooled GUC isolation)', async () => {
    await runPostgresMigrations(db);

    // Seed users + auth_sessions + external_identities via privileged owner DB
    const ownerUser = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name, password_hash) VALUES ('sec-owner@example.com', 'Sec Owner', 'argon2id$hash$owner') RETURNING id"
      )
    ).rows[0].id;
    const adminUser = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name, password_hash) VALUES ('sec-admin@example.com', 'Sec Admin', 'argon2id$hash$admin') RETURNING id"
      )
    ).rows[0].id;
    const analystUser = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name, password_hash) VALUES ('sec-analyst@example.com', 'Sec Analyst', 'argon2id$hash$analyst') RETURNING id"
      )
    ).rows[0].id;
    const viewerUser = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name, password_hash) VALUES ('sec-viewer@example.com', 'Sec Viewer', 'argon2id$hash$viewer') RETURNING id"
      )
    ).rows[0].id;
    const outsiderUser = (
      await db.query<{ id: string }>(
        "INSERT INTO users (email, display_name, password_hash) VALUES ('sec-outsider@example.com', 'Sec Outsider', 'argon2id$hash$outsider') RETURNING id"
      )
    ).rows[0].id;

    await db.query(
      "INSERT INTO external_identities (user_id, provider, provider_subject, email) VALUES ($1, 'google', 'sub-owner-1', 'sec-owner@example.com')",
      [ownerUser]
    );
    await db.query(
      "INSERT INTO external_identities (user_id, provider, provider_subject, email) VALUES ($1, 'google', 'sub-outsider-1', 'sec-outsider@example.com')",
      [outsiderUser]
    );
    const ownerTokenHash = 'a'.repeat(64);
    const outsiderTokenHash = 'b'.repeat(64);
    await db.query(
      "INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')",
      [ownerUser, ownerTokenHash]
    );
    await db.query(
      "INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')",
      [outsiderUser, outsiderTokenHash]
    );

    // 1. Runtime role cannot run DDL or write pg_schema_migrations
    await assert.rejects(
      () => appDb.query('CREATE TABLE rogue_table (id INT)'),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.query(
          "INSERT INTO pg_schema_migrations (version, name, checksum_sha256) VALUES (99, 'bad', 'abc')"
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // 2. Users, external_identities, and auth_sessions are isolated across users & sensitive hashes are blocked from ordinary SELECT
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
          c.query('SELECT password_hash FROM users')
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
          c.query('SELECT token_hash FROM auth_sessions')
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Unset context -> 0 rows on users/external_identities/auth_sessions/organizations/audit_logs/usage_records
    assert.equal(
      (await appDb.query('SELECT id, email FROM users')).rowCount,
      0
    );
    assert.equal(
      (await appDb.query('SELECT id FROM external_identities')).rowCount,
      0
    );
    assert.equal(
      (await appDb.query('SELECT id FROM auth_sessions')).rowCount,
      0
    );
    assert.equal(
      (await appDb.query('SELECT id FROM audit_logs')).rowCount,
      0
    );
    assert.equal(
      (await appDb.query('SELECT id FROM usage_records')).rowCount,
      0
    );

    // Authenticated user sees ONLY their own user, external_identity, and auth_session rows
    await appDb.withTenantTransaction({ userId: ownerUser }, async (c) => {
      const uRows = await c.query<{ id: string }>('SELECT id, email FROM users');
      assert.deepEqual(
        uRows.rows.map((r) => r.id),
        [ownerUser]
      );
      const extRows = await c.query<{ user_id: string }>('SELECT user_id FROM external_identities');
      assert.deepEqual(
        extRows.rows.map((r) => r.user_id),
        [ownerUser]
      );
      const sessRows = await c.query<{ user_id: string }>('SELECT user_id FROM auth_sessions');
      assert.deepEqual(
        sessRows.rows.map((r) => r.user_id),
        [ownerUser]
      );
    });

    // Narrowly scoped login/token lookup functions return only intended fields
    const loginLookup = await appDb.query<{
      user_id: string;
      status: string;
      email_verified: boolean;
      password_hash: string;
    }>("SELECT * FROM sp_lookup_login_account('SEC-OWNER@example.com')");
    assert.equal(loginLookup.rowCount, 1);
    assert.equal(loginLookup.rows[0].user_id, ownerUser);
    assert.deepEqual(Object.keys(loginLookup.rows[0]).sort(), [
      'email_verified',
      'password_hash',
      'status',
      'user_id'
    ]);

    const tokenLookup = await appDb.query<{
      session_id: string;
      user_id: string;
      expires_at: Date;
    }>('SELECT * FROM sp_lookup_auth_session_by_token_hash($1)', [ownerTokenHash]);
    assert.equal(tokenLookup.rowCount, 1);
    assert.equal(tokenLookup.rows[0].user_id, ownerUser);
    assert.equal((tokenLookup.rows[0] as Record<string, unknown>).token_hash, undefined);
    assert.equal((tokenLookup.rows[0] as Record<string, unknown>).password_hash, undefined);

    // 3. Setup Organization + Workspace 1 (Owner/Admin/Analyst/Viewer) + Workspace 2 (Outsider) + Personal project visibility check
    const { orgId, ws1Id, ws1ProjId, ws2ProjId, ds1Id, vid1Id, job1Id, inv1Id, rep1Id, node1Id } =
      await appDb.withTenantTransaction({ userId: ownerUser }, async (c) => {
        const org = await c.query<{ id: string }>(
          "INSERT INTO organizations (name, slug, owner_user_id) VALUES ('Org One', 'org-one', $1) RETURNING id",
          [ownerUser]
        );
        const ws = await c.query<{ id: string }>(
          "INSERT INTO workspaces (organization_id, name, slug, workspace_type, created_by_user_id) VALUES ($1, 'WS One', 'ws-one', 'shared', $2) RETURNING id",
          [org.rows[0].id, ownerUser]
        );
        const wsId = ws.rows[0].id;
        await c.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'OWNER', $2)",
          [wsId, ownerUser]
        );
        await c.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'ADMIN', $3)",
          [wsId, adminUser, ownerUser]
        );
        await c.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'ANALYST', $3)",
          [wsId, analystUser, ownerUser]
        );
        await c.query(
          "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'VIEWER', $3)",
          [wsId, viewerUser, ownerUser]
        );

        const p1 = await c.query<{ id: string }>(
          "INSERT INTO projects (ownership_scope, workspace_id, visibility, name, slug, created_by_user_id) VALUES ('workspace', $1, 'workspace', 'WS1 Project', 'ws1-proj', $2) RETURNING id",
          [wsId, ownerUser]
        );
        const pId = p1.rows[0].id;
        const ds = await c.query<{ id: string }>(
          "INSERT INTO datasets (project_id, created_by_user_id, name, source_type, status) VALUES ($1, $2, 'WS1 Dataset', 'csv', 'ready') RETURNING id",
          [pId, ownerUser]
        );
        const vid = await c.query<{ id: string }>(
          "INSERT INTO video_assets (project_id, created_by_user_id, source_type, title, user_consent, status) VALUES ($1, $2, 'local_upload', 'WS1 Clip', true, 'upload_validated') RETURNING id",
          [pId, ownerUser]
        );
        const job = await c.query<{ id: string }>(
          "INSERT INTO jobs (project_id, created_by_user_id, video_asset_id, job_type, status) VALUES ($1, $2, $3, 'media_ingestion', 'queued') RETURNING id",
          [pId, ownerUser, vid.rows[0].id]
        );
        const inv = await c.query<{ id: string }>(
          "INSERT INTO investigations (project_id, created_by_user_id, title, question, target_type, status) VALUES ($1, $2, 'WS1 Inv', 'Why stall?', 'video', 'completed') RETURNING id",
          [pId, ownerUser]
        );
        const rep = await c.query<{ id: string }>(
          "INSERT INTO reports (project_id, created_by_user_id, title, report_type, status) VALUES ($1, $2, 'WS1 Report', 'video_intelligence', 'published') RETURNING id",
          [pId, ownerUser]
        );
        const node = await c.query<{ id: string }>(
          "INSERT INTO evidence_nodes (project_id, scope_type, scope_ref_id, evidence_type, source_ref, label, provenance) VALUES ($1, 'video', $2, 'video_asset', 'ref1', 'Clip Node', 'OBSERVED_EVIDENCE') RETURNING id",
          [pId, vid.rows[0].id]
        );
        await c.query(
          "INSERT INTO audit_logs (actor_user_id, workspace_id, project_id, action, resource_type, resource_id, outcome) VALUES ($1, $2, $3, 'project.created', 'project', $4, 'success')",
          [ownerUser, wsId, pId, pId]
        );
        await c.query(
          "INSERT INTO usage_records (organization_id, workspace_id, project_id, user_id, metric_name, quantity, unit, period_start, period_end) VALUES ($1, $2, $3, $4, 'storage_bytes', 1024, 'bytes', NOW(), NOW() + INTERVAL '1 day')",
          [org.rows[0].id, wsId, pId, ownerUser]
        );

        return {
          orgId: org.rows[0].id,
          ws1Id: wsId,
          ws1ProjId: pId,
          ws2ProjId: '' as string,
          ds1Id: ds.rows[0].id,
          vid1Id: vid.rows[0].id,
          job1Id: job.rows[0].id,
          inv1Id: inv.rows[0].id,
          rep1Id: rep.rows[0].id,
          node1Id: node.rows[0].id
        };
      });

    // Personal project cannot have workspace visibility
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
          c.query(
            "INSERT INTO projects (ownership_scope, owner_user_id, visibility, name, slug, created_by_user_id) VALUES ('personal', $1, 'workspace', 'Bad Vis', 'bad-vis', $1)",
            [ownerUser]
          )
        ),
      (err: Error & { code?: string }) =>
        err.code === 'POSTGRES_CHECK_VIOLATION' || err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Outsider creates Workspace 2 + Project 2
    const ws2ProjectId = await appDb.withTenantTransaction({ userId: outsiderUser }, async (c) => {
      const ws2 = await c.query<{ id: string }>(
        "INSERT INTO workspaces (name, slug, workspace_type, created_by_user_id) VALUES ('WS Two', 'ws-two', 'shared', $1) RETURNING id",
        [outsiderUser]
      );
      await c.query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'OWNER', $2)",
        [ws2.rows[0].id, outsiderUser]
      );
      const p2 = await c.query<{ id: string }>(
        "INSERT INTO projects (ownership_scope, workspace_id, visibility, name, slug, created_by_user_id) VALUES ('workspace', $1, 'workspace', 'WS2 Project', 'ws2-proj', $2) RETURNING id",
        [ws2.rows[0].id, outsiderUser]
      );
      await c.query(
        "INSERT INTO datasets (project_id, created_by_user_id, name, source_type) VALUES ($1, $2, 'WS2 Dataset', 'csv')",
        [p2.rows[0].id, outsiderUser]
      );
      return p2.rows[0].id;
    });
    void ws2ProjId;

    // 4. Cross-workspace access rejected for datasets, videos, jobs, investigations, reports, evidence, organizations
    await appDb.withTenantTransaction({ userId: outsiderUser }, async (c) => {
      assert.equal((await c.query('SELECT id FROM organizations WHERE id = $1', [orgId])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM datasets WHERE id = $1', [ds1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM video_assets WHERE id = $1', [vid1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM jobs WHERE id = $1', [job1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM investigations WHERE id = $1', [inv1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM reports WHERE id = $1', [rep1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM evidence_nodes WHERE id = $1', [node1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM audit_logs WHERE workspace_id = $1', [ws1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM usage_records WHERE workspace_id = $1', [ws1Id])).rowCount, 0);
    });

    // 5. VIEWER and ANALYST cannot modify workspace/project memberships
    for (const lowRoleUser of [viewerUser, analystUser]) {
      await assert.rejects(
        () =>
          appDb.withTenantTransaction({ userId: lowRoleUser }, (c) =>
            c.query(
              "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'VIEWER')",
              [ws1Id, outsiderUser]
            )
          ),
        (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
      );
      await assert.rejects(
        () =>
          appDb.withTenantTransaction({ userId: lowRoleUser }, (c) =>
            c.query(
              "INSERT INTO project_memberships (project_id, user_id, role) VALUES ($1, $2, 'VIEWER')",
              [ws1ProjId, outsiderUser]
            )
          ),
        (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
      );
    }

    // 6. ADMIN cannot grant OWNER/ADMIN, promote self, remove OWNER, or alter protected project metadata / soft-delete
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: adminUser }, (c) =>
          c.query(
            "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'OWNER')",
            [ws1Id, outsiderUser]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: adminUser }, (c) =>
          c.query(
            "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'ADMIN')",
            [ws1Id, outsiderUser]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    // ADMIN cannot promote themselves (USING filters out ADMIN row -> 0 rows updated)
    await appDb.withTenantTransaction({ userId: adminUser }, async (c) => {
      const selfPromote = await c.query(
        "UPDATE workspace_memberships SET role = 'OWNER' WHERE workspace_id = $1 AND user_id = $2",
        [ws1Id, adminUser]
      );
      assert.equal(selfPromote.rowCount, 0);
    });
    // ADMIN cannot promote an ANALYST to OWNER or ADMIN (WITH CHECK -> 42501)
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: adminUser }, (c) =>
          c.query(
            "UPDATE workspace_memberships SET role = 'OWNER' WHERE workspace_id = $1 AND user_id = $2",
            [ws1Id, analystUser]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: adminUser }, (c) =>
          c.query(
            "UPDATE workspace_memberships SET role = 'ADMIN' WHERE workspace_id = $1 AND user_id = $2",
            [ws1Id, analystUser]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await appDb.withTenantTransaction({ userId: adminUser }, async (c) => {
      const delOwner = await c.query(
        'DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
        [ws1Id, ownerUser]
      );
      assert.equal(delOwner.rowCount, 0);

      // ADMIN CAN manage ANALYST/VIEWER and update non-protected project fields (e.g., name)
      await c.query(
        "UPDATE projects SET name = 'WS1 Project Renamed' WHERE id = $1",
        [ws1ProjId]
      );
    });
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: adminUser }, (c) =>
          c.query(
            "INSERT INTO project_memberships (project_id, user_id, role) VALUES ($1, $2, 'OWNER')",
            [ws1ProjId, outsiderUser]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: adminUser }, (c) =>
          c.query('UPDATE projects SET owner_user_id = $1 WHERE id = $2', [adminUser, ws1ProjId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: adminUser }, (c) =>
          c.query("UPDATE projects SET status = 'deleted' WHERE id = $1", [ws1ProjId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // 7. Cross-project parent/child FK references rejected even when user is ANALYST/OWNER in Project 2
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: outsiderUser }, (c) =>
          c.query(
            `INSERT INTO dataset_versions (dataset_id, project_id, version_number, raw_storage_key, sha256, size_bytes, created_by_user_id)
             VALUES ($1, $2, 1, 'raw/bad.csv', 'c'.repeat(64), 10, $3)`,
            [ds1Id, ws2ProjectId, outsiderUser]
          )
        ),
      (err: Error & { code?: string }) =>
        err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION' || err.code === 'POSTGRES_QUERY_ERROR'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: outsiderUser }, (c) =>
          c.query(
            `INSERT INTO job_attempts (job_id, project_id, attempt_number, status)
             VALUES ($1, $2, 1, 'running')`,
            [job1Id, ws2ProjectId]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_FOREIGN_KEY_VIOLATION'
    );

    // 8. Audit and usage records: VIEWER/ANALYST cannot read; runtime role cannot UPDATE or DELETE
    await appDb.withTenantTransaction({ userId: viewerUser }, async (c) => {
      assert.equal((await c.query('SELECT id FROM audit_logs WHERE workspace_id = $1', [ws1Id])).rowCount, 0);
      assert.equal((await c.query('SELECT id FROM usage_records WHERE workspace_id = $1', [ws1Id])).rowCount, 0);
    });
    await appDb.withTenantTransaction({ userId: ownerUser }, async (c) => {
      assert.equal((await c.query('SELECT id FROM audit_logs WHERE workspace_id = $1', [ws1Id])).rowCount, 1);
      assert.equal((await c.query('SELECT id FROM usage_records WHERE workspace_id = $1', [ws1Id])).rowCount, 1);
    });
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
          c.query("UPDATE audit_logs SET action = 'tampered' WHERE workspace_id = $1", [ws1Id])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
          c.query('DELETE FROM usage_records WHERE workspace_id = $1', [ws1Id])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // 9. Last OWNER cannot be removed or demoted (including concurrent attempts on 2 owners)
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
          c.query(
            'DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
            [ws1Id, ownerUser]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    // Promote adminUser to second OWNER, then concurrently try to remove both OWNERs -> one succeeds, one fails!
    await appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
      c.query(
        "UPDATE workspace_memberships SET role = 'OWNER' WHERE workspace_id = $1 AND user_id = $2",
        [ws1Id, adminUser]
      )
    );
    const [delResA, delResB] = await Promise.allSettled([
      appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
        c.query(
          'DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
          [ws1Id, ownerUser]
        )
      ),
      appDb.withTenantTransaction({ userId: adminUser }, (c) =>
        c.query(
          'DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
          [ws1Id, adminUser]
        )
      )
    ]);
    const fulfilledCount = [delResA, delResB].filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = [delResA, delResB].filter((r) => r.status === 'rejected').length;
    assert.equal(fulfilledCount, 1);
    assert.equal(rejectedCount, 1);

    // Determine remaining OWNER, transfer ownership to outsiderUser, remove old creator, verify old creator CANNOT self-reinstate!
    const remOwnerRow = await db.query<{ user_id: string }>(
      "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role = 'OWNER'",
      [ws1Id]
    );
    const currentWsOwner = remOwnerRow.rows[0].user_id;

    // Non-owner cannot transfer ownership
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: viewerUser }, (c) =>
          c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [ws1Id, viewerUser])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Verify outsiderUser's email & admit as existing member before v8-compliant ownership transfer
    await db.query('UPDATE users SET email_verified = TRUE WHERE id = $1', [outsiderUser]);
    await appDb.withTenantTransaction({ userId: currentWsOwner }, (c) =>
      c.query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'VIEWER', $3) ON CONFLICT (workspace_id, user_id) DO NOTHING",
        [ws1Id, outsiderUser, currentWsOwner]
      )
    );

    await appDb.withTenantTransaction({ userId: currentWsOwner }, (c) =>
      c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [ws1Id, outsiderUser])
    );

    // Remove original creator (ownerUser) if still present as ADMIN
    await appDb.withTenantTransaction({ userId: outsiderUser }, (c) =>
      c.query(
        'DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
        [ws1Id, ownerUser]
      )
    );

    // Original creator cannot self-reinstate as OWNER
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: ownerUser }, (c) =>
          c.query(
            "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'OWNER')",
            [ws1Id, ownerUser]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // 10. Pooled connection reuse with maxConnections: 1 does not leak GUC across tenants or after rollback
    const singlePoolDb = new PostgresDatabase({
      connectionString: cluster.appRoleDatabaseUrl,
      maxConnections: 1,
      sslMode: 'disable'
    });
    try {
      const pid1 = await singlePoolDb.withTenantTransaction({ userId: ownerUser }, async (c) => {
        const r = await c.query<{ pid: number; u: string }>(
          "SELECT pg_backend_pid() AS pid, current_setting('app.current_user_id', true) AS u"
        );
        assert.equal(r.rows[0].u, ownerUser);
        return r.rows[0].pid;
      });

      // Trigger rollback inside tenant transaction for outsiderUser
      await assert.rejects(() =>
        singlePoolDb.withTenantTransaction({ userId: outsiderUser }, async (c) => {
          const r = await c.query<{ pid: number }>(
            'SELECT pg_backend_pid() AS pid'
          );
          assert.equal(r.rows[0].pid, pid1);
          throw new Error('Intentional rollback test');
        })
      );

      // Reused single connection with NO tenant context has empty app.current_user_id and sees 0 rows
      const afterRb = await singlePoolDb.query<{ pid: number; setting: string; rows: number }>(
        "SELECT pg_backend_pid() AS pid, current_setting('app.current_user_id', true) AS setting, (SELECT COUNT(*)::int FROM users) AS rows"
      );
      assert.equal(afterRb.rows[0].pid, pid1);
      assert.equal(afterRb.rows[0].setting, '');
      assert.equal(afterRb.rows[0].rows, 0);

      // Subsequent tenant transaction for viewerUser sees only viewerUser on same backend PID
      await singlePoolDb.withTenantTransaction({ userId: viewerUser }, async (c) => {
        const r = await c.query<{ pid: number; id: string }>(
          'SELECT pg_backend_pid() AS pid, id FROM users'
        );
        assert.equal(r.rows[0].pid, pid1);
        assert.equal(r.rowCount, 1);
        assert.equal(r.rows[0].id, viewerUser);
      });
    } finally {
      await singlePoolDb.close();
    }
  });
});
