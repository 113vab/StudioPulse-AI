# StudioPulse AI — Platform Architecture

**Tagline:** *From anomaly to action — autonomously.*

StudioPulse AI is a cloud-first, multi-tenant **Universal Data & Video Intelligence SaaS platform** built on PostgreSQL Row-Level Security (RLS), Node.js TypeScript API services, Python scientific computation, private S3-compatible object storage, and evidence-grounded AI investigations.

## 1. System Architecture Layers

1. **Frontend Client (`src/`)**:
   - React 19, TypeScript, Tailwind CSS v4, Vite.
   - Editorial dark theme (`#070707`, `#111111`, `#C8A45D`, `#3FAF7A`, Playfair Display + Plus Jakarta Sans + JetBrains Mono).
   - HttpOnly cookie sessions (`__Host-sp_session` in HTTPS production, `sp_session` on localhost) paired with in-memory `X-CSRF-Token` validation (`src/lib/apiClient.ts`, `src/context/PlatformContext.tsx`).
2. **Backend API Gateway (`api/`)**:
   - Unified `withApiGateway` middleware enforcing strict method whitelisting, CORS origin verification, trusted-proxy client IP extraction, request IDs, structured redacting logs, and sanitized error responses.
   - Domain Modules:
     - Authentication & Sessions (`api/_core/auth/`, scrypt `N=32768,r=8,p=1`, SHA-256 hashed tokens, PostgreSQL rate limiting & progressive lockout).
     - Multi-Tenant Workspaces & Projects (`api/_core/workspaces/workspaceService.ts`, private personal projects + shared OWNER/ADMIN/ANALYST/VIEWER workspaces, atomic ownership transfer, strict `409 INVITATION_ALREADY_ACTIVE`).
     - Universal Data Intelligence (`api/_core/data/`): CSV, OOXML ZIP `.xlsx`, JSON/NDJSON, and Parquet (`PAR1` Thrift schema validator + DuckDB/Polars worker integration), descriptive/inferential statistics, Welch t-test, two-proportion Z-test, Chi-square, ANOVA, Multiple OLS Regression, Holt forecasting, MAD/IQR/Z anomaly detection, standardized K-Means++, and holdout ML evaluation.
     - Video Intelligence & ITU-T P.1203 (`api/_core/video/`, `api/_core/media/`, `api/_core/content/`, `api/_core/qoe/`): SSRF-protected source inspection, ISOBMFF MP4/MOV container validation, sandboxed FFprobe/FFmpeg extraction, searchable transcripts, scenes/chapters/OCR/visual detection, QoE telemetry stability scoring strictly separated from standardized ITU-T P.1203 MOS.
     - Autonomous AI Investigator & Unified Evidence Graph (`api/_core/investigator/`): Controlled `ControlledToolRegistry` + optional Gemini synthesis storing `investigations`, `tool_invocations`, `evidence_nodes`, and non-causal `evidence_edges`.
     - Reproducible Reporting (`api/_core/reporting/reportService.ts`): Immutable SHA-256 report snapshots (`reports`, `report_versions`) exporting valid binary PDF 1.4, RFC-4180 CSV, and canonical JSON.
3. **Database & Isolation (`api/_core/db/postgresMigrations.ts`)**:
   - Versioned, checksum-verified migrations **v1 through v9** with `FORCE ROW LEVEL SECURITY` across all tenant tables.
   - Three-role separation: `studiopulse_migrator` (DDL), `studiopulse_auth_definer` (`NOLOGIN` owner of vetted `SECURITY DEFINER` procedures), and runtime `studiopulse_app` (`NOSUPERUSER NOBYPASSRLS`).
   - ClickHouse remains an optional analytical engine for high-volume P.1203 telemetry workloads.
4. **Durable Worker & Storage Plane (`worker/index.ts`, `api/_core/jobs/postgresWorker.ts`, `api/_core/storage/s3ObjectStorage.ts`)**:
   - Multi-worker queue backed by PostgreSQL `FOR UPDATE SKIP LOCKED` (`sp_worker_claim_next_job`, `sp_worker_complete_job`), exponential retry backoff, and dead-letter handling.
   - AWS Signature Version 4 private S3-compatible object storage with tenant-scoped keys and bounded presigned URLs.
