# StudioPulse AI — Security, Backup & Recovery Runbook

## 1. Security Controls Verification
- **Role Check**: Confirm `studiopulse_app` has `rolsuper = false` and `rolbypassrls = false` before routing production traffic.
- **Fail-Closed Auth**: In `NODE_ENV=production`, missing `CSRF_SECRET`, `AUTH_RATE_LIMIT_PEPPER`, or `RESEND_API_KEY` throws explicit errors rather than falling back to local defaults.
- **Secret Rotation**:
  1. Rotate `CSRF_SECRET` during maintenance window (invalidates in-flight form CSRF tokens; sessions remain intact).
  2. Rotate `AUTH_RATE_LIMIT_PEPPER` safely; historical rate-limit windows expire automatically via `sp_cleanup_auth_rate_limits`.
  3. Password resets atomically revoke all existing sessions via `sp_complete_password_reset`.

## 2. Backup Procedures
- **PostgreSQL**: Daily physical/logical backups (`pg_basebackup` / managed WAL archiving + daily `pg_dump --format=custom` of `studiopulse`). Verify backups periodically in an isolated staging cluster before schema upgrades.
- **S3 Object Storage**: Enable bucket versioning, default SSE-S3 / KMS encryption, block all public access (`BlockPublicAcls`, `IgnorePublicAcls`, `BlockPublicPolicy`, `RestrictPublicBuckets`), and configure lifecycle expiration for temporary upload artifacts.

## 3. Incident & Recovery Procedures
- **Stuck Worker Jobs**: Jobs failing repeatedly transition deterministically to `status = 'failed'`, `stage = 'dead_letter'` after `max_attempts`, preserving `job_attempts` error telemetry for manual replay.
- **Suspected Account Compromise**: Call `POST /api/auth/sessions/revoke` (`mode: 'all'`) or invalidate the user's `auth_sessions` rows and require password reset.
- **Schema Rollback**: Use versioned `rollbackPostgresMigrations(migratorDb, targetVersion)` only after taking a verified database snapshot; forward-fix migrations are preferred in production.
