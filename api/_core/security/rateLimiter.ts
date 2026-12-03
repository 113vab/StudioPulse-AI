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

interface BucketRecord {
  timestamps: number[];
}

export class SlidingWindowRateLimiter {
  private readonly store = new Map<string, BucketRecord>();
  private opsCount = 0;

  check(key: string, policy: RateLimitPolicy, nowMs = Date.now()): RateLimitResult {
    const storeKey = `${policy.bucket}:${key}`;
    const windowStart = nowMs - policy.windowMs;
    const record = this.store.get(storeKey) ?? { timestamps: [] };

    // Prune timestamps outside the current sliding window
    const active = record.timestamps.filter((ts) => ts > windowStart);

    const allowed = active.length < policy.limit;
    if (allowed) {
      active.push(nowMs);
    }

    if (active.length > 0) {
      this.store.set(storeKey, { timestamps: active });
    } else {
      this.store.delete(storeKey);
    }

    this.opsCount++;
    if (this.opsCount % 250 === 0) {
      this.cleanup(nowMs, policy.windowMs);
    }

    const oldest = active[0] ?? nowMs;
    const resetAtMs = oldest + policy.windowMs;
    const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));

    return {
      allowed,
      limit: policy.limit,
      remaining: Math.max(0, policy.limit - active.length),
      resetAtEpochSec: Math.ceil(resetAtMs / 1000),
      retryAfterSec
    };
  }

  cleanup(nowMs = Date.now(), maxAgeMs = 15 * 60 * 1000): void {
    const cutoff = nowMs - maxAgeMs;
    for (const [k, rec] of this.store.entries()) {
      const remaining = rec.timestamps.filter((ts) => ts > cutoff);
      if (remaining.length === 0) {
        this.store.delete(k);
      } else if (remaining.length !== rec.timestamps.length) {
        this.store.set(k, { timestamps: remaining });
      }
    }
  }

  clear(): void {
    this.store.clear();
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
