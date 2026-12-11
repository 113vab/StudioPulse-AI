import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getGlobalPostgresDb } from '../api/_core/db/postgresDb.ts';
import { runPostgresMigrations } from '../api/_core/db/postgresMigrations.ts';
import { PostgresWorkerRunner } from '../api/_core/jobs/postgresWorker.ts';
import { registerProductionWorkerHandlers } from '../api/_core/jobs/workerHandlers.ts';
import { globalLogger } from '../api/_core/observability/logger.ts';
import { resolveActiveObjectStorageProvider } from '../api/_core/storage/s3ObjectStorage.ts';

async function main(): Promise<void> {
  const db = getGlobalPostgresDb();
  if (!db.isConfigured()) {
    console.error('[StudioPulse Worker] DATABASE_URL is not configured. Exiting.');
    process.exit(1);
  }

  const probe = await db.validateConnection();
  if (!probe.ok) {
    console.error('[StudioPulse Worker] PostgreSQL connection failed:', probe.error);
    process.exit(1);
  }

  if (process.env.WORKER_RUN_MIGRATIONS === 'true') {
    await runPostgresMigrations(db, { correlationId: 'worker-startup' });
  }

  const workerId = `${os.hostname()}-${process.pid}`;
  const leaseSeconds = Math.max(10, Math.min(3600, Number(process.env.WORKER_LEASE_SECONDS || 120)));
  const runner = new PostgresWorkerRunner(workerId, db, { leaseSeconds });
  registerProductionWorkerHandlers(runner, {
    storage: resolveActiveObjectStorageProvider()
  });

  const shutdown = async () => {
    globalLogger.info('worker.shutdown', { details: { workerId } });
    runner.stop();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  globalLogger.info('worker.started', {
    details: {
      workerId,
      leaseSeconds,
      storageProvider: resolveActiveObjectStorageProvider().providerName
    }
  });
  runner.start(Number(process.env.WORKER_POLL_INTERVAL_MS || 2000));
}

const isWorkerEntrypoint =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isWorkerEntrypoint) {
  void main();
}
