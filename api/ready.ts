import { getClickHouseClient, isClickHouseConfigured } from './_clickhouse.ts';
import { getGlobalPostgresDb } from './_core/db/postgresDb.ts';
import { getPostgresMigrationStatus } from './_core/db/postgresMigrations.ts';
import { withApiGateway } from './_core/security/gateway.ts';
import { resolveS3StorageConfig } from './_core/storage/s3ObjectStorage.ts';

export default withApiGateway(
  {
    methods: ['GET'],
    requireAuthIfConfigured: false,
    allowCredentials: false
  },
  async () => {
    const db = getGlobalPostgresDb();
    const pgConfigured = db.isConfigured();
    let pgConnected = false;
    let schemaVersion: number | null = null;
    let pendingMigrationsCount: number | null = null;
    let migrationStatusVerified = false;

    if (pgConfigured) {
      const probe = await db.validateConnection();
      pgConnected = probe.ok;
      if (probe.ok) {
        try {
          const status = await getPostgresMigrationStatus(db);
          schemaVersion = status.currentVersion;
          pendingMigrationsCount = status.pending.length;
          migrationStatusVerified = true;
        } catch {
          schemaVersion = null;
          pendingMigrationsCount = null;
          migrationStatusVerified = false;
        }
      }
    }

    const s3Configured = Boolean(resolveS3StorageConfig());
    const geminiConfigured = Boolean(
      process.env.GEMINI_API_KEY?.trim() && !process.env.GEMINI_API_KEY.trim().startsWith('your_')
    );
    const clickhouseRequired =
      process.env.REQUIRE_CLICKHOUSE_FOR_READINESS?.trim().toLowerCase() === 'true';
    const clickhouseConfigured = isClickHouseConfigured();
    let clickhouseHealthy = !clickhouseRequired;

    if (clickhouseRequired) {
      clickhouseHealthy = false;
      if (clickhouseConfigured) {
        try {
          const client = await getClickHouseClient();
          if (client) {
            const ping = await client.ping();
            clickhouseHealthy = Boolean(ping.success);
          }
        } catch {
          clickhouseHealthy = false;
        }
      }
    }

    // Fail closed whenever PostgreSQL or its migration status cannot be positively confirmed
    const ready =
      pgConfigured &&
      pgConnected &&
      migrationStatusVerified &&
      pendingMigrationsCount === 0 &&
      clickhouseHealthy;

    return {
      status: ready ? 200 : 503,
      body: {
        ready,
        service: 'studiopulse-api',
        timestamp: new Date().toISOString(),
        dependencies: {
          postgres: {
            configured: pgConfigured,
            connected: pgConnected,
            migrationStatusVerified,
            schemaVersion,
            pendingMigrations: pendingMigrationsCount
          },
          objectStorage: {
            mode: s3Configured ? 's3_compatible' : 'local_filesystem',
            cloudConfigured: s3Configured
          },
          ai: {
            geminiConfigured
          },
          clickhouse: {
            configured: clickhouseConfigured,
            required: clickhouseRequired,
            healthy: clickhouseHealthy,
            optional: !clickhouseRequired
          }
        }
      }
    };
  }
);
