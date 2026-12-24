export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER';

export interface AuthUser {
  userId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  accountStatus: 'active' | 'locked' | 'disabled' | 'pending_deletion';
}

export interface AuthSessionSummary {
  sessionId: string;
  createdAt?: string;
  expiresAt: string;
  absoluteExpiresAt: string;
}

export interface WorkspaceSummary {
  id: string;
  organizationId: string | null;
  name: string;
  slug: string;
  workspaceType: 'personal' | 'shared';
  role: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMemberSummary {
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  emailVerified: boolean;
  joinedAt: string;
}

export interface WorkspaceInvitationSummary {
  id: string;
  workspaceId: string;
  email: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  invitedByUserId: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface PendingInvitationSummary {
  invitationId: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  expiresAt: string;
  createdAt: string;
}

export interface InspectedInvitation {
  invitationId: string;
  workspaceId: string;
  workspaceName: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  isValid: boolean;
  requiresEmailVerification: boolean;
}

export interface ProjectSummary {
  id: string;
  ownershipScope: 'personal' | 'workspace';
  ownerUserId: string | null;
  workspaceId: string | null;
  visibility: 'private' | 'workspace';
  name: string;
  slug: string;
  description: string | null;
  status: 'active' | 'archived' | 'deleted';
  createdByUserId: string;
  effectiveRole: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEventSummary {
  id: string;
  actorUserId: string | null;
  workspaceId: string | null;
  projectId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: 'success' | 'denied' | 'failure';
  correlationId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

// Strict in-memory CSRF token holder (zero localStorage/sessionStorage persistence of security tokens)
let inMemoryCsrfToken: string | null = null;
let sessionExpiredListener: (() => void) | null = null;

export function setInMemoryCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

export function getInMemoryCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export function onSessionExpired(listener: (() => void) | null): void {
  sessionExpiredListener = listener;
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  try {
    const json = (await res.json()) as {
      error?: {
        code?: string;
        message?: string;
        requestId?: string;
        details?: Record<string, unknown>;
      };
      message?: string;
    };
    const errObj = json.error;
    return new ApiClientError(
      res.status,
      errObj?.code || `HTTP_${res.status}`,
      errObj?.message || json.message || `Request failed with status ${res.status}`,
      errObj?.requestId,
      errObj?.details
    );
  } catch {
    return new ApiClientError(res.status, `HTTP_${res.status}`, res.statusText || 'Request failed');
  }
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    requireCsrf?: boolean;
    headers?: Record<string, string>;
  } = {}
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers ?? {})
  };

  if (options.requireCsrf) {
    if (!inMemoryCsrfToken) {
      try {
        const csrfRes = await fetch('/api/auth/csrf', {
          method: 'GET',
          credentials: 'include'
        });
        if (csrfRes.ok) {
          const csrfData = (await csrfRes.json()) as { csrfToken?: string };
          if (csrfData.csrfToken) {
            inMemoryCsrfToken = csrfData.csrfToken;
          }
        }
      } catch {
        // Proceed cleanly and let backend enforce missing CSRF
      }
    }
    if (inMemoryCsrfToken) {
      headers['X-CSRF-Token'] = inMemoryCsrfToken;
    }
  }

  const res = await fetch(path, {
    method,
    credentials: 'include',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });

  if (!res.ok) {
    const err = await parseErrorResponse(res);
    if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/me') {
      inMemoryCsrfToken = null;
      sessionExpiredListener?.();
    }
    throw err;
  }

  if (res.status === 204) {
    return undefined as unknown as T;
  }
  return (await res.json()) as T;
}

export const authApi = {
  async me(): Promise<{
    authenticated: boolean;
    user: AuthUser;
    session: AuthSessionSummary;
    csrfToken: string;
  }> {
    const data = await apiRequest<{
      authenticated: boolean;
      user: AuthUser;
      session: AuthSessionSummary;
      csrfToken: string;
    }>('/api/auth/me');
    if (data.csrfToken) setInMemoryCsrfToken(data.csrfToken);
    return data;
  },

  async register(input: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<{
    accepted: boolean;
    emailVerificationRequired: boolean;
    challenge: string;
    message: string;
  }> {
    return apiRequest('/api/auth/register', {
      method: 'POST',
      body: input
    });
  },

  async login(input: {
    email: string;
    password: string;
  }): Promise<{
    authenticated: boolean;
    user: AuthUser;
    session: AuthSessionSummary;
    csrfToken: string;
  }> {
    const data = await apiRequest<{
      authenticated: boolean;
      user: AuthUser;
      session: AuthSessionSummary;
      csrfToken: string;
    }>('/api/auth/login', {
      method: 'POST',
      body: input
    });
    if (data.csrfToken) setInMemoryCsrfToken(data.csrfToken);
    return data;
  },

  async logout(): Promise<{ loggedOut: boolean }> {
    const res = await apiRequest<{ loggedOut: boolean }>('/api/auth/logout', {
      method: 'POST',
      requireCsrf: true
    });
    setInMemoryCsrfToken(null);
    return res;
  },

  async requestVerification(email?: string): Promise<{ accepted: boolean; message: string; challenge: string }> {
    return apiRequest('/api/auth/verify-email/request', {
      method: 'POST',
      requireCsrf: Boolean(inMemoryCsrfToken),
      body: email ? { email } : {}
    });
  },

  async confirmVerification(token: string, code?: { challenge: string; otp: string }): Promise<{ verified: boolean }> {
    return apiRequest('/api/auth/verify-email/confirm', {
      method: 'POST',
      requireCsrf: Boolean(inMemoryCsrfToken),
      body: code ?? { token }
    });
  },

  async requestPasswordReset(email: string): Promise<{ accepted: boolean; message: string; challenge: string }> {
    return apiRequest('/api/auth/password-reset/request', {
      requireCsrf: Boolean(inMemoryCsrfToken),
      method: 'POST',
      body: { email }
    });
  },

  async confirmPasswordReset(input: { newPassword: string } & ({ token: string } | { otp: string; challenge: string })): Promise<{ resetCompleted: boolean; sessionsRevoked: number }> {
    return apiRequest('/api/auth/password-reset/confirm', {
      requireCsrf: Boolean(inMemoryCsrfToken),
      method: 'POST',
      body: input
    });
  },

  async revokeSessions(input: {
    mode: 'current' | 'others' | 'all';
    sessionId?: string;
  }): Promise<{ revoked: boolean; revokedCount: number; currentSessionRevoked: boolean }> {
    const res = await apiRequest<{
      revoked: boolean;
      revokedCount: number;
      currentSessionRevoked: boolean;
    }>('/api/auth/sessions/revoke', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
    if (res.currentSessionRevoked) {
      setInMemoryCsrfToken(null);
    }
    return res;
  }
};

export const workspacesApi = {
  async list(type?: 'personal' | 'shared'): Promise<{ workspaces: WorkspaceSummary[] }> {
    const query = type ? `?type=${encodeURIComponent(type)}` : '';
    return apiRequest(`/api/workspaces${query}`);
  },

  async create(input: { name: string; slug?: string }): Promise<{ workspace: WorkspaceSummary }> {
    return apiRequest('/api/workspaces', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async update(
    workspaceId: string,
    input: { name?: string; slug?: string }
  ): Promise<{ workspace: WorkspaceSummary }> {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: 'PATCH',
      requireCsrf: true,
      body: input
    });
  },

  async leave(workspaceId: string): Promise<{ removed: boolean; leftWorkspace: boolean }> {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/leave`, {
      method: 'POST',
      requireCsrf: true
    });
  },

  async transferOwnership(
    workspaceId: string,
    newOwnerUserId: string
  ): Promise<{ transferred: boolean; newOwnerUserId: string; previousOwnerNewRole: string }> {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/transfer-ownership`, {
      method: 'POST',
      requireCsrf: true,
      body: { newOwnerUserId }
    });
  },

  async listMembers(workspaceId: string): Promise<{ members: WorkspaceMemberSummary[] }> {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`);
  },

  async updateMemberRole(
    workspaceId: string,
    userId: string,
    role: Exclude<WorkspaceRole, 'OWNER'>
  ): Promise<{ member: WorkspaceMemberSummary }> {
    return apiRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        requireCsrf: true,
        body: { role }
      }
    );
  },

  async removeMember(
    workspaceId: string,
    userId: string
  ): Promise<{ removed: boolean; leftWorkspace: boolean }> {
    return apiRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
        requireCsrf: true
      }
    );
  },

  async listInvitations(workspaceId: string): Promise<{ invitations: WorkspaceInvitationSummary[] }> {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`);
  },

  async createInvitation(
    workspaceId: string,
    input: { email: string; role: Exclude<WorkspaceRole, 'OWNER'> }
  ): Promise<{ invitation: WorkspaceInvitationSummary; emailDispatched: boolean }> {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/invitations`, {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async revokeInvitation(
    workspaceId: string,
    invitationId: string
  ): Promise<{ invitation: WorkspaceInvitationSummary }> {
    return apiRequest(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`,
      {
        method: 'DELETE',
        requireCsrf: true
      }
    );
  },

  async listAuditLogs(workspaceId: string): Promise<{ events: AuditLogEventSummary[] }> {
    return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/audit-logs`);
  }
};

export const invitationsApi = {
  async listPending(): Promise<{ invitations: PendingInvitationSummary[] }> {
    return apiRequest('/api/invitations/pending');
  },

  async inspect(token: string): Promise<{ invitation: InspectedInvitation }> {
    return apiRequest('/api/invitations/inspect', {
      method: 'POST',
      requireCsrf: true,
      body: { token }
    });
  },

  async accept(token: string): Promise<{
    accepted: boolean;
    invitationId: string;
    workspaceId: string;
    role: Exclude<WorkspaceRole, 'OWNER'>;
    acceptedAt: string;
  }> {
    return apiRequest('/api/invitations/accept', {
      method: 'POST',
      requireCsrf: true,
      body: { token }
    });
  }
};

export const projectsApi = {
  async list(filters: {
    scope?: 'personal' | 'workspace';
    workspaceId?: string;
    includeArchived?: boolean;
  } = {}): Promise<{ projects: ProjectSummary[] }> {
    const params = new URLSearchParams();
    if (filters.scope) params.set('scope', filters.scope);
    if (filters.workspaceId) params.set('workspaceId', filters.workspaceId);
    if (filters.includeArchived !== undefined) {
      params.set('includeArchived', String(filters.includeArchived));
    }
    const qs = params.toString();
    return apiRequest(`/api/projects${qs ? `?${qs}` : ''}`);
  },

  async create(input: {
    ownershipScope: 'personal' | 'workspace';
    workspaceId?: string;
    visibility?: 'private' | 'workspace';
    name: string;
    slug?: string;
    description?: string;
  }): Promise<{ project: ProjectSummary }> {
    return apiRequest('/api/projects', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async update(
    projectId: string,
    input: {
      name?: string;
      slug?: string;
      description?: string | null;
      visibility?: 'private' | 'workspace';
      status?: 'active' | 'archived';
    }
  ): Promise<{ project: ProjectSummary }> {
    return apiRequest(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      requireCsrf: true,
      body: input
    });
  },

  async archive(projectId: string, archived = true): Promise<{ project: ProjectSummary }> {
    return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/archive`, {
      method: 'POST',
      requireCsrf: true,
      body: { archived }
    });
  },

  async remove(projectId: string): Promise<{ deleted: boolean; projectId: string }> {
    return apiRequest(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
      requireCsrf: true
    });
  }
};

export interface DatasetSummary {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  sourceType: 'csv' | 'xlsx' | 'json' | 'parquet' | 'external_url' | 'api';
  status: string;
  latestVersionId: string | null;
  rowCount: number | null;
  columnCount: number | null;
  sizeBytes: number | null;
  sha256: string | null;
  createdAt: string;
  updatedAt: string;
}

export const datasetsApi = {
  async list(projectId?: string): Promise<{ datasets: DatasetSummary[] }> {
    const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return apiRequest(`/api/datasets${q}`);
  },

  async upload(input: {
    projectId: string;
    name: string;
    sourceType: 'csv' | 'xlsx' | 'json' | 'parquet';
    filename?: string;
    description?: string;
    contentBase64?: string;
    contentText?: string;
    uploadIntentId?: string;
    storageKey?: string;
  }): Promise<{ dataset: Record<string, unknown> }> {
    return apiRequest('/api/datasets/upload', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async get(datasetId: string): Promise<{ dataset: Record<string, unknown> }> {
    return apiRequest(`/api/datasets/${encodeURIComponent(datasetId)}`);
  },

  async analyze(
    datasetId: string,
    params: {
      analysisType:
        | 'comprehensive'
        | 'correlation'
        | 'welch_t_test'
        | 'two_proportion'
        | 'chi_square'
        | 'anova'
        | 'ols_regression'
        | 'time_series'
        | 'clustering'
        | 'predictive_model';
      targetColumn?: string;
      featureColumns?: string[];
      groupColumn?: string;
      valueColumn?: string;
      timeColumn?: string;
      horizon?: number;
      clusters?: number;
      taskType?: 'regression' | 'binary_classification';
    }
  ): Promise<{ analysisRun: Record<string, unknown> }> {
    return apiRequest(`/api/datasets/${encodeURIComponent(datasetId)}/analyze`, {
      method: 'POST',
      requireCsrf: true,
      body: params
    });
  }
};

export interface ProjectVideoSummary {
  id: string;
  projectId: string;
  sourceType: string;
  sourceUrl: string | null;
  title: string;
  status: string;
  availability: string | null;
  accessible: boolean;
  authRequired: boolean;
  drmProtected: boolean;
  sha256: string | null;
  sizeBytes: number | null;
  durationSec: number | null;
  createdAt: string;
}

export interface ProjectInvestigationSummary {
  id: string;
  projectId: string;
  title: string;
  question: string;
  targetType: string;
  targetId: string | null;
  status: string;
  modelUsed: string | null;
  summary: string | null;
  hypotheses: Array<{
    id: string;
    statement: string;
    status: 'supported' | 'rejected' | 'inconclusive';
    provenance: string;
    evidenceTool: string;
    rationale: string;
  }>;
  conclusions: Array<{
    claim: string;
    provenance: string;
    confidence: string;
    nonCausal: boolean;
    supportingNodeRefs: string[];
  }>;
  unknowns?: string[];
  rejectedAiClaims?: Array<{ claim: string; reason: string }>;
  toolInvocations?: Array<{
    id?: string;
    sequence_index?: number;
    tool_name?: string;
    toolName?: string;
    status: string;
    duration_ms?: number;
    durationMs?: number;
    output_json?: Record<string, unknown>;
    output?: Record<string, unknown>;
    error_message?: string | null;
    errorMessage?: string;
  }>;
  evidenceNodes?: Array<{
    id: string;
    evidence_type: string;
    source_ref: string;
    label: string;
    summary: string;
    provenance: string;
    confidence: number;
  }>;
  evidenceEdges?: Array<{
    id: string;
    source_node_id: string;
    target_node_id: string;
    relationship_type: string;
    provenance: string;
    non_causal: boolean;
  }>;
  createdAt: string;
}

export interface ProjectJobSummary {
  id: string;
  projectId: string;
  jobType: string;
  status: string;
  stage: string;
  attempts: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ProjectReportSummary {
  id: string;
  projectId: string;
  title: string;
  reportType: 'data_analysis' | 'video_intelligence' | 'qoe_session' | 'investigation' | 'combined';
  status: string;
  currentVersionId?: string | null;
  versionNumber: number;
  snapshotSha256: string | null;
  createdAt: string;
  updatedAt?: string;
  content?: {
    title: string;
    reportType: string;
    generatedAt: string;
    executiveSummary: string;
    methodologyNotes: string[];
    metrics: Array<{ label: string; value: string; provenance: string }>;
    findings: Array<{ claim: string; provenance: string; nonCausal?: boolean }>;
    limitations: string[];
  };
}

export const storageApi = {
  async presign(input: {
    projectId: string;
    operation: 'upload' | 'download';
    filename?: string;
    contentType?: string;
    key?: string;
    maxBytes?: number;
  }): Promise<{
    presigned: { url: string; method: 'GET' | 'PUT'; key: string; expiresAt: string };
    uploadIntentId?: string;
  }> {
    return apiRequest('/api/storage/presign', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  }
};

export const projectVideosApi = {
  async list(projectId?: string): Promise<{ videos: ProjectVideoSummary[] }> {
    const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return apiRequest(`/api/project-videos${q}`);
  },

  async ingest(input: {
    projectId: string;
    userConsent: boolean;
    title?: string;
    sourceUrl?: string;
    contentBase64?: string;
    uploadIntentId?: string;
    storageKey?: string;
  }): Promise<{ video: ProjectVideoSummary & Record<string, unknown> }> {
    return apiRequest('/api/project-videos', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async get(videoId: string, q?: string): Promise<{ video: Record<string, unknown> }> {
    const qs = q ? `?q=${encodeURIComponent(q)}` : '';
    return apiRequest(`/api/project-videos/${encodeURIComponent(videoId)}${qs}`);
  },

  async analyze(
    videoId: string,
    options: {
      samplingIntervalSec?: number;
      maxFrames?: number;
      async?: boolean;
      force?: boolean;
    } = {}
  ): Promise<{ analysis?: Record<string, unknown>; queued?: boolean; job?: ProjectJobSummary }> {
    return apiRequest(`/api/project-videos/${encodeURIComponent(videoId)}/analyze`, {
      method: 'POST',
      requireCsrf: true,
      body: options
    });
  }
};

export const projectJobsApi = {
  async list(projectId?: string): Promise<{ jobs: ProjectJobSummary[] }> {
    const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return apiRequest(`/api/project-jobs${q}`);
  },

  async enqueue(input: {
    projectId: string;
    jobType: string;
    videoAssetId?: string;
    datasetVersionId?: string;
    options?: Record<string, unknown>;
  }): Promise<{ job: ProjectJobSummary }> {
    return apiRequest('/api/project-jobs', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async cancel(jobId: string): Promise<{ job: { id: string; status: string } }> {
    return apiRequest(`/api/project-jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      requireCsrf: true,
      body: {}
    });
  }
};

export const investigationsApi = {
  async list(projectId?: string): Promise<{ investigations: ProjectInvestigationSummary[] }> {
    const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return apiRequest(`/api/investigations${q}`);
  },

  async create(input: {
    projectId: string;
    question: string;
    targetType: 'dataset' | 'video' | 'playback_session' | 'project';
    targetId?: string;
    title?: string;
    targetColumn?: string;
    groupColumn?: string;
  }): Promise<{ investigation: ProjectInvestigationSummary }> {
    return apiRequest('/api/investigations', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async get(investigationId: string): Promise<{ investigation: ProjectInvestigationSummary }> {
    return apiRequest(`/api/investigations/${encodeURIComponent(investigationId)}`);
  }
};

export const reportsApi = {
  async list(projectId?: string): Promise<{ reports: ProjectReportSummary[] }> {
    const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return apiRequest(`/api/reports${q}`);
  },

  async create(input: {
    projectId: string;
    title: string;
    reportType: ProjectReportSummary['reportType'];
    analysisRunId?: string;
    investigationId?: string;
    executiveSummary?: string;
  }): Promise<{ report: ProjectReportSummary }> {
    return apiRequest('/api/reports', {
      method: 'POST',
      requireCsrf: true,
      body: input
    });
  },

  async get(reportId: string): Promise<{ report: ProjectReportSummary }> {
    return apiRequest(`/api/reports/${encodeURIComponent(reportId)}`);
  },

  async download(
    reportId: string,
    format: 'pdf' | 'csv' | 'json'
  ): Promise<{ blob: Blob; filename: string }> {
    const res = await fetch(
      `/api/reports/${encodeURIComponent(reportId)}/export?format=${encodeURIComponent(format)}`,
      { credentials: 'include' }
    );
    if (!res.ok) {
      let msg = `Failed to export report (${res.status}).`;
      try {
        const j = (await res.json()) as { error?: { message?: string } };
        if (j.error?.message) msg = j.error.message;
      } catch {
        // ignore JSON parse failure
      }
      throw new ApiClientError(res.status, 'EXPORT_FAILED', msg);
    }
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    const match = cd.match(/filename="([^"]+)"/i);
    const filename = match ? match[1] : `studiopulse-report-${reportId}.${format}`;
    return { blob, filename };
  }
};
