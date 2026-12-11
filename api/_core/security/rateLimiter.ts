import {
  getGlobalMetadataDb,
  type SqliteMetadataDatabase
} from '../db/metadataDb.ts';

export interface RateLimitPolicy {
  bucket: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtEpochSec: number;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private readonly dbOverride?: SqliteMetadataDatabase;
  private opsCount = 0;

  constructor(db?: SqliteMetadataDatabase) {
    this.dbOverride = db;
  }

  private getDb(): SqliteMetadataDatabase {
    return this.dbOverride ?? getGlobalMetadataDb();
  }

  check(key: string, policy: RateLimitPolicy, nowMs = Date.now()): RateLimitResult {
    const db = this.getDb();
    const windowStart = nowMs - policy.windowMs;

    return db.runTransaction(() => {
      db.db
        .prepare(
          'DELETE FROM rate_limit_events WHERE bucket = ? AND client_key = ? AND timestamp_ms <= ?'
        )
        .run(policy.bucket, key, windowStart);

      const activeRows = db.db
        .prepare(
          `SELECT timestamp_ms
           FROM rate_limit_events
           WHERE bucket = ? AND client_key = ? AND timestamp_ms > ?
           ORDER BY timestamp_ms ASC`
        )
        .all(policy.bucket, key, windowStart) as Array<{ timestamp_ms: number }>;

      const allowed = activeRows.length < policy.limit;
      if (allowed) {
        db.db
          .prepare(
            `INSERT INTO rate_limit_events (bucket, client_key, timestamp_ms, expires_at_ms)
             VALUES (?, ?, ?, ?)`
          )
          .run(policy.bucket, key, nowMs, nowMs + policy.windowMs);
      }

      this.opsCount++;
      if (this.opsCount % 250 === 0) {
        db.db
          .prepare('DELETE FROM rate_limit_events WHERE expires_at_ms <= ?')
          .run(nowMs);
      }

      const activeCount = allowed ? activeRows.length + 1 : activeRows.length;
      const oldest = activeRows[0]?.timestamp_ms ?? nowMs;
      const resetAtMs = oldest + policy.windowMs;
      const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));

      return {
        allowed,
        limit: policy.limit,
        remaining: Math.max(0, policy.limit - activeCount),
        resetAtEpochSec: Math.ceil(resetAtMs / 1000),
        retryAfterSec
      };
    });
  }

  cleanup(nowMs = Date.now(), maxAgeMs = 15 * 60 * 1000): number {
    const db = this.getDb();
    const cutoff = nowMs - maxAgeMs;
    return db.runTransaction(() => {
      const res = db.db
        .prepare('DELETE FROM rate_limit_events WHERE expires_at_ms <= ? OR timestamp_ms <= ?')
        .run(nowMs, cutoff);
      return Number(res.changes || 0);
    });
  }

  clear(): void {
    const db = this.getDb();
    db.runTransaction(() => {
      db.db.prepare('DELETE FROM rate_limit_events').run();
    });
  }
}

export const DEFAULT_RATE_POLICIES: Record<string, RateLimitPolicy> = {
  connectors: { bucket: 'connectors', limit: 120, windowMs: 60_000 },
  inspect: { bucket: 'inspect', limit: 30, windowMs: 60_000 },
  ingest: { bucket: 'ingest', limit: 20, windowMs: 60_000 },
  analyze: { bucket: 'analyze', limit: 15, windowMs: 60_000 },
  sessions: { bucket: 'sessions', limit: 240, windowMs: 60_000 },
  investigations: { bucket: 'investigations', limit: 20, windowMs: 60_000 }
};

export const globalRateLimiter = new SlidingWindowRateLimiter();
