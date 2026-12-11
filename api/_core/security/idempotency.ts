import crypto from 'node:crypto';
import {
  getGlobalMetadataDb,
  type SqliteMetadataDatabase
} from '../db/metadataDb.ts';

export interface StoredIdempotentResponse {
  key: string;
  requestHash: string;
  status: number;
  body: unknown;
  createdAtMs: number;
  expiresAtMs: number;
}

export type IdempotencyLookupResult =
  | { state: 'miss' }
  | { state: 'in_flight' }
  | { state: 'conflict' }
  | { state: 'hit'; record: StoredIdempotentResponse };

export type IdempotencyAcquireResult =
  | { state: 'acquired' }
  | { state: 'in_flight' }
  | { state: 'conflict' }
  | { state: 'hit'; record: StoredIdempotentResponse };

interface IdempotencyRow {
  scope: string;
  idempotency_key: string;
  state: 'in_flight' | 'completed';
  request_hash: string | null;
  status: number | null;
  response_json: string | null;
  created_at_ms: number;
  updated_at_ms: number;
  expires_at_ms: number;
}

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_.:-]{8,128}$/;

export function validateIdempotencyKeyFormat(rawKey: string | undefined): {
  valid: boolean;
  key?: string;
  error?: string;
} {
  if (!rawKey) return { valid: true };
  const trimmed = rawKey.trim();
  if (!IDEMPOTENCY_KEY_REGEX.test(trimmed)) {
    return {
      valid: false,
      error: 'Idempotency-Key must be 8-128 characters containing only letters, digits, "_", ".", ":", or "-".'
    };
  }
  return { valid: true, key: trimmed };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

export function computeRequestFingerprint(
  method: string,
  path: string,
  payload: unknown
): string {
  const canonical = `${method.toUpperCase()}:${path}:${stableStringify(payload ?? null)}`;
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export class IdempotencyStore {
  private readonly defaultTtlMs: number;
  private readonly inFlightTtlMs: number;
  private readonly dbOverride?: SqliteMetadataDatabase;
  private opsCount = 0;

  constructor(
    defaultTtlMs = 24 * 60 * 60 * 1000,
    db?: SqliteMetadataDatabase,
    inFlightTtlMs = 5 * 60 * 1000
  ) {
    this.defaultTtlMs = defaultTtlMs;
    this.dbOverride = db;
    this.inFlightTtlMs = inFlightTtlMs;
  }

  private getDb(): SqliteMetadataDatabase {
    return this.dbOverride ?? getGlobalMetadataDb();
  }

  private evaluateExistingRow(
    row: IdempotencyRow,
    requestHash: string
  ): Exclude<IdempotencyLookupResult, { state: 'miss' }> {
    if (row.state === 'in_flight') {
      if (row.request_hash && row.request_hash !== requestHash) {
        return { state: 'conflict' };
      }
      return { state: 'in_flight' };
    }

    if (row.request_hash !== requestHash) {
      return { state: 'conflict' };
    }

    return {
      state: 'hit',
      record: {
        key: row.idempotency_key,
        requestHash: row.request_hash,
        status: Number(row.status ?? 200),
        body: row.response_json ? JSON.parse(row.response_json) : null,
        createdAtMs: Number(row.created_at_ms),
        expiresAtMs: Number(row.expires_at_ms)
      }
    };
  }

  /**
   * Atomically inspects and claims an idempotency key in a single BEGIN IMMEDIATE transaction
   * so concurrent callers cannot execute the same operation twice.
   */
  acquire(
    scope: string,
    key: string,
    requestHash: string,
    nowMs = Date.now()
  ): IdempotencyAcquireResult {
    const db = this.getDb();
    return db.runTransaction(() => {
      db.db
        .prepare(
          'DELETE FROM idempotency_records WHERE scope = ? AND idempotency_key = ? AND expires_at_ms <= ?'
        )
        .run(scope, key, nowMs);

      const existing = db.db
        .prepare(
          `SELECT scope, idempotency_key, state, request_hash, status, response_json, created_at_ms, updated_at_ms, expires_at_ms
           FROM idempotency_records
           WHERE scope = ? AND idempotency_key = ?`
        )
        .get(scope, key) as unknown as IdempotencyRow | undefined;

      if (existing) {
        return this.evaluateExistingRow(existing, requestHash);
      }

      db.db
        .prepare(
          `INSERT INTO idempotency_records
            (scope, idempotency_key, state, request_hash, status, response_json, created_at_ms, updated_at_ms, expires_at_ms)
           VALUES (?, ?, 'in_flight', ?, NULL, NULL, ?, ?, ?)`
        )
        .run(scope, key, requestHash, nowMs, nowMs, nowMs + this.inFlightTtlMs);

      this.opsCount++;
      if (this.opsCount % 100 === 0) {
        db.db
          .prepare('DELETE FROM idempotency_records WHERE expires_at_ms <= ?')
          .run(nowMs);
      }

      return { state: 'acquired' };
    });
  }

  lookup(
    scope: string,
    key: string,
    requestHash: string,
    nowMs = Date.now()
  ): IdempotencyLookupResult {
    const db = this.getDb();
    return db.runTransaction(() => {
      db.db
        .prepare(
          'DELETE FROM idempotency_records WHERE scope = ? AND idempotency_key = ? AND expires_at_ms <= ?'
        )
        .run(scope, key, nowMs);

      const existing = db.db
        .prepare(
          `SELECT scope, idempotency_key, state, request_hash, status, response_json, created_at_ms, updated_at_ms, expires_at_ms
           FROM idempotency_records
           WHERE scope = ? AND idempotency_key = ?`
        )
        .get(scope, key) as unknown as IdempotencyRow | undefined;

      if (!existing) {
        return { state: 'miss' };
      }

      return this.evaluateExistingRow(existing, requestHash);
    });
  }

  begin(scope: string, key: string, requestHash?: string, nowMs = Date.now()): void {
    const db = this.getDb();
    db.runTransaction(() => {
      db.db
        .prepare(
          `INSERT OR REPLACE INTO idempotency_records
            (scope, idempotency_key, state, request_hash, status, response_json, created_at_ms, updated_at_ms, expires_at_ms)
           VALUES (?, ?, 'in_flight', ?, NULL, NULL, ?, ?, ?)`
        )
        .run(scope, key, requestHash ?? null, nowMs, nowMs, nowMs + this.inFlightTtlMs);
    });
  }

  complete(
    scope: string,
    key: string,
    requestHash: string,
    status: number,
    body: unknown,
    nowMs = Date.now()
  ): StoredIdempotentResponse {
    const db = this.getDb();
    const expiresAtMs = nowMs + this.defaultTtlMs;
    const serializedBody = JSON.stringify(body ?? null);

    db.runTransaction(() => {
      const existing = db.db
        .prepare(
          'SELECT created_at_ms FROM idempotency_records WHERE scope = ? AND idempotency_key = ?'
        )
        .get(scope, key) as { created_at_ms: number } | undefined;

      const createdAtMs = existing?.created_at_ms ?? nowMs;
      db.db
        .prepare(
          `INSERT OR REPLACE INTO idempotency_records
            (scope, idempotency_key, state, request_hash, status, response_json, created_at_ms, updated_at_ms, expires_at_ms)
           VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?)`
        )
        .run(scope, key, requestHash, status, serializedBody, createdAtMs, nowMs, expiresAtMs);

      this.opsCount++;
      if (this.opsCount % 100 === 0) {
        db.db
          .prepare('DELETE FROM idempotency_records WHERE expires_at_ms <= ?')
          .run(nowMs);
      }
    });

    return {
      key,
      requestHash,
      status,
      body,
      createdAtMs: nowMs,
      expiresAtMs
    };
  }

  abort(scope: string, key: string): void {
    const db = this.getDb();
    db.runTransaction(() => {
      db.db
        .prepare(
          "DELETE FROM idempotency_records WHERE scope = ? AND idempotency_key = ? AND state = 'in_flight'"
        )
        .run(scope, key);
    });
  }

  pruneExpired(nowMs = Date.now()): number {
    const db = this.getDb();
    return db.runTransaction(() => {
      const res = db.db
        .prepare('DELETE FROM idempotency_records WHERE expires_at_ms <= ?')
        .run(nowMs);
      return Number(res.changes || 0);
    });
  }

  clear(): void {
    const db = this.getDb();
    db.runTransaction(() => {
      db.db.prepare('DELETE FROM idempotency_records').run();
    });
  }
}

export const globalIdempotencyStore = new IdempotencyStore();
