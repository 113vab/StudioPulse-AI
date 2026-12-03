import crypto from 'node:crypto';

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
  private readonly records = new Map<string, StoredIdempotentResponse>();
  private readonly inFlight = new Set<string>();
  private readonly defaultTtlMs: number;

  constructor(defaultTtlMs = 24 * 60 * 60 * 1000) {
    this.defaultTtlMs = defaultTtlMs;
  }

  private scopedKey(scope: string, key: string): string {
    return `${scope}:${key}`;
  }

  lookup(
    scope: string,
    key: string,
    requestHash: string,
    nowMs = Date.now()
  ): IdempotencyLookupResult {
    const id = this.scopedKey(scope, key);
    if (this.inFlight.has(id)) {
      return { state: 'in_flight' };
    }

    const existing = this.records.get(id);
    if (!existing) {
      return { state: 'miss' };
    }

    if (existing.expiresAtMs <= nowMs) {
      this.records.delete(id);
      return { state: 'miss' };
    }

    if (existing.requestHash !== requestHash) {
      return { state: 'conflict' };
    }

    return { state: 'hit', record: existing };
  }

  begin(scope: string, key: string): void {
    this.inFlight.add(this.scopedKey(scope, key));
  }

  complete(
    scope: string,
    key: string,
    requestHash: string,
    status: number,
    body: unknown,
    nowMs = Date.now()
  ): StoredIdempotentResponse {
    const id = this.scopedKey(scope, key);
    this.inFlight.delete(id);

    const record: StoredIdempotentResponse = {
      key,
      requestHash,
      status,
      body,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.defaultTtlMs
    };
    this.records.set(id, record);
    return record;
  }

  abort(scope: string, key: string): void {
    this.inFlight.delete(this.scopedKey(scope, key));
  }

  clear(): void {
    this.records.clear();
    this.inFlight.clear();
  }
}

export const globalIdempotencyStore = new IdempotencyStore();
