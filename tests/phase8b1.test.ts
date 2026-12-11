import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  PostgresDatabase,
  resetGlobalPostgresDbForTests
} from '../api/_core/db/postgresDb.ts';
import {
  acceptWorkspaceInvitation,
  completePasswordReset,
  createAuthSession,
  createEmailVerificationToken,
  createPasswordResetToken,
  listWorkspaceMembers,
  lookupLoginAccount,
  lookupWorkspaceInvitationByTokenHash,
  registerUserWithPersonalWorkspace,
  resolveAuthSessionByTokenHash,
  verifyEmailToken
} from '../api/_core/db/postgresIdentity.ts';
import {
  POSTGRES_MIGRATIONS,
  POSTGRES_ROLE_PROVISIONING_SQL,
  computeMigrationChecksum,
  getPostgresMigrationStatus,
  rollbackPostgresMigrations,
  runPostgresMigrations
} from '../api/_core/db/postgresMigrations.ts';

const execFileAsync = promisify(execFile);

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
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
  port: number;
  adminUrl: string;
  migratorUrl: string;
  appUrl: string;
  rogueUrl: string;
  stop: () => Promise<void>;
}

async function startThreeRolePostgresCluster(): Promise<EphemeralPgCluster> {
  const binDir = await resolvePostgresBinDir();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const initdbBin = path.join(binDir, `initdb${ext}`);
  const postgresBin = path.join(binDir, `postgres${ext}`);
  const pgCtlBin = path.join(binDir, `pg_ctl${ext}`);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-pg8b1-'));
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

  await bootstrapAdmin.query('CREATE DATABASE studiopulse_8b1_test');
  await bootstrapAdmin.close();

  const adminUrl = `postgresql://postgres@127.0.0.1:${port}/studiopulse_8b1_test`;
  const adminDb = new PostgresDatabase({ connectionString: adminUrl, sslMode: 'disable' });

  // Provision the three-role separation from POSTGRES_ROLE_PROVISIONING_SQL plus an ungranted rogue user
  await adminDb.query(`
    CREATE ROLE studiopulse_migrator LOGIN PASSWORD 'migrator_test_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    CREATE ROLE studiopulse_auth_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;
    CREATE ROLE studiopulse_app LOGIN PASSWORD 'app_test_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    CREATE ROLE rogue_user LOGIN PASSWORD 'rogue_test_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

    GRANT studiopulse_auth_definer TO studiopulse_migrator;
    ALTER SCHEMA public OWNER TO studiopulse_migrator;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    GRANT USAGE, CREATE ON SCHEMA public TO studiopulse_migrator;
    GRANT USAGE ON SCHEMA public TO studiopulse_auth_definer;
    GRANT USAGE ON SCHEMA public TO studiopulse_app;
  `);
  await adminDb.close();

  return {
    port,
    adminUrl,
    migratorUrl: `postgresql://studiopulse_migrator:migrator_test_pw@127.0.0.1:${port}/studiopulse_8b1_test`,
    appUrl: `postgresql://studiopulse_app:app_test_pw@127.0.0.1:${port}/studiopulse_8b1_test`,
    rogueUrl: `postgresql://rogue_user:rogue_test_pw@127.0.0.1:${port}/studiopulse_8b1_test`,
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

describe('Phase 8B.1 — Migration v4, SECURITY DEFINER Role Model, Recovery/Invites & Workspace Hardening', () => {
  let cluster: EphemeralPgCluster;
  let adminDb: PostgresDatabase;
  let migratorDb: PostgresDatabase;
  let appDb: PostgresDatabase;
  let rogueDb: PostgresDatabase;

  before(async () => {
    cluster = await startThreeRolePostgresCluster();
    adminDb = new PostgresDatabase({ connectionString: cluster.adminUrl, sslMode: 'disable' });
    migratorDb = new PostgresDatabase({ connectionString: cluster.migratorUrl, sslMode: 'disable' });
    appDb = new PostgresDatabase({ connectionString: cluster.appUrl, sslMode: 'disable' });
    rogueDb = new PostgresDatabase({ connectionString: cluster.rogueUrl, sslMode: 'disable' });
  });

  after(async () => {
    await resetGlobalPostgresDbForTests();
    await rogueDb?.close().catch(() => undefined);
    await appDb?.close().catch(() => undefined);
    await migratorDb?.close().catch(() => undefined);
    await adminDb?.close().catch(() => undefined);
    await cluster?.stop();
  });

  it('[Local Real-PostgreSQL] applies v1->v2->v3->v4 cleanly as non-superuser migrator, validates checksums, provisions 3-role least privilege, and rolls back safely', async () => {
    // 1. Run v1 -> v2 -> v3 -> v4 using non-superuser studiopulse_migrator!
    const migSec = await migratorDb.checkRuntimeRoleSecurity('req-8b1-mig-sec');
    assert.equal(migSec.isSuperuser, false);
    assert.equal(migSec.bypassRls, false);

    const run1 = await runPostgresMigrations(migratorDb, { correlationId: 'req-8b1-mig-1' });
    assert.deepEqual(run1.appliedVersions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(run1.currentVersion, POSTGRES_MIGRATIONS.length);

    // Apply POSTGRES_ROLE_PROVISIONING_SQL post-migration grants & function ownership (sections 3 & 4) as cluster DBA
    const grantBlock = POSTGRES_ROLE_PROVISIONING_SQL.slice(
      POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
    );
    await adminDb.query(grantBlock);

    // 2. Idempotent re-run applies nothing
    const run2 = await runPostgresMigrations(migratorDb, { correlationId: 'req-8b1-mig-2' });
    assert.deepEqual(run2.appliedVersions, []);
    assert.equal(run2.currentVersion, POSTGRES_MIGRATIONS.length);

    // 3. Historical v1..v7 checksums preserved & tampered v1..v8 detection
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
    assert.equal(
      computeMigrationChecksum(POSTGRES_MIGRATIONS[6]),
      '05ff2dc0aabdf41725cd3f769d6014d5f5126cb3c1b9d56d452f1d1685047bea'
    );
    assert.equal(computeMigrationChecksum(POSTGRES_MIGRATIONS[7]).length, 64);

    for (let idx = 0; idx < POSTGRES_MIGRATIONS.length; idx += 1) {
      const tampered = POSTGRES_MIGRATIONS.map((m, i) =>
        i === idx ? { ...m, upSql: `${m.upSql}\n-- tampered-${idx}` } : m
      );
      await assert.rejects(
        () => runPostgresMigrations(migratorDb, { migrations: tampered }),
        (err: Error & { code?: string }) => err.code === 'MIGRATION_CHECKSUM_MISMATCH'
      );
    }

    // 4. Broken v99 recovery rolls back without leaving partial artifacts
    const brokenV9 = [
      ...POSTGRES_MIGRATIONS,
      {
        version: 99,
        name: 'v99_broken_test',
        upSql: 'CREATE TABLE temp_v9_leak (id INT); SELECT * FROM missing_table_v9;',
        downSql: 'DROP TABLE IF EXISTS temp_v9_leak;'
      }
    ];
    await assert.rejects(() => runPostgresMigrations(migratorDb, { migrations: brokenV9 }));
    assert.equal((await getPostgresMigrationStatus(migratorDb)).currentVersion, POSTGRES_MIGRATIONS.length);
    const leaked = await migratorDb.query<{ reg: string | null }>(
      "SELECT to_regclass('public.temp_v9_leak')::text AS reg"
    );
    assert.equal(leaked.rows[0]?.reg, null);

    // 5. Seed a user before testing safe v8 -> v7 -> v6 -> v5 -> v4 -> v3 rollback & reapplication
    const preUser = await registerUserWithPersonalWorkspace(appDb, {
      email: 'rollback-keep@example.com',
      displayName: 'Keep Me',
      passwordHash: '$scrypt$n=32768,r=8,p=1$saltsalt$hashhashhashhashhashhashhash',
      workspaceName: 'Keep Personal',
      workspaceSlug: 'keep-personal',
      projectName: 'Default Project',
      projectSlug: 'default-project',
      verifyTokenHash: sha256Hex('keep-verify-tok'),
      verifyExpiresAt: new Date(Date.now() + 3_600_000)
    });

    const rb7 = await rollbackPostgresMigrations(migratorDb, 7);
    assert.deepEqual(rb7.rolledBackVersions, [10, 9, 8]);
    assert.equal(rb7.currentVersion, 7);

    const rb6 = await rollbackPostgresMigrations(migratorDb, 6);
    assert.deepEqual(rb6.rolledBackVersions, [7]);
    assert.equal(rb6.currentVersion, 6);

    const rb5 = await rollbackPostgresMigrations(migratorDb, 5);
    assert.deepEqual(rb5.rolledBackVersions, [6]);
    assert.equal(rb5.currentVersion, 5);

    // Rollback v5 -> v4 preserves v4 tables/procedures and existing records
    const rb4 = await rollbackPostgresMigrations(migratorDb, 4);
    assert.deepEqual(rb4.rolledBackVersions, [5]);
    assert.equal(rb4.currentVersion, 4);
    const v5TriggerGone = await adminDb.query(
      "SELECT 1 FROM pg_trigger WHERE tgname = 'trg_workspaces_guard_org_ownership'"
    );
    assert.equal(v5TriggerGone.rowCount, 0);
    assert.ok(await resolveAuthSessionByTokenHash(appDb, sha256Hex('missing-check')) === null);

    // Dependent object blocks v4 rollback cleanly (no CASCADE silent drop)
    await migratorDb.query('CREATE VIEW v_dependent_invite_probe AS SELECT id FROM workspace_invitations');
    await assert.rejects(() => rollbackPostgresMigrations(migratorDb, 3));
    assert.equal((await getPostgresMigrationStatus(migratorDb)).currentVersion, 4);
    await migratorDb.query('DROP VIEW v_dependent_invite_probe');

    // Rollback v4 -> v3 preserves v1-v3 records and functions, drops only v4 objects
    const rb3 = await rollbackPostgresMigrations(migratorDb, 3);
    assert.deepEqual(rb3.rolledBackVersions, [4]);
    assert.equal(rb3.currentVersion, 3);

    for (const droppedTable of [
      'email_verification_tokens',
      'password_reset_tokens',
      'workspace_invitations'
    ]) {
      const reg = await migratorDb.query<{ reg: string | null }>(
        'SELECT to_regclass($1)::text AS reg',
        [`public.${droppedTable}`]
      );
      assert.equal(reg.rows[0]?.reg, null, `${droppedTable} should be dropped on v4 rollback`);
    }

    // Existing v1-v3 user & personal workspace preserved
    const preservedLogin = await lookupLoginAccount(appDb, 'rollback-keep@example.com');
    assert.equal(preservedLogin?.userId, preUser.userId);
    const absCol = await migratorDb.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'auth_sessions' AND column_name = 'absolute_expires_at'"
    );
    assert.equal(absCol.rowCount, 0);

    // Reapply v4 -> ... -> latest cleanly
    const reapply = await runPostgresMigrations(migratorDb);
    assert.deepEqual(reapply.appliedVersions, [4, 5, 6, 7, 8, 9, 10]);
    assert.equal(reapply.currentVersion, POSTGRES_MIGRATIONS.length);
    await adminDb.query(grantBlock);

    // 6. Verify 3-role properties & privilege boundaries
    const roleInfo = await adminDb.query<{
      rolname: string;
      rolsuper: boolean;
      rolcanlogin: boolean;
      rolbypassrls: boolean;
    }>(
      "SELECT rolname, rolsuper, rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname IN ('studiopulse_migrator', 'studiopulse_auth_definer', 'studiopulse_app') ORDER BY rolname"
    );
    const byName = new Map(roleInfo.rows.map((r) => [r.rolname, r]));
    assert.deepEqual(byName.get('studiopulse_app'), {
      rolname: 'studiopulse_app',
      rolsuper: false,
      rolcanlogin: true,
      rolbypassrls: false
    });
    assert.deepEqual(byName.get('studiopulse_auth_definer'), {
      rolname: 'studiopulse_auth_definer',
      rolsuper: false,
      rolcanlogin: false,
      rolbypassrls: true
    });
    assert.deepEqual(byName.get('studiopulse_migrator'), {
      rolname: 'studiopulse_migrator',
      rolsuper: false,
      rolcanlogin: true,
      rolbypassrls: false
    });

    const appSecurity = await appDb.checkRuntimeRoleSecurity('req-8b1-app-sec');
    assert.equal(appSecurity.isSuperuser, false);
    assert.equal(appSecurity.bypassRls, false);
    assert.equal(appSecurity.rlsEnforced, true);

    // studiopulse_auth_definer must NOT hold privileges on operational tables
    const definerOpsCheck = await adminDb.query<{ has_ds: boolean; has_pgmig: boolean }>(
      "SELECT has_table_privilege('studiopulse_auth_definer', 'datasets', 'SELECT') AS has_ds, has_table_privilege('studiopulse_auth_definer', 'pg_schema_migrations', 'SELECT') AS has_pgmig"
    );
    assert.equal(definerOpsCheck.rows[0].has_ds, false);
    assert.equal(definerOpsCheck.rows[0].has_pgmig, false);

    // No v4 procedure OR v2/v3 boolean predicate helper is executable by PUBLIC or ungranted rogue_user
    const pubPrivCheck = await adminDb.query<{ fn: string; pub_exec: boolean; app_exec: boolean }>(
      `SELECT p.oid::regprocedure::text AS fn,
              has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
              has_function_privilege('studiopulse_app', p.oid, 'EXECUTE') AS app_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN (
           'sp_is_workspace_member',
           'sp_is_workspace_creator',
           'sp_is_workspace_creator_initial',
           'sp_can_access_project',
           'sp_is_organization_owner',
           'sp_can_access_organization',
           'sp_register_user_with_personal_workspace',
           'sp_create_auth_session',
           'sp_resolve_auth_session',
           'sp_create_email_verification_token',
           'sp_verify_email_token',
           'sp_create_password_reset_token',
           'sp_complete_password_reset',
           'sp_list_workspace_members',
           'sp_lookup_workspace_invitation_by_token_hash',
           'sp_accept_workspace_invitation'
         )`
    );
    assert.equal(pubPrivCheck.rowCount, 16);
    for (const row of pubPrivCheck.rows) {
      assert.equal(row.pub_exec, false, `PUBLIC must not execute ${row.fn}`);
      assert.equal(row.app_exec, true, `studiopulse_app should execute ${row.fn}`);
    }

    await assert.rejects(
      () =>
        rogueDb.query('SELECT * FROM sp_lookup_login_account($1)', ['rollback-keep@example.com']),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () => rogueDb.query('SELECT sp_is_workspace_member($1, $2)', [preUser.workspaceId, 'VIEWER']),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () => rogueDb.query('SELECT sp_is_organization_owner($1)', [preUser.workspaceId]),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () => rogueDb.query('SELECT sp_can_access_organization($1)', [preUser.workspaceId]),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
  });

  it('[Local Real-PostgreSQL] enforces registration atomicity, verification lifecycle, session resolution & password reset session revocation under restricted role', async () => {
    const vTokRaw = 'verify-alice-secret-token-123456';
    const vTokHash = sha256Hex(vTokRaw);

    // 1. Atomic registration creates user + personal workspace + OWNER membership + private personal project + verification token
    const alice = await registerUserWithPersonalWorkspace(appDb, {
      email: '  Alice.Phase8B1@Example.com  ',
      displayName: 'Alice Researcher',
      passwordHash: '$scrypt$n=32768,r=8,p=1$alicesalt$alicehashvalue00000000000000',
      workspaceName: 'Alice Personal',
      workspaceSlug: 'alice-personal',
      projectName: 'My Private Project',
      projectSlug: 'my-private-project',
      verifyTokenHash: vTokHash,
      verifyExpiresAt: new Date(Date.now() + 24 * 3600_000)
    });

    assert.equal(alice.email, 'alice.phase8b1@example.com');
    assert.equal(alice.emailVerified, false);

    // Verify all 5 provisioned artifacts inside tenant context as studiopulse_app
    await appDb.withTenantTransaction({ userId: alice.userId }, async (c) => {
      const ws = await c.query<{ workspace_type: string; id: string }>(
        'SELECT id, workspace_type FROM workspaces WHERE id = $1',
        [alice.workspaceId]
      );
      assert.equal(ws.rowCount, 1);
      assert.equal(ws.rows[0].workspace_type, 'personal');

      const wm = await c.query<{ role: string }>(
        'SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
        [alice.workspaceId, alice.userId]
      );
      assert.equal(wm.rows[0]?.role, 'OWNER');

      const proj = await c.query<{ ownership_scope: string; visibility: string }>(
        'SELECT ownership_scope, visibility FROM projects WHERE id = $1',
        [alice.projectId]
      );
      assert.equal(proj.rows[0]?.ownership_scope, 'personal');
      assert.equal(proj.rows[0]?.visibility, 'private');
    });

    // Duplicate email rejected cleanly and rolls back workspace/project/token creation atomically
    await assert.rejects(
      () =>
        registerUserWithPersonalWorkspace(appDb, {
          email: 'ALICE.PHASE8B1@example.com',
          displayName: 'Duplicate Alice',
          passwordHash: '$scrypt$n=32768,r=8,p=1$dupsalt$duphashvalue000000000000000000',
          workspaceName: 'Should Rollback WS',
          workspaceSlug: 'should-rollback-ws',
          projectName: 'Rollback Proj',
          projectSlug: 'rollback-proj',
          verifyTokenHash: sha256Hex('dup-verify-token'),
          verifyExpiresAt: new Date(Date.now() + 3600_000)
        }),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_UNIQUE_VIOLATION'
    );
    const leakedWs = await adminDb.query("SELECT 1 FROM workspaces WHERE slug = 'should-rollback-ws'");
    assert.equal(leakedWs.rowCount, 0);

    // Validation error on bad token hash rolls back atomically (no user inserted)
    await assert.rejects(
      () =>
        registerUserWithPersonalWorkspace(appDb, {
          email: 'bad-token-hash@example.com',
          displayName: 'Bad Hash User',
          passwordHash: '$scrypt$n=32768,r=8,p=1$badsalt$badhashvalue000000000000000000',
          workspaceName: 'Bad Hash WS',
          workspaceSlug: 'bad-hash-ws',
          projectName: 'Bad Proj',
          projectSlug: 'bad-proj',
          verifyTokenHash: 'not-a-sha256-hex',
          verifyExpiresAt: new Date(Date.now() + 3600_000)
        }),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_QUERY_ERROR' || err.code === 'POSTGRES_CHECK_VIOLATION'
    );
    assert.equal((await lookupLoginAccount(appDb, 'bad-token-hash@example.com')), null);

    // 2. Application role cannot directly touch email_verification_tokens, password_reset_tokens, or users protected cols
    await assert.rejects(
      () => appDb.query('SELECT * FROM email_verification_tokens'),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () => appDb.query('SELECT * FROM password_reset_tokens'),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query('UPDATE users SET email_verified = TRUE WHERE id = $1', [alice.userId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // 3. Verification token expiry, superseding, consumption & reuse rejection
    const vTok2Hash = sha256Hex('verify-alice-new-token-789012');
    await createEmailVerificationToken(appDb, {
      userId: alice.userId,
      tokenHash: vTok2Hash,
      expiresAt: new Date(Date.now() + 3600_000)
    });

    // Superseded first token is rejected
    const oldVerifyRes = await verifyEmailToken(appDb, vTokHash);
    assert.equal(oldVerifyRes.verified, false);

    // Expired token rejected
    const expiredBob = await registerUserWithPersonalWorkspace(appDb, {
      email: 'bob.phase8b1@example.com',
      displayName: 'Bob Analyst',
      passwordHash: '$scrypt$n=32768,r=8,p=1$bobsalt$bobhashvalue000000000000000000',
      workspaceName: 'Bob Personal',
      workspaceSlug: 'bob-personal',
      projectName: 'Bob Project',
      projectSlug: 'bob-project',
      verifyTokenHash: sha256Hex('bob-expired-init'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });
    const expVerifyHash = sha256Hex('bob-actually-expired-tok');
    await adminDb.query(
      "INSERT INTO email_verification_tokens (user_id, email, token_hash, expires_at, created_at) VALUES ($1, $2, $3, NOW() - INTERVAL '5 minutes', NOW() - INTERVAL '2 hours')",
      [expiredBob.userId, 'bob.phase8b1@example.com', expVerifyHash]
    );
    const bobExpCheck = await verifyEmailToken(appDb, expVerifyHash);
    assert.equal(bobExpCheck.verified, false);

    // Valid token succeeds once and cannot be reused
    const verifyOk = await verifyEmailToken(appDb, vTok2Hash);
    assert.equal(verifyOk.verified, true);
    assert.equal(verifyOk.userId, alice.userId);
    const verifyReuse = await verifyEmailToken(appDb, vTok2Hash);
    assert.equal(verifyReuse.verified, false);

    // Verify email_verified=TRUE via lookup
    const aliceLookup = await lookupLoginAccount(appDb, 'alice.phase8b1@example.com');
    assert.equal(aliceLookup?.emailVerified, true);

    // 4. Session creation & rich session resolution (sp_resolve_auth_session) + absolute expiry cap
    const sess1Hash = sha256Hex('alice-session-token-1');
    const sess2Hash = sha256Hex('alice-session-token-2');
    const bobSessHash = sha256Hex('bob-session-token-1');

    const createdS1 = await createAuthSession(appDb, {
      userId: alice.userId,
      tokenHash: sess1Hash,
      expiresAt: new Date(Date.now() + 2 * 3600_000),
      absoluteExpiresAt: new Date(Date.now() + 72 * 3600_000),
      userAgent: 'TestSuite/1.0',
      ipAddress: '203.0.113.10'
    });
    await createAuthSession(appDb, {
      userId: alice.userId,
      tokenHash: sess2Hash,
      expiresAt: new Date(Date.now() + 2 * 3600_000)
    });
    await createAuthSession(appDb, {
      userId: expiredBob.userId,
      tokenHash: bobSessHash,
      expiresAt: new Date(Date.now() + 2 * 3600_000)
    });

    const resolved1 = await resolveAuthSessionByTokenHash(appDb, sess1Hash);
    assert.ok(resolved1);
    assert.equal(resolved1.sessionId, createdS1.sessionId);
    assert.equal(resolved1.userId, alice.userId);
    assert.equal(resolved1.accountStatus, 'active');
    assert.equal(resolved1.emailVerified, true);
    assert.equal(resolved1.revokedAt, null);
    assert.equal(resolved1.isValid, true);
    assert.equal((resolved1 as unknown as Record<string, unknown>).token_hash, undefined);
    assert.equal((resolved1 as unknown as Record<string, unknown>).tokenHash, undefined);
    assert.equal((resolved1 as unknown as Record<string, unknown>).password_hash, undefined);

    // Cannot extend expires_at past absolute_expires_at, and cannot directly mutate auth_sessions.token_hash / user_id / absolute_expires_at
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query(
            "UPDATE auth_sessions SET expires_at = absolute_expires_at + INTERVAL '1 hour' WHERE id = $1",
            [createdS1.sessionId]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query('UPDATE auth_sessions SET token_hash = $1 WHERE id = $2', [
            sha256Hex('tampered-hash'),
            createdS1.sessionId
          ])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query("UPDATE auth_sessions SET absolute_expires_at = NOW() + INTERVAL '999 days' WHERE id = $1", [
            createdS1.sessionId
          ])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    // Allowed auth_sessions lifecycle updates (last_seen_at, expires_at within bound, revoked_at) succeed
    await appDb.withTenantTransaction({ userId: alice.userId }, async (c) => {
      await c.query(
        "UPDATE auth_sessions SET last_seen_at = NOW(), expires_at = NOW() + INTERVAL '3 hours' WHERE id = $1",
        [createdS1.sessionId]
      );
    });

    // 5. Password reset token issuance & atomic password reset + full session revocation
    const nonExistentIssue = await createPasswordResetToken(appDb, {
      email: 'nobody-exists@example.com',
      tokenHash: sha256Hex('unused-nobody'),
      expiresAt: new Date(Date.now() + 3600_000)
    });
    assert.equal(nonExistentIssue.issued, false);

    const resetTokRaw = 'reset-alice-secret-token-445566';
    const resetTokHash = sha256Hex(resetTokRaw);
    const issued = await createPasswordResetToken(appDb, {
      email: 'Alice.Phase8B1@Example.com',
      tokenHash: resetTokHash,
      expiresAt: new Date(Date.now() + 3600_000),
      requestedIp: '203.0.113.11'
    });
    assert.equal(issued.issued, true);
    assert.equal(issued.userId, alice.userId);

    // Expired reset token cannot reset password
    const expiredResetHash = sha256Hex('alice-expired-reset-tok');
    await adminDb.query(
      "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at) VALUES ($1, $2, NOW() - INTERVAL '1 minute', NOW() - INTERVAL '1 hour')",
      [alice.userId, expiredResetHash]
    );
    const expResetRes = await completePasswordReset(appDb, {
      tokenHash: expiredResetHash,
      newPasswordHash: '$scrypt$n=32768,r=8,p=1$expsalt$exphash000000000000000000000'
    });
    assert.equal(expResetRes.resetCompleted, false);

    // Valid reset updates password hash AND atomically revokes ALL Alice sessions (not Bob's!)
    const newHash = '$scrypt$n=32768,r=8,p=1$newsalt$newhashvalue000000000000000000';
    const resetRes = await completePasswordReset(appDb, {
      tokenHash: resetTokHash,
      newPasswordHash: newHash
    });
    assert.equal(resetRes.resetCompleted, true);
    assert.equal(resetRes.userId, alice.userId);
    assert.equal(resetRes.sessionsRevoked, 2);

    // Reuse fails
    const resetReuse = await completePasswordReset(appDb, {
      tokenHash: resetTokHash,
      newPasswordHash: '$scrypt$n=32768,r=8,p=1$reuse$reusehash00000000000000000000'
    });
    assert.equal(resetReuse.resetCompleted, false);

    // Alice's sessions are revoked (isValid=false, revokedAt!=null); Bob's remains valid
    const resolvedAfterReset1 = await resolveAuthSessionByTokenHash(appDb, sess1Hash);
    const resolvedAfterReset2 = await resolveAuthSessionByTokenHash(appDb, sess2Hash);
    const bobResolved = await resolveAuthSessionByTokenHash(appDb, bobSessHash);
    assert.equal(resolvedAfterReset1?.isValid, false);
    assert.ok(resolvedAfterReset1?.revokedAt);
    assert.equal(resolvedAfterReset2?.isValid, false);
    assert.equal(bobResolved?.isValid, true);
    assert.equal((await lookupLoginAccount(appDb, 'alice.phase8b1@example.com'))?.passwordHash, newHash);

    // Expired idle window, absolute window, and suspended user status all resolve safely with isValid = false
    const expiredSessHash = sha256Hex('bob-expired-idle-session');
    await adminDb.query(
      "INSERT INTO auth_sessions (user_id, token_hash, created_at, expires_at, absolute_expires_at) VALUES ($1, $2, NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 minute', NOW() + INTERVAL '5 days')",
      [expiredBob.userId, expiredSessHash]
    );
    const expiredSess = await resolveAuthSessionByTokenHash(appDb, expiredSessHash);
    assert.equal(expiredSess?.isValid, false);
    assert.equal(expiredSess?.accountStatus, 'active');

    await adminDb.query("UPDATE users SET status = 'suspended' WHERE id = $1", [expiredBob.userId]);
    const suspendedBobSess = await resolveAuthSessionByTokenHash(appDb, bobSessHash);
    assert.equal(suspendedBobSess?.accountStatus, 'suspended');
    assert.equal(suspendedBobSess?.isValid, false);
    await adminDb.query("UPDATE users SET status = 'active' WHERE id = $1", [expiredBob.userId]);
  });

  it('[Local Real-PostgreSQL] enforces workspace protection, personal invite rejection, invite RBAC, concurrent last-OWNER safety & transfer without caller GUC bypass', async () => {
    // Setup verified Alice (OWNER), Bob (invited/ADMIN), Carol (invited/VIEWER), Unverified Dave, Outsider Eve
    const alice = await registerUserWithPersonalWorkspace(appDb, {
      email: 'ws-alice@example.com',
      displayName: 'WS Alice',
      passwordHash: '$scrypt$n=32768,r=8,p=1$salt1$hashhashhashhashhashhash0001',
      workspaceName: 'WS Alice Personal',
      workspaceSlug: 'ws-alice-personal',
      projectName: 'Alice Priv',
      projectSlug: 'alice-priv',
      verifyTokenHash: sha256Hex('ws-alice-ver'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });
    await verifyEmailToken(appDb, sha256Hex('ws-alice-ver'));

    const bob = await registerUserWithPersonalWorkspace(appDb, {
      email: 'ws-bob@example.com',
      displayName: 'WS Bob',
      passwordHash: '$scrypt$n=32768,r=8,p=1$salt2$hashhashhashhashhashhash0002',
      workspaceName: 'WS Bob Personal',
      workspaceSlug: 'ws-bob-personal',
      projectName: 'Bob Priv',
      projectSlug: 'bob-priv',
      verifyTokenHash: sha256Hex('ws-bob-ver'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });
    await verifyEmailToken(appDb, sha256Hex('ws-bob-ver'));

    const carol = await registerUserWithPersonalWorkspace(appDb, {
      email: 'ws-carol@example.com',
      displayName: 'WS Carol',
      passwordHash: '$scrypt$n=32768,r=8,p=1$salt3$hashhashhashhashhashhash0003',
      workspaceName: 'WS Carol Personal',
      workspaceSlug: 'ws-carol-personal',
      projectName: 'Carol Priv',
      projectSlug: 'carol-priv',
      verifyTokenHash: sha256Hex('ws-carol-ver'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });
    await verifyEmailToken(appDb, sha256Hex('ws-carol-ver'));

    const unverifiedDave = await registerUserWithPersonalWorkspace(appDb, {
      email: 'ws-dave@example.com',
      displayName: 'Unverified Dave',
      passwordHash: '$scrypt$n=32768,r=8,p=1$salt4$hashhashhashhashhashhash0004',
      workspaceName: 'WS Dave Personal',
      workspaceSlug: 'ws-dave-personal',
      projectName: 'Dave Priv',
      projectSlug: 'dave-priv',
      verifyTokenHash: sha256Hex('ws-dave-ver'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });

    const eve = await registerUserWithPersonalWorkspace(appDb, {
      email: 'ws-eve@example.com',
      displayName: 'Outsider Eve',
      passwordHash: '$scrypt$n=32768,r=8,p=1$salt5$hashhashhashhashhashhash0005',
      workspaceName: 'WS Eve Personal',
      workspaceSlug: 'ws-eve-personal',
      projectName: 'Eve Priv',
      projectSlug: 'eve-priv',
      verifyTokenHash: sha256Hex('ws-eve-ver'),
      verifyExpiresAt: new Date(Date.now() + 3600_000)
    });
    await verifyEmailToken(appDb, sha256Hex('ws-eve-ver'));

    // 1. Personal workspaces CANNOT accept shared invitations or direct multi-user memberships
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query(
            `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
             VALUES ($1, 'ws-bob@example.com', 'ANALYST', $2, $3, NOW() + INTERVAL '7 days')`,
            [alice.workspaceId, sha256Hex('personal-ws-invite-attempt'), alice.userId]
          )
        ),
      (err: Error & { code?: string }) =>
        err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE' || err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    // Even if inserted by superuser bypassing policy, trigger & accept reject personal workspace!
    await assert.rejects(
      () =>
        adminDb.query(
          `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
           VALUES ($1, 'ws-bob@example.com', 'ANALYST', $2, $3, NOW() + INTERVAL '7 days')`,
          [alice.workspaceId, sha256Hex('admin-personal-ws-invite-attempt'), alice.userId]
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query(
            "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'VIEWER', $3)",
            [alice.workspaceId, bob.userId, alice.userId]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    // 2. Alice creates a shared workspace
    const sharedWsId = await appDb.withTenantTransaction({ userId: alice.userId }, async (c) => {
      const ws = await c.query<{ id: string }>(
        "INSERT INTO workspaces (name, slug, workspace_type, created_by_user_id) VALUES ('Studio Team', 'studio-team', 'shared', $1) RETURNING id",
        [alice.userId]
      );
      await c.query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'OWNER', $2)",
        [ws.rows[0].id, alice.userId]
      );
      return ws.rows[0].id;
    });

    // 3. OWNER invites Bob (ADMIN), unverified Dave (VIEWER), and Carol (ANALYST via Bob once Bob joins)
    const bobInviteHash = sha256Hex('bob-invite-token-001');
    const daveInviteHash = sha256Hex('dave-invite-token-001');
    await appDb.withTenantTransaction({ userId: alice.userId }, async (c) => {
      await c.query(
        `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
         VALUES ($1, 'WS-BOB@example.com', 'ADMIN', $2, $3, NOW() + INTERVAL '7 days')`,
        [sharedWsId, bobInviteHash, alice.userId]
      );
      await c.query(
        `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
         VALUES ($1, 'ws-dave@example.com', 'VIEWER', $2, $3, NOW() + INTERVAL '7 days')`,
        [sharedWsId, daveInviteHash, alice.userId]
      );
    });

    // token_hash cannot be read via SELECT on workspace_invitations by studiopulse_app
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query('SELECT token_hash FROM workspace_invitations')
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Safe invitation lookup returns workspace name/role without token_hash
    const bobInvitePreview = await lookupWorkspaceInvitationByTokenHash(appDb, bobInviteHash);
    assert.equal(bobInvitePreview?.isValid, true);
    assert.equal(bobInvitePreview?.workspaceName, 'Studio Team');
    assert.equal(bobInvitePreview?.role, 'ADMIN');

    // Eve cannot accept Bob's invitation (email mismatch)
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: eve.userId }, (c) =>
          acceptWorkspaceInvitation(c, bobInviteHash)
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Unverified Dave cannot accept his invitation until email verified
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: unverifiedDave.userId }, (c) =>
          acceptWorkspaceInvitation(c, daveInviteHash)
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Concurrent double-accept by Bob -> exactly 1 succeeds, 1 fails
    const [bobAcceptA, bobAcceptB] = await Promise.allSettled([
      appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
        acceptWorkspaceInvitation(c, bobInviteHash)
      ),
      appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
        acceptWorkspaceInvitation(c, bobInviteHash)
      )
    ]);
    assert.equal([bobAcceptA, bobAcceptB].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([bobAcceptA, bobAcceptB].filter((r) => r.status === 'rejected').length, 1);

    // 4. ADMIN RBAC & workspace protected columns:
    // Bob (ADMIN) CANNOT invite another ADMIN
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
          c.query(
            `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
             VALUES ($1, 'ws-carol@example.com', 'ADMIN', $2, $3, NOW() + INTERVAL '7 days')`,
            [sharedWsId, sha256Hex('carol-admin-attempt'), bob.userId]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Bob (ADMIN) CAN invite Carol as VIEWER and CAN update allowed workspace metadata (`name`), NOT `workspace_type` / `created_by_user_id`
    const carolInviteHash = sha256Hex('carol-viewer-token-001');
    await appDb.withTenantTransaction({ userId: bob.userId }, async (c) => {
      await c.query(
        `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by_user_id, expires_at)
         VALUES ($1, 'ws-carol@example.com', 'VIEWER', $2, $3, NOW() + INTERVAL '7 days')`,
        [sharedWsId, carolInviteHash, bob.userId]
      );
      await c.query("UPDATE workspaces SET name = 'Studio Team Renamed' WHERE id = $1", [sharedWsId]);
    });
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
          c.query("UPDATE workspaces SET workspace_type = 'personal' WHERE id = $1", [sharedWsId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
          c.query('UPDATE workspaces SET created_by_user_id = $1 WHERE id = $2', [bob.userId, sharedWsId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
          c.query('UPDATE workspaces SET organization_id = gen_random_uuid() WHERE id = $1', [sharedWsId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
          c.query("UPDATE workspaces SET created_at = NOW() - INTERVAL '10 days' WHERE id = $1", [sharedWsId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
          c.query('UPDATE workspaces SET id = gen_random_uuid() WHERE id = $1', [sharedWsId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Revoking Dave's invite via direct UPDATE succeeds; mutating email/role/accepted_at directly is blocked
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query('UPDATE workspace_invitations SET accepted_at = NOW() WHERE token_hash = $1', [daveInviteHash])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
      c.query("UPDATE workspace_invitations SET revoked_at = NOW() WHERE workspace_id = $1 AND email = 'ws-dave@example.com' AND revoked_at IS NULL", [sharedWsId])
    );
    await adminDb.query('UPDATE users SET email_verified = TRUE WHERE id = $1', [unverifiedDave.userId]);
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: unverifiedDave.userId }, (c) =>
          acceptWorkspaceInvitation(c, daveInviteHash)
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_QUERY_ERROR'
    );

    // Carol accepts invite and can call sp_list_workspace_members (VIEWER), while Eve (outsider) is blocked
    await appDb.withTenantTransaction({ userId: carol.userId }, (c) =>
      acceptWorkspaceInvitation(c, carolInviteHash)
    );
    const membersSeenByCarol = await appDb.withTenantTransaction({ userId: carol.userId }, (c) =>
      listWorkspaceMembers(c, sharedWsId)
    );
    assert.deepEqual(
      membersSeenByCarol.map((m) => [m.email, m.role]),
      [
        ['ws-alice@example.com', 'OWNER'],
        ['ws-bob@example.com', 'ADMIN'],
        ['ws-carol@example.com', 'VIEWER']
      ]
    );
    await assert.rejects(
      () => appDb.withTenantTransaction({ userId: eve.userId }, (c) => listWorkspaceMembers(c, sharedWsId)),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Cross-tenant invitation visibility: Eve sees 0 invitations for sharedWsId
    const eveInvites = await appDb.withTenantTransaction({ userId: eve.userId }, (c) =>
      c.query('SELECT id FROM workspace_invitations WHERE workspace_id = $1', [sharedWsId])
    );
    assert.equal(eveInvites.rowCount, 0);

    // 5. Last-OWNER protection cannot be bypassed via custom GUC app.allow_owner_transfer
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, async (c) => {
          await c.query("SELECT set_config('app.allow_owner_transfer', 'true', true)");
          await c.query(
            "UPDATE workspace_memberships SET role = 'ADMIN' WHERE workspace_id = $1 AND user_id = $2",
            [sharedWsId, alice.userId]
          );
        }),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_CHECK_VIOLATION'
    );

    // Promote Bob to co-OWNER, then race concurrent deletion of Alice and Bob -> exactly 1 OWNER remains
    await appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
      c.query(
        "UPDATE workspace_memberships SET role = 'OWNER' WHERE workspace_id = $1 AND user_id = $2",
        [sharedWsId, bob.userId]
      )
    );
    const [delA, delB] = await Promise.allSettled([
      appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
        c.query('DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2', [
          sharedWsId,
          alice.userId
        ])
      ),
      appDb.withTenantTransaction({ userId: bob.userId }, (c) =>
        c.query('DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2', [
          sharedWsId,
          bob.userId
        ])
      )
    ]);
    assert.equal([delA, delB].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([delA, delB].filter((r) => r.status === 'rejected').length, 1);

    const remainingOwners = await adminDb.query<{ user_id: string }>(
      "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role = 'OWNER'",
      [sharedWsId]
    );
    assert.equal(remainingOwners.rowCount, 1);
    const currentOwnerId = remainingOwners.rows[0].user_id;

    // Atomic ownership transfer from currentOwner -> Carol succeeds cleanly (promote first, demote caller second)
    await appDb.withTenantTransaction({ userId: currentOwnerId }, (c) =>
      c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [sharedWsId, carol.userId])
    );
    const afterTransferOwners = await adminDb.query<{ user_id: string; role: string }>(
      'SELECT user_id, role FROM workspace_memberships WHERE workspace_id = $1',
      [sharedWsId]
    );
    const ownerRoles = afterTransferOwners.rows.filter((r) => r.role === 'OWNER');
    assert.deepEqual(
      ownerRoles.map((r) => r.user_id),
      [carol.userId]
    );

    // Concurrent ownership transfer (Carol -> Eve, verified member) racing against currentOwnerId self-delete
    // never drops OWNER count to 0
    await adminDb.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
       VALUES ($1, $2, 'VIEWER', $3)
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [sharedWsId, eve.userId, carol.userId]
    );
    await appDb.withTenantTransaction({ userId: carol.userId }, (c) =>
      c.query(
        "UPDATE workspace_memberships SET role = 'OWNER' WHERE workspace_id = $1 AND user_id = $2",
        [sharedWsId, currentOwnerId]
      )
    );
    await Promise.allSettled([
      appDb.withTenantTransaction({ userId: carol.userId }, (c) =>
        c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [sharedWsId, eve.userId])
      ),
      appDb.withTenantTransaction({ userId: currentOwnerId }, (c) =>
        c.query('DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2', [
          sharedWsId,
          currentOwnerId
        ])
      )
    ]);
    const finalOwners = await adminDb.query<{ user_id: string }>(
      "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role = 'OWNER'",
      [sharedWsId]
    );
    assert.ok((finalOwners.rowCount ?? 0) >= 1, 'At least one OWNER must always remain after concurrent transfer/delete');

    // 6. Unauthorized transfer rejected + concurrent transfer vs concurrent transfer preserves >= 1 valid OWNER
    const nonOwnerMember = (
      await adminDb.query<{ user_id: string }>(
        "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role <> 'OWNER' LIMIT 1",
        [sharedWsId]
      )
    ).rows[0]?.user_id;
    assert.ok(nonOwnerMember, 'Expected at least one non-OWNER member to verify unauthorized transfer rejection');
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: nonOwnerMember }, (c) =>
          c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [sharedWsId, nonOwnerMember])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: unverifiedDave.userId }, (c) =>
          c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [sharedWsId, unverifiedDave.userId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    const coOwnerRows = await adminDb.query<{ user_id: string }>(
      "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role = 'OWNER' ORDER BY joined_at ASC",
      [sharedWsId]
    );
    const ownerOne = coOwnerRows.rows[0].user_id;
    const secondOwnerCandidate = ownerOne === alice.userId ? bob.userId : alice.userId;
    if (coOwnerRows.rows.length < 2) {
      await adminDb.query(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
         VALUES ($1, $2, 'OWNER', $3)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'OWNER'`,
        [sharedWsId, secondOwnerCandidate, ownerOne]
      );
    }
    const twoOwners = (
      await adminDb.query<{ user_id: string }>(
        "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role = 'OWNER'",
        [sharedWsId]
      )
    ).rows.map((r) => r.user_id);
    assert.ok(twoOwners.length >= 2);

    const [tResA, tResB] = await Promise.allSettled([
      appDb.withTenantTransaction({ userId: twoOwners[0] }, (c) =>
        c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [sharedWsId, unverifiedDave.userId])
      ),
      appDb.withTenantTransaction({ userId: twoOwners[1] }, (c) =>
        c.query('SELECT sp_transfer_workspace_ownership($1, $2)', [sharedWsId, nonOwnerMember])
      )
    ]);
    assert.ok(
      [tResA, tResB].some((r) => r.status === 'fulfilled'),
      'At least one valid concurrent ownership transfer should succeed'
    );
    const postDualTransferOwners = await adminDb.query<{ user_id: string }>(
      "SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role = 'OWNER'",
      [sharedWsId]
    );
    assert.ok((postDualTransferOwners.rowCount ?? 0) >= 1);

    // 7. v5 Organization ownership security remediation
    const orgB = await appDb.withTenantTransaction({ userId: bob.userId }, async (c) => {
      const org = await c.query<{ id: string }>(
        "INSERT INTO organizations (name, slug, owner_user_id) VALUES ('Bob Org', 'bob-org', $1) RETURNING id",
        [bob.userId]
      );
      return org.rows[0].id;
    });

    // User A (Alice) CANNOT create a workspace linked to User B's (Bob's) organization
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query(
            "INSERT INTO workspaces (organization_id, name, slug, workspace_type, created_by_user_id) VALUES ($1, 'Hijack WS', 'hijack-ws', 'shared', $2)",
            [orgB, alice.userId]
          )
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // User A creates her own workspace (organization_id = NULL) and CANNOT update it to link Bob's organization
    const aliceOwnSharedWsId = await appDb.withTenantTransaction({ userId: alice.userId }, async (c) => {
      const ws = await c.query<{ id: string }>(
        "INSERT INTO workspaces (organization_id, name, slug, workspace_type, created_by_user_id) VALUES (NULL, 'Alice Independent Team', 'alice-indep-team', 'shared', $1) RETURNING id",
        [alice.userId]
      );
      await c.query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'OWNER', $2)",
        [ws.rows[0].id, alice.userId]
      );
      return ws.rows[0].id;
    });

    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query('UPDATE workspaces SET organization_id = $1 WHERE id = $2', [orgB, aliceOwnSharedWsId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );

    // Alice still sees 0 rows when querying Bob's organization
    const aliceOrgCheck = await appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
      c.query('SELECT id FROM organizations WHERE id = $1', [orgB])
    );
    assert.equal(aliceOrgCheck.rowCount, 0);

    // User B (Bob), as actual org owner, CAN create a workspace linked to orgB AND update his own NULL-org workspace to orgB
    const bobLinkedWsId = await appDb.withTenantTransaction({ userId: bob.userId }, async (c) => {
      const ws1 = await c.query<{ id: string }>(
        "INSERT INTO workspaces (organization_id, name, slug, workspace_type, created_by_user_id) VALUES ($1, 'Bob Org WS', 'bob-org-ws', 'shared', $2) RETURNING id",
        [orgB, bob.userId]
      );
      await c.query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'OWNER', $2)",
        [ws1.rows[0].id, bob.userId]
      );

      const ws2 = await c.query<{ id: string }>(
        "INSERT INTO workspaces (organization_id, name, slug, workspace_type, created_by_user_id) VALUES (NULL, 'Bob Upgrade WS', 'bob-upgrade-ws', 'shared', $1) RETURNING id",
        [bob.userId]
      );
      await c.query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'OWNER', $2)",
        [ws2.rows[0].id, bob.userId]
      );
      await c.query('UPDATE workspaces SET organization_id = $1 WHERE id = $2', [orgB, ws2.rows[0].id]);

      // Add Alice as ADMIN to ws1 so we also confirm ADMIN can rename an org-linked workspace while NOT changing org
      await c.query(
        "INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id) VALUES ($1, $2, 'ADMIN', $3)",
        [ws1.rows[0].id, alice.userId, bob.userId]
      );
      return ws1.rows[0].id;
    });

    await appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
      c.query("UPDATE workspaces SET name = 'Bob Org WS Renamed By Admin' WHERE id = $1", [bobLinkedWsId])
    );
    await assert.rejects(
      () =>
        appDb.withTenantTransaction({ userId: alice.userId }, (c) =>
          c.query('UPDATE workspaces SET organization_id = NULL WHERE id = $1', [bobLinkedWsId])
        ),
      (err: Error & { code?: string }) => err.code === 'POSTGRES_INSUFFICIENT_PRIVILEGE'
    );
  });
});
