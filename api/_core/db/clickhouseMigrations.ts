import crypto from 'node:crypto';
import { createClient } from '@clickhouse/client';
import type { ClickHousePersistenceHealth } from '../../../src/types/evidence.ts';
import type { SqliteMetadataDatabase } from './metadataDb.ts';

export const CLICKHOUSE_SCHEMA_VERSION = 1;

export const CLICKHOUSE_PHASE6_TABLES = [
  'studiopulse_schema_migrations',
  'sp_video_assets',
  'sp_analysis_jobs',
  'sp_content_analyses',
  'sp_playback_sessions',
  'sp_playback_events',
  'sp_qoe_metrics',
  'sp_evidence_nodes',
  'sp_evidence_edges'
] as const;

export interface ClickHouseClientLike {
  command(params: { query: string }): Promise<unknown>;
  query(params: { query: string; format?: string }): Promise<{ json(): Promise<unknown> }>;
  insert(params: { table: string; values: unknown[]; format: 'JSONEachRow' }): Promise<unknown>;
  close(): Promise<void>;
}

export function isClickHouseEnvConfigured(): boolean {
  const host = process.env.CLICKHOUSE_HOST?.trim();
  return Boolean(host && host !== '' && !host.startsWith('https://your-'));
}

export interface ClickHouseMigrationStep {
  version: number;
  name: string;
  statements: string[];
}

export const CLICKHOUSE_MIGRATIONS: ClickHouseMigrationStep[] = [
  {
    version: 1,
    name: 'phase6_universal_video_and_qoe_tables',
    statements: [
      `CREATE TABLE IF NOT EXISTS studiopulse_schema_migrations (
        version UInt32,
        name String,
        applied_at DateTime64(3) DEFAULT now64(3)
      ) ENGINE = MergeTree() ORDER BY (version)`,

      `CREATE TABLE IF NOT EXISTS sp_video_assets (
        id String,
        source_type LowCardinality(String),
        external_id Nullable(String),
        source_url Nullable(String),
        title String,
        status LowCardinality(String),
        user_consent UInt8,
        created_at DateTime64(3),
        updated_at DateTime64(3),
        payload_json String
      ) ENGINE = ReplacingMergeTree(updated_at)
        PARTITION BY toYYYYMM(created_at)
        ORDER BY (source_type, id)`,

      `CREATE TABLE IF NOT EXISTS sp_analysis_jobs (
        id String,
        video_id String,
        job_type LowCardinality(String),
        status LowCardinality(String),
        progress_pct UInt8,
        stage String,
        attempts UInt8,
        created_at DateTime64(3),
        updated_at DateTime64(3),
        payload_json String
      ) ENGINE = ReplacingMergeTree(updated_at)
        PARTITION BY toYYYYMM(created_at)
        ORDER BY (video_id, id)`,

      `CREATE TABLE IF NOT EXISTS sp_content_analyses (
        id String,
        video_id String,
        job_id String,
        status LowCardinality(String),
        analyzed_at DateTime64(3),
        payload_json String
      ) ENGINE = ReplacingMergeTree(analyzed_at)
        PARTITION BY toYYYYMM(analyzed_at)
        ORDER BY (video_id, id)`,

      `CREATE TABLE IF NOT EXISTS sp_playback_sessions (
        id String,
        video_id Nullable(String),
        source_type LowCardinality(String),
        status LowCardinality(String),
        event_count UInt32,
        created_at DateTime64(3),
        updated_at DateTime64(3),
        ended_at Nullable(DateTime64(3)),
        payload_json String
      ) ENGINE = ReplacingMergeTree(updated_at)
        PARTITION BY toYYYYMM(created_at)
        ORDER BY (source_type, id)`,

      `CREATE TABLE IF NOT EXISTS sp_playback_events (
        session_id String,
        event_id String,
        event_type LowCardinality(String),
        source_type LowCardinality(String),
        client_timestamp_ms Int64,
        sequence_index UInt32,
        position_sec Nullable(Float32),
        duration_sec Nullable(Float32),
        quality_label Nullable(String),
        dropped_frames Nullable(UInt32),
        received_at DateTime64(3),
        payload_json String,
        INDEX idx_event_type event_type TYPE set(32) GRANULARITY 2,
        INDEX idx_event_id event_id TYPE bloom_filter(0.01) GRANULARITY 1
      ) ENGINE = MergeTree()
        PARTITION BY toYYYYMM(received_at)
        ORDER BY (session_id, client_timestamp_ms, event_id)
        TTL received_at + INTERVAL 90 DAY`,

      `CREATE TABLE IF NOT EXISTS sp_qoe_metrics (
        id String,
        session_id String,
        source_type LowCardinality(String),
        is_official_p1203 UInt8 DEFAULT 0,
        startup_delay_ms Nullable(Float64),
        buffering_event_count Nullable(UInt32),
        total_buffering_duration_ms Nullable(Float64),
        rebuffer_ratio Nullable(Float64),
        completion_ratio Nullable(Float64),
        stability_score Nullable(Float64),
        computed_at DateTime64(3),
        payload_json String
      ) ENGINE = ReplacingMergeTree(computed_at)
        PARTITION BY toYYYYMM(computed_at)
        ORDER BY (session_id, id)`,

      `CREATE TABLE IF NOT EXISTS sp_evidence_nodes (
        id String,
        scope_id String,
        evidence_type LowCardinality(String),
        source_ref_id String,
        timestamp_sec Nullable(Float64),
        provenance LowCardinality(String),
        confidence Nullable(Float32),
        created_at DateTime64(3),
        payload_json String,
        INDEX idx_provenance provenance TYPE set(8) GRANULARITY 2
      ) ENGINE = ReplacingMergeTree(created_at)
        ORDER BY (scope_id, id)`,

      `CREATE TABLE IF NOT EXISTS sp_evidence_edges (
        id String,
        scope_id String,
        source_node_id String,
        target_node_id String,
        relationship_type LowCardinality(String),
        provenance LowCardinality(String),
        non_causal UInt8,
        created_at DateTime64(3)
      ) ENGINE = ReplacingMergeTree(created_at)
        ORDER BY (scope_id, source_node_id, target_node_id, id)`
    ]
  }
];

export async function runClickHouseMigrations(
  client: ClickHouseClientLike
): Promise<{ appliedVersions: number[]; currentVersion: number }> {
  await client.command({
    query: CLICKHOUSE_MIGRATIONS[0].statements[0]
  });

  let existingVersions = new Set<number>();
  try {
    const res = await client.query({
      query: 'SELECT version FROM studiopulse_schema_migrations',
      format: 'JSONEachRow'
    });
    const rows = (await res.json()) as Array<{ version?: number }>;
    if (Array.isArray(rows)) {
      existingVersions = new Set(rows.map((r) => Number(r.version)));
    }
  } catch {
    // Empty or fresh migrations table
  }

  const appliedVersions: number[] = [];
  for (const step of CLICKHOUSE_MIGRATIONS) {
    if (existingVersions.has(step.version)) continue;
    for (const stmt of step.statements) {
      await client.command({ query: stmt });
    }
    await client.insert({
      table: 'studiopulse_schema_migrations',
      values: [{ version: step.version, name: step.name }],
      format: 'JSONEachRow'
    });
    appliedVersions.push(step.version);
  }

  return {
    appliedVersions,
    currentVersion: CLICKHOUSE_SCHEMA_VERSION
  };
}

export type ClickHouseClientFactory = () => ClickHouseClientLike | null;

function defaultClickHouseClientFactory(): ClickHouseClientLike | null {
  if (!isClickHouseEnvConfigured()) return null;
  return createClient({
    url: process.env.CLICKHOUSE_HOST,
    username: process.env.CLICKHOUSE_USERNAME || 'default',
    password: process.env.CLICKHOUSE_PASSWORD || '',
    database: process.env.CLICKHOUSE_DATABASE || 'default'
  }) as unknown as ClickHouseClientLike;
}

export class ClickHouseAnalyticalSink {
  private readonly clientFactory: ClickHouseClientFactory;
  private migrationsVerified = false;
  private lastSyncStatus: ClickHousePersistenceHealth['lastSyncStatus'] = 'unavailable';
  private lastError: string | undefined;

  constructor(clientFactory: ClickHouseClientFactory = defaultClickHouseClientFactory) {
    this.clientFactory = clientFactory;
  }

  async syncRow(params: {
    table: string;
    row: Record<string, unknown>;
    db: SqliteMetadataDatabase;
    maxRetries?: number;
  }): Promise<boolean> {
    const client = this.clientFactory();
    if (!client) {
      this.lastSyncStatus = 'unavailable';
      return false;
    }

    const retries = Math.max(1, params.maxRetries ?? 2);
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        if (!this.migrationsVerified) {
          await runClickHouseMigrations(client);
          this.migrationsVerified = true;
        }
        await client.insert({
          table: params.table,
          values: [params.row],
          format: 'JSONEachRow'
        });
        this.lastSyncStatus = 'synced';
        this.lastError = undefined;
        await client.close();
        return true;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        if (attempt === retries) {
          this.lastSyncStatus = 'degraded';
          params.db.db
            .prepare(
              `INSERT INTO clickhouse_outbox (id, table_name, row_json, attempts, last_error, created_at)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(
              `out_${crypto.randomUUID().slice(0, 12)}`,
              params.table,
              JSON.stringify(params.row),
              attempt,
              this.lastError,
              new Date().toISOString()
            );
        }
      }
    }

    try {
      await client.close();
    } catch {
      // Ignore close failure
    }
    return false;
  }

  async flushOutbox(db: SqliteMetadataDatabase): Promise<{ flushed: number; failed: number }> {
    const client = this.clientFactory();
    if (!client) return { flushed: 0, failed: 0 };

    const pending = db.db
      .prepare('SELECT id, table_name, row_json, attempts FROM clickhouse_outbox ORDER BY created_at ASC LIMIT 100')
      .all() as Array<{ id: string; table_name: string; row_json: string; attempts: number }>;

    let flushed = 0;
    let failed = 0;

    try {
      if (!this.migrationsVerified) {
        await runClickHouseMigrations(client);
        this.migrationsVerified = true;
      }
      for (const item of pending) {
        try {
          await client.insert({
            table: item.table_name,
            values: [JSON.parse(item.row_json)],
            format: 'JSONEachRow'
          });
          db.db.prepare('DELETE FROM clickhouse_outbox WHERE id = ?').run(item.id);
          flushed++;
        } catch (err) {
          failed++;
          const msg = err instanceof Error ? err.message : String(err);
          db.db
            .prepare('UPDATE clickhouse_outbox SET attempts = ?, last_error = ? WHERE id = ?')
            .run(item.attempts + 1, msg, item.id);
        }
      }
      this.lastSyncStatus = failed === 0 ? 'synced' : 'degraded';
    } catch (err) {
      this.lastSyncStatus = 'degraded';
      this.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      await client.close().catch(() => undefined);
    }

    return { flushed, failed };
  }

  getHealth(db: SqliteMetadataDatabase): ClickHousePersistenceHealth {
    const outboxRow = db.db
      .prepare('SELECT COUNT(*) as c FROM clickhouse_outbox')
      .get() as { c: number };

    const configured = isClickHouseEnvConfigured() || this.lastSyncStatus !== 'unavailable';
    return {
      configured,
      schemaVersion: CLICKHOUSE_SCHEMA_VERSION,
      tablesDeclared: [...CLICKHOUSE_PHASE6_TABLES],
      p1203ProfilesPreserved: true,
      lastSyncStatus: configured ? this.lastSyncStatus : 'unavailable',
      pendingOutboxCount: Number(outboxRow?.c || 0),
      lastError: this.lastError
    };
  }
}

export const globalClickHouseSink = new ClickHouseAnalyticalSink();
