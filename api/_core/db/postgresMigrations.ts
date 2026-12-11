import crypto from 'node:crypto';
import { globalLogger } from '../observability/logger.ts';
import {
  PostgresDatabase,
  PostgresDatabaseError,
  sanitizePostgresError
} from './postgresDb.ts';

export interface PostgresMigrationDefinition {
  version: number;
  name: string;
  upSql: string;
  downSql: string;
}

export interface AppliedPostgresMigration {
  version: number;
  name: string;
  checksumSha256: string;
  appliedAt: string;
}

export interface PostgresMigrationRunResult {
  appliedVersions: number[];
  rolledBackVersions: number[];
  currentVersion: number;
}

export interface PostgresMigrationStatus {
  currentVersion: number;
  applied: AppliedPostgresMigration[];
  pending: Array<{ version: number; name: string; checksumSha256: string }>;
}

const MIGRATION_ADVISORY_LOCK_KEY = 8042001;

export function computeMigrationChecksum(migration: Pick<PostgresMigrationDefinition, 'upSql' | 'downSql'>): string {
  const normalized = `${migration.upSql.trim()}\n--DOWN--\n${migration.downSql.trim()}`;
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

const V1_UP_SQL = `
-- 1. Identity
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  password_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended', 'deleted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS external_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_subject TEXT NOT NULL,
  email TEXT,
  profile_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_subject)
);
CREATE INDEX IF NOT EXISTS idx_external_identities_user ON external_identities (user_id);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions (user_id, expires_at DESC);

-- 2. Organizations & Workspaces
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'pro', 'team', 'enterprise')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_organizations_owner ON organizations (owner_user_id);

CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  workspace_type TEXT NOT NULL DEFAULT 'shared' CHECK (workspace_type IN ('personal', 'shared')),
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_workspaces_org ON workspaces (organization_id);

CREATE TABLE IF NOT EXISTS workspace_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('OWNER', 'ADMIN', 'ANALYST', 'VIEWER')),
  invited_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_memberships_user ON workspace_memberships (user_id, workspace_id);

-- 3. Projects (Private Personal & Shared Workspace)
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ownership_scope TEXT NOT NULL CHECK (ownership_scope IN ('personal', 'workspace')),
  owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'workspace')),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_projects_ownership_scope CHECK (
    (ownership_scope = 'personal' AND owner_user_id IS NOT NULL AND workspace_id IS NULL)
    OR (ownership_scope = 'workspace' AND workspace_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_personal_slug
  ON projects (owner_user_id, slug) WHERE ownership_scope = 'personal';
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_workspace_slug
  ON projects (workspace_id, slug) WHERE ownership_scope = 'workspace';
CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects (workspace_id) WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects (owner_user_id) WHERE owner_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS project_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('OWNER', 'ADMIN', 'ANALYST', 'VIEWER')),
  granted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_project_memberships_user ON project_memberships (user_id, project_id);

-- 4. Data Intelligence
CREATE TABLE IF NOT EXISTS datasets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT,
  source_type TEXT NOT NULL CHECK (source_type IN ('csv', 'xlsx', 'json', 'parquet', 'external_url', 'api')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'validating', 'ready', 'failed', 'archived')),
  latest_version_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_datasets_project_created ON datasets (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS dataset_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id UUID NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  original_filename TEXT,
  mime_type TEXT,
  raw_storage_key TEXT NOT NULL,
  normalized_parquet_key TEXT,
  sha256 TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  row_count BIGINT CHECK (row_count >= 0),
  column_count INTEGER CHECK (column_count >= 0),
  schema_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  profile_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_status TEXT NOT NULL DEFAULT 'pending' CHECK (validation_status IN ('pending', 'valid', 'invalid')),
  validation_errors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (dataset_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_dataset_versions_project ON dataset_versions (project_id, dataset_id, version_number DESC);

ALTER TABLE datasets
  DROP CONSTRAINT IF EXISTS fk_datasets_latest_version;
ALTER TABLE datasets
  ADD CONSTRAINT fk_datasets_latest_version
  FOREIGN KEY (latest_version_id) REFERENCES dataset_versions(id) ON DELETE SET NULL;

-- 5. Video Intelligence
CREATE TABLE IF NOT EXISTS video_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  legacy_id TEXT UNIQUE,
  source_type TEXT NOT NULL CHECK (source_type IN ('youtube', 'vimeo', 'twitch', 'html5', 'local_upload', 'cloud_storage')),
  external_id TEXT,
  source_url TEXT,
  title TEXT NOT NULL,
  user_consent BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('inspected', 'upload_validated', 'restricted', 'processing', 'processed', 'degraded', 'failed')),
  availability TEXT,
  accessible BOOLEAN NOT NULL DEFAULT TRUE,
  auth_required BOOLEAN NOT NULL DEFAULT FALSE,
  drm_protected BOOLEAN NOT NULL DEFAULT FALSE,
  storage_key TEXT,
  sha256 TEXT,
  size_bytes BIGINT CHECK (size_bytes >= 0),
  duration_sec DOUBLE PRECISION CHECK (duration_sec >= 0),
  inspection_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  probed_metadata_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_video_assets_project_created ON video_assets (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS playback_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  video_asset_id UUID REFERENCES video_assets(id) ON DELETE SET NULL,
  legacy_id TEXT UNIQUE,
  source_type TEXT NOT NULL CHECK (source_type IN ('youtube', 'vimeo', 'twitch', 'html5', 'local_upload', 'cloud_storage')),
  source_url TEXT,
  title TEXT NOT NULL,
  is_live BOOLEAN NOT NULL DEFAULT FALSE,
  media_duration_sec DOUBLE PRECISION CHECK (media_duration_sec > 0),
  owner_token_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'ended', 'disconnected')),
  event_count INTEGER NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  deduplicated_event_count INTEGER NOT NULL DEFAULT 0 CHECK (deduplicated_event_count >= 0),
  telemetry_capabilities_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  qoe_metrics_json JSONB,
  stability_score DOUBLE PRECISION,
  rebuffer_ratio DOUBLE PRECISION,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_playback_sessions_project_created ON playback_sessions (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS analysis_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_version_id UUID REFERENCES dataset_versions(id) ON DELETE SET NULL,
  video_asset_id UUID REFERENCES video_assets(id) ON DELETE SET NULL,
  run_type TEXT NOT NULL,
  engine TEXT NOT NULL,
  parameters_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'degraded', 'failed')),
  results_json JSONB,
  metrics_summary_json JSONB,
  warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_code TEXT,
  error_message TEXT,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_analysis_runs_project_created ON analysis_runs (project_id, created_at DESC);

-- 6. Processing
CREATE TABLE IF NOT EXISTS jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  video_asset_id UUID REFERENCES video_assets(id) ON DELETE SET NULL,
  dataset_version_id UUID REFERENCES dataset_versions(id) ON DELETE SET NULL,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'degraded', 'failed', 'cancelled')),
  progress_pct INTEGER NOT NULL DEFAULT 0 CHECK (progress_pct >= 0 AND progress_pct <= 100),
  stage TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  idempotency_key TEXT,
  correlation_id TEXT,
  options_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_code TEXT,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  duration_ms DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_jobs_project_status ON jobs (project_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_project_idem
  ON jobs (project_id, job_type, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS content_analyses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  video_asset_id UUID NOT NULL REFERENCES video_assets(id) ON DELETE CASCADE,
  job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'degraded', 'failed')),
  capabilities_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  transcript_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ocr_detections_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  visual_findings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  scenes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  chapters_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  important_moments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  synthesis_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  limitations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  analyzed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_content_analyses_video ON content_analyses (project_id, video_asset_id, analyzed_at DESC);

CREATE TABLE IF NOT EXISTS job_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  worker_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  error_code TEXT,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  duration_ms DOUBLE PRECISION,
  UNIQUE (job_id, attempt_number)
);
CREATE INDEX IF NOT EXISTS idx_job_attempts_job ON job_attempts (job_id, attempt_number);

CREATE TABLE IF NOT EXISTS job_artifacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  artifact_kind TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256 TEXT NOT NULL,
  timestamp_sec DOUBLE PRECISION,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_job_artifacts_job ON job_artifacts (project_id, job_id);

-- 7. AI & Evidence
CREATE TABLE IF NOT EXISTS investigations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  question TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('dataset', 'video', 'playback_session', 'project')),
  target_id UUID,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'degraded', 'failed')),
  model_used TEXT,
  summary TEXT,
  hypotheses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  conclusions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  unknowns_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_investigations_project_created ON investigations (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tool_invocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investigation_id UUID NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sequence_index INTEGER NOT NULL CHECK (sequence_index >= 0),
  tool_name TEXT NOT NULL,
  input_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_json JSONB,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  duration_ms DOUBLE PRECISION,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (investigation_id, sequence_index)
);
CREATE INDEX IF NOT EXISTS idx_tool_invocations_inv ON tool_invocations (investigation_id, sequence_index);

CREATE TABLE IF NOT EXISTS evidence_nodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('video', 'playback_session', 'dataset', 'investigation', 'project')),
  scope_ref_id UUID NOT NULL,
  evidence_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  label TEXT NOT NULL,
  summary TEXT,
  provenance TEXT NOT NULL CHECK (provenance IN ('OBSERVED_EVIDENCE', 'CALCULATED_METRIC', 'ANALYTICAL_INFERENCE', 'AI_INTERPRETATION')),
  confidence DOUBLE PRECISION CHECK (confidence >= 0 AND confidence <= 1),
  timestamp_sec DOUBLE PRECISION,
  end_timestamp_sec DOUBLE PRECISION,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_evidence_nodes_scope ON evidence_nodes (project_id, scope_type, scope_ref_id, timestamp_sec);

CREATE TABLE IF NOT EXISTS evidence_edges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_node_id UUID NOT NULL REFERENCES evidence_nodes(id) ON DELETE CASCADE,
  target_node_id UUID NOT NULL REFERENCES evidence_nodes(id) ON DELETE CASCADE,
  relationship_type TEXT NOT NULL,
  provenance TEXT NOT NULL CHECK (provenance IN ('OBSERVED_EVIDENCE', 'CALCULATED_METRIC', 'ANALYTICAL_INFERENCE', 'AI_INTERPRETATION')),
  non_causal BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (source_node_id <> target_node_id)
);
CREATE INDEX IF NOT EXISTS idx_evidence_edges_project_src ON evidence_edges (project_id, source_node_id);
CREATE INDEX IF NOT EXISTS idx_evidence_edges_project_tgt ON evidence_edges (project_id, target_node_id);

-- 8. Reporting
CREATE TABLE IF NOT EXISTS reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  report_type TEXT NOT NULL CHECK (report_type IN ('data_analysis', 'video_intelligence', 'qoe_session', 'investigation', 'combined')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  current_version_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reports_project_created ON reports (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS report_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  investigation_id UUID REFERENCES investigations(id) ON DELETE SET NULL,
  analysis_run_id UUID REFERENCES analysis_runs(id) ON DELETE SET NULL,
  snapshot_sha256 TEXT NOT NULL,
  content_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  artifact_storage_key TEXT,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (report_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_report_versions_report ON report_versions (project_id, report_id, version_number DESC);

ALTER TABLE reports
  DROP CONSTRAINT IF EXISTS fk_reports_current_version;
ALTER TABLE reports
  ADD CONSTRAINT fk_reports_current_version
  FOREIGN KEY (current_version_id) REFERENCES report_versions(id) ON DELETE SET NULL;

-- 9. Platform
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  correlation_id TEXT,
  ip_address INET,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_workspace_created ON audit_logs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created ON audit_logs (actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  metric_name TEXT NOT NULL,
  quantity DOUBLE PRECISION NOT NULL CHECK (quantity >= 0),
  unit TEXT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_usage_records_workspace_period ON usage_records (workspace_id, period_start, metric_name);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;
`;

const V1_DOWN_SQL = `
ALTER TABLE IF EXISTS reports DROP CONSTRAINT IF EXISTS fk_reports_current_version;
ALTER TABLE IF EXISTS datasets DROP CONSTRAINT IF EXISTS fk_datasets_latest_version;
DROP TABLE IF EXISTS notifications CASCADE;
DROP TABLE IF EXISTS usage_records CASCADE;
DROP TABLE IF EXISTS audit_logs CASCADE;
DROP TABLE IF EXISTS report_versions CASCADE;
DROP TABLE IF EXISTS reports CASCADE;
DROP TABLE IF EXISTS evidence_edges CASCADE;
DROP TABLE IF EXISTS evidence_nodes CASCADE;
DROP TABLE IF EXISTS tool_invocations CASCADE;
DROP TABLE IF EXISTS investigations CASCADE;
DROP TABLE IF EXISTS job_artifacts CASCADE;
DROP TABLE IF EXISTS job_attempts CASCADE;
DROP TABLE IF EXISTS content_analyses CASCADE;
DROP TABLE IF EXISTS jobs CASCADE;
DROP TABLE IF EXISTS analysis_runs CASCADE;
DROP TABLE IF EXISTS playback_sessions CASCADE;
DROP TABLE IF EXISTS video_assets CASCADE;
DROP TABLE IF EXISTS dataset_versions CASCADE;
DROP TABLE IF EXISTS datasets CASCADE;
DROP TABLE IF EXISTS project_memberships CASCADE;
DROP TABLE IF EXISTS projects CASCADE;
DROP TABLE IF EXISTS workspace_memberships CASCADE;
DROP TABLE IF EXISTS workspaces CASCADE;
DROP TABLE IF EXISTS organizations CASCADE;
DROP TABLE IF EXISTS auth_sessions CASCADE;
DROP TABLE IF EXISTS external_identities CASCADE;
DROP TABLE IF EXISTS users CASCADE;
`;

const V2_UP_SQL = `
CREATE OR REPLACE FUNCTION sp_role_rank(role_name TEXT)
RETURNS INTEGER
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT CASE role_name
    WHEN 'OWNER' THEN 40
    WHEN 'ADMIN' THEN 30
    WHEN 'ANALYST' THEN 20
    WHEN 'VIEWER' THEN 10
    ELSE 0
  END;
$$;

CREATE OR REPLACE FUNCTION sp_current_user_uuid()
RETURNS UUID
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  raw_val TEXT;
BEGIN
  raw_val := NULLIF(current_setting('app.current_user_id', true), '');
  IF raw_val IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN raw_val::UUID;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION sp_is_workspace_member(target_workspace_id UUID, min_role TEXT DEFAULT 'VIEWER')
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN sp_current_user_uuid() IS NULL OR target_workspace_id IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM workspace_memberships wm
      WHERE wm.workspace_id = target_workspace_id
        AND wm.user_id = sp_current_user_uuid()
        AND sp_role_rank(wm.role) >= sp_role_rank(min_role)
    )
  END;
$$;

CREATE OR REPLACE FUNCTION sp_is_workspace_creator(target_workspace_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN sp_current_user_uuid() IS NULL OR target_workspace_id IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM workspaces w
      WHERE w.id = target_workspace_id
        AND w.created_by_user_id = sp_current_user_uuid()
    )
  END;
$$;

CREATE OR REPLACE FUNCTION sp_can_access_project(target_project_id UUID, min_role TEXT DEFAULT 'VIEWER')
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN sp_current_user_uuid() IS NULL OR target_project_id IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM projects p
      LEFT JOIN project_memberships pm
        ON pm.project_id = p.id
       AND pm.user_id = sp_current_user_uuid()
      LEFT JOIN workspace_memberships wm
        ON wm.workspace_id = p.workspace_id
       AND wm.user_id = sp_current_user_uuid()
      WHERE p.id = target_project_id
        AND p.status <> 'deleted'
        AND GREATEST(
          CASE WHEN p.ownership_scope = 'personal' AND p.owner_user_id = sp_current_user_uuid() THEN 40 ELSE 0 END,
          COALESCE(sp_role_rank(pm.role), 0),
          CASE WHEN p.ownership_scope = 'workspace' THEN COALESCE(sp_role_rank(wm.role), 0) ELSE 0 END
        ) >= sp_role_rank(min_role)
    )
  END;
$$;

-- Enable and FORCE RLS so policies apply consistently (fail-closed when app.current_user_id is unset)
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_workspaces_select ON workspaces;
CREATE POLICY sp_workspaces_select ON workspaces FOR SELECT
  USING (created_by_user_id = sp_current_user_uuid() OR sp_is_workspace_member(id, 'VIEWER'));
DROP POLICY IF EXISTS sp_workspaces_insert ON workspaces;
CREATE POLICY sp_workspaces_insert ON workspaces FOR INSERT
  WITH CHECK (created_by_user_id = sp_current_user_uuid());
DROP POLICY IF EXISTS sp_workspaces_update ON workspaces;
CREATE POLICY sp_workspaces_update ON workspaces FOR UPDATE
  USING (sp_is_workspace_member(id, 'ADMIN'))
  WITH CHECK (sp_is_workspace_member(id, 'ADMIN'));
DROP POLICY IF EXISTS sp_workspaces_delete ON workspaces;
CREATE POLICY sp_workspaces_delete ON workspaces FOR DELETE
  USING (sp_is_workspace_member(id, 'OWNER'));

ALTER TABLE workspace_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_workspace_memberships_select ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_select ON workspace_memberships FOR SELECT
  USING (user_id = sp_current_user_uuid() OR sp_is_workspace_member(workspace_id, 'VIEWER'));
DROP POLICY IF EXISTS sp_workspace_memberships_insert ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_insert ON workspace_memberships FOR INSERT
  WITH CHECK (
    sp_is_workspace_member(workspace_id, 'ADMIN')
    OR (user_id = sp_current_user_uuid() AND role = 'OWNER' AND sp_is_workspace_creator(workspace_id))
  );
DROP POLICY IF EXISTS sp_workspace_memberships_update ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_update ON workspace_memberships FOR UPDATE
  USING (sp_is_workspace_member(workspace_id, 'ADMIN'))
  WITH CHECK (sp_is_workspace_member(workspace_id, 'ADMIN'));
DROP POLICY IF EXISTS sp_workspace_memberships_delete ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_delete ON workspace_memberships FOR DELETE
  USING (sp_is_workspace_member(workspace_id, 'ADMIN'));

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_projects_select ON projects;
CREATE POLICY sp_projects_select ON projects FOR SELECT
  USING (
    (ownership_scope = 'personal' AND owner_user_id = sp_current_user_uuid() AND status <> 'deleted')
    OR (ownership_scope = 'workspace' AND status <> 'deleted' AND sp_is_workspace_member(workspace_id, 'VIEWER'))
    OR sp_can_access_project(id, 'VIEWER')
  );
DROP POLICY IF EXISTS sp_projects_insert ON projects;
CREATE POLICY sp_projects_insert ON projects FOR INSERT
  WITH CHECK (
    created_by_user_id = sp_current_user_uuid()
    AND (
      (ownership_scope = 'personal' AND owner_user_id = sp_current_user_uuid())
      OR (ownership_scope = 'workspace' AND sp_is_workspace_member(workspace_id, 'ANALYST'))
    )
  );
DROP POLICY IF EXISTS sp_projects_update ON projects;
CREATE POLICY sp_projects_update ON projects FOR UPDATE
  USING (sp_can_access_project(id, 'ADMIN'))
  WITH CHECK (sp_can_access_project(id, 'ADMIN'));
DROP POLICY IF EXISTS sp_projects_delete ON projects;
CREATE POLICY sp_projects_delete ON projects FOR DELETE
  USING (sp_can_access_project(id, 'OWNER'));

ALTER TABLE project_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_project_memberships_select ON project_memberships;
CREATE POLICY sp_project_memberships_select ON project_memberships FOR SELECT
  USING (user_id = sp_current_user_uuid() OR sp_can_access_project(project_id, 'VIEWER'));
DROP POLICY IF EXISTS sp_project_memberships_write ON project_memberships;
CREATE POLICY sp_project_memberships_write ON project_memberships FOR ALL
  USING (sp_can_access_project(project_id, 'ADMIN'))
  WITH CHECK (sp_can_access_project(project_id, 'ADMIN'));

-- Project-scoped domain tables: VIEWER read, ANALYST write, ADMIN/OWNER delete
DO $$
DECLARE
  tbl TEXT;
  project_tables TEXT[] := ARRAY[
    'datasets',
    'dataset_versions',
    'analysis_runs',
    'video_assets',
    'playback_sessions',
    'content_analyses',
    'jobs',
    'job_attempts',
    'job_artifacts',
    'investigations',
    'tool_invocations',
    'evidence_nodes',
    'evidence_edges',
    'reports',
    'report_versions'
  ];
BEGIN
  FOREACH tbl IN ARRAY project_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_select', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (sp_can_access_project(project_id, ''VIEWER''))',
      'sp_' || tbl || '_select',
      tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_insert', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (sp_can_access_project(project_id, ''ANALYST''))',
      'sp_' || tbl || '_insert',
      tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_update', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE USING (sp_can_access_project(project_id, ''ANALYST'')) WITH CHECK (sp_can_access_project(project_id, ''ANALYST''))',
      'sp_' || tbl || '_update',
      tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_delete', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR DELETE USING (sp_can_access_project(project_id, ''ADMIN''))',
      'sp_' || tbl || '_delete',
      tbl
    );
  END LOOP;
END $$;

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_notifications_owner ON notifications;
CREATE POLICY sp_notifications_owner ON notifications FOR ALL
  USING (user_id = sp_current_user_uuid())
  WITH CHECK (user_id = sp_current_user_uuid());
`;

const V2_DOWN_SQL = `
DO $$
DECLARE
  tbl TEXT;
  project_tables TEXT[] := ARRAY[
    'datasets',
    'dataset_versions',
    'analysis_runs',
    'video_assets',
    'playback_sessions',
    'content_analyses',
    'jobs',
    'job_attempts',
    'job_artifacts',
    'investigations',
    'tool_invocations',
    'evidence_nodes',
    'evidence_edges',
    'reports',
    'report_versions'
  ];
BEGIN
  FOREACH tbl IN ARRAY project_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_select', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_insert', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_update', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'sp_' || tbl || '_delete', tbl);
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', tbl);
  END LOOP;
END $$;

DROP POLICY IF EXISTS sp_notifications_owner ON notifications;
ALTER TABLE IF EXISTS notifications NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS notifications DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_project_memberships_select ON project_memberships;
DROP POLICY IF EXISTS sp_project_memberships_write ON project_memberships;
ALTER TABLE IF EXISTS project_memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS project_memberships DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_projects_select ON projects;
DROP POLICY IF EXISTS sp_projects_insert ON projects;
DROP POLICY IF EXISTS sp_projects_update ON projects;
DROP POLICY IF EXISTS sp_projects_delete ON projects;
ALTER TABLE IF EXISTS projects NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS projects DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_workspace_memberships_select ON workspace_memberships;
DROP POLICY IF EXISTS sp_workspace_memberships_insert ON workspace_memberships;
DROP POLICY IF EXISTS sp_workspace_memberships_update ON workspace_memberships;
DROP POLICY IF EXISTS sp_workspace_memberships_delete ON workspace_memberships;
ALTER TABLE IF EXISTS workspace_memberships NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS workspace_memberships DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_workspaces_select ON workspaces;
DROP POLICY IF EXISTS sp_workspaces_insert ON workspaces;
DROP POLICY IF EXISTS sp_workspaces_update ON workspaces;
DROP POLICY IF EXISTS sp_workspaces_delete ON workspaces;
ALTER TABLE IF EXISTS workspaces NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS workspaces DISABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS sp_can_access_project(UUID, TEXT);
DROP FUNCTION IF EXISTS sp_is_workspace_creator(UUID);
DROP FUNCTION IF EXISTS sp_is_workspace_member(UUID, TEXT);
DROP FUNCTION IF EXISTS sp_current_user_uuid();
DROP FUNCTION IF EXISTS sp_role_rank(TEXT);
`;

const V3_UP_SQL = `
-- 0. Pre-migration data integrity checks (fail safely with diagnostic; never silently delete/rewrite data)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM projects WHERE ownership_scope = 'personal' AND visibility <> 'private'
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: existing personal project(s) have non-private visibility.'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM dataset_versions dv
    JOIN datasets d ON d.id = dv.dataset_id
    WHERE dv.project_id <> d.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project dataset_versions -> datasets mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM datasets d
    JOIN dataset_versions dv ON dv.id = d.latest_version_id
    WHERE d.latest_version_id IS NOT NULL AND d.project_id <> dv.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project datasets.latest_version_id mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM analysis_runs ar
    JOIN dataset_versions dv ON dv.id = ar.dataset_version_id
    WHERE ar.dataset_version_id IS NOT NULL AND ar.project_id <> dv.project_id
  ) OR EXISTS (
    SELECT 1 FROM analysis_runs ar
    JOIN video_assets va ON va.id = ar.video_asset_id
    WHERE ar.video_asset_id IS NOT NULL AND ar.project_id <> va.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project analysis_runs parent mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM playback_sessions ps
    JOIN video_assets va ON va.id = ps.video_asset_id
    WHERE ps.video_asset_id IS NOT NULL AND ps.project_id <> va.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project playback_sessions -> video_assets mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM content_analyses ca
    JOIN video_assets va ON va.id = ca.video_asset_id
    WHERE ca.project_id <> va.project_id
  ) OR EXISTS (
    SELECT 1 FROM content_analyses ca
    JOIN jobs j ON j.id = ca.job_id
    WHERE ca.job_id IS NOT NULL AND ca.project_id <> j.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project content_analyses parent mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jobs j
    JOIN video_assets va ON va.id = j.video_asset_id
    WHERE j.video_asset_id IS NOT NULL AND j.project_id <> va.project_id
  ) OR EXISTS (
    SELECT 1 FROM jobs j
    JOIN dataset_versions dv ON dv.id = j.dataset_version_id
    WHERE j.dataset_version_id IS NOT NULL AND j.project_id <> dv.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project jobs parent mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM job_attempts ja
    JOIN jobs j ON j.id = ja.job_id
    WHERE ja.project_id <> j.project_id
  ) OR EXISTS (
    SELECT 1 FROM job_artifacts jf
    JOIN jobs j ON j.id = jf.job_id
    WHERE jf.project_id <> j.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project job_attempts/job_artifacts -> jobs mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM tool_invocations ti
    JOIN investigations inv ON inv.id = ti.investigation_id
    WHERE ti.project_id <> inv.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project tool_invocations -> investigations mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM evidence_edges ee
    JOIN evidence_nodes en ON en.id = ee.source_node_id
    WHERE ee.project_id <> en.project_id
  ) OR EXISTS (
    SELECT 1 FROM evidence_edges ee
    JOIN evidence_nodes en ON en.id = ee.target_node_id
    WHERE ee.project_id <> en.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project evidence_edges -> evidence_nodes mismatch detected.'
      USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM report_versions rv
    JOIN reports r ON r.id = rv.report_id
    WHERE rv.project_id <> r.project_id
  ) OR EXISTS (
    SELECT 1 FROM report_versions rv
    JOIN investigations inv ON inv.id = rv.investigation_id
    WHERE rv.investigation_id IS NOT NULL AND rv.project_id <> inv.project_id
  ) OR EXISTS (
    SELECT 1 FROM report_versions rv
    JOIN analysis_runs ar ON ar.id = rv.analysis_run_id
    WHERE rv.analysis_run_id IS NOT NULL AND rv.project_id <> ar.project_id
  ) OR EXISTS (
    SELECT 1 FROM reports r
    JOIN report_versions rv ON rv.id = r.current_version_id
    WHERE r.current_version_id IS NOT NULL AND r.project_id <> rv.project_id
  ) THEN
    RAISE EXCEPTION 'Migration v3 aborted: cross-project report_versions/reports mismatch detected.'
      USING ERRCODE = '23503';
  END IF;
END $$;

-- 1. Harden public schema & helper function search_path
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_role_rank(role_name TEXT)
RETURNS INTEGER
LANGUAGE SQL
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE role_name
    WHEN 'OWNER' THEN 40
    WHEN 'ADMIN' THEN 30
    WHEN 'ANALYST' THEN 20
    WHEN 'VIEWER' THEN 10
    ELSE 0
  END;
$$;

CREATE OR REPLACE FUNCTION sp_current_user_uuid()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  raw_val TEXT;
BEGIN
  raw_val := NULLIF(current_setting('app.current_user_id', true), '');
  IF raw_val IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN raw_val::UUID;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

-- 2. Missing RLS coverage: users, external_identities, auth_sessions, organizations, audit_logs, usage_records
CREATE OR REPLACE FUNCTION sp_is_organization_owner(target_org_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN sp_current_user_uuid() IS NULL OR target_org_id IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM organizations o
      WHERE o.id = target_org_id
        AND o.owner_user_id = sp_current_user_uuid()
    )
  END;
$$;

CREATE OR REPLACE FUNCTION sp_can_access_organization(target_org_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN sp_current_user_uuid() IS NULL OR target_org_id IS NULL THEN FALSE
    ELSE (
      sp_is_organization_owner(target_org_id)
      OR EXISTS (
        SELECT 1
        FROM workspaces w
        JOIN workspace_memberships wm ON wm.workspace_id = w.id
        WHERE w.organization_id = target_org_id
          AND wm.user_id = sp_current_user_uuid()
      )
    )
  END;
$$;

-- Narrowly scoped pre-auth lookup functions (minimal columns, parameterized, restricted EXECUTE)
CREATE OR REPLACE FUNCTION sp_lookup_login_account(p_email TEXT)
RETURNS TABLE (
  user_id UUID,
  status TEXT,
  email_verified BOOLEAN,
  password_hash TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id AS user_id, u.status, u.email_verified, u.password_hash
  FROM users u
  WHERE p_email IS NOT NULL
    AND LENGTH(TRIM(p_email)) > 0
    AND LOWER(u.email) = LOWER(TRIM(p_email))
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION sp_lookup_login_account(TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_lookup_auth_session_by_token_hash(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  expires_at TIMESTAMPTZ
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.id AS session_id, s.user_id, s.expires_at
  FROM auth_sessions s
  WHERE p_token_hash IS NOT NULL
    AND LENGTH(p_token_hash) >= 32
    AND s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > NOW()
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION sp_lookup_auth_session_by_token_hash(TEXT) FROM PUBLIC;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_users_self_select ON users;
CREATE POLICY sp_users_self_select ON users FOR SELECT
  USING (id = sp_current_user_uuid());
DROP POLICY IF EXISTS sp_users_self_update ON users;
CREATE POLICY sp_users_self_update ON users FOR UPDATE
  USING (id = sp_current_user_uuid())
  WITH CHECK (id = sp_current_user_uuid());

ALTER TABLE external_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_identities FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_external_identities_owner ON external_identities;
CREATE POLICY sp_external_identities_owner ON external_identities FOR ALL
  USING (user_id = sp_current_user_uuid())
  WITH CHECK (user_id = sp_current_user_uuid());

ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_auth_sessions_owner_select ON auth_sessions;
CREATE POLICY sp_auth_sessions_owner_select ON auth_sessions FOR SELECT
  USING (user_id = sp_current_user_uuid());
DROP POLICY IF EXISTS sp_auth_sessions_owner_insert ON auth_sessions;
CREATE POLICY sp_auth_sessions_owner_insert ON auth_sessions FOR INSERT
  WITH CHECK (user_id = sp_current_user_uuid());
DROP POLICY IF EXISTS sp_auth_sessions_owner_update ON auth_sessions;
CREATE POLICY sp_auth_sessions_owner_update ON auth_sessions FOR UPDATE
  USING (user_id = sp_current_user_uuid())
  WITH CHECK (user_id = sp_current_user_uuid());
DROP POLICY IF EXISTS sp_auth_sessions_owner_delete ON auth_sessions;
CREATE POLICY sp_auth_sessions_owner_delete ON auth_sessions FOR DELETE
  USING (user_id = sp_current_user_uuid());

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_organizations_select ON organizations;
CREATE POLICY sp_organizations_select ON organizations FOR SELECT
  USING (owner_user_id = sp_current_user_uuid() OR sp_can_access_organization(id));
DROP POLICY IF EXISTS sp_organizations_insert ON organizations;
CREATE POLICY sp_organizations_insert ON organizations FOR INSERT
  WITH CHECK (owner_user_id = sp_current_user_uuid());
DROP POLICY IF EXISTS sp_organizations_update ON organizations;
CREATE POLICY sp_organizations_update ON organizations FOR UPDATE
  USING (owner_user_id = sp_current_user_uuid())
  WITH CHECK (owner_user_id = sp_current_user_uuid());
DROP POLICY IF EXISTS sp_organizations_delete ON organizations;
CREATE POLICY sp_organizations_delete ON organizations FOR DELETE
  USING (owner_user_id = sp_current_user_uuid());

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_audit_logs_select ON audit_logs;
CREATE POLICY sp_audit_logs_select ON audit_logs FOR SELECT
  USING (
    (workspace_id IS NOT NULL AND sp_is_workspace_member(workspace_id, 'ADMIN'))
    OR (project_id IS NOT NULL AND sp_can_access_project(project_id, 'ADMIN'))
    OR (workspace_id IS NULL AND project_id IS NULL AND actor_user_id = sp_current_user_uuid())
  );
DROP POLICY IF EXISTS sp_audit_logs_insert ON audit_logs;
CREATE POLICY sp_audit_logs_insert ON audit_logs FOR INSERT
  WITH CHECK (
    sp_current_user_uuid() IS NOT NULL
    AND (actor_user_id IS NULL OR actor_user_id = sp_current_user_uuid())
    AND (workspace_id IS NULL OR sp_is_workspace_member(workspace_id, 'VIEWER'))
    AND (project_id IS NULL OR sp_can_access_project(project_id, 'VIEWER'))
  );

ALTER TABLE usage_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_usage_records_select ON usage_records;
CREATE POLICY sp_usage_records_select ON usage_records FOR SELECT
  USING (
    (organization_id IS NOT NULL AND sp_is_organization_owner(organization_id))
    OR (workspace_id IS NOT NULL AND sp_is_workspace_member(workspace_id, 'ADMIN'))
    OR (project_id IS NOT NULL AND sp_can_access_project(project_id, 'ADMIN'))
    OR (
      organization_id IS NULL
      AND workspace_id IS NULL
      AND project_id IS NULL
      AND user_id = sp_current_user_uuid()
    )
  );
DROP POLICY IF EXISTS sp_usage_records_insert ON usage_records;
CREATE POLICY sp_usage_records_insert ON usage_records FOR INSERT
  WITH CHECK (
    sp_current_user_uuid() IS NOT NULL
    AND (user_id IS NULL OR user_id = sp_current_user_uuid())
    AND (organization_id IS NULL OR sp_is_organization_owner(organization_id))
    AND (workspace_id IS NULL OR sp_is_workspace_member(workspace_id, 'ANALYST'))
    AND (project_id IS NULL OR sp_can_access_project(project_id, 'ANALYST'))
  );

-- 3. Fix workspace & project role escalation, creator re-entry, last-OWNER loss, and atomic ownership transfer
CREATE OR REPLACE FUNCTION sp_is_workspace_creator_initial(target_workspace_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN sp_current_user_uuid() IS NULL OR target_workspace_id IS NULL THEN FALSE
    ELSE EXISTS (
      SELECT 1
      FROM workspaces w
      WHERE w.id = target_workspace_id
        AND w.created_by_user_id = sp_current_user_uuid()
        AND NOT EXISTS (
          SELECT 1
          FROM workspace_memberships existing
          WHERE existing.workspace_id = target_workspace_id
        )
    )
  END;
$$;

DROP POLICY IF EXISTS sp_workspace_memberships_insert ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_insert ON workspace_memberships FOR INSERT
  WITH CHECK (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
    OR (user_id = sp_current_user_uuid() AND role = 'OWNER' AND sp_is_workspace_creator_initial(workspace_id))
  );

DROP POLICY IF EXISTS sp_workspace_memberships_update ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_update ON workspace_memberships FOR UPDATE
  USING (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  )
  WITH CHECK (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  );

DROP POLICY IF EXISTS sp_workspace_memberships_delete ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_delete ON workspace_memberships FOR DELETE
  USING (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  );

CREATE OR REPLACE FUNCTION sp_prevent_last_workspace_owner_loss()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.role = 'OWNER' AND (TG_OP = 'DELETE' OR NEW.role <> 'OWNER') THEN
    IF EXISTS (SELECT 1 FROM workspaces WHERE id = OLD.workspace_id) THEN
      PERFORM 1 FROM workspaces WHERE id = OLD.workspace_id FOR UPDATE;
      IF NOT EXISTS (
        SELECT 1
        FROM workspace_memberships
        WHERE workspace_id = OLD.workspace_id
          AND role = 'OWNER'
      ) THEN
        RAISE EXCEPTION 'Cannot remove or demote the last OWNER of workspace %', OLD.workspace_id
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_memberships_last_owner ON workspace_memberships;
CREATE CONSTRAINT TRIGGER trg_workspace_memberships_last_owner
  AFTER UPDATE OR DELETE ON workspace_memberships
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION sp_prevent_last_workspace_owner_loss();

DROP POLICY IF EXISTS sp_project_memberships_write ON project_memberships;
DROP POLICY IF EXISTS sp_project_memberships_insert ON project_memberships;
CREATE POLICY sp_project_memberships_insert ON project_memberships FOR INSERT
  WITH CHECK (
    sp_can_access_project(project_id, 'OWNER')
    OR (sp_can_access_project(project_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  );
DROP POLICY IF EXISTS sp_project_memberships_update ON project_memberships;
CREATE POLICY sp_project_memberships_update ON project_memberships FOR UPDATE
  USING (
    sp_can_access_project(project_id, 'OWNER')
    OR (sp_can_access_project(project_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  )
  WITH CHECK (
    sp_can_access_project(project_id, 'OWNER')
    OR (sp_can_access_project(project_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  );
DROP POLICY IF EXISTS sp_project_memberships_delete ON project_memberships;
CREATE POLICY sp_project_memberships_delete ON project_memberships FOR DELETE
  USING (
    sp_can_access_project(project_id, 'OWNER')
    OR (sp_can_access_project(project_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  );

CREATE OR REPLACE FUNCTION sp_guard_project_protected_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF sp_current_user_uuid() IS NOT NULL THEN
    IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
       OR NEW.ownership_scope IS DISTINCT FROM OLD.ownership_scope
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR (NEW.status = 'deleted' AND OLD.status <> 'deleted')
    THEN
      IF NOT sp_can_access_project(OLD.id, 'OWNER') THEN
        RAISE EXCEPTION 'Only an authorized project OWNER may alter ownership, workspace scope, or delete status'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_projects_guard_protected_columns ON projects;
CREATE TRIGGER trg_projects_guard_protected_columns
  BEFORE UPDATE ON projects
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_project_protected_columns();

CREATE OR REPLACE FUNCTION sp_transfer_workspace_ownership(
  p_workspace_id UUID,
  p_new_owner_user_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
BEGIN
  IF v_caller_id IS NULL OR NOT sp_is_workspace_member(p_workspace_id, 'OWNER') THEN
    RAISE EXCEPTION 'Only an authorized workspace OWNER may transfer workspace ownership'
      USING ERRCODE = '42501';
  END IF;

  IF p_new_owner_user_id IS NULL THEN
    RAISE EXCEPTION 'New owner user ID is required' USING ERRCODE = '23502';
  END IF;

  PERFORM 1 FROM workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace % does not exist', p_workspace_id USING ERRCODE = '23503';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_new_owner_user_id AND status = 'active') THEN
    RAISE EXCEPTION 'Target owner user % does not exist or is not active', p_new_owner_user_id
      USING ERRCODE = '23503';
  END IF;

  INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
  VALUES (p_workspace_id, p_new_owner_user_id, 'OWNER', v_caller_id)
  ON CONFLICT (workspace_id, user_id)
  DO UPDATE SET role = 'OWNER', updated_at = NOW();

  IF p_new_owner_user_id <> v_caller_id THEN
    UPDATE workspace_memberships
    SET role = 'ADMIN', updated_at = NOW()
    WHERE workspace_id = p_workspace_id
      AND user_id = v_caller_id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION sp_transfer_workspace_ownership(UUID, UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_transfer_personal_project_ownership(
  p_project_id UUID,
  p_new_owner_user_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
  v_proj projects%ROWTYPE;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated user context is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_proj FROM projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Project % does not exist', p_project_id USING ERRCODE = '23503';
  END IF;

  IF v_proj.ownership_scope <> 'personal' OR v_proj.owner_user_id <> v_caller_id THEN
    RAISE EXCEPTION 'Only the personal project OWNER may transfer project ownership'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_new_owner_user_id AND status = 'active') THEN
    RAISE EXCEPTION 'Target owner user % does not exist or is not active', p_new_owner_user_id
      USING ERRCODE = '23503';
  END IF;

  UPDATE projects
  SET owner_user_id = p_new_owner_user_id, updated_at = NOW()
  WHERE id = p_project_id;

  DELETE FROM project_memberships
  WHERE project_id = p_project_id AND user_id = p_new_owner_user_id;

  DELETE FROM project_memberships
  WHERE project_id = p_project_id AND user_id = v_caller_id AND role = 'OWNER';
END;
$$;
REVOKE ALL ON FUNCTION sp_transfer_personal_project_ownership(UUID, UUID) FROM PUBLIC;

-- 4. Project visibility constraint & project-scoped composite foreign keys
ALTER TABLE projects
  DROP CONSTRAINT IF EXISTS chk_projects_personal_visibility;
ALTER TABLE projects
  ADD CONSTRAINT chk_projects_personal_visibility
  CHECK (ownership_scope <> 'personal' OR visibility = 'private');

ALTER TABLE datasets DROP CONSTRAINT IF EXISTS uq_datasets_project_id;
ALTER TABLE datasets ADD CONSTRAINT uq_datasets_project_id UNIQUE (project_id, id);

ALTER TABLE dataset_versions DROP CONSTRAINT IF EXISTS uq_dataset_versions_project_id;
ALTER TABLE dataset_versions ADD CONSTRAINT uq_dataset_versions_project_id UNIQUE (project_id, id);

ALTER TABLE analysis_runs DROP CONSTRAINT IF EXISTS uq_analysis_runs_project_id;
ALTER TABLE analysis_runs ADD CONSTRAINT uq_analysis_runs_project_id UNIQUE (project_id, id);

ALTER TABLE video_assets DROP CONSTRAINT IF EXISTS uq_video_assets_project_id;
ALTER TABLE video_assets ADD CONSTRAINT uq_video_assets_project_id UNIQUE (project_id, id);

ALTER TABLE jobs DROP CONSTRAINT IF EXISTS uq_jobs_project_id;
ALTER TABLE jobs ADD CONSTRAINT uq_jobs_project_id UNIQUE (project_id, id);

ALTER TABLE investigations DROP CONSTRAINT IF EXISTS uq_investigations_project_id;
ALTER TABLE investigations ADD CONSTRAINT uq_investigations_project_id UNIQUE (project_id, id);

ALTER TABLE evidence_nodes DROP CONSTRAINT IF EXISTS uq_evidence_nodes_project_id;
ALTER TABLE evidence_nodes ADD CONSTRAINT uq_evidence_nodes_project_id UNIQUE (project_id, id);

ALTER TABLE reports DROP CONSTRAINT IF EXISTS uq_reports_project_id;
ALTER TABLE reports ADD CONSTRAINT uq_reports_project_id UNIQUE (project_id, id);

ALTER TABLE report_versions DROP CONSTRAINT IF EXISTS uq_report_versions_project_id;
ALTER TABLE report_versions ADD CONSTRAINT uq_report_versions_project_id UNIQUE (project_id, id);

-- Composite project-scoped FKs
ALTER TABLE dataset_versions DROP CONSTRAINT IF EXISTS fk_dataset_versions_project_dataset;
ALTER TABLE dataset_versions
  ADD CONSTRAINT fk_dataset_versions_project_dataset
  FOREIGN KEY (project_id, dataset_id) REFERENCES datasets(project_id, id) ON DELETE CASCADE;

ALTER TABLE datasets DROP CONSTRAINT IF EXISTS fk_datasets_project_latest_version;
ALTER TABLE datasets
  ADD CONSTRAINT fk_datasets_project_latest_version
  FOREIGN KEY (project_id, latest_version_id) REFERENCES dataset_versions(project_id, id) ON DELETE SET NULL (latest_version_id);

ALTER TABLE analysis_runs DROP CONSTRAINT IF EXISTS fk_analysis_runs_project_dataset_ver;
ALTER TABLE analysis_runs
  ADD CONSTRAINT fk_analysis_runs_project_dataset_ver
  FOREIGN KEY (project_id, dataset_version_id) REFERENCES dataset_versions(project_id, id) ON DELETE SET NULL (dataset_version_id);

ALTER TABLE analysis_runs DROP CONSTRAINT IF EXISTS fk_analysis_runs_project_video;
ALTER TABLE analysis_runs
  ADD CONSTRAINT fk_analysis_runs_project_video
  FOREIGN KEY (project_id, video_asset_id) REFERENCES video_assets(project_id, id) ON DELETE SET NULL (video_asset_id);

ALTER TABLE playback_sessions DROP CONSTRAINT IF EXISTS fk_playback_sessions_project_video;
ALTER TABLE playback_sessions
  ADD CONSTRAINT fk_playback_sessions_project_video
  FOREIGN KEY (project_id, video_asset_id) REFERENCES video_assets(project_id, id) ON DELETE SET NULL (video_asset_id);

ALTER TABLE content_analyses DROP CONSTRAINT IF EXISTS fk_content_analyses_project_video;
ALTER TABLE content_analyses
  ADD CONSTRAINT fk_content_analyses_project_video
  FOREIGN KEY (project_id, video_asset_id) REFERENCES video_assets(project_id, id) ON DELETE CASCADE;

ALTER TABLE content_analyses DROP CONSTRAINT IF EXISTS fk_content_analyses_project_job;
ALTER TABLE content_analyses
  ADD CONSTRAINT fk_content_analyses_project_job
  FOREIGN KEY (project_id, job_id) REFERENCES jobs(project_id, id) ON DELETE SET NULL (job_id);

ALTER TABLE jobs DROP CONSTRAINT IF EXISTS fk_jobs_project_video;
ALTER TABLE jobs
  ADD CONSTRAINT fk_jobs_project_video
  FOREIGN KEY (project_id, video_asset_id) REFERENCES video_assets(project_id, id) ON DELETE SET NULL (video_asset_id);

ALTER TABLE jobs DROP CONSTRAINT IF EXISTS fk_jobs_project_dataset_ver;
ALTER TABLE jobs
  ADD CONSTRAINT fk_jobs_project_dataset_ver
  FOREIGN KEY (project_id, dataset_version_id) REFERENCES dataset_versions(project_id, id) ON DELETE SET NULL (dataset_version_id);

ALTER TABLE job_attempts DROP CONSTRAINT IF EXISTS fk_job_attempts_project_job;
ALTER TABLE job_attempts
  ADD CONSTRAINT fk_job_attempts_project_job
  FOREIGN KEY (project_id, job_id) REFERENCES jobs(project_id, id) ON DELETE CASCADE;

ALTER TABLE job_artifacts DROP CONSTRAINT IF EXISTS fk_job_artifacts_project_job;
ALTER TABLE job_artifacts
  ADD CONSTRAINT fk_job_artifacts_project_job
  FOREIGN KEY (project_id, job_id) REFERENCES jobs(project_id, id) ON DELETE CASCADE;

ALTER TABLE tool_invocations DROP CONSTRAINT IF EXISTS fk_tool_invocations_project_inv;
ALTER TABLE tool_invocations
  ADD CONSTRAINT fk_tool_invocations_project_inv
  FOREIGN KEY (project_id, investigation_id) REFERENCES investigations(project_id, id) ON DELETE CASCADE;

ALTER TABLE evidence_edges DROP CONSTRAINT IF EXISTS fk_evidence_edges_project_src;
ALTER TABLE evidence_edges
  ADD CONSTRAINT fk_evidence_edges_project_src
  FOREIGN KEY (project_id, source_node_id) REFERENCES evidence_nodes(project_id, id) ON DELETE CASCADE;

ALTER TABLE evidence_edges DROP CONSTRAINT IF EXISTS fk_evidence_edges_project_tgt;
ALTER TABLE evidence_edges
  ADD CONSTRAINT fk_evidence_edges_project_tgt
  FOREIGN KEY (project_id, target_node_id) REFERENCES evidence_nodes(project_id, id) ON DELETE CASCADE;

ALTER TABLE report_versions DROP CONSTRAINT IF EXISTS fk_report_versions_project_report;
ALTER TABLE report_versions
  ADD CONSTRAINT fk_report_versions_project_report
  FOREIGN KEY (project_id, report_id) REFERENCES reports(project_id, id) ON DELETE CASCADE;

ALTER TABLE report_versions DROP CONSTRAINT IF EXISTS fk_report_versions_project_inv;
ALTER TABLE report_versions
  ADD CONSTRAINT fk_report_versions_project_inv
  FOREIGN KEY (project_id, investigation_id) REFERENCES investigations(project_id, id) ON DELETE SET NULL (investigation_id);

ALTER TABLE report_versions DROP CONSTRAINT IF EXISTS fk_report_versions_project_run;
ALTER TABLE report_versions
  ADD CONSTRAINT fk_report_versions_project_run
  FOREIGN KEY (project_id, analysis_run_id) REFERENCES analysis_runs(project_id, id) ON DELETE SET NULL (analysis_run_id);

ALTER TABLE reports DROP CONSTRAINT IF EXISTS fk_reports_project_current_version;
ALTER TABLE reports
  ADD CONSTRAINT fk_reports_project_current_version
  FOREIGN KEY (project_id, current_version_id) REFERENCES report_versions(project_id, id) ON DELETE SET NULL (current_version_id);
`;

const V3_DOWN_SQL = `
ALTER TABLE IF EXISTS reports DROP CONSTRAINT IF EXISTS fk_reports_project_current_version;
ALTER TABLE IF EXISTS report_versions DROP CONSTRAINT IF EXISTS fk_report_versions_project_run;
ALTER TABLE IF EXISTS report_versions DROP CONSTRAINT IF EXISTS fk_report_versions_project_inv;
ALTER TABLE IF EXISTS report_versions DROP CONSTRAINT IF EXISTS fk_report_versions_project_report;
ALTER TABLE IF EXISTS evidence_edges DROP CONSTRAINT IF EXISTS fk_evidence_edges_project_tgt;
ALTER TABLE IF EXISTS evidence_edges DROP CONSTRAINT IF EXISTS fk_evidence_edges_project_src;
ALTER TABLE IF EXISTS tool_invocations DROP CONSTRAINT IF EXISTS fk_tool_invocations_project_inv;
ALTER TABLE IF EXISTS job_artifacts DROP CONSTRAINT IF EXISTS fk_job_artifacts_project_job;
ALTER TABLE IF EXISTS job_attempts DROP CONSTRAINT IF EXISTS fk_job_attempts_project_job;
ALTER TABLE IF EXISTS jobs DROP CONSTRAINT IF EXISTS fk_jobs_project_dataset_ver;
ALTER TABLE IF EXISTS jobs DROP CONSTRAINT IF EXISTS fk_jobs_project_video;
ALTER TABLE IF EXISTS content_analyses DROP CONSTRAINT IF EXISTS fk_content_analyses_project_job;
ALTER TABLE IF EXISTS content_analyses DROP CONSTRAINT IF EXISTS fk_content_analyses_project_video;
ALTER TABLE IF EXISTS playback_sessions DROP CONSTRAINT IF EXISTS fk_playback_sessions_project_video;
ALTER TABLE IF EXISTS analysis_runs DROP CONSTRAINT IF EXISTS fk_analysis_runs_project_video;
ALTER TABLE IF EXISTS analysis_runs DROP CONSTRAINT IF EXISTS fk_analysis_runs_project_dataset_ver;
ALTER TABLE IF EXISTS datasets DROP CONSTRAINT IF EXISTS fk_datasets_project_latest_version;
ALTER TABLE IF EXISTS dataset_versions DROP CONSTRAINT IF EXISTS fk_dataset_versions_project_dataset;

ALTER TABLE IF EXISTS report_versions DROP CONSTRAINT IF EXISTS uq_report_versions_project_id;
ALTER TABLE IF EXISTS reports DROP CONSTRAINT IF EXISTS uq_reports_project_id;
ALTER TABLE IF EXISTS evidence_nodes DROP CONSTRAINT IF EXISTS uq_evidence_nodes_project_id;
ALTER TABLE IF EXISTS investigations DROP CONSTRAINT IF EXISTS uq_investigations_project_id;
ALTER TABLE IF EXISTS jobs DROP CONSTRAINT IF EXISTS uq_jobs_project_id;
ALTER TABLE IF EXISTS video_assets DROP CONSTRAINT IF EXISTS uq_video_assets_project_id;
ALTER TABLE IF EXISTS analysis_runs DROP CONSTRAINT IF EXISTS uq_analysis_runs_project_id;
ALTER TABLE IF EXISTS dataset_versions DROP CONSTRAINT IF EXISTS uq_dataset_versions_project_id;
ALTER TABLE IF EXISTS datasets DROP CONSTRAINT IF EXISTS uq_datasets_project_id;
ALTER TABLE IF EXISTS projects DROP CONSTRAINT IF EXISTS chk_projects_personal_visibility;

DROP FUNCTION IF EXISTS sp_transfer_personal_project_ownership(UUID, UUID);
DROP FUNCTION IF EXISTS sp_transfer_workspace_ownership(UUID, UUID);
DROP TRIGGER IF EXISTS trg_projects_guard_protected_columns ON projects;
DROP FUNCTION IF EXISTS sp_guard_project_protected_columns();

DROP POLICY IF EXISTS sp_project_memberships_insert ON project_memberships;
DROP POLICY IF EXISTS sp_project_memberships_update ON project_memberships;
DROP POLICY IF EXISTS sp_project_memberships_delete ON project_memberships;
CREATE POLICY sp_project_memberships_write ON project_memberships FOR ALL
  USING (sp_can_access_project(project_id, 'ADMIN'))
  WITH CHECK (sp_can_access_project(project_id, 'ADMIN'));

DROP TRIGGER IF EXISTS trg_workspace_memberships_last_owner ON workspace_memberships;
DROP FUNCTION IF EXISTS sp_prevent_last_workspace_owner_loss();

DROP POLICY IF EXISTS sp_workspace_memberships_insert ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_insert ON workspace_memberships FOR INSERT
  WITH CHECK (
    sp_is_workspace_member(workspace_id, 'ADMIN')
    OR (user_id = sp_current_user_uuid() AND role = 'OWNER' AND sp_is_workspace_creator(workspace_id))
  );
DROP POLICY IF EXISTS sp_workspace_memberships_update ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_update ON workspace_memberships FOR UPDATE
  USING (sp_is_workspace_member(workspace_id, 'ADMIN'))
  WITH CHECK (sp_is_workspace_member(workspace_id, 'ADMIN'));
DROP POLICY IF EXISTS sp_workspace_memberships_delete ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_delete ON workspace_memberships FOR DELETE
  USING (sp_is_workspace_member(workspace_id, 'ADMIN'));
DROP FUNCTION IF EXISTS sp_is_workspace_creator_initial(UUID);

DROP POLICY IF EXISTS sp_usage_records_insert ON usage_records;
DROP POLICY IF EXISTS sp_usage_records_select ON usage_records;
ALTER TABLE IF EXISTS usage_records NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS usage_records DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_audit_logs_insert ON audit_logs;
DROP POLICY IF EXISTS sp_audit_logs_select ON audit_logs;
ALTER TABLE IF EXISTS audit_logs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS audit_logs DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_organizations_delete ON organizations;
DROP POLICY IF EXISTS sp_organizations_update ON organizations;
DROP POLICY IF EXISTS sp_organizations_insert ON organizations;
DROP POLICY IF EXISTS sp_organizations_select ON organizations;
ALTER TABLE IF EXISTS organizations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS organizations DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_auth_sessions_owner_delete ON auth_sessions;
DROP POLICY IF EXISTS sp_auth_sessions_owner_update ON auth_sessions;
DROP POLICY IF EXISTS sp_auth_sessions_owner_insert ON auth_sessions;
DROP POLICY IF EXISTS sp_auth_sessions_owner_select ON auth_sessions;
ALTER TABLE IF EXISTS auth_sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS auth_sessions DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_external_identities_owner ON external_identities;
ALTER TABLE IF EXISTS external_identities NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS external_identities DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_users_self_update ON users;
DROP POLICY IF EXISTS sp_users_self_select ON users;
ALTER TABLE IF EXISTS users NO FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS users DISABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS sp_lookup_auth_session_by_token_hash(TEXT);
DROP FUNCTION IF EXISTS sp_lookup_login_account(TEXT);
DROP FUNCTION IF EXISTS sp_can_access_organization(UUID);
DROP FUNCTION IF EXISTS sp_is_organization_owner(UUID);
`;

const V4_UP_SQL = `
-- 1. Extend auth_sessions with enforceable absolute session expiration
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS absolute_expires_at TIMESTAMPTZ;

UPDATE auth_sessions
SET absolute_expires_at = GREATEST(expires_at, created_at + INTERVAL '30 days')
WHERE absolute_expires_at IS NULL;

ALTER TABLE auth_sessions
  ALTER COLUMN absolute_expires_at SET DEFAULT (NOW() + INTERVAL '30 days');
ALTER TABLE auth_sessions
  ALTER COLUMN absolute_expires_at SET NOT NULL;

ALTER TABLE auth_sessions
  DROP CONSTRAINT IF EXISTS chk_auth_sessions_expires_within_absolute;
ALTER TABLE auth_sessions
  ADD CONSTRAINT chk_auth_sessions_expires_within_absolute
  CHECK (absolute_expires_at >= created_at AND expires_at <= absolute_expires_at);

CREATE OR REPLACE FUNCTION sp_set_auth_session_absolute_expiry()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.absolute_expires_at IS NULL THEN
    NEW.absolute_expires_at := GREATEST(NEW.expires_at, COALESCE(NEW.created_at, NOW()) + INTERVAL '30 days');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auth_sessions_default_absolute_expiry ON auth_sessions;
CREATE TRIGGER trg_auth_sessions_default_absolute_expiry
  BEFORE INSERT ON auth_sessions
  FOR EACH ROW
  EXECUTE FUNCTION sp_set_auth_session_absolute_expiry();

-- 2. Verification, password recovery, and workspace invitation tables
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE CHECK (LENGTH(token_hash) = 64 AND token_hash ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_email_verification_tokens_normalized_email CHECK (email = LOWER(TRIM(email)) AND LENGTH(email) > 0),
  CONSTRAINT chk_email_verification_tokens_expiry CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_created
  ON email_verification_tokens (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_active_expires
  ON email_verification_tokens (expires_at) WHERE used_at IS NULL;

ALTER TABLE email_verification_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_verification_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_email_verification_tokens_deny_all ON email_verification_tokens;
CREATE POLICY sp_email_verification_tokens_deny_all ON email_verification_tokens
  FOR ALL
  USING (FALSE)
  WITH CHECK (FALSE);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (LENGTH(token_hash) = 64 AND token_hash ~ '^[0-9a-f]{64}$'),
  requested_ip INET,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_password_reset_tokens_expiry CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_created
  ON password_reset_tokens (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_active_expires
  ON password_reset_tokens (expires_at) WHERE used_at IS NULL;

ALTER TABLE password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_reset_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_password_reset_tokens_deny_all ON password_reset_tokens;
CREATE POLICY sp_password_reset_tokens_deny_all ON password_reset_tokens
  FOR ALL
  USING (FALSE)
  WITH CHECK (FALSE);

CREATE TABLE IF NOT EXISTS workspace_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'ANALYST', 'VIEWER')),
  token_hash TEXT NOT NULL UNIQUE CHECK (LENGTH(token_hash) = 64 AND token_hash ~ '^[0-9a-f]{64}$'),
  invited_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_workspace_invitations_normalized_email CHECK (email = LOWER(TRIM(email)) AND LENGTH(email) > 0),
  CONSTRAINT chk_workspace_invitations_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_workspace_invitations_single_terminal_state CHECK (NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_invitations_active_email
  ON workspace_invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_workspace_invitations_workspace_created
  ON workspace_invitations (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_invitations_email_active
  ON workspace_invitations (email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE OR REPLACE FUNCTION sp_guard_workspace_invitations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ws_type TEXT;
  v_is_unprivileged_caller BOOLEAN;
BEGIN
  NEW.email := LOWER(TRIM(COALESCE(NEW.email, '')));
  IF LENGTH(NEW.email) = 0 THEN
    RAISE EXCEPTION 'Invitation email must be non-empty' USING ERRCODE = '23514';
  END IF;

  SELECT w.workspace_type INTO v_ws_type
  FROM workspaces w
  WHERE w.id = NEW.workspace_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target workspace % does not exist', NEW.workspace_id USING ERRCODE = '23503';
  END IF;

  IF v_ws_type <> 'shared' THEN
    RAISE EXCEPTION 'Personal workspaces cannot issue or accept workspace invitations'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1 FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolbypassrls
    ) INTO v_is_unprivileged_caller;

    IF v_is_unprivileged_caller THEN
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
         OR NEW.email IS DISTINCT FROM OLD.email
         OR NEW.role IS DISTINCT FROM OLD.role
         OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
         OR NEW.invited_by_user_id IS DISTINCT FROM OLD.invited_by_user_id
         OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
         OR NEW.created_at IS DISTINCT FROM OLD.created_at
         OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
      THEN
        RAISE EXCEPTION 'Direct updates may only revoke unaccepted workspace invitations'
          USING ERRCODE = '42501';
      END IF;

      IF OLD.accepted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Accepted invitations cannot be modified or revoked'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_invitations_guard ON workspace_invitations;
CREATE TRIGGER trg_workspace_invitations_guard
  BEFORE INSERT OR UPDATE ON workspace_invitations
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_workspace_invitations();

ALTER TABLE workspace_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_invitations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_workspace_invitations_select ON workspace_invitations;
CREATE POLICY sp_workspace_invitations_select ON workspace_invitations FOR SELECT
  USING (sp_is_workspace_member(workspace_id, 'ADMIN'));

DROP POLICY IF EXISTS sp_workspace_invitations_insert ON workspace_invitations;
CREATE POLICY sp_workspace_invitations_insert ON workspace_invitations FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM workspaces w
      WHERE w.id = workspace_id
        AND w.workspace_type = 'shared'
    )
    AND (
      sp_is_workspace_member(workspace_id, 'OWNER')
      OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
    )
    AND (invited_by_user_id IS NULL OR invited_by_user_id = sp_current_user_uuid())
  );

DROP POLICY IF EXISTS sp_workspace_invitations_update ON workspace_invitations;
CREATE POLICY sp_workspace_invitations_update ON workspace_invitations FOR UPDATE
  USING (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  )
  WITH CHECK (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  );

-- 3. Users & Workspaces protected-column guards + single-member personal workspace guard
CREATE OR REPLACE FUNCTION sp_guard_users_protected_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_is_unprivileged_caller BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolbypassrls
  ) INTO v_is_unprivileged_caller;

  IF v_is_unprivileged_caller THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.email_verified IS DISTINCT FROM OLD.email_verified
       OR NEW.password_hash IS DISTINCT FROM OLD.password_hash
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Protected user identity fields may only be updated via verified database procedures'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_guard_protected_columns ON users;
CREATE TRIGGER trg_users_guard_protected_columns
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_users_protected_columns();

CREATE OR REPLACE FUNCTION sp_guard_workspace_protected_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_is_unprivileged_caller BOOLEAN;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_type IS DISTINCT FROM OLD.workspace_type
     OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    IF sp_current_user_uuid() IS NOT NULL THEN
      IF NOT sp_is_workspace_member(OLD.id, 'OWNER') THEN
        RAISE EXCEPTION 'Only an authorized workspace OWNER may alter protected workspace fields'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      SELECT EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolbypassrls
      ) INTO v_is_unprivileged_caller;
      IF v_is_unprivileged_caller THEN
        RAISE EXCEPTION 'Authenticated workspace OWNER context is required to alter protected workspace fields'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspaces_guard_protected_columns ON workspaces;
CREATE TRIGGER trg_workspaces_guard_protected_columns
  BEFORE UPDATE ON workspaces
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_workspace_protected_columns();

CREATE OR REPLACE FUNCTION sp_guard_personal_workspace_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ws workspaces%ROWTYPE;
BEGIN
  SELECT * INTO v_ws FROM workspaces WHERE id = NEW.workspace_id FOR SHARE;
  IF FOUND AND v_ws.workspace_type = 'personal' THEN
    IF NEW.user_id <> v_ws.created_by_user_id OR NEW.role <> 'OWNER' THEN
      RAISE EXCEPTION 'Personal workspaces cannot hold additional collaborators or non-OWNER roles'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_memberships_personal_single_member ON workspace_memberships;
CREATE TRIGGER trg_workspace_memberships_personal_single_member
  BEFORE INSERT OR UPDATE ON workspace_memberships
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_personal_workspace_membership();

-- 4. Narrowly scoped identity, recovery, session resolution, member listing & invitation procedures
CREATE OR REPLACE FUNCTION sp_register_user_with_personal_workspace(
  p_email TEXT,
  p_display_name TEXT,
  p_password_hash TEXT,
  p_workspace_name TEXT,
  p_workspace_slug TEXT,
  p_project_name TEXT,
  p_project_slug TEXT,
  p_verify_token_hash TEXT,
  p_verify_expires_at TIMESTAMPTZ
)
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  display_name TEXT,
  email_verified BOOLEAN,
  status TEXT,
  workspace_id UUID,
  workspace_slug TEXT,
  project_id UUID,
  verification_token_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email TEXT;
  v_display_name TEXT;
  v_password_hash TEXT;
  v_ws_name TEXT;
  v_ws_slug TEXT;
  v_proj_name TEXT;
  v_proj_slug TEXT;
  v_user_id UUID;
  v_workspace_id UUID;
  v_project_id UUID;
  v_token_id UUID;
BEGIN
  v_email := LOWER(TRIM(COALESCE(p_email, '')));
  v_display_name := TRIM(COALESCE(p_display_name, ''));
  v_password_hash := TRIM(COALESCE(p_password_hash, ''));
  v_ws_name := TRIM(COALESCE(p_workspace_name, ''));
  v_ws_slug := LOWER(TRIM(COALESCE(p_workspace_slug, '')));
  v_proj_name := TRIM(COALESCE(p_project_name, ''));
  v_proj_slug := LOWER(TRIM(COALESCE(p_project_slug, '')));

  IF LENGTH(v_email) < 3 OR LENGTH(v_email) > 320 OR v_email !~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' THEN
    RAISE EXCEPTION 'Invalid email address' USING ERRCODE = '22023';
  END IF;
  IF LENGTH(v_display_name) < 1 OR LENGTH(v_display_name) > 120 THEN
    RAISE EXCEPTION 'Display name must be between 1 and 120 characters' USING ERRCODE = '22023';
  END IF;
  IF LENGTH(v_password_hash) < 20 OR LENGTH(v_password_hash) > 512 THEN
    RAISE EXCEPTION 'Invalid password hash' USING ERRCODE = '22023';
  END IF;
  IF LENGTH(v_ws_name) < 1 OR LENGTH(v_ws_name) > 120 THEN
    RAISE EXCEPTION 'Workspace name must be between 1 and 120 characters' USING ERRCODE = '22023';
  END IF;
  IF v_ws_slug !~ '^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$' THEN
    RAISE EXCEPTION 'Invalid personal workspace slug' USING ERRCODE = '22023';
  END IF;
  IF LENGTH(v_proj_name) < 1 OR LENGTH(v_proj_name) > 120 THEN
    RAISE EXCEPTION 'Project name must be between 1 and 120 characters' USING ERRCODE = '22023';
  END IF;
  IF v_proj_slug !~ '^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$' THEN
    RAISE EXCEPTION 'Invalid personal project slug' USING ERRCODE = '22023';
  END IF;
  IF p_verify_token_hash IS NULL OR p_verify_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid verification token hash' USING ERRCODE = '22023';
  END IF;
  IF p_verify_expires_at IS NULL OR p_verify_expires_at <= NOW() THEN
    RAISE EXCEPTION 'Verification token expiration must be in the future' USING ERRCODE = '22023';
  END IF;

  INSERT INTO users (email, email_verified, display_name, password_hash, status)
  VALUES (v_email, FALSE, v_display_name, v_password_hash, 'active')
  RETURNING id INTO v_user_id;

  INSERT INTO workspaces (name, slug, workspace_type, created_by_user_id)
  VALUES (v_ws_name, v_ws_slug, 'personal', v_user_id)
  RETURNING id INTO v_workspace_id;

  INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
  VALUES (v_workspace_id, v_user_id, 'OWNER', v_user_id);

  INSERT INTO projects (
    ownership_scope,
    owner_user_id,
    workspace_id,
    visibility,
    name,
    slug,
    created_by_user_id
  )
  VALUES (
    'personal',
    v_user_id,
    NULL,
    'private',
    v_proj_name,
    v_proj_slug,
    v_user_id
  )
  RETURNING id INTO v_project_id;

  INSERT INTO email_verification_tokens (user_id, email, token_hash, expires_at)
  VALUES (v_user_id, v_email, p_verify_token_hash, p_verify_expires_at)
  RETURNING id INTO v_token_id;

  INSERT INTO audit_logs (
    actor_user_id,
    workspace_id,
    project_id,
    action,
    resource_type,
    resource_id,
    outcome
  )
  VALUES (
    v_user_id,
    v_workspace_id,
    v_project_id,
    'user.registered',
    'user',
    v_user_id::text,
    'success'
  );

  RETURN QUERY
  SELECT
    v_user_id,
    v_email,
    v_display_name,
    FALSE,
    'active'::text,
    v_workspace_id,
    v_ws_slug,
    v_project_id,
    v_token_id;
END;
$$;
REVOKE ALL ON FUNCTION sp_register_user_with_personal_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_create_auth_session(
  p_user_id UUID,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ,
  p_user_agent TEXT DEFAULT NULL,
  p_ip_address INET DEFAULT NULL,
  p_absolute_expires_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  created_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  absolute_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_status TEXT;
  v_abs_exp TIMESTAMPTZ;
  v_session_id UUID;
  v_created_at TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID is required' USING ERRCODE = '22023';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid session token hash' USING ERRCODE = '22023';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= NOW() THEN
    RAISE EXCEPTION 'Session expiration must be in the future' USING ERRCODE = '22023';
  END IF;

  v_abs_exp := COALESCE(p_absolute_expires_at, GREATEST(p_expires_at, NOW() + INTERVAL '30 days'));
  IF p_expires_at > v_abs_exp THEN
    RAISE EXCEPTION 'Session expiration cannot exceed absolute session expiry' USING ERRCODE = '22023';
  END IF;

  SELECT u.status INTO v_user_status
  FROM users u
  WHERE u.id = p_user_id
  FOR SHARE;

  IF NOT FOUND OR v_user_status <> 'active' THEN
    RAISE EXCEPTION 'Target user account does not exist or is not active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO auth_sessions (
    user_id,
    token_hash,
    user_agent,
    ip_address,
    expires_at,
    absolute_expires_at
  )
  VALUES (
    p_user_id,
    p_token_hash,
    NULLIF(TRIM(COALESCE(p_user_agent, '')), ''),
    p_ip_address,
    p_expires_at,
    v_abs_exp
  )
  RETURNING auth_sessions.id, auth_sessions.created_at INTO v_session_id, v_created_at;

  UPDATE users
  SET last_login_at = NOW(), updated_at = NOW()
  WHERE id = p_user_id;

  RETURN QUERY
  SELECT v_session_id, p_user_id, v_created_at, p_expires_at, v_abs_exp;
END;
$$;
REVOKE ALL ON FUNCTION sp_create_auth_session(UUID, TEXT, TIMESTAMPTZ, TEXT, INET, TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_resolve_auth_session(p_token_hash TEXT)
RETURNS TABLE (
  session_id UUID,
  user_id UUID,
  created_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  absolute_expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  account_status TEXT,
  email_verified BOOLEAN,
  email TEXT,
  display_name TEXT,
  is_valid BOOLEAN
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.id AS session_id,
    s.user_id,
    s.created_at,
    s.expires_at,
    s.absolute_expires_at,
    s.revoked_at,
    s.last_seen_at,
    u.status AS account_status,
    u.email_verified,
    u.email,
    u.display_name,
    (
      s.revoked_at IS NULL
      AND s.expires_at > NOW()
      AND s.absolute_expires_at > NOW()
      AND u.status = 'active'
    ) AS is_valid
  FROM auth_sessions s
  JOIN users u ON u.id = s.user_id
  WHERE p_token_hash IS NOT NULL
    AND p_token_hash ~ '^[0-9a-f]{64}$'
    AND s.token_hash = p_token_hash
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION sp_resolve_auth_session(TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_create_email_verification_token(
  p_user_id UUID,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS TABLE (
  token_id UUID,
  user_id UUID,
  email TEXT,
  expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email TEXT;
  v_verified BOOLEAN;
  v_status TEXT;
  v_token_id UUID;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID is required' USING ERRCODE = '22023';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid verification token hash' USING ERRCODE = '22023';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= NOW() THEN
    RAISE EXCEPTION 'Verification token expiration must be in the future' USING ERRCODE = '22023';
  END IF;

  SELECT u.email, u.email_verified, u.status
  INTO v_email, v_verified, v_status
  FROM users u
  WHERE u.id = p_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_status <> 'active' THEN
    RAISE EXCEPTION 'User account does not exist or is not active' USING ERRCODE = '42501';
  END IF;
  IF v_verified THEN
    RAISE EXCEPTION 'Email is already verified' USING ERRCODE = '22023';
  END IF;

  UPDATE email_verification_tokens
  SET used_at = NOW()
  WHERE email_verification_tokens.user_id = p_user_id
    AND used_at IS NULL;

  INSERT INTO email_verification_tokens (user_id, email, token_hash, expires_at)
  VALUES (p_user_id, LOWER(TRIM(v_email)), p_token_hash, p_expires_at)
  RETURNING id INTO v_token_id;

  RETURN QUERY
  SELECT v_token_id, p_user_id, LOWER(TRIM(v_email)), p_expires_at;
END;
$$;
REVOKE ALL ON FUNCTION sp_create_email_verification_token(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_verify_email_token(p_token_hash TEXT)
RETURNS TABLE (
  verified BOOLEAN,
  user_id UUID,
  email TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id UUID;
  v_email TEXT;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT FALSE, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  UPDATE email_verification_tokens evt
  SET used_at = NOW()
  FROM users u
  WHERE evt.user_id = u.id
    AND evt.token_hash = p_token_hash
    AND evt.used_at IS NULL
    AND evt.expires_at > NOW()
    AND u.status = 'active'
    AND LOWER(TRIM(u.email)) = evt.email
  RETURNING evt.user_id, evt.email INTO v_user_id, v_email;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  UPDATE users
  SET email_verified = TRUE, updated_at = NOW()
  WHERE id = v_user_id;

  UPDATE email_verification_tokens
  SET used_at = NOW()
  WHERE email_verification_tokens.user_id = v_user_id
    AND used_at IS NULL;

  INSERT INTO audit_logs (actor_user_id, action, resource_type, resource_id, outcome)
  VALUES (v_user_id, 'user.email_verified', 'user', v_user_id::text, 'success');

  RETURN QUERY SELECT TRUE, v_user_id, v_email;
END;
$$;
REVOKE ALL ON FUNCTION sp_verify_email_token(TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_create_password_reset_token(
  p_email TEXT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ,
  p_requested_ip INET DEFAULT NULL
)
RETURNS TABLE (
  issued BOOLEAN,
  user_id UUID,
  display_name TEXT,
  expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email TEXT;
  v_user_id UUID;
  v_display_name TEXT;
  v_status TEXT;
BEGIN
  v_email := LOWER(TRIM(COALESCE(p_email, '')));
  IF LENGTH(v_email) < 3 THEN
    RAISE EXCEPTION 'Email is required' USING ERRCODE = '22023';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid password reset token hash' USING ERRCODE = '22023';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= NOW() THEN
    RAISE EXCEPTION 'Password reset token expiration must be in the future' USING ERRCODE = '22023';
  END IF;

  SELECT u.id, u.display_name, u.status
  INTO v_user_id, v_display_name, v_status
  FROM users u
  WHERE LOWER(u.email) = v_email
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND OR v_status <> 'active' THEN
    RETURN QUERY SELECT FALSE, NULL::uuid, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  UPDATE password_reset_tokens
  SET used_at = NOW()
  WHERE password_reset_tokens.user_id = v_user_id
    AND used_at IS NULL;

  INSERT INTO password_reset_tokens (user_id, token_hash, requested_ip, expires_at)
  VALUES (v_user_id, p_token_hash, p_requested_ip, p_expires_at);

  INSERT INTO audit_logs (actor_user_id, action, resource_type, resource_id, outcome, ip_address)
  VALUES (v_user_id, 'user.password_reset_requested', 'user', v_user_id::text, 'success', p_requested_ip);

  RETURN QUERY SELECT TRUE, v_user_id, v_display_name, p_expires_at;
END;
$$;
REVOKE ALL ON FUNCTION sp_create_password_reset_token(TEXT, TEXT, TIMESTAMPTZ, INET) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_complete_password_reset(
  p_token_hash TEXT,
  p_new_password_hash TEXT
)
RETURNS TABLE (
  reset_completed BOOLEAN,
  user_id UUID,
  sessions_revoked INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_new_hash TEXT;
  v_user_id UUID;
  v_revoked_count INTEGER := 0;
BEGIN
  v_new_hash := TRIM(COALESCE(p_new_password_hash, ''));
  IF LENGTH(v_new_hash) < 20 OR LENGTH(v_new_hash) > 512 THEN
    RAISE EXCEPTION 'Invalid password hash' USING ERRCODE = '22023';
  END IF;

  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT FALSE, NULL::uuid, 0;
    RETURN;
  END IF;

  UPDATE password_reset_tokens prt
  SET used_at = NOW()
  FROM users u
  WHERE prt.user_id = u.id
    AND prt.token_hash = p_token_hash
    AND prt.used_at IS NULL
    AND prt.expires_at > NOW()
    AND u.status = 'active'
  RETURNING prt.user_id INTO v_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::uuid, 0;
    RETURN;
  END IF;

  UPDATE users
  SET password_hash = v_new_hash, updated_at = NOW()
  WHERE id = v_user_id;

  UPDATE password_reset_tokens
  SET used_at = NOW()
  WHERE password_reset_tokens.user_id = v_user_id
    AND used_at IS NULL;

  WITH revoked AS (
    UPDATE auth_sessions
    SET revoked_at = NOW()
    WHERE auth_sessions.user_id = v_user_id
      AND revoked_at IS NULL
    RETURNING id
  )
  SELECT COUNT(*)::int INTO v_revoked_count FROM revoked;

  INSERT INTO audit_logs (
    actor_user_id,
    action,
    resource_type,
    resource_id,
    outcome,
    metadata_json
  )
  VALUES (
    v_user_id,
    'user.password_reset_completed',
    'user',
    v_user_id::text,
    'success',
    jsonb_build_object('sessions_revoked', v_revoked_count)
  );

  RETURN QUERY SELECT TRUE, v_user_id, v_revoked_count;
END;
$$;
REVOKE ALL ON FUNCTION sp_complete_password_reset(TEXT, TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_list_workspace_members(p_workspace_id UUID)
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  display_name TEXT,
  avatar_url TEXT,
  status TEXT,
  role TEXT,
  joined_at TIMESTAMPTZ,
  invited_by_user_id UUID
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_workspace_id IS NULL OR sp_current_user_uuid() IS NULL OR NOT sp_is_workspace_member(p_workspace_id, 'VIEWER') THEN
    RAISE EXCEPTION 'Workspace membership required to list workspace members' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    u.id AS user_id,
    u.email,
    u.display_name,
    u.avatar_url,
    u.status,
    wm.role,
    wm.joined_at,
    wm.invited_by_user_id
  FROM workspace_memberships wm
  JOIN users u ON u.id = wm.user_id
  WHERE wm.workspace_id = p_workspace_id
  ORDER BY sp_role_rank(wm.role) DESC, wm.joined_at ASC;
END;
$$;
REVOKE ALL ON FUNCTION sp_list_workspace_members(UUID) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_lookup_workspace_invitation_by_token_hash(p_token_hash TEXT)
RETURNS TABLE (
  invitation_id UUID,
  workspace_id UUID,
  workspace_name TEXT,
  workspace_type TEXT,
  email TEXT,
  role TEXT,
  expires_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  is_valid BOOLEAN
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    wi.id AS invitation_id,
    wi.workspace_id,
    w.name AS workspace_name,
    w.workspace_type,
    wi.email,
    wi.role,
    wi.expires_at,
    wi.accepted_at,
    wi.revoked_at,
    (
      wi.accepted_at IS NULL
      AND wi.revoked_at IS NULL
      AND wi.expires_at > NOW()
      AND w.workspace_type = 'shared'
    ) AS is_valid
  FROM workspace_invitations wi
  JOIN workspaces w ON w.id = wi.workspace_id
  WHERE p_token_hash IS NOT NULL
    AND p_token_hash ~ '^[0-9a-f]{64}$'
    AND wi.token_hash = p_token_hash
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION sp_lookup_workspace_invitation_by_token_hash(TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_accept_workspace_invitation(p_token_hash TEXT)
RETURNS TABLE (
  invitation_id UUID,
  workspace_id UUID,
  role TEXT,
  accepted_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
  v_caller_email TEXT;
  v_caller_verified BOOLEAN;
  v_caller_status TEXT;
  v_inv workspace_invitations%ROWTYPE;
  v_ws_type TEXT;
  v_accepted_at TIMESTAMPTZ := NOW();
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated user context is required' USING ERRCODE = '42501';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Workspace invitation token is invalid' USING ERRCODE = '22023';
  END IF;

  SELECT u.email, u.email_verified, u.status
  INTO v_caller_email, v_caller_verified, v_caller_status
  FROM users u
  WHERE u.id = v_caller_id;

  IF NOT FOUND OR v_caller_status <> 'active' THEN
    RAISE EXCEPTION 'User account does not exist or is not active' USING ERRCODE = '42501';
  END IF;
  IF NOT v_caller_verified THEN
    RAISE EXCEPTION 'Verified email is required to accept workspace invitations' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_inv
  FROM workspace_invitations wi
  WHERE wi.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace invitation does not exist' USING ERRCODE = '22023';
  END IF;

  SELECT w.workspace_type INTO v_ws_type
  FROM workspaces w
  WHERE w.id = v_inv.workspace_id
  FOR SHARE;

  IF NOT FOUND OR v_ws_type <> 'shared' THEN
    RAISE EXCEPTION 'Personal workspaces cannot accept shared workspace invitations' USING ERRCODE = '23514';
  END IF;
  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Workspace invitation has been revoked' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Workspace invitation has already been accepted' USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Workspace invitation has expired' USING ERRCODE = '22023';
  END IF;
  IF LOWER(TRIM(v_caller_email)) <> v_inv.email THEN
    RAISE EXCEPTION 'Authenticated email does not match workspace invitation' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM workspace_memberships wm
    WHERE wm.workspace_id = v_inv.workspace_id
      AND wm.user_id = v_caller_id
  ) THEN
    RAISE EXCEPTION 'User is already a member of workspace %', v_inv.workspace_id USING ERRCODE = '23505';
  END IF;

  INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
  VALUES (v_inv.workspace_id, v_caller_id, v_inv.role, v_inv.invited_by_user_id);

  UPDATE workspace_invitations
  SET accepted_at = v_accepted_at
  WHERE id = v_inv.id;

  INSERT INTO audit_logs (
    actor_user_id,
    workspace_id,
    action,
    resource_type,
    resource_id,
    outcome,
    metadata_json
  )
  VALUES (
    v_caller_id,
    v_inv.workspace_id,
    'workspace.invitation_accepted',
    'workspace_invitation',
    v_inv.id::text,
    'success',
    jsonb_build_object('role', v_inv.role)
  );

  RETURN QUERY SELECT v_inv.id, v_inv.workspace_id, v_inv.role, v_accepted_at;
END;
$$;
REVOKE ALL ON FUNCTION sp_accept_workspace_invitation(TEXT) FROM PUBLIC;

-- 5. Conditionally apply dedicated NOLOGIN function-owner & least-privilege runtime grants when roles are pre-provisioned
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    GRANT USAGE ON SCHEMA public TO studiopulse_auth_definer;
    GRANT SELECT, INSERT, UPDATE ON users TO studiopulse_auth_definer;
    GRANT SELECT, INSERT, UPDATE ON auth_sessions TO studiopulse_auth_definer;
    GRANT SELECT, INSERT, UPDATE ON email_verification_tokens, password_reset_tokens TO studiopulse_auth_definer;
    GRANT SELECT, INSERT, UPDATE ON workspaces TO studiopulse_auth_definer;
    GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_memberships TO studiopulse_auth_definer;
    GRANT SELECT, INSERT, UPDATE ON workspace_invitations TO studiopulse_auth_definer;
    GRANT SELECT, INSERT, UPDATE ON projects TO studiopulse_auth_definer;
    GRANT SELECT, DELETE ON project_memberships TO studiopulse_auth_definer;
    GRANT SELECT ON organizations TO studiopulse_auth_definer;
    GRANT INSERT ON audit_logs TO studiopulse_auth_definer;

    ALTER FUNCTION sp_is_workspace_member(UUID, TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_is_workspace_creator(UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_is_workspace_creator_initial(UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_can_access_project(UUID, TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_is_organization_owner(UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_can_access_organization(UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_lookup_login_account(TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_lookup_auth_session_by_token_hash(TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_prevent_last_workspace_owner_loss() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_guard_project_protected_columns() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_transfer_workspace_ownership(UUID, UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_transfer_personal_project_ownership(UUID, UUID) OWNER TO studiopulse_auth_definer;

    ALTER FUNCTION sp_set_auth_session_absolute_expiry() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_guard_workspace_invitations() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_guard_users_protected_columns() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_guard_workspace_protected_columns() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_guard_personal_workspace_membership() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_register_user_with_personal_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_create_auth_session(UUID, TEXT, TIMESTAMPTZ, TEXT, INET, TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_resolve_auth_session(TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_create_email_verification_token(UUID, TEXT, TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_verify_email_token(TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_create_password_reset_token(TEXT, TEXT, TIMESTAMPTZ, INET) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_complete_password_reset(TEXT, TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_list_workspace_members(UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_lookup_workspace_invitation_by_token_hash(TEXT) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_accept_workspace_invitation(TEXT) OWNER TO studiopulse_auth_definer;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    REVOKE ALL ON TABLE email_verification_tokens, password_reset_tokens FROM PUBLIC, studiopulse_app;
    REVOKE UPDATE (email_verified) ON users FROM studiopulse_app;
    GRANT SELECT (absolute_expires_at) ON auth_sessions TO studiopulse_app;
    GRANT SELECT (id, workspace_id, email, role, invited_by_user_id, expires_at, accepted_at, revoked_at, created_at),
          INSERT (id, workspace_id, email, role, token_hash, invited_by_user_id, expires_at),
          UPDATE (revoked_at) ON workspace_invitations TO studiopulse_app;
    GRANT EXECUTE ON FUNCTION
      sp_register_user_with_personal_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ),
      sp_create_auth_session(UUID, TEXT, TIMESTAMPTZ, TEXT, INET, TIMESTAMPTZ),
      sp_resolve_auth_session(TEXT),
      sp_create_email_verification_token(UUID, TEXT, TIMESTAMPTZ),
      sp_verify_email_token(TEXT),
      sp_create_password_reset_token(TEXT, TEXT, TIMESTAMPTZ, INET),
      sp_complete_password_reset(TEXT, TEXT),
      sp_list_workspace_members(UUID),
      sp_lookup_workspace_invitation_by_token_hash(TEXT),
      sp_accept_workspace_invitation(TEXT)
    TO studiopulse_app;
  END IF;
END $$;
`;

const V4_DOWN_SQL = `
-- Rollback removes ONLY v4-created procedures, triggers, columns, constraints and tables.
-- Note: Dropping email_verification_tokens, password_reset_tokens, workspace_invitations, and auth_sessions.absolute_expires_at
-- deletes pending verification/recovery/invitation token state and absolute session expiry metadata while preserving v1-v3 records.
DROP FUNCTION IF EXISTS sp_accept_workspace_invitation(TEXT);
DROP FUNCTION IF EXISTS sp_lookup_workspace_invitation_by_token_hash(TEXT);
DROP FUNCTION IF EXISTS sp_list_workspace_members(UUID);
DROP FUNCTION IF EXISTS sp_complete_password_reset(TEXT, TEXT);
DROP FUNCTION IF EXISTS sp_create_password_reset_token(TEXT, TEXT, TIMESTAMPTZ, INET);
DROP FUNCTION IF EXISTS sp_verify_email_token(TEXT);
DROP FUNCTION IF EXISTS sp_create_email_verification_token(UUID, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS sp_resolve_auth_session(TEXT);
DROP FUNCTION IF EXISTS sp_create_auth_session(UUID, TEXT, TIMESTAMPTZ, TEXT, INET, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS sp_register_user_with_personal_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ);

DROP TRIGGER IF EXISTS trg_workspace_memberships_personal_single_member ON workspace_memberships;
DROP FUNCTION IF EXISTS sp_guard_personal_workspace_membership();

DROP TRIGGER IF EXISTS trg_workspaces_guard_protected_columns ON workspaces;
DROP FUNCTION IF EXISTS sp_guard_workspace_protected_columns();

DROP TRIGGER IF EXISTS trg_users_guard_protected_columns ON users;
DROP FUNCTION IF EXISTS sp_guard_users_protected_columns();

DROP POLICY IF EXISTS sp_workspace_invitations_update ON workspace_invitations;
DROP POLICY IF EXISTS sp_workspace_invitations_insert ON workspace_invitations;
DROP POLICY IF EXISTS sp_workspace_invitations_select ON workspace_invitations;
DROP TRIGGER IF EXISTS trg_workspace_invitations_guard ON workspace_invitations;
DROP TABLE IF EXISTS workspace_invitations;
DROP FUNCTION IF EXISTS sp_guard_workspace_invitations();

DROP POLICY IF EXISTS sp_password_reset_tokens_deny_all ON password_reset_tokens;
DROP TABLE IF EXISTS password_reset_tokens;

DROP POLICY IF EXISTS sp_email_verification_tokens_deny_all ON email_verification_tokens;
DROP TABLE IF EXISTS email_verification_tokens;

DROP TRIGGER IF EXISTS trg_auth_sessions_default_absolute_expiry ON auth_sessions;
DROP FUNCTION IF EXISTS sp_set_auth_session_absolute_expiry();
ALTER TABLE IF EXISTS auth_sessions DROP CONSTRAINT IF EXISTS chk_auth_sessions_expires_within_absolute;
ALTER TABLE IF EXISTS auth_sessions DROP COLUMN IF EXISTS absolute_expires_at;
`;

/**
 * Operator SQL template for separating schema-owner/migration privileges (\`studiopulse_migrator\`),
 * non-login SECURITY DEFINER RLS helper/identity owner (\`studiopulse_auth_definer\`),
 * and least-privilege runtime execution (\`studiopulse_app\` with NOSUPERUSER NOBYPASSRLS).
 *
 * Deployment note: Creating roles requires cluster CREATEROLE/SUPERUSER privileges and is intentionally
 * not executed automatically by application migrations. Operators provision these roles once per DB,
 * run migrations as \`studiopulse_migrator\`, and configure runtime \`DATABASE_URL\` as \`studiopulse_app\`.
 */
export const POSTGRES_ROLE_PROVISIONING_SQL = `
-- 1. Create roles (run once as cluster admin/DBA; replace placeholder passwords via secret manager)
CREATE ROLE studiopulse_migrator LOGIN PASSWORD 'REPLACE_WITH_MIGRATOR_SECRET' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE ROLE studiopulse_auth_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;
CREATE ROLE studiopulse_app LOGIN PASSWORD 'REPLACE_WITH_APP_SECRET' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

-- Allow migrator to transfer function ownership to studiopulse_auth_definer without inheriting BYPASSRLS:
GRANT studiopulse_auth_definer TO studiopulse_migrator;

-- 2. Restrict public schema object creation and grant migrator schema ownership
ALTER SCHEMA public OWNER TO studiopulse_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO studiopulse_migrator;
GRANT USAGE ON SCHEMA public TO studiopulse_auth_definer;
GRANT USAGE ON SCHEMA public TO studiopulse_app;

-- 3. After running migrations as studiopulse_migrator, grant minimal privileges to NOLOGIN studiopulse_auth_definer:
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, studiopulse_auth_definer, studiopulse_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, studiopulse_auth_definer, studiopulse_app;

GRANT SELECT, INSERT, UPDATE ON users TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_sessions TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_rate_limit_events TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE ON email_verification_tokens, password_reset_tokens TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE ON workspaces TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_memberships TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE ON workspace_invitations TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE ON projects TO studiopulse_auth_definer;
GRANT SELECT, DELETE ON project_memberships TO studiopulse_auth_definer;
GRANT SELECT ON organizations TO studiopulse_auth_definer;
GRANT INSERT ON audit_logs TO studiopulse_auth_definer;
GRANT SELECT, INSERT, UPDATE ON jobs, job_attempts, job_artifacts TO studiopulse_auth_definer;

-- Transfer ownership of all SECURITY DEFINER helpers, triggers & identity procedures to studiopulse_auth_definer:
ALTER FUNCTION sp_is_workspace_member(UUID, TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_is_workspace_creator(UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_is_workspace_creator_initial(UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_can_access_project(UUID, TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_is_organization_owner(UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_can_access_organization(UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_lookup_login_account(TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_lookup_auth_session_by_token_hash(TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_prevent_last_workspace_owner_loss() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_guard_project_protected_columns() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_transfer_workspace_ownership(UUID, UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_transfer_personal_project_ownership(UUID, UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_set_auth_session_absolute_expiry() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_guard_workspace_invitations() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_guard_users_protected_columns() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_guard_workspace_protected_columns() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_guard_personal_workspace_membership() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_register_user_with_personal_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_create_auth_session(UUID, TEXT, TIMESTAMPTZ, TEXT, INET, TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_resolve_auth_session(TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_create_email_verification_token(UUID, TEXT, TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_verify_email_token(TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_create_password_reset_token(TEXT, TEXT, TIMESTAMPTZ, INET) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_complete_password_reset(TEXT, TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_list_workspace_members(UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_lookup_workspace_invitation_by_token_hash(TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_accept_workspace_invitation(TEXT) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_guard_workspace_organization_ownership() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_consume_auth_rate_limit(TEXT, TEXT, INTEGER, INTEGER) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_cleanup_auth_rate_limits(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_cleanup_expired_auth_sessions(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_soft_delete_project(UUID) OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_list_my_workspace_invitations() OWNER TO studiopulse_auth_definer;
ALTER FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) OWNER TO studiopulse_auth_definer;
DO $$
BEGIN
  IF to_regprocedure('sp_worker_claim_next_job(text,text[])') IS NOT NULL THEN
    ALTER FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) OWNER TO studiopulse_auth_definer;
  END IF;
  IF to_regprocedure('sp_worker_claim_next_job(text,text[],integer)') IS NOT NULL THEN
    ALTER FUNCTION sp_worker_claim_next_job(TEXT, TEXT[], INTEGER) OWNER TO studiopulse_auth_definer;
  END IF;
  IF to_regprocedure('sp_worker_renew_lease(uuid,text,integer,integer)') IS NOT NULL THEN
    ALTER FUNCTION sp_worker_renew_lease(UUID, TEXT, INTEGER, INTEGER) OWNER TO studiopulse_auth_definer;
  END IF;
END $$;

-- 4. Runtime application role grants (studiopulse_app has NOBYPASSRLS and NO unrestricted users writes):
GRANT SELECT ON pg_schema_migrations TO studiopulse_app;
GRANT SELECT, INSERT ON audit_logs, usage_records TO studiopulse_app;

-- Verification and recovery token tables allow ZERO direct queries by studiopulse_app:
-- (email_verification_tokens, password_reset_tokens intentionally have NO grants to studiopulse_app)

-- Column-level SELECT omits password_hash and token_hash; protected columns excluded from UPDATE:
GRANT SELECT (id, email, email_verified, display_name, avatar_url, status, created_at, updated_at, last_login_at),
      UPDATE (display_name, avatar_url, last_login_at, updated_at) ON users TO studiopulse_app;
GRANT SELECT (id, user_id, user_agent, ip_address, created_at, expires_at, absolute_expires_at, revoked_at, last_seen_at),
      INSERT,
      UPDATE (revoked_at, last_seen_at, expires_at),
      DELETE ON auth_sessions TO studiopulse_app;
GRANT SELECT (id, workspace_id, email, role, invited_by_user_id, expires_at, accepted_at, revoked_at, created_at),
      INSERT (id, workspace_id, email, role, token_hash, invited_by_user_id, expires_at),
      UPDATE (revoked_at) ON workspace_invitations TO studiopulse_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON external_identities, organizations, notifications TO studiopulse_app;

-- Workspace and project-scoped operational tables governed by RLS:
GRANT SELECT, INSERT, UPDATE, DELETE ON
  workspaces, workspace_memberships, projects, project_memberships,
  datasets, dataset_versions, analysis_runs,
  video_assets, playback_sessions, content_analyses,
  jobs, job_attempts, job_artifacts,
  investigations, tool_invocations, evidence_nodes, evidence_edges,
  reports, report_versions
TO studiopulse_app;
DO $$
BEGIN
  IF to_regclass('public.storage_upload_intents') IS NOT NULL THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage_upload_intents TO studiopulse_app;
  END IF;
END $$;

-- Narrowly scoped function execution grants (also revoke PUBLIC on historical boolean predicate helpers):
REVOKE ALL ON FUNCTION
  sp_is_workspace_member(UUID, TEXT),
  sp_is_workspace_creator(UUID),
  sp_is_workspace_creator_initial(UUID),
  sp_can_access_project(UUID, TEXT),
  sp_is_organization_owner(UUID),
  sp_can_access_organization(UUID)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  sp_is_workspace_member(UUID, TEXT),
  sp_is_workspace_creator(UUID),
  sp_is_workspace_creator_initial(UUID),
  sp_can_access_project(UUID, TEXT),
  sp_is_organization_owner(UUID),
  sp_can_access_organization(UUID)
TO studiopulse_auth_definer;

GRANT EXECUTE ON FUNCTION
  sp_role_rank(TEXT),
  sp_current_user_uuid(),
  sp_is_workspace_member(UUID, TEXT),
  sp_is_workspace_creator(UUID),
  sp_is_workspace_creator_initial(UUID),
  sp_can_access_project(UUID, TEXT),
  sp_is_organization_owner(UUID),
  sp_can_access_organization(UUID),
  sp_lookup_login_account(TEXT),
  sp_lookup_auth_session_by_token_hash(TEXT),
  sp_transfer_workspace_ownership(UUID, UUID),
  sp_transfer_personal_project_ownership(UUID, UUID),
  sp_register_user_with_personal_workspace(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ),
  sp_create_auth_session(UUID, TEXT, TIMESTAMPTZ, TEXT, INET, TIMESTAMPTZ),
  sp_resolve_auth_session(TEXT),
  sp_create_email_verification_token(UUID, TEXT, TIMESTAMPTZ),
  sp_verify_email_token(TEXT),
  sp_create_password_reset_token(TEXT, TEXT, TIMESTAMPTZ, INET),
  sp_complete_password_reset(TEXT, TEXT),
  sp_list_workspace_members(UUID),
  sp_lookup_workspace_invitation_by_token_hash(TEXT),
  sp_accept_workspace_invitation(TEXT),
  sp_consume_auth_rate_limit(TEXT, TEXT, INTEGER, INTEGER),
  sp_cleanup_auth_rate_limits(TIMESTAMPTZ),
  sp_cleanup_expired_auth_sessions(TIMESTAMPTZ),
  sp_soft_delete_project(UUID),
  sp_list_my_workspace_invitations(),
  sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB)
TO studiopulse_app;
DO $$
BEGIN
  IF to_regprocedure('sp_worker_claim_next_job(text,text[])') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) TO studiopulse_app;
  END IF;
  IF to_regprocedure('sp_worker_claim_next_job(text,text[],integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[], INTEGER) TO studiopulse_app;
  END IF;
  IF to_regprocedure('sp_worker_renew_lease(uuid,text,integer,integer)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION sp_worker_renew_lease(UUID, TEXT, INTEGER, INTEGER) TO studiopulse_app;
  END IF;
END $$;
`;

const V5_UP_SQL = `
-- 1. Enforce organization ownership when linking a workspace to an organization (INSERT or UPDATE)
CREATE OR REPLACE FUNCTION sp_guard_workspace_organization_ownership()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
  v_is_unprivileged_caller BOOLEAN;
BEGIN
  IF NEW.organization_id IS NOT NULL THEN
    IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.organization_id IS DISTINCT FROM OLD.organization_id) THEN
      IF v_caller_id IS NOT NULL THEN
        IF NOT sp_is_organization_owner(NEW.organization_id) THEN
          RAISE EXCEPTION 'Only an authorized organization owner may link a workspace to organization %', NEW.organization_id
            USING ERRCODE = '42501';
        END IF;
      ELSE
        SELECT EXISTS (
          SELECT 1 FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolbypassrls
        ) INTO v_is_unprivileged_caller;
        IF v_is_unprivileged_caller THEN
          RAISE EXCEPTION 'Authenticated organization owner context is required to link workspace to an organization'
            USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspaces_guard_org_ownership ON workspaces;
CREATE TRIGGER trg_workspaces_guard_org_ownership
  BEFORE INSERT OR UPDATE ON workspaces
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_workspace_organization_ownership();

DROP POLICY IF EXISTS sp_workspaces_insert ON workspaces;
CREATE POLICY sp_workspaces_insert ON workspaces FOR INSERT
  WITH CHECK (
    created_by_user_id = sp_current_user_uuid()
    AND (organization_id IS NULL OR sp_is_organization_owner(organization_id))
  );

-- 2. Revoke PUBLIC EXECUTE on historical v2/v3 boolean predicate helpers and apply tightened grants safely
DO $$
DECLARE
  v_fn RECORD;
  v_can_manage BOOLEAN;
  v_has_definer BOOLEAN := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer');
  v_has_app BOOLEAN := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app');
BEGIN
  IF v_has_definer
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    ALTER FUNCTION sp_guard_workspace_organization_ownership() OWNER TO studiopulse_auth_definer;
  END IF;

  FOR v_fn IN
    SELECT p.oid::regprocedure AS sig, pg_get_userbyid(p.proowner) AS owner_name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'sp_is_workspace_member',
        'sp_is_workspace_creator',
        'sp_is_workspace_creator_initial',
        'sp_can_access_project',
        'sp_is_organization_owner',
        'sp_can_access_organization'
      )
  LOOP
    v_can_manage := (
      pg_has_role(current_user, v_fn.owner_name, 'USAGE')
      OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
    );
    IF v_can_manage THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_fn.sig);
      IF v_has_definer THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO studiopulse_auth_definer', v_fn.sig);
      END IF;
      IF v_has_app THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO studiopulse_app', v_fn.sig);
      END IF;
    END IF;
  END LOOP;

  IF v_has_app THEN
    REVOKE UPDATE ON auth_sessions FROM studiopulse_app;
    GRANT UPDATE (revoked_at, last_seen_at, expires_at) ON auth_sessions TO studiopulse_app;
  END IF;
END $$;
`;

const V5_DOWN_SQL = `
-- Rollback removes ONLY v5-created protections/grants and restores v4 behavior.
DROP TRIGGER IF EXISTS trg_workspaces_guard_org_ownership ON workspaces;
DROP FUNCTION IF EXISTS sp_guard_workspace_organization_ownership();

DROP POLICY IF EXISTS sp_workspaces_insert ON workspaces;
CREATE POLICY sp_workspaces_insert ON workspaces FOR INSERT
  WITH CHECK (created_by_user_id = sp_current_user_uuid());

DO $$
DECLARE
  v_fn RECORD;
  v_can_restore BOOLEAN;
BEGIN
  FOR v_fn IN
    SELECT p.oid::regprocedure AS sig, pg_get_userbyid(p.proowner) AS owner_name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'sp_is_workspace_member',
        'sp_is_workspace_creator',
        'sp_is_workspace_creator_initial',
        'sp_can_access_project',
        'sp_is_organization_owner',
        'sp_can_access_organization'
      )
  LOOP
    v_can_restore := (
      pg_has_role(current_user, v_fn.owner_name, 'USAGE')
      OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
    );
    IF v_can_restore THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC', v_fn.sig);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT UPDATE ON auth_sessions TO studiopulse_app;
  END IF;
END $$;
`;

const V6_UP_SQL = `
-- 1. Durable, multi-instance PostgreSQL authentication rate-limit events (hashes only, zero plaintext PII)
CREATE TABLE IF NOT EXISTS auth_rate_limit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket TEXT NOT NULL CHECK (LENGTH(bucket) BETWEEN 1 AND 64),
  subject_hash TEXT NOT NULL CHECK (LENGTH(subject_hash) = 64 AND subject_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT chk_auth_rate_limit_events_expiry CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_auth_rate_limit_events_lookup
  ON auth_rate_limit_events (bucket, subject_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_rate_limit_events_expires
  ON auth_rate_limit_events (expires_at);

ALTER TABLE auth_rate_limit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_rate_limit_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sp_auth_rate_limit_events_deny_all ON auth_rate_limit_events;
CREATE POLICY sp_auth_rate_limit_events_deny_all ON auth_rate_limit_events
  FOR ALL
  USING (FALSE)
  WITH CHECK (FALSE);

-- 2. Atomic transaction-locked sliding-window rate limiter & cleanup procedures
CREATE OR REPLACE FUNCTION sp_consume_auth_rate_limit(
  p_bucket TEXT,
  p_subject_hash TEXT,
  p_limit INTEGER,
  p_window_ms INTEGER
)
RETURNS TABLE (
  allowed BOOLEAN,
  limit_value INTEGER,
  remaining INTEGER,
  retry_after_sec INTEGER,
  reset_at_epoch_sec BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_bucket TEXT := TRIM(COALESCE(p_bucket, ''));
  v_now TIMESTAMPTZ := clock_timestamp();
  v_window_start TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
  v_active_count INTEGER := 0;
  v_oldest TIMESTAMPTZ;
  v_reset_at TIMESTAMPTZ;
  v_retry_sec INTEGER := 0;
BEGIN
  IF LENGTH(v_bucket) < 1 OR LENGTH(v_bucket) > 64 OR v_bucket !~ '^[a-z0-9_.:-]+$' THEN
    RAISE EXCEPTION 'Invalid rate limit bucket' USING ERRCODE = '22023';
  END IF;
  IF p_subject_hash IS NULL OR p_subject_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid rate limit subject digest' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
    RAISE EXCEPTION 'Rate limit threshold out of bounds' USING ERRCODE = '22023';
  END IF;
  IF p_window_ms IS NULL OR p_window_ms < 1000 OR p_window_ms > 86400000 THEN
    RAISE EXCEPTION 'Rate limit window out of bounds' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent attempts for the same (bucket, subject_hash) across cloud instances
  PERFORM pg_advisory_xact_lock(hashtext(v_bucket), hashtext(p_subject_hash));

  v_window_start := v_now - (p_window_ms * INTERVAL '1 millisecond');
  v_expires_at := v_now + (p_window_ms * INTERVAL '1 millisecond');

  DELETE FROM auth_rate_limit_events e
  WHERE e.bucket = v_bucket
    AND e.subject_hash = p_subject_hash
    AND (e.expires_at <= v_now OR e.created_at <= v_window_start);

  SELECT COUNT(*)::int, MIN(e.created_at)
  INTO v_active_count, v_oldest
  FROM auth_rate_limit_events e
  WHERE e.bucket = v_bucket
    AND e.subject_hash = p_subject_hash
    AND e.created_at > v_window_start;

  IF v_active_count < p_limit THEN
    INSERT INTO auth_rate_limit_events (bucket, subject_hash, created_at, expires_at)
    VALUES (v_bucket, p_subject_hash, v_now, v_expires_at);

    v_reset_at := COALESCE(v_oldest, v_now) + (p_window_ms * INTERVAL '1 millisecond');
    RETURN QUERY
    SELECT
      TRUE,
      p_limit,
      GREATEST(0, p_limit - (v_active_count + 1)),
      0,
      CEIL(EXTRACT(EPOCH FROM v_reset_at))::bigint;
  ELSE
    v_reset_at := COALESCE(v_oldest, v_now) + (p_window_ms * INTERVAL '1 millisecond');
    v_retry_sec := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_reset_at - v_now)))::int);
    RETURN QUERY
    SELECT
      FALSE,
      p_limit,
      0,
      v_retry_sec,
      CEIL(EXTRACT(EPOCH FROM v_reset_at))::bigint;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION sp_consume_auth_rate_limit(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_cleanup_auth_rate_limits(p_older_than TIMESTAMPTZ DEFAULT NOW())
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_deleted INTEGER := 0;
BEGIN
  WITH removed AS (
    DELETE FROM auth_rate_limit_events
    WHERE expires_at <= COALESCE(p_older_than, NOW())
    RETURNING id
  )
  SELECT COUNT(*)::int INTO v_deleted FROM removed;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION sp_cleanup_auth_rate_limits(TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_cleanup_expired_auth_sessions(
  p_retention_cutoff TIMESTAMPTZ DEFAULT (NOW() - INTERVAL '7 days')
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_cutoff TIMESTAMPTZ := COALESCE(p_retention_cutoff, NOW() - INTERVAL '7 days');
  v_deleted INTEGER := 0;
BEGIN
  WITH removed AS (
    DELETE FROM auth_sessions
    WHERE expires_at <= v_cutoff
       OR absolute_expires_at <= v_cutoff
       OR (revoked_at IS NOT NULL AND revoked_at <= v_cutoff)
    RETURNING id
  )
  SELECT COUNT(*)::int INTO v_deleted FROM removed;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION sp_cleanup_expired_auth_sessions(TIMESTAMPTZ) FROM PUBLIC;

-- 3. Conditionally apply dedicated NOLOGIN function-owner & least-privilege grants
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    GRANT SELECT, INSERT, DELETE ON auth_rate_limit_events TO studiopulse_auth_definer;
    GRANT DELETE ON auth_sessions TO studiopulse_auth_definer;
    ALTER FUNCTION sp_consume_auth_rate_limit(TEXT, TEXT, INTEGER, INTEGER) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_cleanup_auth_rate_limits(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_cleanup_expired_auth_sessions(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    REVOKE ALL ON TABLE auth_rate_limit_events FROM PUBLIC, studiopulse_app;
    GRANT EXECUTE ON FUNCTION
      sp_consume_auth_rate_limit(TEXT, TEXT, INTEGER, INTEGER),
      sp_cleanup_auth_rate_limits(TIMESTAMPTZ),
      sp_cleanup_expired_auth_sessions(TIMESTAMPTZ)
    TO studiopulse_app;
  END IF;
END $$;
`;

const V6_DOWN_SQL = `
-- Rollback removes ONLY v6-created procedures and table; preserves v1-v5 objects and data.
DROP FUNCTION IF EXISTS sp_cleanup_expired_auth_sessions(TIMESTAMPTZ);
DROP FUNCTION IF EXISTS sp_cleanup_auth_rate_limits(TIMESTAMPTZ);
DROP FUNCTION IF EXISTS sp_consume_auth_rate_limit(TEXT, TEXT, INTEGER, INTEGER);
DROP POLICY IF EXISTS sp_auth_rate_limit_events_deny_all ON auth_rate_limit_events;
DROP TABLE IF EXISTS auth_rate_limit_events;
`;

const V7_UP_SQL = `
-- =============================================================================
-- StudioPulse AI PostgreSQL Schema v7 (Stage 8B.2 Security Remediation)
-- Clamps cleanup cutoffs to clock_timestamp() and enforces 5,000-row bounded
-- FOR UPDATE SKIP LOCKED batch deletion on rate-limit & session cleanups.
-- =============================================================================

DO $drop_v6_cleanup$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_roles r ON r.oid = p.proowner
    WHERE p.proname IN ('sp_cleanup_auth_rate_limits', 'sp_cleanup_expired_auth_sessions')
      AND r.rolname = 'studiopulse_auth_definer'
  )
  AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
  AND pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
  THEN
    EXECUTE 'SET LOCAL ROLE studiopulse_auth_definer';
    DROP FUNCTION IF EXISTS sp_cleanup_auth_rate_limits(TIMESTAMPTZ);
    DROP FUNCTION IF EXISTS sp_cleanup_expired_auth_sessions(TIMESTAMPTZ);
    EXECUTE 'RESET ROLE';
  END IF;
END $drop_v6_cleanup$;

CREATE OR REPLACE FUNCTION sp_cleanup_auth_rate_limits(p_older_than TIMESTAMPTZ DEFAULT NOW())
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_cutoff TIMESTAMPTZ := LEAST(v_now, COALESCE(p_older_than, v_now));
  v_deleted INTEGER := 0;
BEGIN
  WITH doomed AS (
    SELECT id
    FROM auth_rate_limit_events
    WHERE expires_at <= v_cutoff
    ORDER BY expires_at ASC
    LIMIT 5000
    FOR UPDATE SKIP LOCKED
  ),
  removed AS (
    DELETE FROM auth_rate_limit_events e
    USING doomed d
    WHERE e.id = d.id
    RETURNING e.id
  )
  SELECT COUNT(*)::int INTO v_deleted FROM removed;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION sp_cleanup_auth_rate_limits(TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_cleanup_expired_auth_sessions(
  p_retention_cutoff TIMESTAMPTZ DEFAULT (NOW() - INTERVAL '7 days')
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_cutoff TIMESTAMPTZ := LEAST(v_now, COALESCE(p_retention_cutoff, v_now - INTERVAL '7 days'));
  v_deleted INTEGER := 0;
BEGIN
  WITH doomed AS (
    SELECT id
    FROM auth_sessions
    WHERE expires_at <= v_cutoff
       OR absolute_expires_at <= v_cutoff
       OR (revoked_at IS NOT NULL AND revoked_at <= v_cutoff)
    ORDER BY expires_at ASC
    LIMIT 5000
    FOR UPDATE SKIP LOCKED
  ),
  removed AS (
    DELETE FROM auth_sessions s
    USING doomed d
    WHERE s.id = d.id
    RETURNING s.id
  )
  SELECT COUNT(*)::int INTO v_deleted FROM removed;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION sp_cleanup_expired_auth_sessions(TIMESTAMPTZ) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON auth_rate_limit_events TO studiopulse_auth_definer;
    GRANT SELECT, UPDATE, DELETE ON auth_sessions TO studiopulse_auth_definer;
    ALTER FUNCTION sp_cleanup_auth_rate_limits(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_cleanup_expired_auth_sessions(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    REVOKE ALL ON TABLE auth_rate_limit_events FROM PUBLIC, studiopulse_app;
    GRANT EXECUTE ON FUNCTION
      sp_cleanup_auth_rate_limits(TIMESTAMPTZ),
      sp_cleanup_expired_auth_sessions(TIMESTAMPTZ)
    TO studiopulse_app;
  END IF;
END $$;
`;

const V7_DOWN_SQL = `
-- Rollback restores v6 cleanup procedures while preserving all v1-v6 tables and records.
DO $drop_v7_cleanup$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_roles r ON r.oid = p.proowner
    WHERE p.proname IN ('sp_cleanup_auth_rate_limits', 'sp_cleanup_expired_auth_sessions')
      AND r.rolname = 'studiopulse_auth_definer'
  )
  AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
  AND pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
  THEN
    EXECUTE 'SET LOCAL ROLE studiopulse_auth_definer';
    DROP FUNCTION IF EXISTS sp_cleanup_auth_rate_limits(TIMESTAMPTZ);
    DROP FUNCTION IF EXISTS sp_cleanup_expired_auth_sessions(TIMESTAMPTZ);
    EXECUTE 'RESET ROLE';
  END IF;
END $drop_v7_cleanup$;

CREATE OR REPLACE FUNCTION sp_cleanup_auth_rate_limits(p_older_than TIMESTAMPTZ DEFAULT NOW())
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_deleted INTEGER := 0;
BEGIN
  WITH removed AS (
    DELETE FROM auth_rate_limit_events
    WHERE expires_at <= COALESCE(p_older_than, NOW())
    RETURNING id
  )
  SELECT COUNT(*)::int INTO v_deleted FROM removed;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION sp_cleanup_auth_rate_limits(TIMESTAMPTZ) FROM PUBLIC;

CREATE OR REPLACE FUNCTION sp_cleanup_expired_auth_sessions(
  p_retention_cutoff TIMESTAMPTZ DEFAULT (NOW() - INTERVAL '7 days')
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_cutoff TIMESTAMPTZ := COALESCE(p_retention_cutoff, NOW() - INTERVAL '7 days');
  v_deleted INTEGER := 0;
BEGIN
  WITH removed AS (
    DELETE FROM auth_sessions
    WHERE expires_at <= v_cutoff
       OR absolute_expires_at <= v_cutoff
       OR (revoked_at IS NOT NULL AND revoked_at <= v_cutoff)
    RETURNING id
  )
  SELECT COUNT(*)::int INTO v_deleted FROM removed;
  RETURN v_deleted;
END;
$$;
REVOKE ALL ON FUNCTION sp_cleanup_expired_auth_sessions(TIMESTAMPTZ) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    ALTER FUNCTION sp_cleanup_auth_rate_limits(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_cleanup_expired_auth_sessions(TIMESTAMPTZ) OWNER TO studiopulse_auth_definer;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT EXECUTE ON FUNCTION
      sp_cleanup_auth_rate_limits(TIMESTAMPTZ),
      sp_cleanup_expired_auth_sessions(TIMESTAMPTZ)
    TO studiopulse_app;
  END IF;
END $$;
`;

const V8_UP_SQL = `
-- =============================================================================
-- StudioPulse AI PostgreSQL Schema v8 (Stage 8B.4 Workspace & Project Hardening)
-- 1. Immutable workspace_type & created_by_user_id after creation (including OWNER).
-- 2. Shared-only existing active email-verified member check on ownership transfer + audit log.
-- 3. Safe self-leave delete policy for non-OWNER workspace members.
-- 4. Shared workspace project creation aligned with OWNER + ADMIN; personal private projects preserved.
-- 5. Atomic OWNER-only sp_soft_delete_project(UUID) with pre-deletion audit log.
-- 6. Verified-email sp_list_my_workspace_invitations() lookup without exposing hashes.
-- =============================================================================

DROP TRIGGER IF EXISTS trg_workspaces_guard_protected_columns ON workspaces;

DO $drop_v8_existing$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
     AND pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
  THEN
    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname = 'sp_guard_workspace_protected_columns' AND r.rolname = 'studiopulse_auth_definer'
    ) THEN
      EXECUTE 'SET LOCAL ROLE studiopulse_auth_definer';
      DROP FUNCTION IF EXISTS sp_guard_workspace_protected_columns();
      EXECUTE 'RESET ROLE';
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname = 'sp_transfer_workspace_ownership' AND r.rolname = 'studiopulse_auth_definer'
    ) THEN
      EXECUTE 'SET LOCAL ROLE studiopulse_auth_definer';
      DROP FUNCTION IF EXISTS sp_transfer_workspace_ownership(UUID, UUID);
      EXECUTE 'RESET ROLE';
    END IF;
  END IF;
END $drop_v8_existing$;

CREATE OR REPLACE FUNCTION sp_guard_workspace_protected_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_is_superuser BOOLEAN;
BEGIN
  SELECT COALESCE(bool_or(rolsuper), FALSE)
  INTO v_is_superuser
  FROM pg_roles
  WHERE rolname = current_user;

  IF NOT v_is_superuser THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.workspace_type IS DISTINCT FROM OLD.workspace_type
       OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Workspace ID, workspace_type, created_by_user_id, and created_at are immutable after creation'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    IF sp_current_user_uuid() IS NOT NULL THEN
      IF NOT sp_is_workspace_member(OLD.id, 'OWNER') THEN
        RAISE EXCEPTION 'Only an authorized workspace OWNER may alter workspace organization_id'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NOT v_is_superuser THEN
      RAISE EXCEPTION 'Authenticated workspace OWNER context is required to alter organization_id'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_workspaces_guard_protected_columns
  BEFORE UPDATE ON workspaces
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_workspace_protected_columns();

CREATE OR REPLACE FUNCTION sp_transfer_workspace_ownership(
  p_workspace_id UUID,
  p_new_owner_user_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
  v_ws_type TEXT;
  v_target_status TEXT;
  v_target_verified BOOLEAN;
  v_existing_role TEXT;
BEGIN
  IF v_caller_id IS NULL OR NOT sp_is_workspace_member(p_workspace_id, 'OWNER') THEN
    RAISE EXCEPTION 'Only an authorized workspace OWNER may transfer workspace ownership'
      USING ERRCODE = '42501';
  END IF;

  IF p_new_owner_user_id IS NULL THEN
    RAISE EXCEPTION 'New owner user ID is required' USING ERRCODE = '23502';
  END IF;

  IF p_new_owner_user_id = v_caller_id THEN
    RAISE EXCEPTION 'Cannot transfer workspace ownership to the current caller'
      USING ERRCODE = '22023';
  END IF;

  SELECT w.workspace_type INTO v_ws_type
  FROM workspaces w
  WHERE w.id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace % does not exist', p_workspace_id USING ERRCODE = '23503';
  END IF;

  IF v_ws_type <> 'shared' THEN
    RAISE EXCEPTION 'Personal workspace ownership cannot be transferred'
      USING ERRCODE = '23514';
  END IF;

  SELECT u.status, u.email_verified
  INTO v_target_status, v_target_verified
  FROM users u
  WHERE u.id = p_new_owner_user_id;

  IF NOT FOUND OR v_target_status <> 'active' THEN
    RAISE EXCEPTION 'Target owner user % does not exist or is not active', p_new_owner_user_id
      USING ERRCODE = '23503';
  END IF;

  IF NOT COALESCE(v_target_verified, FALSE) THEN
    RAISE EXCEPTION 'Target workspace owner must have a verified email address'
      USING ERRCODE = '42501';
  END IF;

  SELECT wm.role INTO v_existing_role
  FROM workspace_memberships wm
  WHERE wm.workspace_id = p_workspace_id
    AND wm.user_id = p_new_owner_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target owner must already be an active member of the workspace'
      USING ERRCODE = '42501';
  END IF;

  -- Promote target first so last-OWNER invariant holds continuously, then demote caller to ADMIN
  UPDATE workspace_memberships
  SET role = 'OWNER', updated_at = NOW()
  WHERE workspace_id = p_workspace_id
    AND user_id = p_new_owner_user_id;

  UPDATE workspace_memberships
  SET role = 'ADMIN', updated_at = NOW()
  WHERE workspace_id = p_workspace_id
    AND user_id = v_caller_id;

  INSERT INTO audit_logs (
    actor_user_id,
    workspace_id,
    action,
    resource_type,
    resource_id,
    outcome,
    metadata_json
  )
  VALUES (
    v_caller_id,
    p_workspace_id,
    'workspace.ownership_transferred',
    'workspace',
    p_workspace_id::text,
    'success',
    jsonb_build_object(
      'previous_owner_user_id', v_caller_id::text,
      'new_owner_user_id', p_new_owner_user_id::text,
      'target_previous_role', v_existing_role
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION sp_transfer_workspace_ownership(UUID, UUID) FROM PUBLIC;

-- Allow safe self-leave for non-OWNER members (personal OWNER & last shared OWNER remain protected by triggers)
DROP POLICY IF EXISTS sp_workspace_memberships_delete ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_delete ON workspace_memberships FOR DELETE
  USING (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
    OR (user_id = sp_current_user_uuid() AND role <> 'OWNER')
  );

-- Align shared workspace project creation with OWNER + ADMIN only, preserving private personal project creation
DROP POLICY IF EXISTS sp_projects_insert ON projects;
CREATE POLICY sp_projects_insert ON projects FOR INSERT
  WITH CHECK (
    created_by_user_id = sp_current_user_uuid()
    AND (
      (
        ownership_scope = 'personal'
        AND owner_user_id = sp_current_user_uuid()
        AND workspace_id IS NULL
        AND visibility = 'private'
      )
      OR (
        ownership_scope = 'workspace'
        AND workspace_id IS NOT NULL
        AND sp_is_workspace_member(workspace_id, 'ADMIN')
      )
    )
  );

-- Atomic OWNER-only soft deletion of personal or shared projects with pre-deletion audit log
CREATE OR REPLACE FUNCTION sp_soft_delete_project(p_project_id UUID)
RETURNS TABLE (
  deleted BOOLEAN,
  project_id UUID,
  ownership_scope TEXT,
  workspace_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
  v_proj projects%ROWTYPE;
BEGIN
  IF v_caller_id IS NULL OR p_project_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated caller and project ID are required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_proj
  FROM projects p
  WHERE p.id = p_project_id
  FOR UPDATE;

  IF NOT FOUND OR v_proj.status = 'deleted' THEN
    RETURN QUERY SELECT FALSE, p_project_id, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF NOT sp_can_access_project(p_project_id, 'OWNER') THEN
    RAISE EXCEPTION 'Only an authorized project or workspace OWNER may delete this project'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO audit_logs (
    actor_user_id,
    workspace_id,
    project_id,
    action,
    resource_type,
    resource_id,
    outcome,
    metadata_json
  )
  VALUES (
    v_caller_id,
    v_proj.workspace_id,
    v_proj.id,
    'project.deleted',
    'project',
    v_proj.id::text,
    'success',
    jsonb_build_object(
      'ownership_scope', v_proj.ownership_scope,
      'previous_status', v_proj.status
    )
  );

  UPDATE projects
  SET status = 'deleted', updated_at = NOW()
  WHERE id = p_project_id;

  RETURN QUERY SELECT TRUE, v_proj.id, v_proj.ownership_scope, v_proj.workspace_id;
END;
$$;
REVOKE ALL ON FUNCTION sp_soft_delete_project(UUID) FROM PUBLIC;

-- Verified caller in-app pending workspace invitation lookup (excludes token_hash and foreign emails)
CREATE OR REPLACE FUNCTION sp_list_my_workspace_invitations()
RETURNS TABLE (
  invitation_id UUID,
  workspace_id UUID,
  workspace_name TEXT,
  role TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
  v_email TEXT;
  v_verified BOOLEAN;
  v_status TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN;
  END IF;

  SELECT LOWER(TRIM(u.email)), u.email_verified, u.status
  INTO v_email, v_verified, v_status
  FROM users u
  WHERE u.id = v_caller_id;

  IF NOT FOUND OR v_status <> 'active' OR NOT COALESCE(v_verified, FALSE) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    wi.id AS invitation_id,
    wi.workspace_id,
    w.name AS workspace_name,
    wi.role,
    wi.expires_at,
    wi.created_at
  FROM workspace_invitations wi
  JOIN workspaces w ON w.id = wi.workspace_id
  WHERE wi.email = v_email
    AND wi.accepted_at IS NULL
    AND wi.revoked_at IS NULL
    AND wi.expires_at > NOW()
    AND w.workspace_type = 'shared'
  ORDER BY wi.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION sp_list_my_workspace_invitations() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    ALTER FUNCTION sp_guard_workspace_protected_columns() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_transfer_workspace_ownership(UUID, UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_soft_delete_project(UUID) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_list_my_workspace_invitations() OWNER TO studiopulse_auth_definer;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT EXECUTE ON FUNCTION
      sp_transfer_workspace_ownership(UUID, UUID),
      sp_soft_delete_project(UUID),
      sp_list_my_workspace_invitations()
    TO studiopulse_app;
  END IF;
END $$;
`;

const V8_DOWN_SQL = `
-- Rollback removes ONLY v8 changes and restores v4/v3/v2 workspace & project policies/functions cleanly.
DROP FUNCTION IF EXISTS sp_list_my_workspace_invitations();
DROP FUNCTION IF EXISTS sp_soft_delete_project(UUID);

DROP POLICY IF EXISTS sp_projects_insert ON projects;
CREATE POLICY sp_projects_insert ON projects FOR INSERT
  WITH CHECK (
    created_by_user_id = sp_current_user_uuid()
    AND (
      (ownership_scope = 'personal' AND owner_user_id = sp_current_user_uuid())
      OR (ownership_scope = 'workspace' AND sp_is_workspace_member(workspace_id, 'ANALYST'))
    )
  );

DROP POLICY IF EXISTS sp_workspace_memberships_delete ON workspace_memberships;
CREATE POLICY sp_workspace_memberships_delete ON workspace_memberships FOR DELETE
  USING (
    sp_is_workspace_member(workspace_id, 'OWNER')
    OR (sp_is_workspace_member(workspace_id, 'ADMIN') AND role IN ('ANALYST', 'VIEWER'))
  );

DROP TRIGGER IF EXISTS trg_workspaces_guard_protected_columns ON workspaces;

DO $drop_v8_rollback$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
     AND pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
  THEN
    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname = 'sp_guard_workspace_protected_columns' AND r.rolname = 'studiopulse_auth_definer'
    ) THEN
      EXECUTE 'SET LOCAL ROLE studiopulse_auth_definer';
      DROP FUNCTION IF EXISTS sp_guard_workspace_protected_columns();
      EXECUTE 'RESET ROLE';
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.proname = 'sp_transfer_workspace_ownership' AND r.rolname = 'studiopulse_auth_definer'
    ) THEN
      EXECUTE 'SET LOCAL ROLE studiopulse_auth_definer';
      DROP FUNCTION IF EXISTS sp_transfer_workspace_ownership(UUID, UUID);
      EXECUTE 'RESET ROLE';
    END IF;
  END IF;
END $drop_v8_rollback$;

CREATE OR REPLACE FUNCTION sp_guard_workspace_protected_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_is_unprivileged_caller BOOLEAN;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.workspace_type IS DISTINCT FROM OLD.workspace_type
     OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    IF sp_current_user_uuid() IS NOT NULL THEN
      IF NOT sp_is_workspace_member(OLD.id, 'OWNER') THEN
        RAISE EXCEPTION 'Only an authorized workspace OWNER may alter protected workspace fields'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      SELECT EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = current_user AND NOT rolsuper AND NOT rolbypassrls
      ) INTO v_is_unprivileged_caller;
      IF v_is_unprivileged_caller THEN
        RAISE EXCEPTION 'Authenticated workspace OWNER context is required to alter protected workspace fields'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_workspaces_guard_protected_columns
  BEFORE UPDATE ON workspaces
  FOR EACH ROW
  EXECUTE FUNCTION sp_guard_workspace_protected_columns();

CREATE OR REPLACE FUNCTION sp_transfer_workspace_ownership(
  p_workspace_id UUID,
  p_new_owner_user_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := sp_current_user_uuid();
BEGIN
  IF v_caller_id IS NULL OR NOT sp_is_workspace_member(p_workspace_id, 'OWNER') THEN
    RAISE EXCEPTION 'Only an authorized workspace OWNER may transfer workspace ownership'
      USING ERRCODE = '42501';
  END IF;

  IF p_new_owner_user_id IS NULL THEN
    RAISE EXCEPTION 'New owner user ID is required' USING ERRCODE = '23502';
  END IF;

  PERFORM 1 FROM workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace % does not exist', p_workspace_id USING ERRCODE = '23503';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_new_owner_user_id AND status = 'active') THEN
    RAISE EXCEPTION 'Target owner user % does not exist or is not active', p_new_owner_user_id
      USING ERRCODE = '23503';
  END IF;

  INSERT INTO workspace_memberships (workspace_id, user_id, role, invited_by_user_id)
  VALUES (p_workspace_id, p_new_owner_user_id, 'OWNER', v_caller_id)
  ON CONFLICT (workspace_id, user_id)
  DO UPDATE SET role = 'OWNER', updated_at = NOW();

  IF p_new_owner_user_id <> v_caller_id THEN
    UPDATE workspace_memberships
    SET role = 'ADMIN', updated_at = NOW()
    WHERE workspace_id = p_workspace_id
      AND user_id = v_caller_id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION sp_transfer_workspace_ownership(UUID, UUID) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    ALTER FUNCTION sp_guard_workspace_protected_columns() OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_transfer_workspace_ownership(UUID, UUID) OWNER TO studiopulse_auth_definer;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT EXECUTE ON FUNCTION sp_transfer_workspace_ownership(UUID, UUID) TO studiopulse_app;
  END IF;
END $$;
`;

export const V9_UP_SQL = `
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS locked_by TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS available_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_jobs_worker_poll
  ON jobs (status, available_at, created_at ASC)
  WHERE status = 'queued';

CREATE OR REPLACE FUNCTION sp_worker_claim_next_job(
  p_worker_id TEXT,
  p_job_types TEXT[] DEFAULT NULL
)
RETURNS TABLE(
  job_id UUID,
  project_id UUID,
  created_by_user_id UUID,
  video_asset_id UUID,
  dataset_version_id UUID,
  job_type TEXT,
  options_json JSONB,
  attempts INTEGER,
  max_attempts INTEGER,
  correlation_id TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_worker TEXT := NULLIF(TRIM(p_worker_id), '');
  v_claimed jobs%ROWTYPE;
BEGIN
  IF v_worker IS NULL OR LENGTH(v_worker) > 120 THEN
    RAISE EXCEPTION 'Invalid worker identifier' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_claimed
  FROM jobs j
  WHERE j.status = 'queued'
    AND j.available_at <= NOW()
    AND j.attempts < j.max_attempts
    AND (p_job_types IS NULL OR j.job_type = ANY(p_job_types))
  ORDER BY j.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE jobs
  SET status = 'processing',
      stage = 'processing',
      attempts = v_claimed.attempts + 1,
      locked_by = v_worker,
      locked_at = NOW(),
      started_at = COALESCE(v_claimed.started_at, NOW()),
      updated_at = NOW()
  WHERE id = v_claimed.id
  RETURNING * INTO v_claimed;

  INSERT INTO job_attempts (job_id, project_id, attempt_number, worker_id, status, started_at)
  VALUES (v_claimed.id, v_claimed.project_id, v_claimed.attempts, v_worker, 'running', NOW())
  ON CONFLICT (job_id, attempt_number) DO UPDATE
    SET worker_id = EXCLUDED.worker_id,
        status = 'running',
        started_at = NOW();

  RETURN QUERY SELECT
    v_claimed.id,
    v_claimed.project_id,
    v_claimed.created_by_user_id,
    v_claimed.video_asset_id,
    v_claimed.dataset_version_id,
    v_claimed.job_type,
    v_claimed.options_json,
    v_claimed.attempts,
    v_claimed.max_attempts,
    v_claimed.correlation_id;
END;
$$;

CREATE OR REPLACE FUNCTION sp_worker_complete_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_attempt_number INTEGER,
  p_status TEXT,
  p_error_code TEXT DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL,
  p_artifacts_json JSONB DEFAULT '[]'::jsonb
)
RETURNS TABLE(
  job_id UUID,
  final_status TEXT,
  attempts INTEGER,
  max_attempts INTEGER,
  dead_lettered BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_job jobs%ROWTYPE;
  v_art JSONB;
  v_next_status TEXT;
  v_stage TEXT;
  v_dead BOOLEAN := FALSE;
  v_backoff_sec INTEGER;
BEGIN
  IF p_status NOT IN ('completed', 'degraded', 'failed') THEN
    RAISE EXCEPTION 'Invalid worker completion status %', p_status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job
  FROM jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job % not found', p_job_id USING ERRCODE = 'P0002';
  END IF;
  IF v_job.status = 'cancelled' THEN
    RETURN QUERY SELECT v_job.id, v_job.status, v_job.attempts, v_job.max_attempts, FALSE;
    RETURN;
  END IF;

  UPDATE job_attempts ja
  SET status = CASE WHEN p_status = 'failed' THEN 'failed' ELSE 'completed' END,
      error_code = LEFT(p_error_code, 120),
      error_message = LEFT(p_error_message, 500),
      finished_at = NOW(),
      duration_ms = EXTRACT(EPOCH FROM (NOW() - ja.started_at)) * 1000.0
  WHERE ja.job_id = p_job_id AND ja.attempt_number = p_attempt_number;

  IF p_status IN ('completed', 'degraded') AND jsonb_typeof(p_artifacts_json) = 'array' THEN
    FOR v_art IN SELECT * FROM jsonb_array_elements(p_artifacts_json) LOOP
      INSERT INTO job_artifacts
        (job_id, project_id, artifact_kind, storage_key, mime_type, size_bytes, sha256, timestamp_sec, metadata_json)
      VALUES (
        v_job.id,
        v_job.project_id,
        COALESCE(v_art->>'artifactKind', 'artifact'),
        COALESCE(v_art->>'storageKey', ''),
        COALESCE(v_art->>'mimeType', 'application/octet-stream'),
        GREATEST(0, COALESCE((v_art->>'sizeBytes')::BIGINT, 0)),
        COALESCE(v_art->>'sha256', ''),
        NULLIF(v_art->>'timestampSec', '')::DOUBLE PRECISION,
        COALESCE(v_art->'metadata', '{}'::jsonb)
      );
    END LOOP;
  END IF;

  IF p_status = 'failed' THEN
    IF v_job.attempts < v_job.max_attempts THEN
      v_next_status := 'queued';
      v_stage := 'retry_scheduled';
      v_backoff_sec := LEAST(300, POWER(2, v_job.attempts)::INTEGER);
      UPDATE jobs
      SET status = v_next_status,
          stage = v_stage,
          error_code = LEFT(p_error_code, 120),
          error_message = LEFT(p_error_message, 500),
          locked_by = NULL,
          locked_at = NULL,
          available_at = NOW() + make_interval(secs => v_backoff_sec),
          updated_at = NOW()
      WHERE id = v_job.id;
    ELSE
      v_next_status := 'failed';
      v_stage := 'dead_letter';
      v_dead := TRUE;
      UPDATE jobs
      SET status = v_next_status,
          stage = v_stage,
          error_code = LEFT(p_error_code, 120),
          error_message = LEFT(p_error_message, 500),
          locked_by = NULL,
          locked_at = NULL,
          completed_at = NOW(),
          duration_ms = EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, created_at))) * 1000.0,
          updated_at = NOW()
      WHERE id = v_job.id;
    END IF;
  ELSE
    v_next_status := p_status;
    v_stage := 'completed';
    UPDATE jobs
    SET status = v_next_status,
        stage = v_stage,
        progress_pct = 100,
        error_code = NULL,
        error_message = NULL,
        locked_by = NULL,
        locked_at = NULL,
        completed_at = NOW(),
        duration_ms = EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, created_at))) * 1000.0,
        updated_at = NOW()
    WHERE id = v_job.id;
  END IF;

  RETURN QUERY SELECT v_job.id, v_next_status, v_job.attempts, v_job.max_attempts, v_dead;
END;
$$;

REVOKE ALL ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    ALTER FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) OWNER TO studiopulse_auth_definer;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT EXECUTE ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) TO studiopulse_app;
    GRANT EXECUTE ON FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) TO studiopulse_app;
  END IF;
END $$;
`;

export const V9_DOWN_SQL = `
DROP FUNCTION IF EXISTS sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS sp_worker_claim_next_job(TEXT, TEXT[]);
DROP INDEX IF EXISTS idx_jobs_worker_poll;
ALTER TABLE IF EXISTS jobs
  DROP COLUMN IF EXISTS available_at,
  DROP COLUMN IF EXISTS locked_at,
  DROP COLUMN IF EXISTS locked_by;
`;

export const V10_UP_SQL = `
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_jobs_stale_lease
  ON jobs (lease_expires_at)
  WHERE status = 'processing';

CREATE TABLE IF NOT EXISTS storage_upload_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  max_bytes BIGINT NOT NULL CHECK (max_bytes > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'consumed', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_storage_upload_intents_project
  ON storage_upload_intents (project_id, status, expires_at);

ALTER TABLE storage_upload_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_upload_intents FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sp_storage_upload_intents_select ON storage_upload_intents;
CREATE POLICY sp_storage_upload_intents_select ON storage_upload_intents
  FOR SELECT USING (sp_can_access_project(project_id, 'VIEWER'));

DROP POLICY IF EXISTS sp_storage_upload_intents_insert ON storage_upload_intents;
CREATE POLICY sp_storage_upload_intents_insert ON storage_upload_intents
  FOR INSERT WITH CHECK (
    sp_can_access_project(project_id, 'ANALYST')
    AND created_by_user_id = sp_current_user_uuid()
  );

DROP POLICY IF EXISTS sp_storage_upload_intents_update ON storage_upload_intents;
CREATE POLICY sp_storage_upload_intents_update ON storage_upload_intents
  FOR UPDATE USING (sp_can_access_project(project_id, 'ANALYST'))
  WITH CHECK (sp_can_access_project(project_id, 'ANALYST'));

DROP POLICY IF EXISTS sp_storage_upload_intents_delete ON storage_upload_intents;
CREATE POLICY sp_storage_upload_intents_delete ON storage_upload_intents
  FOR DELETE USING (sp_can_access_project(project_id, 'ADMIN'));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage_upload_intents TO studiopulse_app;
  END IF;
END $$;

DROP FUNCTION IF EXISTS sp_worker_claim_next_job(TEXT, TEXT[]);

CREATE OR REPLACE FUNCTION sp_worker_claim_next_job(
  p_worker_id TEXT,
  p_job_types TEXT[] DEFAULT NULL,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS TABLE(
  job_id UUID,
  project_id UUID,
  created_by_user_id UUID,
  video_asset_id UUID,
  dataset_version_id UUID,
  job_type TEXT,
  options_json JSONB,
  attempts INTEGER,
  max_attempts INTEGER,
  correlation_id TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_worker TEXT := NULLIF(TRIM(p_worker_id), '');
  v_lease_sec INTEGER := GREATEST(10, LEAST(3600, COALESCE(p_lease_seconds, 120)));
  v_stale jobs%ROWTYPE;
  v_claimed jobs%ROWTYPE;
BEGIN
  IF v_worker IS NULL OR LENGTH(v_worker) > 120 THEN
    RAISE EXCEPTION 'Invalid worker identifier' USING ERRCODE = '22023';
  END IF;

  -- Reclaim crashed or lease-expired processing jobs before polling for work
  FOR v_stale IN
    SELECT *
    FROM jobs j
    WHERE j.status = 'processing'
      AND j.lease_expires_at IS NOT NULL
      AND j.lease_expires_at <= NOW()
    ORDER BY j.lease_expires_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 10
  LOOP
    UPDATE job_attempts ja
    SET status = 'failed',
        error_code = 'WORKER_LEASE_EXPIRED',
        error_message = 'Worker lease timed out before job completion.',
        finished_at = NOW(),
        duration_ms = EXTRACT(EPOCH FROM (NOW() - ja.started_at)) * 1000.0
    WHERE ja.job_id = v_stale.id
      AND ja.attempt_number = v_stale.attempts
      AND ja.status = 'running';

    IF v_stale.attempts < v_stale.max_attempts THEN
      UPDATE jobs
      SET status = 'queued',
          stage = 'reclaimed_after_lease_timeout',
          error_code = 'WORKER_LEASE_EXPIRED',
          error_message = 'Reclaimed after previous worker lease expired.',
          locked_by = NULL,
          locked_at = NULL,
          lease_expires_at = NULL,
          available_at = NOW(),
          updated_at = NOW()
      WHERE id = v_stale.id;
    ELSE
      UPDATE jobs
      SET status = 'failed',
          stage = 'dead_letter',
          error_code = 'WORKER_LEASE_EXPIRED',
          error_message = 'Worker lease expired after maximum attempts.',
          locked_by = NULL,
          locked_at = NULL,
          lease_expires_at = NULL,
          completed_at = NOW(),
          duration_ms = EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, created_at))) * 1000.0,
          updated_at = NOW()
      WHERE id = v_stale.id;
    END IF;
  END LOOP;

  SELECT * INTO v_claimed
  FROM jobs j
  WHERE j.status = 'queued'
    AND j.available_at <= NOW()
    AND j.attempts < j.max_attempts
    AND (p_job_types IS NULL OR j.job_type = ANY(p_job_types))
  ORDER BY j.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE jobs
  SET status = 'processing',
      stage = 'processing',
      attempts = v_claimed.attempts + 1,
      locked_by = v_worker,
      locked_at = NOW(),
      lease_expires_at = NOW() + make_interval(secs => v_lease_sec),
      started_at = COALESCE(v_claimed.started_at, NOW()),
      updated_at = NOW()
  WHERE id = v_claimed.id
  RETURNING * INTO v_claimed;

  INSERT INTO job_attempts (job_id, project_id, attempt_number, worker_id, status, started_at)
  VALUES (v_claimed.id, v_claimed.project_id, v_claimed.attempts, v_worker, 'running', NOW())
  ON CONFLICT (job_id, attempt_number) DO UPDATE
    SET worker_id = EXCLUDED.worker_id,
        status = 'running',
        started_at = NOW(),
        error_code = NULL,
        error_message = NULL,
        finished_at = NULL;

  RETURN QUERY SELECT
    v_claimed.id,
    v_claimed.project_id,
    v_claimed.created_by_user_id,
    v_claimed.video_asset_id,
    v_claimed.dataset_version_id,
    v_claimed.job_type,
    v_claimed.options_json,
    v_claimed.attempts,
    v_claimed.max_attempts,
    v_claimed.correlation_id;
END;
$$;

CREATE OR REPLACE FUNCTION sp_worker_renew_lease(
  p_job_id UUID,
  p_worker_id TEXT,
  p_attempt_number INTEGER,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_worker TEXT := NULLIF(TRIM(p_worker_id), '');
  v_lease_sec INTEGER := GREATEST(10, LEAST(3600, COALESCE(p_lease_seconds, 120)));
BEGIN
  IF v_worker IS NULL OR LENGTH(v_worker) > 120 THEN
    RAISE EXCEPTION 'Invalid worker identifier' USING ERRCODE = '22023';
  END IF;

  UPDATE jobs
  SET lease_expires_at = NOW() + make_interval(secs => v_lease_sec),
      updated_at = NOW()
  WHERE id = p_job_id
    AND status = 'processing'
    AND locked_by = v_worker
    AND attempts = p_attempt_number;

  RETURN FOUND;
END;
$$;

DROP FUNCTION IF EXISTS sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB);

CREATE FUNCTION sp_worker_complete_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_attempt_number INTEGER,
  p_status TEXT,
  p_error_code TEXT DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL,
  p_artifacts_json JSONB DEFAULT '[]'::jsonb
)
RETURNS TABLE(
  job_id UUID,
  final_status TEXT,
  attempts INTEGER,
  max_attempts INTEGER,
  dead_lettered BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_worker TEXT := NULLIF(TRIM(p_worker_id), '');
  v_job jobs%ROWTYPE;
  v_art JSONB;
  v_next_status TEXT;
  v_stage TEXT;
  v_dead BOOLEAN := FALSE;
  v_backoff_sec INTEGER;
BEGIN
  IF v_worker IS NULL OR LENGTH(v_worker) > 120 THEN
    RAISE EXCEPTION 'Invalid worker identifier' USING ERRCODE = '22023';
  END IF;
  IF p_status NOT IN ('completed', 'degraded', 'failed') THEN
    RAISE EXCEPTION 'Invalid worker completion status %', p_status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job
  FROM jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job % not found', p_job_id USING ERRCODE = 'P0002';
  END IF;
  IF v_job.status = 'cancelled' THEN
    RETURN QUERY SELECT v_job.id, v_job.status, v_job.attempts, v_job.max_attempts, FALSE;
    RETURN;
  END IF;

  -- Prevent stale or non-owning workers from mutating reclaimed or newer attempts
  IF v_job.status <> 'processing'
     OR v_job.locked_by IS DISTINCT FROM v_worker
     OR v_job.attempts IS DISTINCT FROM p_attempt_number
  THEN
    RAISE EXCEPTION 'Stale or unauthorized worker completion for job % (owner=%, attempt=%)',
      p_job_id, v_worker, p_attempt_number
      USING ERRCODE = '42501';
  END IF;

  UPDATE job_attempts ja
  SET status = CASE WHEN p_status = 'failed' THEN 'failed' ELSE 'completed' END,
      error_code = LEFT(p_error_code, 120),
      error_message = LEFT(p_error_message, 500),
      finished_at = NOW(),
      duration_ms = EXTRACT(EPOCH FROM (NOW() - ja.started_at)) * 1000.0
  WHERE ja.job_id = p_job_id AND ja.attempt_number = p_attempt_number;

  IF p_status IN ('completed', 'degraded') AND jsonb_typeof(p_artifacts_json) = 'array' THEN
    FOR v_art IN SELECT * FROM jsonb_array_elements(p_artifacts_json) LOOP
      INSERT INTO job_artifacts
        (job_id, project_id, artifact_kind, storage_key, mime_type, size_bytes, sha256, timestamp_sec, metadata_json)
      VALUES (
        v_job.id,
        v_job.project_id,
        COALESCE(v_art->>'artifactKind', 'artifact'),
        COALESCE(v_art->>'storageKey', ''),
        COALESCE(v_art->>'mimeType', 'application/octet-stream'),
        GREATEST(0, COALESCE((v_art->>'sizeBytes')::BIGINT, 0)),
        COALESCE(v_art->>'sha256', ''),
        NULLIF(v_art->>'timestampSec', '')::DOUBLE PRECISION,
        COALESCE(v_art->'metadata', '{}'::jsonb)
      );
    END LOOP;
  END IF;

  IF p_status = 'failed' THEN
    IF v_job.attempts < v_job.max_attempts THEN
      v_next_status := 'queued';
      v_stage := 'retry_scheduled';
      v_backoff_sec := LEAST(300, POWER(2, v_job.attempts)::INTEGER);
      UPDATE jobs
      SET status = v_next_status,
          stage = v_stage,
          error_code = LEFT(p_error_code, 120),
          error_message = LEFT(p_error_message, 500),
          locked_by = NULL,
          locked_at = NULL,
          lease_expires_at = NULL,
          available_at = NOW() + make_interval(secs => v_backoff_sec),
          updated_at = NOW()
      WHERE id = v_job.id;
    ELSE
      v_next_status := 'failed';
      v_stage := 'dead_letter';
      v_dead := TRUE;
      UPDATE jobs
      SET status = v_next_status,
          stage = v_stage,
          error_code = LEFT(p_error_code, 120),
          error_message = LEFT(p_error_message, 500),
          locked_by = NULL,
          locked_at = NULL,
          lease_expires_at = NULL,
          completed_at = NOW(),
          duration_ms = EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, created_at))) * 1000.0,
          updated_at = NOW()
      WHERE id = v_job.id;
    END IF;
  ELSE
    v_next_status := p_status;
    v_stage := 'completed';
    UPDATE jobs
    SET status = v_next_status,
        stage = v_stage,
        progress_pct = 100,
        error_code = NULL,
        error_message = NULL,
        locked_by = NULL,
        locked_at = NULL,
        lease_expires_at = NULL,
        completed_at = NOW(),
        duration_ms = EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, created_at))) * 1000.0,
        updated_at = NOW()
    WHERE id = v_job.id;
  END IF;

  RETURN QUERY SELECT v_job.id, v_next_status, v_job.attempts, v_job.max_attempts, v_dead;
END;
$$;

REVOKE ALL ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[], INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION sp_worker_renew_lease(UUID, TEXT, INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    ALTER FUNCTION sp_worker_claim_next_job(TEXT, TEXT[], INTEGER) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_worker_renew_lease(UUID, TEXT, INTEGER, INTEGER) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) OWNER TO studiopulse_auth_definer;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT EXECUTE ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[], INTEGER) TO studiopulse_app;
    GRANT EXECUTE ON FUNCTION sp_worker_renew_lease(UUID, TEXT, INTEGER, INTEGER) TO studiopulse_app;
    GRANT EXECUTE ON FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) TO studiopulse_app;
  END IF;
END $$;
`;

export const V10_DOWN_SQL = `
DROP POLICY IF EXISTS sp_storage_upload_intents_delete ON storage_upload_intents;
DROP POLICY IF EXISTS sp_storage_upload_intents_update ON storage_upload_intents;
DROP POLICY IF EXISTS sp_storage_upload_intents_insert ON storage_upload_intents;
DROP POLICY IF EXISTS sp_storage_upload_intents_select ON storage_upload_intents;
DROP TABLE IF EXISTS storage_upload_intents;

DROP FUNCTION IF EXISTS sp_worker_renew_lease(UUID, TEXT, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS sp_worker_claim_next_job(TEXT, TEXT[], INTEGER);
DROP FUNCTION IF EXISTS sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB);

CREATE FUNCTION sp_worker_claim_next_job(
  p_worker_id TEXT,
  p_job_types TEXT[] DEFAULT NULL
)
RETURNS TABLE(
  job_id UUID,
  project_id UUID,
  created_by_user_id UUID,
  video_asset_id UUID,
  dataset_version_id UUID,
  job_type TEXT,
  options_json JSONB,
  attempts INTEGER,
  max_attempts INTEGER,
  correlation_id TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_worker TEXT := NULLIF(TRIM(p_worker_id), '');
  v_claimed jobs%ROWTYPE;
BEGIN
  IF v_worker IS NULL OR LENGTH(v_worker) > 120 THEN
    RAISE EXCEPTION 'Invalid worker identifier' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_claimed
  FROM jobs j
  WHERE j.status = 'queued'
    AND j.available_at <= NOW()
    AND j.attempts < j.max_attempts
    AND (p_job_types IS NULL OR j.job_type = ANY(p_job_types))
  ORDER BY j.created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE jobs
  SET status = 'processing',
      stage = 'processing',
      attempts = v_claimed.attempts + 1,
      locked_by = v_worker,
      locked_at = NOW(),
      started_at = COALESCE(v_claimed.started_at, NOW()),
      updated_at = NOW()
  WHERE id = v_claimed.id
  RETURNING * INTO v_claimed;

  INSERT INTO job_attempts (job_id, project_id, attempt_number, worker_id, status, started_at)
  VALUES (v_claimed.id, v_claimed.project_id, v_claimed.attempts, v_worker, 'running', NOW())
  ON CONFLICT (job_id, attempt_number) DO UPDATE
    SET worker_id = EXCLUDED.worker_id,
        status = 'running',
        started_at = NOW();

  RETURN QUERY SELECT
    v_claimed.id,
    v_claimed.project_id,
    v_claimed.created_by_user_id,
    v_claimed.video_asset_id,
    v_claimed.dataset_version_id,
    v_claimed.job_type,
    v_claimed.options_json,
    v_claimed.attempts,
    v_claimed.max_attempts,
    v_claimed.correlation_id;
END;
$$;

CREATE FUNCTION sp_worker_complete_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_attempt_number INTEGER,
  p_status TEXT,
  p_error_code TEXT DEFAULT NULL,
  p_error_message TEXT DEFAULT NULL,
  p_artifacts_json JSONB DEFAULT '[]'::jsonb
)
RETURNS TABLE(
  job_id UUID,
  final_status TEXT,
  attempts INTEGER,
  max_attempts INTEGER,
  dead_lettered BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_job jobs%ROWTYPE;
  v_art JSONB;
  v_next_status TEXT;
  v_stage TEXT;
  v_dead BOOLEAN := FALSE;
  v_backoff_sec INTEGER;
BEGIN
  IF p_status NOT IN ('completed', 'degraded', 'failed') THEN
    RAISE EXCEPTION 'Invalid worker completion status %', p_status USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_job
  FROM jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job % not found', p_job_id USING ERRCODE = 'P0002';
  END IF;
  IF v_job.status = 'cancelled' THEN
    RETURN QUERY SELECT v_job.id, v_job.status, v_job.attempts, v_job.max_attempts, FALSE;
    RETURN;
  END IF;

  UPDATE job_attempts ja
  SET status = CASE WHEN p_status = 'failed' THEN 'failed' ELSE 'completed' END,
      error_code = LEFT(p_error_code, 120),
      error_message = LEFT(p_error_message, 500),
      finished_at = NOW(),
      duration_ms = EXTRACT(EPOCH FROM (NOW() - ja.started_at)) * 1000.0
  WHERE ja.job_id = p_job_id AND ja.attempt_number = p_attempt_number;

  IF p_status IN ('completed', 'degraded') AND jsonb_typeof(p_artifacts_json) = 'array' THEN
    FOR v_art IN SELECT * FROM jsonb_array_elements(p_artifacts_json) LOOP
      INSERT INTO job_artifacts
        (job_id, project_id, artifact_kind, storage_key, mime_type, size_bytes, sha256, timestamp_sec, metadata_json)
      VALUES (
        v_job.id,
        v_job.project_id,
        COALESCE(v_art->>'artifactKind', 'artifact'),
        COALESCE(v_art->>'storageKey', ''),
        COALESCE(v_art->>'mimeType', 'application/octet-stream'),
        GREATEST(0, COALESCE((v_art->>'sizeBytes')::BIGINT, 0)),
        COALESCE(v_art->>'sha256', ''),
        NULLIF(v_art->>'timestampSec', '')::DOUBLE PRECISION,
        COALESCE(v_art->'metadata', '{}'::jsonb)
      );
    END LOOP;
  END IF;

  IF p_status = 'failed' THEN
    IF v_job.attempts < v_job.max_attempts THEN
      v_next_status := 'queued';
      v_stage := 'retry_scheduled';
      v_backoff_sec := LEAST(300, POWER(2, v_job.attempts)::INTEGER);
      UPDATE jobs
      SET status = v_next_status,
          stage = v_stage,
          error_code = LEFT(p_error_code, 120),
          error_message = LEFT(p_error_message, 500),
          locked_by = NULL,
          locked_at = NULL,
          available_at = NOW() + make_interval(secs => v_backoff_sec),
          updated_at = NOW()
      WHERE id = v_job.id;
    ELSE
      v_next_status := 'failed';
      v_stage := 'dead_letter';
      v_dead := TRUE;
      UPDATE jobs
      SET status = v_next_status,
          stage = v_stage,
          error_code = LEFT(p_error_code, 120),
          error_message = LEFT(p_error_message, 500),
          locked_by = NULL,
          locked_at = NULL,
          completed_at = NOW(),
          duration_ms = EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, created_at))) * 1000.0,
          updated_at = NOW()
      WHERE id = v_job.id;
    END IF;
  ELSE
    v_next_status := p_status;
    v_stage := 'completed';
    UPDATE jobs
    SET status = v_next_status,
        stage = v_stage,
        progress_pct = 100,
        error_code = NULL,
        error_message = NULL,
        locked_by = NULL,
        locked_at = NULL,
        completed_at = NOW(),
        duration_ms = EXTRACT(EPOCH FROM (NOW() - COALESCE(started_at, created_at))) * 1000.0,
        updated_at = NOW()
    WHERE id = v_job.id;
  END IF;

  RETURN QUERY SELECT v_job.id, v_next_status, v_job.attempts, v_job.max_attempts, v_dead;
END;
$$;

REVOKE ALL ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_auth_definer')
     AND (
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper)
       OR (
         pg_has_role(current_user, 'studiopulse_auth_definer', 'MEMBER')
         AND has_schema_privilege('studiopulse_auth_definer', 'public', 'CREATE')
       )
     )
  THEN
    ALTER FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) OWNER TO studiopulse_auth_definer;
    ALTER FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) OWNER TO studiopulse_auth_definer;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'studiopulse_app') THEN
    GRANT EXECUTE ON FUNCTION sp_worker_claim_next_job(TEXT, TEXT[]) TO studiopulse_app;
    GRANT EXECUTE ON FUNCTION sp_worker_complete_job(UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, JSONB) TO studiopulse_app;
  END IF;
END $$;

DROP INDEX IF EXISTS idx_jobs_stale_lease;
ALTER TABLE IF EXISTS jobs
  DROP COLUMN IF EXISTS lease_expires_at;
`;

export const POSTGRES_MIGRATIONS: PostgresMigrationDefinition[] = [
  {
    version: 1,
    name: 'v1_phase8a_initial_relational_schema',
    upSql: V1_UP_SQL,
    downSql: V1_DOWN_SQL
  },
  {
    version: 2,
    name: 'v2_phase8a_rls_and_tenant_isolation',
    upSql: V2_UP_SQL,
    downSql: V2_DOWN_SQL
  },
  {
    version: 3,
    name: 'v3_phase8a_security_remediation',
    upSql: V3_UP_SQL,
    downSql: V3_DOWN_SQL
  },
  {
    version: 4,
    name: 'v4_phase8b1_identity_and_workspace_procedures',
    upSql: V4_UP_SQL,
    downSql: V4_DOWN_SQL
  },
  {
    version: 5,
    name: 'v5_phase8b1_security_remediation',
    upSql: V5_UP_SQL,
    downSql: V5_DOWN_SQL
  },
  {
    version: 6,
    name: 'v6_phase8b2_auth_rate_limits',
    upSql: V6_UP_SQL,
    downSql: V6_DOWN_SQL
  },
  {
    version: 7,
    name: 'v7_phase8b2_cleanup_hardening',
    upSql: V7_UP_SQL,
    downSql: V7_DOWN_SQL
  },
  {
    version: 8,
    name: 'v8_phase8b4_workspace_and_project_hardening',
    upSql: V8_UP_SQL,
    downSql: V8_DOWN_SQL
  },
  {
    version: 9,
    name: 'v9_stageg_worker_queue',
    upSql: V9_UP_SQL,
    downSql: V9_DOWN_SQL
  },
  {
    version: 10,
    name: 'v10_worker_leases_and_storage_intents',
    upSql: V10_UP_SQL,
    downSql: V10_DOWN_SQL
  }
];

async function ensureMigrationsTable(db: PostgresDatabase): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS pg_schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum_sha256 TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export async function getPostgresMigrationStatus(
  db: PostgresDatabase,
  migrations: PostgresMigrationDefinition[] = POSTGRES_MIGRATIONS
): Promise<PostgresMigrationStatus> {
  const existsRes = await db.query<{ reg: string | null }>(
    "SELECT to_regclass('public.pg_schema_migrations')::text AS reg"
  );
  if (!existsRes.rows[0]?.reg) {
    return {
      currentVersion: 0,
      applied: [],
      pending: [...migrations]
        .sort((a, b) => a.version - b.version)
        .map((m) => ({
          version: m.version,
          name: m.name,
          checksumSha256: computeMigrationChecksum(m)
        }))
    };
  }

  const res = await db.query<{
    version: number;
    name: string;
    checksum_sha256: string;
    applied_at: Date | string;
  }>('SELECT version, name, checksum_sha256, applied_at FROM pg_schema_migrations ORDER BY version ASC');

  const applied: AppliedPostgresMigration[] = res.rows.map((r) => ({
    version: Number(r.version),
    name: r.name,
    checksumSha256: r.checksum_sha256,
    appliedAt: r.applied_at instanceof Date ? r.applied_at.toISOString() : String(r.applied_at)
  }));
  const appliedMap = new Map(applied.map((a) => [a.version, a]));

  const pending: PostgresMigrationStatus['pending'] = [];
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    const checksum = computeMigrationChecksum(m);
    const existing = appliedMap.get(m.version);
    if (!existing) {
      pending.push({ version: m.version, name: m.name, checksumSha256: checksum });
    }
  }

  return {
    currentVersion: applied.length > 0 ? applied[applied.length - 1].version : 0,
    applied,
    pending
  };
}

export async function runPostgresMigrations(
  db: PostgresDatabase,
  options: {
    migrations?: PostgresMigrationDefinition[];
    correlationId?: string;
    targetVersion?: number;
  } = {}
): Promise<PostgresMigrationRunResult> {
  const migrations = [...(options.migrations ?? POSTGRES_MIGRATIONS)].sort(
    (a, b) => a.version - b.version
  );

  await ensureMigrationsTable(db);

  const appliedVersions: number[] = [];
  await db.withTransaction(async (lockClient) => {
    await lockClient.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);

    const existingRes = await lockClient.query<{
      version: number;
      name: string;
      checksum_sha256: string;
    }>('SELECT version, name, checksum_sha256 FROM pg_schema_migrations ORDER BY version ASC');

    const existingMap = new Map(existingRes.rows.map((r) => [Number(r.version), r]));

    for (const m of migrations) {
      const expectedChecksum = computeMigrationChecksum(m);
      const already = existingMap.get(m.version);
      if (already) {
        if (already.checksum_sha256 !== expectedChecksum) {
          throw new PostgresDatabaseError(
            'MIGRATION_CHECKSUM_MISMATCH',
            `Historical PostgreSQL migration v${m.version} (${m.name}) checksum mismatch.`
          );
        }
        continue;
      }

      if (options.targetVersion !== undefined && m.version > options.targetVersion) {
        continue;
      }

      try {
        await lockClient.query('SAVEPOINT sp_mig_step');
        await lockClient.query(m.upSql);
        await lockClient.query(
          'INSERT INTO pg_schema_migrations (version, name, checksum_sha256) VALUES ($1, $2, $3)',
          [m.version, m.name, expectedChecksum]
        );
        await lockClient.query('RELEASE SAVEPOINT sp_mig_step');
        appliedVersions.push(m.version);
      } catch (err) {
        await lockClient.query('ROLLBACK TO SAVEPOINT sp_mig_step').catch(() => undefined);
        throw sanitizePostgresError(err);
      }
    }
  }, { correlationId: options.correlationId });

  const status = await getPostgresMigrationStatus(db, migrations);
  globalLogger.info('postgres.migrations.applied', {
    correlationId: options.correlationId,
    details: { appliedVersions, currentVersion: status.currentVersion }
  });

  return {
    appliedVersions,
    rolledBackVersions: [],
    currentVersion: status.currentVersion
  };
}

export async function rollbackPostgresMigrations(
  db: PostgresDatabase,
  targetVersion = 0,
  options: {
    migrations?: PostgresMigrationDefinition[];
    correlationId?: string;
  } = {}
): Promise<PostgresMigrationRunResult> {
  const migrations = [...(options.migrations ?? POSTGRES_MIGRATIONS)];
  const byVersion = new Map(migrations.map((m) => [m.version, m]));

  await ensureMigrationsTable(db);
  const rolledBackVersions: number[] = [];

  await db.withTransaction(async (lockClient) => {
    await lockClient.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);

    const existingRes = await lockClient.query<{ version: number; name: string }>(
      'SELECT version, name FROM pg_schema_migrations WHERE version > $1 ORDER BY version DESC',
      [targetVersion]
    );

    for (const row of existingRes.rows) {
      const ver = Number(row.version);
      const def = byVersion.get(ver);
      if (!def) {
        throw new PostgresDatabaseError(
          'MIGRATION_ROLLBACK_MISSING_DEFINITION',
          `Cannot roll back PostgreSQL migration v${ver} (${row.name}): definition not found.`
        );
      }
      await lockClient.query(def.downSql);
      await lockClient.query('DELETE FROM pg_schema_migrations WHERE version = $1', [ver]);
      rolledBackVersions.push(ver);
    }
  }, { correlationId: options.correlationId });

  const status = await getPostgresMigrationStatus(db, migrations);
  globalLogger.info('postgres.migrations.rolled_back', {
    correlationId: options.correlationId,
    details: { rolledBackVersions, currentVersion: status.currentVersion }
  });

  return {
    appliedVersions: [],
    rolledBackVersions,
    currentVersion: status.currentVersion
  };
}

/**
 * Future SQLite (Schema v2) -> PostgreSQL (Phase 8A Schema v1/v2) migration mapping:
 * - No production records are migrated in Phase 8A.
 * - In Phase 8B/8C, an authenticated workspace/project backfill tool will:
 *   1. Create or select a target `users` + `workspaces` + `projects` record.
 *   2. Map SQLite `video_assets.id` -> `video_assets.legacy_id` (new UUID `id`).
 *   3. Map SQLite `playback_sessions.id` -> `playback_sessions.legacy_id` (preserving `owner_token_hash`).
 *   4. Map SQLite `analysis_jobs` -> `jobs` + `job_attempts` + `job_artifacts`.
 *   5. Map SQLite `content_analyses` -> `content_analyses`.
 *   6. Map SQLite `evidence_nodes` / `evidence_edges` -> `evidence_nodes` / `evidence_edges` with UUID links.
 *   7. Keep SQLite `idempotency_records` and `rate_limit_events` operational until PG/Redis cutover.
 */
export const SQLITE_TO_POSTGRES_MIGRATION_MAPPING = {
  video_assets: 'video_assets (legacy_id -> uuid id, scoped to project_id)',
  playback_sessions: 'playback_sessions (legacy_id -> uuid id, scoped to project_id)',
  playback_events: 'playback_sessions / object storage event archive or partitioned events table',
  analysis_jobs: 'jobs + job_attempts + job_artifacts',
  content_analyses: 'content_analyses',
  evidence_nodes: 'evidence_nodes',
  evidence_edges: 'evidence_edges'
} as const;
