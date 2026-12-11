import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const METADATA_SCHEMA_VERSION = 2;

export function getDefaultMetadataDbPath(): string {
  const explicit = process.env.STUDIOPULSE_METADATA_DB_PATH?.trim();
  if (explicit) {
    return explicit === ':memory:' ? ':memory:' : path.resolve(explicit);
  }
  const baseDir =
    process.env.ARTIFACT_STORAGE_DIR?.trim() ||
    process.env.UPLOAD_STORAGE_DIR?.trim() ||
    path.join(os.tmpdir(), 'studiopulse-storage');
  return path.join(path.resolve(baseDir), 'studiopulse_metadata.sqlite');
}

export class SqliteMetadataDatabase {
  readonly dbPath: string;
  readonly isInMemory: boolean;
  readonly db: DatabaseSync;

  constructor(dbPath = getDefaultMetadataDbPath()) {
    this.dbPath = dbPath;
    this.isInMemory = dbPath === ':memory:';
    if (!this.isInMemory) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initialize();
  }

  private initialize(): void {
    if (!this.isInMemory) {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const current = this.db
      .prepare('SELECT MAX(version) as v FROM schema_migrations')
      .get() as { v: number | null } | undefined;

    if (!current?.v || current.v < 1) {
      this.runTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS video_assets (
            id TEXT PRIMARY KEY,
            source_type TEXT NOT NULL,
            external_id TEXT,
            source_url TEXT,
            title TEXT NOT NULL,
            status TEXT NOT NULL,
            user_consent INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_video_assets_created ON video_assets(created_at DESC);

          CREATE TABLE IF NOT EXISTS analysis_jobs (
            id TEXT PRIMARY KEY,
            video_id TEXT NOT NULL,
            job_type TEXT NOT NULL,
            idempotency_key TEXT,
            status TEXT NOT NULL,
            progress_pct INTEGER NOT NULL,
            stage TEXT NOT NULL,
            attempts INTEGER NOT NULL,
            max_attempts INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_jobs_video_created ON analysis_jobs(video_id, created_at DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idem ON analysis_jobs(video_id, job_type, idempotency_key)
            WHERE idempotency_key IS NOT NULL;

          CREATE TABLE IF NOT EXISTS content_analyses (
            id TEXT PRIMARY KEY,
            video_id TEXT NOT NULL UNIQUE,
            job_id TEXT NOT NULL,
            status TEXT NOT NULL,
            analyzed_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS playback_sessions (
            id TEXT PRIMARY KEY,
            video_id TEXT,
            source_type TEXT NOT NULL,
            owner_token_hash TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            ended_at TEXT,
            next_sequence INTEGER NOT NULL,
            deduplicated_count INTEGER NOT NULL DEFAULT 0,
            payload_json TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_sessions_created ON playback_sessions(created_at DESC);

          CREATE TABLE IF NOT EXISTS playback_events (
            session_id TEXT NOT NULL,
            event_id TEXT NOT NULL,
            event_type TEXT NOT NULL,
            client_timestamp_ms INTEGER NOT NULL,
            sequence_index INTEGER NOT NULL,
            received_at TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            PRIMARY KEY (session_id, event_id),
            FOREIGN KEY (session_id) REFERENCES playback_sessions(id) ON DELETE CASCADE
          );
          CREATE INDEX IF NOT EXISTS idx_events_session_ts ON playback_events(session_id, client_timestamp_ms, sequence_index);

          CREATE TABLE IF NOT EXISTS qoe_reports (
            session_id TEXT PRIMARY KEY,
            generated_at TEXT NOT NULL,
            stability_score REAL,
            rebuffer_ratio REAL,
            payload_json TEXT NOT NULL,
            FOREIGN KEY (session_id) REFERENCES playback_sessions(id) ON DELETE CASCADE
          );

          CREATE TABLE IF NOT EXISTS evidence_nodes (
            id TEXT NOT NULL,
            scope_id TEXT NOT NULL,
            evidence_type TEXT NOT NULL,
            source_ref_id TEXT NOT NULL,
            timestamp_sec REAL,
            provenance TEXT NOT NULL,
            confidence REAL,
            created_at TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            PRIMARY KEY (scope_id, id)
          );
          CREATE INDEX IF NOT EXISTS idx_ev_nodes_scope_ts ON evidence_nodes(scope_id, timestamp_sec, created_at);

          CREATE TABLE IF NOT EXISTS evidence_edges (
            id TEXT NOT NULL,
            scope_id TEXT NOT NULL,
            source_node_id TEXT NOT NULL,
            target_node_id TEXT NOT NULL,
            relationship_type TEXT NOT NULL,
            provenance TEXT NOT NULL,
            non_causal INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            PRIMARY KEY (scope_id, id)
          );
          CREATE INDEX IF NOT EXISTS idx_ev_edges_scope_src ON evidence_edges(scope_id, source_node_id);

          CREATE TABLE IF NOT EXISTS clickhouse_outbox (
            id TEXT PRIMARY KEY,
            table_name TEXT NOT NULL,
            row_json TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            created_at TEXT NOT NULL
          );
        `);

        this.db
          .prepare(
            'INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
          )
          .run(1, 'phase6_initial_operational_schema', new Date().toISOString());
      });
    }

    if (!current?.v || current.v < 2) {
      this.runTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS idempotency_records (
            scope TEXT NOT NULL,
            idempotency_key TEXT NOT NULL,
            state TEXT NOT NULL,
            request_hash TEXT,
            status INTEGER,
            response_json TEXT,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL,
            expires_at_ms INTEGER NOT NULL,
            PRIMARY KEY (scope, idempotency_key)
          );
          CREATE INDEX IF NOT EXISTS idx_idempotency_expires
            ON idempotency_records(expires_at_ms);

          CREATE TABLE IF NOT EXISTS rate_limit_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            bucket TEXT NOT NULL,
            client_key TEXT NOT NULL,
            timestamp_ms INTEGER NOT NULL,
            expires_at_ms INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_rate_limit_bucket_key_ts
            ON rate_limit_events(bucket, client_key, timestamp_ms);
          CREATE INDEX IF NOT EXISTS idx_rate_limit_expires
            ON rate_limit_events(expires_at_ms);
        `);

        this.db
          .prepare(
            'INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
          )
          .run(2, 'phase7_persistent_idempotency_and_rate_limiting', new Date().toISOString());
      });
    }
  }

  runTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error if already aborted
      }
      throw err;
    }
  }

  getSchemaVersion(): number {
    const row = this.db
      .prepare('SELECT MAX(version) as v FROM schema_migrations')
      .get() as { v: number | null } | undefined;
    return Number(row?.v || 0);
  }

  getCounts() {
    const countOf = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number };
      return Number(row?.c || 0);
    };
    return {
      videoAssets: countOf('video_assets'),
      analysisJobs: countOf('analysis_jobs'),
      contentAnalyses: countOf('content_analyses'),
      playbackSessions: countOf('playback_sessions'),
      playbackEvents: countOf('playback_events'),
      qoeReports: countOf('qoe_reports'),
      evidenceNodes: countOf('evidence_nodes'),
      evidenceEdges: countOf('evidence_edges')
    };
  }

  clearOperationalData(): void {
    this.runTransaction(() => {
      this.db.exec(`
        DELETE FROM clickhouse_outbox;
        DELETE FROM evidence_edges;
        DELETE FROM evidence_nodes;
        DELETE FROM qoe_reports;
        DELETE FROM playback_events;
        DELETE FROM playback_sessions;
        DELETE FROM content_analyses;
        DELETE FROM analysis_jobs;
        DELETE FROM video_assets;
      `);
    });
  }

  close(): void {
    this.db.close();
  }
}

const DB_SINGLETON_KEY = Symbol.for('studiopulse.metadataDb');
const DB_PATH_KEY = Symbol.for('studiopulse.metadataDbPath');

type GlobalDbHolder = typeof globalThis & {
  [DB_SINGLETON_KEY]?: SqliteMetadataDatabase | null;
  [DB_PATH_KEY]?: string | null;
};

export function getGlobalMetadataDb(): SqliteMetadataDatabase {
  const holder = globalThis as GlobalDbHolder;
  const desiredPath = getDefaultMetadataDbPath();
  if (!holder[DB_SINGLETON_KEY] || holder[DB_PATH_KEY] !== desiredPath) {
    if (holder[DB_SINGLETON_KEY]) {
      try {
        holder[DB_SINGLETON_KEY]!.close();
      } catch {
        // Ignore close error
      }
    }
    holder[DB_SINGLETON_KEY] = new SqliteMetadataDatabase(desiredPath);
    holder[DB_PATH_KEY] = desiredPath;
  }
  return holder[DB_SINGLETON_KEY]!;
}

export function resetGlobalMetadataDbForTests(): void {
  const holder = globalThis as GlobalDbHolder;
  if (holder[DB_SINGLETON_KEY]) {
    try {
      holder[DB_SINGLETON_KEY]!.close();
    } catch {
      // Ignore
    }
    holder[DB_SINGLETON_KEY] = null;
    holder[DB_PATH_KEY] = null;
  }
}
