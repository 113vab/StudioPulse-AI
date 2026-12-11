# StudioPulse AI

> **From anomaly to action — autonomously.**  
> *StudioPulse doesn't just show what's wrong. It investigates why.*

StudioPulse AI is a multi-tenant **Universal Data & Video Intelligence SaaS Platform** uniting statistical & predictive dataset analytics, ITU-T P.1203 streaming quality intelligence, autonomous evidence-grounded investigations, reproducible PDF/CSV/JSON reporting, private S3 storage, and PostgreSQL worker orchestration.

---

## Core Capabilities

1. **Multi-Tenant Authentication, Workspaces & Projects (`api/_core/auth/`, `api/_core/workspaces/`)**
   - Scrypt password hashing (`N=32768, r=8, p=1`), HttpOnly session cookies (`__Host-sp_session` in HTTPS production), double-submit CSRF tokens, PostgreSQL durable rate limiting & lockout protection.
   - Personal private workspaces + shared team workspaces with strict DB-enforced RBAC (`OWNER`, `ADMIN`, `ANALYST`, `VIEWER`), invitations (`409 INVITATION_ALREADY_ACTIVE` duplicate guard), atomic ownership transfers, and audit logging.
   - Full PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`) across migrations `v1`–`v9`.

2. **Universal Data Intelligence (`api/_core/data/`, `services/analytics-worker/`)**
   - Ingests CSV, XLSX (OOXML ZIP parser), JSON/NDJSON, and Parquet (`PAR1` Thrift inspector + Python DuckDB/Polars execution).
   - Profiling, descriptive & inferential statistics (Pearson/Spearman correlations, Welch t-test, two-proportion Z-test, Chi-square, one-way ANOVA, Multiple OLS Regression with t/F p-values and 95% CIs), Holt forecasting, MAD/IQR/Z anomaly detection, standardized K-Means++ clustering, and holdout predictive modeling.

3. **Video Intelligence & ITU-T P.1203 QoE (`api/_core/video/`, `api/_core/media/`, `api/_core/content/`, `api/_core/qoe/`)**
   - SSRF-hardened external connectors (YouTube, Vimeo, Twitch, HTML5, Cloud Storage) and MP4/MOV upload validation.
   - Sandboxed FFprobe/FFmpeg extraction, searchable timestamped transcripts, OCR/visual findings, scenes, and chapters with honest runtime capability disclosure.
   - Preserves standardized ITU-T P.1203 MOS calculations strictly separate from client telemetry stability indicators.

4. **Autonomous Evidence-Grounded AI Investigator (`api/_core/investigator/`)**
   - Executes real controlled analytical tools (`profile_dataset`, `compute_correlations`, `detect_anomalies`, `fit_regression`, `test_hypothesis`, `inspect_video_intelligence`) and builds causal-safe DAGs (`evidence_nodes`, `evidence_edges`) separating `OBSERVED_EVIDENCE`, `CALCULATED_METRIC`, `ANALYTICAL_INFERENCE`, and `AI_INTERPRETATION`.

5. **Reproducible Reporting, Cloud Storage & Worker Queue (`api/_core/reporting/`, `api/_core/storage/s3ObjectStorage.ts`, `api/_core/jobs/postgresWorker.ts`)**
   - Snapshot-hashed reports (`reports`, `report_versions`) exporting valid binary PDF 1.4, CSV, and JSON.
   - AWS SigV4 presigned S3 storage & PostgreSQL `FOR UPDATE SKIP LOCKED` job worker (`worker/index.ts`).

---

## Development & Verification

```bash
npm install
npm run typecheck
npm run lint
npm run build
npm test
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), and [docs/RUNBOOK_BACKUP_RECOVERY.md](docs/RUNBOOK_BACKUP_RECOVERY.md) for deployment topology and operational security procedures.
