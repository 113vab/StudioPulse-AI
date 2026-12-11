# StudioPulse AI — Cloud & Staging Deployment Runbook

## 1. Architecture Components
1. **Frontend (`dist/`)**: Static React 19 + TypeScript + Vite 8 bundle served directly by the Node.js production HTTP server (`api/_server/productionServer.ts`) or fronted behind a TLS reverse proxy / CDN forwarding `/api/*` to the API service (`TRUST_PROXY=true`).
2. **API Service (`Dockerfile.api`)**: Non-root `node:22-alpine` runtime executing `node --experimental-strip-types api/_server/productionServer.ts` on port `4173`. Handles auth sessions (`sp_session` / `__Host-sp_session`), CSRF protection, workspaces/RBAC, dataset upload/analysis, presigned storage intents, AI investigation tool execution, reporting/exports, `/api/health`, and `/api/ready`.
3. **Worker Service (`Dockerfile.worker`)**: Non-root `node:22-bookworm-slim` runtime executing `node --experimental-strip-types worker/index.ts`. Includes system `ffmpeg` + `ffprobe` and an isolated Python scientific virtualenv (`/opt/analytics-venv/bin/python` with `duckdb`, `polars`, `numpy`, `scipy`, `statsmodels`, `scikit-learn`, `pyarrow`, `openpyxl`). Claims leased PostgreSQL jobs atomically (`SKIP LOCKED` + lease heartbeat + stale-attempt fencing).
4. **PostgreSQL (`postgres:18-alpine`)**: Primary transactional system of record with `ENABLE/FORCE ROW LEVEL SECURITY`, restricted non-superuser runtime role `studiopulse_app` (`NOSUPERUSER NOBYPASSRLS`), schema owner role `studiopulse_migrator`, and narrow `SECURITY DEFINER` owner role `studiopulse_auth_definer`.
5. **Object Storage (`S3_BUCKET` / MinIO / R2 / AWS S3)**: Private encrypted bucket (`S3_SERVER_SIDE_ENCRYPTION=AES256`) accessed via AWS SigV4 presigned URLs & server-side `ListObjectsV2`/GET/PUT. A local persistent `/data/artifacts` volume (`ARTIFACT_STORAGE_DIR=/data/artifacts`, Compose `storage_data`) is mounted for fallback/local staging when `S3_BUCKET` is unset.
6. **Gemini AI (`GEMINI_API_KEY`)**: Optional Google Gemini function-calling investigator & multimodal content synthesis (`api/_core/investigator/investigatorService.ts`, `api/_core/content/contentPipeline.ts`). All tool results execute in PostgreSQL/storage outside open DB transactions and pass post-generation numeric + non-causal verification.
7. **Resend Transactional Email (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`)**: Required in production/staging for verification, password-reset, and workspace invitation emails (`APP_PUBLIC_URL` sets email link origin). Unconfigured dev/test mode uses an explicit in-memory outbox and never claims external email delivery.
8. **ClickHouse (`CLICKHOUSE_HOST` or `CLICKHOUSE_URL`)**: Optional dedicated analytical store for ITU-T P.1203 streaming QoE telemetry (`p1203_profiles`). Set `REQUIRE_CLICKHOUSE_FOR_READINESS=true` only when `/api/ready` must gate traffic on ClickHouse availability.

---

## 2. Environment Variables Checklist
Refer to [`.env.example`](../.env.example). Critical staging/production secrets:
- `NODE_ENV=production`
- `POSTGRES_ADMIN_PASSWORD` (for Docker Postgres container initialization)
- `MIGRATION_DATABASE_URL` (uses `studiopulse_migrator` or admin role exclusively during migrations)
- `DATABASE_URL` (strictly the restricted runtime `studiopulse_app` URI)
- `CSRF_SECRET` (>= 32 random chars; mandatory in production)
- `AUTH_RATE_LIMIT_PEPPER` (>= 32 random chars; mandatory in production)
- `APP_PUBLIC_URL` (canonical HTTPS public origin for emails)
- `CORS_ALLOWED_ORIGINS` (explicit comma-separated HTTPS origins; never `*`)
- `TRUST_PROXY=true` (when behind TLS terminator/load balancer)
- `RESEND_API_KEY`, `RESEND_FROM_EMAIL`
- `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_SERVER_SIDE_ENCRYPTION`
- `GEMINI_API_KEY` (optional)
- `CLICKHOUSE_HOST` / `CLICKHOUSE_URL`, `CLICKHOUSE_USERNAME`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE`, `REQUIRE_CLICKHOUSE_FOR_READINESS`

---

## 3. Database Role Provisioning & Migration Procedure
1. **Provision Roles (once per fresh cluster as superuser)**:
   Execute Sections 1–2 of `POSTGRES_ROLE_PROVISIONING_SQL` (from `api/_core/db/postgresMigrations.ts`) with strong unique passwords for `studiopulse_migrator`, `studiopulse_auth_definer`, and `studiopulse_app`.
2. **Apply Versioned Migrations (`v1`–`v10`) as `studiopulse_migrator`**:
   ```bash
   MIGRATION_DATABASE_URL="postgresql://studiopulse_migrator:<secret>@<pg-host>:5432/studiopulse?sslmode=require" \
     npm run migrate
   ```
   Or via Docker Compose init profile:
   ```bash
   docker compose -f docker-compose.production.yml --profile init run --rm migrator
   ```
3. **Apply Post-Migration Runtime Grants (Sections 3–4 of `POSTGRES_ROLE_PROVISIONING_SQL` as cluster admin)**:
   Verifies `studiopulse_app` receives least-privilege SELECT/INSERT/UPDATE/DELETE grants (`NOSUPERUSER NOBYPASSRLS`) and `PUBLIC` cannot execute protected `SECURITY DEFINER` helpers.

---

## 4. Container Build, Startup & Health Checks
Build and start the staging stack (`postgres`, `api`, `worker`, plus optional `minio` via `--profile local-s3`):
```bash
docker compose -f docker-compose.production.yml --profile local-s3 up -d --build
```
Verify probes:
- **Liveness (`GET /api/health`)**: Returns `200 OK` (`status: "ok"`, uptime, Node version).
- **Readiness (`GET /api/ready`)**: Fails closed (`503`) unless PostgreSQL connection succeeds, migration status is verified, `pendingMigrations === 0`, and ClickHouse is healthy (if `REQUIRE_CLICKHOUSE_FOR_READINESS=true`).
- **Graceful Shutdown**: Sending `SIGTERM` / `SIGINT` drains active HTTP connections (`server.closeIdleConnections()`), stops claiming new worker jobs (`runner.stop()`), and closes the PostgreSQL pool cleanly.

---

## 5. Backup, Recovery & Rollback Procedure
- **Database Backups**: Schedule automated `pg_dump` / physical PITR snapshots on `pg_data` (daily full snapshot + WAL archiving). Test restoration into an isolated database before upgrades.
- **Object Storage Durability**: Enable S3 bucket versioning & lifecycle policies on `S3_BUCKET` (and snapshot `storage_data` if using local staging volumes).
- **Application Rollback**: Re-deploy the previous immutable container tag (`studiopulse-api:<prev>`, `studiopulse-worker:<prev>`). Wait for worker lease expiry (`WORKER_LEASE_SECONDS=120`) before recycling old workers.
- **Database Migration Rollback (`v10` only when required)**: Use `rollbackPostgresMigrations(migratorDb, targetVersion)` only with a verified backup taken prior to forward migration, because rolling back drops v10 columns/tables (`jobs.lease_expires_at`, `storage_upload_intents`) and any new rows created after v10. Always re-run `/api/ready` checks after rollback or forward migration.
