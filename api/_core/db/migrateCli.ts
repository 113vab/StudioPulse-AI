import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { PostgresDatabase } from './postgresDb.ts';
import {
  POSTGRES_MIGRATIONS,
  computeMigrationChecksum,
  getPostgresMigrationStatus,
  runPostgresMigrations
} from './postgresMigrations.ts';

async function main(): Promise<void> {
  const conn =
    process.env.MIGRATION_DATABASE_URL?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    '';

  if (!conn) {
    console.error('[StudioPulse Migrator] Set MIGRATION_DATABASE_URL or DATABASE_URL before running migrations.');
    process.exit(1);
  }

  const db = new PostgresDatabase({
    connectionString: conn,
    maxConnections: 2,
    connectionTimeoutMs: 10_000
  });

  try {
    const probe = await db.validateConnection();
    if (!probe.ok) {
      console.error('[StudioPulse Migrator] PostgreSQL connection failed:', probe.error);
      process.exit(1);
    }

    const result = await runPostgresMigrations(db, {
      correlationId: `cli-migrate-${Date.now()}`
    });
    const status = await getPostgresMigrationStatus(db);

    console.log(
      JSON.stringify({
        ok: true,
        appliedVersions: result.appliedVersions,
        currentVersion: status.currentVersion,
        pendingVersions: status.pending.map((p) => p.version),
        totalMigrations: POSTGRES_MIGRATIONS.length,
        latestChecksum: computeMigrationChecksum(
          POSTGRES_MIGRATIONS[POSTGRES_MIGRATIONS.length - 1]
        )
      })
    );
  } finally {
    await db.close();
  }
}

const isEntry =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntry) {
  main().catch((err) => {
    console.error('[StudioPulse Migrator] Migration failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
