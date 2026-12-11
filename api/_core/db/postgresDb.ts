import { Pool, type PoolClient, type PoolConfig, type QueryResult, type QueryResultRow } from 'pg';
import type { PostgresPersistenceHealth } from '../../../src/types/evidence.ts';
import { globalLogger, redactPathsAndSecretsInString } from '../observability/logger.ts';

export interface PostgresPoolSettings {
  connectionString?: string;
  maxConnections?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
  sslMode?: 'disable' | 'require' | 'verify-full';
}

export interface TenantQueryContext {
  userId: string;
  workspaceId?: string;
}

export class PostgresDatabaseError extends Error {
  readonly code: string;
  readonly pgCode?: string;
  readonly constraint?: string;
  readonly table?: string;

  constructor(
    code: string,
    message: string,
    meta?: { pgCode?: string; constraint?: string; table?: string }
  ) {
    super(redactPathsAndSecretsInString(message));
    this.name = 'PostgresDatabaseError';
    this.code = code;
    this.pgCode = meta?.pgCode;
    this.constraint = meta?.constraint;
    this.table = meta?.table;
  }
}

export function isPostgresEnvConfigured(): boolean {
  const raw = process.env.DATABASE_URL?.trim();
  return Boolean(
    raw &&
      (raw.startsWith('postgres://') || raw.startsWith('postgresql://')) &&
      !raw.includes('your_postgres_password')
  );
}

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function resolveSslOption(
  connectionString: string,
  explicitMode?: PostgresPoolSettings['sslMode']
): PoolConfig['ssl'] {
  const mode = explicitMode || (process.env.PG_SSL?.trim().toLowerCase() as PostgresPoolSettings['sslMode'] | undefined);
  if (mode === 'disable') return false;
  if (mode === 'verify-full') return { rejectUnauthorized: true };
  if (mode === 'require') return { rejectUnauthorized: false };

  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    if (sslMode === 'verify-full' || sslMode === 'verify-ca') {
      return { rejectUnauthorized: true };
    }
    if (sslMode === 'require') {
      return { rejectUnauthorized: false };
    }
  } catch {
    // Ignore URL parse error; Pool validates connectionString safely.
  }
  return undefined;
}

export function sanitizePostgresError(err: unknown): PostgresDatabaseError {
  if (err instanceof PostgresDatabaseError) return err;
  const pgErr = err as {
    code?: string;
    message?: string;
    constraint?: string;
    table?: string;
  };
  const safeMsg = redactPathsAndSecretsInString(
    pgErr?.message || (err instanceof Error ? err.message : 'PostgreSQL operation failed.')
  );
  const pgCode = typeof pgErr?.code === 'string' ? pgErr.code : undefined;

  let code = 'POSTGRES_QUERY_ERROR';
  if (pgCode === '23505') code = 'POSTGRES_UNIQUE_VIOLATION';
  else if (pgCode === '23503') code = 'POSTGRES_FOREIGN_KEY_VIOLATION';
  else if (pgCode === '23514') code = 'POSTGRES_CHECK_VIOLATION';
  else if (pgCode === '23502') code = 'POSTGRES_NOT_NULL_VIOLATION';
  else if (pgCode === '42501') code = 'POSTGRES_INSUFFICIENT_PRIVILEGE';
  else if (pgCode === '28P01' || pgCode === '28000') code = 'POSTGRES_AUTH_FAILED';
  else if (pgCode === 'ECONNREFUSED' || pgCode === 'ENOTFOUND' || pgCode === 'ETIMEDOUT') {
    code = 'POSTGRES_CONNECTION_ERROR';
  }

  return new PostgresDatabaseError(code, safeMsg, {
    pgCode,
    constraint: pgErr?.constraint,
    table: pgErr?.table
  });
}

/**
 * Lightweight, driver-direct PostgreSQL adapter backed by `pg.Pool`.
 *
 * Trade-off note: We intentionally use `pg` directly rather than an ORM so we retain exact control
 * over explicit transaction boundaries, PostgreSQL RLS session GUCs (`set_config(..., true)`),
 * partial unique indexes, and deterministic SQL migrations without codegen or Vercel-only runtime coupling.
 */
export class PostgresDatabase {
  private readonly settings: PostgresPoolSettings;
  private pool: Pool | null = null;
  private closed = false;

  constructor(settings: PostgresPoolSettings = {}) {
    this.settings = settings;
  }

  private getConnectionString(): string | undefined {
    return this.settings.connectionString?.trim() || process.env.DATABASE_URL?.trim();
  }

  isConfigured(): boolean {
    const conn = this.getConnectionString();
    return Boolean(
      conn &&
        (conn.startsWith('postgres://') || conn.startsWith('postgresql://')) &&
        !conn.includes('your_postgres_password')
    );
  }

  private getPool(): Pool {
    if (this.closed) {
      throw new PostgresDatabaseError('POSTGRES_POOL_CLOSED', 'PostgreSQL connection pool has been shut down.');
    }
    const conn = this.getConnectionString();
    if (!conn) {
      throw new PostgresDatabaseError(
        'POSTGRES_NOT_CONFIGURED',
        'DATABASE_URL is not configured for PostgreSQL access.'
      );
    }
    if (!this.pool) {
      const max =
        this.settings.maxConnections ?? parseBoundedInt(process.env.PG_POOL_MAX, 10, 1, 100);
      const idleTimeoutMillis =
        this.settings.idleTimeoutMs ?? parseBoundedInt(process.env.PG_IDLE_TIMEOUT_MS, 30_000, 1000, 300_000);
      const connectionTimeoutMillis =
        this.settings.connectionTimeoutMs ??
        parseBoundedInt(process.env.PG_CONNECTION_TIMEOUT_MS, 5_000, 500, 60_000);

      const poolConfig: PoolConfig = {
        connectionString: conn,
        max,
        idleTimeoutMillis,
        connectionTimeoutMillis,
        ssl: resolveSslOption(conn, this.settings.sslMode)
      };

      this.pool = new Pool(poolConfig);
      this.pool.on('error', (err) => {
        const sanitized = sanitizePostgresError(err);
        globalLogger.error('postgres.pool.error', {
          errorCode: sanitized.code,
          details: { pgCode: sanitized.pgCode, message: sanitized.message }
        });
      });
    }
    return this.pool;
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    try {
      return await this.getPool().query<T>(text, params);
    } catch (err) {
      throw sanitizePostgresError(err);
    }
  }

  async withTransaction<T>(
    fn: (client: PoolClient) => Promise<T>,
    options: { correlationId?: string } = {}
  ): Promise<T> {
    const client = await this.getPool().connect().catch((err) => {
      throw sanitizePostgresError(err);
    });

    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure if connection already terminated.
      }
      if (
        err instanceof Error &&
        typeof (err as { status?: unknown }).status === 'number' &&
        typeof (err as { code?: unknown }).code === 'string'
      ) {
        throw err;
      }
      const sanitized = sanitizePostgresError(err);
      globalLogger.warn('postgres.transaction.rolled_back', {
        correlationId: options.correlationId,
        errorCode: sanitized.code,
        details: {
          pgCode: sanitized.pgCode,
          constraint: sanitized.constraint,
          table: sanitized.table
        }
      });
      throw sanitized;
    } finally {
      client.release();
    }
  }

  /**
   * Executes a transaction with PostgreSQL transaction-local (`is_local = true`) tenant context GUCs
   * so Row-Level Security policies evaluate safely on pooled connections without cross-request bleed.
   */
  async withTenantTransaction<T>(
    ctx: TenantQueryContext,
    fn: (client: PoolClient) => Promise<T>,
    options: { correlationId?: string } = {}
  ): Promise<T> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ctx.userId)) {
      throw new PostgresDatabaseError('POSTGRES_INVALID_TENANT_CONTEXT', 'A valid UUID userId is required.');
    }
    if (
      ctx.workspaceId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ctx.workspaceId)
    ) {
      throw new PostgresDatabaseError(
        'POSTGRES_INVALID_TENANT_CONTEXT',
        'workspaceId must be a valid UUID when supplied.'
      );
    }

    return this.withTransaction(async (client) => {
      await client.query(
        "SELECT set_config('app.current_user_id', $1, true), set_config('app.current_workspace_id', $2, true)",
        [ctx.userId, ctx.workspaceId ?? '']
      );
      return fn(client);
    }, options);
  }

  async validateConnection(correlationId?: string): Promise<{
    ok: boolean;
    latencyMs: number;
    serverVersion?: string;
    error?: string;
  }> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        latencyMs: 0,
        error: 'DATABASE_URL is not configured.'
      };
    }

    const startedMs = performance.now();
    try {
      const res = await this.query<{ version: string; ok: number }>(
        'SELECT version() AS version, 1 AS ok'
      );
      const latencyMs = Number((performance.now() - startedMs).toFixed(2));
      const rawVer = res.rows[0]?.version || '';
      const shortVer = rawVer.split(' on ')[0] || rawVer.slice(0, 64);
      globalLogger.info('postgres.connection.validated', {
        correlationId,
        durationMs: latencyMs,
        details: { serverVersion: shortVer }
      });
      return {
        ok: res.rows[0]?.ok === 1,
        latencyMs,
        serverVersion: shortVer
      };
    } catch (err) {
      const latencyMs = Number((performance.now() - startedMs).toFixed(2));
      const sanitized = sanitizePostgresError(err);
      globalLogger.error('postgres.connection.failed', {
        correlationId,
        durationMs: latencyMs,
        errorCode: sanitized.code,
        details: { pgCode: sanitized.pgCode, message: sanitized.message }
      });
      return {
        ok: false,
        latencyMs,
        error: sanitized.message
      };
    }
  }

  getPoolDiagnostics() {
    const maxConnections =
      this.settings.maxConnections ?? parseBoundedInt(process.env.PG_POOL_MAX, 10, 1, 100);
    if (!this.pool) {
      return {
        totalCount: 0,
        idleCount: 0,
        waitingCount: 0,
        maxConnections
      };
    }
    return {
      totalCount: this.pool.totalCount,
      idleCount: this.pool.idleCount,
      waitingCount: this.pool.waitingCount,
      maxConnections
    };
  }

  async getSchemaVersion(): Promise<number> {
    if (!this.isConfigured()) return 0;
    try {
      const exists = await this.query<{ reg: string | null }>(
        "SELECT to_regclass('public.pg_schema_migrations')::text AS reg"
      );
      if (!exists.rows[0]?.reg) return 0;
      const row = await this.query<{ v: number | null }>(
        'SELECT MAX(version)::int AS v FROM pg_schema_migrations'
      );
      return Number(row.rows[0]?.v || 0);
    } catch {
      return 0;
    }
  }

  async checkRuntimeRoleSecurity(correlationId?: string): Promise<{
    isSuperuser: boolean;
    bypassRls: boolean;
    rlsEnforced: boolean;
  }> {
    const res = await this.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'
    );
    const isSuperuser = Boolean(res.rows[0]?.rolsuper);
    const bypassRls = Boolean(res.rows[0]?.rolbypassrls);
    const rlsEnforced = !isSuperuser && !bypassRls;

    if (!rlsEnforced) {
      globalLogger.warn('postgres.role.rls_bypass_risk', {
        correlationId,
        errorCode: 'POSTGRES_ROLE_BYPASSES_RLS',
        details: {
          isSuperuser,
          bypassRls,
          note: 'Runtime role bypasses PostgreSQL RLS; use a NOSUPERUSER NOBYPASSRLS role.'
        }
      });
    }

    return { isSuperuser, bypassRls, rlsEnforced };
  }

  async getHealth(correlationId?: string): Promise<PostgresPersistenceHealth> {
    const configured = this.isConfigured();
    const pool = this.getPoolDiagnostics();
    const sslEnabled = Boolean(
      this.getConnectionString() && resolveSslOption(this.getConnectionString()!, this.settings.sslMode)
    );

    if (!configured) {
      return {
        configured: false,
        connected: false,
        schemaVersion: 0,
        sslEnabled: false,
        pool
      };
    }

    const probe = await this.validateConnection(correlationId);
    const schemaVersion = probe.ok ? await this.getSchemaVersion() : 0;
    const roleSecurity = probe.ok
      ? await this.checkRuntimeRoleSecurity(correlationId).catch(() => undefined)
      : undefined;

    return {
      configured: true,
      connected: probe.ok,
      latencyMs: probe.latencyMs,
      ...(probe.serverVersion ? { serverVersion: probe.serverVersion } : {}),
      schemaVersion,
      sslEnabled,
      ...(roleSecurity !== undefined ? { rlsEnforcedForRole: roleSecurity.rlsEnforced } : {}),
      pool: this.getPoolDiagnostics(),
      ...(probe.error ? { error: probe.error } : {})
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.pool) {
      const p = this.pool;
      this.pool = null;
      await p.end();
      globalLogger.info('postgres.pool.closed', {});
    }
  }
}

const PG_SINGLETON_KEY = Symbol.for('studiopulse.postgresDb');
const PG_CONN_KEY = Symbol.for('studiopulse.postgresConn');

type GlobalPgHolder = typeof globalThis & {
  [PG_SINGLETON_KEY]?: PostgresDatabase | null;
  [PG_CONN_KEY]?: string | null;
};

export function getGlobalPostgresDb(): PostgresDatabase {
  const holder = globalThis as GlobalPgHolder;
  const desiredUrl = process.env.DATABASE_URL?.trim() || '';
  if (!holder[PG_SINGLETON_KEY] || holder[PG_CONN_KEY] !== desiredUrl) {
    if (holder[PG_SINGLETON_KEY]) {
      void holder[PG_SINGLETON_KEY]!.close().catch(() => undefined);
    }
    holder[PG_SINGLETON_KEY] = new PostgresDatabase({
      connectionString: desiredUrl || undefined
    });
    holder[PG_CONN_KEY] = desiredUrl;
  }
  return holder[PG_SINGLETON_KEY]!;
}

export async function resetGlobalPostgresDbForTests(): Promise<void> {
  const holder = globalThis as GlobalPgHolder;
  if (holder[PG_SINGLETON_KEY]) {
    try {
      await holder[PG_SINGLETON_KEY]!.close();
    } catch {
      // Ignore close error during test teardown.
    }
    holder[PG_SINGLETON_KEY] = null;
    holder[PG_CONN_KEY] = null;
  }
}
