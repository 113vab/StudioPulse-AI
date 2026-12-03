import type { PersistenceHealthReport } from '../../src/types/evidence.ts';
import { globalClickHouseSink } from '../_core/db/clickhouseMigrations.ts';
import { getGlobalMetadataDb } from '../_core/db/metadataDb.ts';
import { globalJobQueue } from '../_core/jobs/jobQueue.ts';
import { ApiError, withApiGateway } from '../_core/security/gateway.ts';
import {
  getObjectRetentionDays,
  globalObjectStorage
} from '../_core/storage/objectStorage.ts';

export default withApiGateway(
  {
    methods: ['GET', 'POST'],
    rateLimitBucket: 'connectors'
  },
  async (ctx) => {
    const db = getGlobalMetadataDb();

    if (ctx.method === 'POST') {
      const action = typeof ctx.body.action === 'string' ? ctx.body.action : '';
      if (action === 'prune_expired') {
        const days = getObjectRetentionDays();
        const pruneRes = globalObjectStorage.pruneExpiredObjects
          ? await globalObjectStorage.pruneExpiredObjects(days * 24 * 60 * 60 * 1000)
          : { scanned: 0, deletedCount: 0, freedBytes: 0, deletedKeys: [] };
        return {
          status: 200,
          body: {
            action: 'prune_expired',
            retentionDays: days,
            ...pruneRes
          }
        };
      }
      if (action === 'flush_clickhouse_outbox') {
        const flushRes = await globalClickHouseSink.flushOutbox(db);
        return {
          status: 200,
          body: {
            action: 'flush_clickhouse_outbox',
            ...flushRes
          }
        };
      }
      throw new ApiError(
        400,
        'INVALID_ACTION',
        'Supported POST actions: prune_expired, flush_clickhouse_outbox.'
      );
    }

    const chHealth = globalClickHouseSink.getHealth(db);
    const storageHealth = globalObjectStorage.getHealth
      ? await globalObjectStorage.getHealth()
      : {
          providerName: globalObjectStorage.providerName,
          mode: 'local_filesystem' as const,
          durableAcrossRestarts: false,
          available: true,
          objectCount: 0,
          totalSizeBytes: 0,
          retentionDays: getObjectRetentionDays(),
          cloudConfigured: false,
          notes: 'Storage health probe unavailable on custom provider.'
        };

    const counts = db.getCounts();
    const warnings: string[] = [];

    if (!chHealth.configured) {
      warnings.push(
        'ClickHouse Cloud is not configured (CLICKHOUSE_HOST missing); analytical sync is inactive while local transactional SQLite stores operational metadata.'
      );
    } else if (chHealth.lastSyncStatus === 'degraded') {
      warnings.push(
        `ClickHouse sync is degraded (${chHealth.pendingOutboxCount} queued row(s) in outbox).`
      );
    }

    if (!storageHealth.durableAcrossRestarts) {
      warnings.push(
        'Object storage is running in development temp directory mode; set ARTIFACT_STORAGE_DIR or configure cloud object storage for production durability.'
      );
    }

    if (db.isInMemory) {
      warnings.push('Transactional metadata database is running in :memory: mode (non-persistent).');
    }

    const overallStatus: PersistenceHealthReport['overallStatus'] =
      chHealth.lastSyncStatus === 'degraded'
        ? 'degraded'
        : chHealth.configured && chHealth.lastSyncStatus === 'synced' && storageHealth.durableAcrossRestarts
        ? 'healthy'
        : 'local_durable_only';

    const report: PersistenceHealthReport = {
      checkedAt: new Date().toISOString(),
      overallStatus,
      metadataDb: {
        engine: db.isInMemory ? 'in_memory_sqlite' : 'sqlite_transactional',
        schemaVersion: db.getSchemaVersion(),
        durableAcrossRestarts: !db.isInMemory,
        counts
      },
      clickhouse: chHealth,
      objectStorage: storageHealth,
      warnings
    };

    const recentJobs = globalJobQueue.listAllJobs ? globalJobQueue.listAllJobs(20, 0) : [];

    return {
      status: 200,
      body: {
        health: report,
        recentJobs
      }
    };
  }
);
