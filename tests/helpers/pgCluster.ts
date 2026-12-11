import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PostgresDatabase } from '../../api/_core/db/postgresDb.ts';
import {
  POSTGRES_ROLE_PROVISIONING_SQL,
  runPostgresMigrations
} from '../../api/_core/db/postgresMigrations.ts';

const execFileAsync = promisify(execFile);

export interface ThreeRolePgCluster {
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
    '/usr/lib/postgresql/18/bin',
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
      // Try next
    }
  }
  throw new Error('PostgreSQL binaries (initdb/pg_ctl) not found.');
}

export async function startThreeRolePostgresCluster(
  prefix = 'studiopulse-pg-'
): Promise<ThreeRolePgCluster> {
  const binDir = await resolvePostgresBinDir();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const initdbBin = path.join(binDir, `initdb${ext}`);
  const postgresBin = path.join(binDir, `postgres${ext}`);
  const pgCtlBin = path.join(binDir, `pg_ctl${ext}`);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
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

  const superUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  const superDb = new PostgresDatabase({
    connectionString: superUrl,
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
    const probe = await superDb.validateConnection();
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

  await superDb.query('CREATE DATABASE studiopulse_test');
  await superDb.close();

  const adminUrl = `postgresql://postgres@127.0.0.1:${port}/studiopulse_test`;
  const migratorUrl = `postgresql://studiopulse_migrator:migrator_test_pw@127.0.0.1:${port}/studiopulse_test`;
  const appUrl = `postgresql://studiopulse_app:app_test_pw@127.0.0.1:${port}/studiopulse_test`;

  const adminDb = new PostgresDatabase({ connectionString: adminUrl, sslMode: 'disable' });
  const migratorDb = new PostgresDatabase({ connectionString: migratorUrl, sslMode: 'disable' });

  const preMigratorSql = POSTGRES_ROLE_PROVISIONING_SQL.slice(
    0,
    POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
  )
    .replace('REPLACE_WITH_MIGRATOR_SECRET', 'migrator_test_pw')
    .replace('REPLACE_WITH_APP_SECRET', 'app_test_pw');
  await adminDb.query(preMigratorSql);
  await runPostgresMigrations(migratorDb, { correlationId: 'test-bootstrap' });
  const postMigratorSql = POSTGRES_ROLE_PROVISIONING_SQL.slice(
    POSTGRES_ROLE_PROVISIONING_SQL.indexOf('-- 3.')
  );
  await adminDb.query(postMigratorSql);

  await migratorDb.close();
  await adminDb.close();

  return {
    adminUrl,
    migratorUrl,
    appUrl,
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
