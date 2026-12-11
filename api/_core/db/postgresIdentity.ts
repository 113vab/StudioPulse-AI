import type { PoolClient, QueryResult, QueryResultRow } from 'pg';

export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'ANALYST' | 'VIEWER';
export type AccountStatus = 'active' | 'invited' | 'suspended' | 'deleted';

export interface RegisterUserWithPersonalWorkspaceParams {
  email: string;
  displayName: string;
  passwordHash: string;
  workspaceName: string;
  workspaceSlug: string;
  projectName: string;
  projectSlug: string;
  verifyTokenHash: string;
  verifyExpiresAt: Date;
}

export interface RegisteredUserAccount {
  userId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  status: AccountStatus;
  workspaceId: string;
  workspaceSlug: string;
  projectId: string;
  verificationTokenId: string;
}

export interface LoginAccountLookup {
  userId: string;
  status: AccountStatus;
  emailVerified: boolean;
  passwordHash: string | null;
}

export interface CreateAuthSessionParams {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  userAgent?: string | null;
  ipAddress?: string | null;
  absoluteExpiresAt?: Date | null;
}

export interface CreatedAuthSession {
  sessionId: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  absoluteExpiresAt: string;
}

export interface ResolvedAuthSession {
  sessionId: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  absoluteExpiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string;
  accountStatus: AccountStatus;
  emailVerified: boolean;
  email: string;
  displayName: string;
  isValid: boolean;
}

export interface EmailVerificationResult {
  verified: boolean;
  userId: string | null;
  email: string | null;
}

export interface PasswordResetTokenIssueResult {
  issued: boolean;
  userId: string | null;
  displayName: string | null;
  expiresAt: string | null;
}

export interface PasswordResetCompletionResult {
  resetCompleted: boolean;
  userId: string | null;
  sessionsRevoked: number;
}

export interface WorkspaceMemberProjection {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  status: AccountStatus;
  role: WorkspaceRole;
  joinedAt: string;
  invitedByUserId: string | null;
}

export interface WorkspaceInvitationLookup {
  invitationId: string;
  workspaceId: string;
  workspaceName: string;
  workspaceType: 'personal' | 'shared';
  email: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  isValid: boolean;
}

export interface AcceptedWorkspaceInvitation {
  invitationId: string;
  workspaceId: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  acceptedAt: string;
}

export interface MyPendingWorkspaceInvitation {
  invitationId: string;
  workspaceId: string;
  workspaceName: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  expiresAt: string;
  createdAt: string;
}

export interface SoftDeletedProjectResult {
  deleted: boolean;
  projectId: string;
  ownershipScope: 'personal' | 'workspace' | null;
  workspaceId: string | null;
}

export interface PostgresQueryExecutor {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toNullableIsoString(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return toIsoString(value);
}

export async function registerUserWithPersonalWorkspace(
  db: PostgresQueryExecutor,
  params: RegisterUserWithPersonalWorkspaceParams
): Promise<RegisteredUserAccount> {
  interface Row extends QueryResultRow {
    user_id: string;
    email: string;
    display_name: string;
    email_verified: boolean;
    status: AccountStatus;
    workspace_id: string;
    workspace_slug: string;
    project_id: string;
    verification_token_id: string;
  }
  const res = await db.query<Row>(
    `SELECT * FROM sp_register_user_with_personal_workspace($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      params.email,
      params.displayName,
      params.passwordHash,
      params.workspaceName,
      params.workspaceSlug,
      params.projectName,
      params.projectSlug,
      params.verifyTokenHash,
      params.verifyExpiresAt.toISOString()
    ]
  );
  const row = res.rows[0];
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    emailVerified: Boolean(row.email_verified),
    status: row.status,
    workspaceId: row.workspace_id,
    workspaceSlug: row.workspace_slug,
    projectId: row.project_id,
    verificationTokenId: row.verification_token_id
  };
}

export async function lookupLoginAccount(
  db: PostgresQueryExecutor,
  email: string
): Promise<LoginAccountLookup | null> {
  interface Row extends QueryResultRow {
    user_id: string;
    status: AccountStatus;
    email_verified: boolean;
    password_hash: string | null;
  }
  const res = await db.query<Row>('SELECT * FROM sp_lookup_login_account($1)', [email]);
  const row = res.rows[0];
  if (!row) return null;
  return {
    userId: row.user_id,
    status: row.status,
    emailVerified: Boolean(row.email_verified),
    passwordHash: row.password_hash
  };
}

export async function createAuthSession(
  db: PostgresQueryExecutor,
  params: CreateAuthSessionParams
): Promise<CreatedAuthSession> {
  interface Row extends QueryResultRow {
    session_id: string;
    user_id: string;
    created_at: Date | string;
    expires_at: Date | string;
    absolute_expires_at: Date | string;
  }
  const res = await db.query<Row>(
    'SELECT * FROM sp_create_auth_session($1, $2, $3, $4, $5::inet, $6)',
    [
      params.userId,
      params.tokenHash,
      params.expiresAt.toISOString(),
      params.userAgent ?? null,
      params.ipAddress ?? null,
      params.absoluteExpiresAt ? params.absoluteExpiresAt.toISOString() : null
    ]
  );
  const row = res.rows[0];
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    createdAt: toIsoString(row.created_at),
    expiresAt: toIsoString(row.expires_at),
    absoluteExpiresAt: toIsoString(row.absolute_expires_at)
  };
}

export async function resolveAuthSessionByTokenHash(
  db: PostgresQueryExecutor,
  tokenHash: string
): Promise<ResolvedAuthSession | null> {
  interface Row extends QueryResultRow {
    session_id: string;
    user_id: string;
    created_at: Date | string;
    expires_at: Date | string;
    absolute_expires_at: Date | string;
    revoked_at: Date | string | null;
    last_seen_at: Date | string;
    account_status: AccountStatus;
    email_verified: boolean;
    email: string;
    display_name: string;
    is_valid: boolean;
  }
  const res = await db.query<Row>('SELECT * FROM sp_resolve_auth_session($1)', [tokenHash]);
  const row = res.rows[0];
  if (!row) return null;
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    createdAt: toIsoString(row.created_at),
    expiresAt: toIsoString(row.expires_at),
    absoluteExpiresAt: toIsoString(row.absolute_expires_at),
    revokedAt: toNullableIsoString(row.revoked_at),
    lastSeenAt: toIsoString(row.last_seen_at),
    accountStatus: row.account_status,
    emailVerified: Boolean(row.email_verified),
    email: row.email,
    displayName: row.display_name,
    isValid: Boolean(row.is_valid)
  };
}

export async function createEmailVerificationToken(
  db: PostgresQueryExecutor,
  params: { userId: string; tokenHash: string; expiresAt: Date }
): Promise<{ tokenId: string; userId: string; email: string; expiresAt: string }> {
  interface Row extends QueryResultRow {
    token_id: string;
    user_id: string;
    email: string;
    expires_at: Date | string;
  }
  const res = await db.query<Row>('SELECT * FROM sp_create_email_verification_token($1, $2, $3)', [
    params.userId,
    params.tokenHash,
    params.expiresAt.toISOString()
  ]);
  const row = res.rows[0];
  return {
    tokenId: row.token_id,
    userId: row.user_id,
    email: row.email,
    expiresAt: toIsoString(row.expires_at)
  };
}

export async function verifyEmailToken(
  db: PostgresQueryExecutor,
  tokenHash: string
): Promise<EmailVerificationResult> {
  interface Row extends QueryResultRow {
    verified: boolean;
    user_id: string | null;
    email: string | null;
  }
  const res = await db.query<Row>('SELECT * FROM sp_verify_email_token($1)', [tokenHash]);
  const row = res.rows[0];
  return {
    verified: Boolean(row?.verified),
    userId: row?.user_id ?? null,
    email: row?.email ?? null
  };
}

export async function createPasswordResetToken(
  db: PostgresQueryExecutor,
  params: { email: string; tokenHash: string; expiresAt: Date; requestedIp?: string | null }
): Promise<PasswordResetTokenIssueResult> {
  interface Row extends QueryResultRow {
    issued: boolean;
    user_id: string | null;
    display_name: string | null;
    expires_at: Date | string | null;
  }
  const res = await db.query<Row>(
    'SELECT * FROM sp_create_password_reset_token($1, $2, $3, $4::inet)',
    [params.email, params.tokenHash, params.expiresAt.toISOString(), params.requestedIp ?? null]
  );
  const row = res.rows[0];
  return {
    issued: Boolean(row?.issued),
    userId: row?.user_id ?? null,
    displayName: row?.display_name ?? null,
    expiresAt: toNullableIsoString(row?.expires_at)
  };
}

export async function completePasswordReset(
  db: PostgresQueryExecutor,
  params: { tokenHash: string; newPasswordHash: string }
): Promise<PasswordResetCompletionResult> {
  interface Row extends QueryResultRow {
    reset_completed: boolean;
    user_id: string | null;
    sessions_revoked: number;
  }
  const res = await db.query<Row>('SELECT * FROM sp_complete_password_reset($1, $2)', [
    params.tokenHash,
    params.newPasswordHash
  ]);
  const row = res.rows[0];
  return {
    resetCompleted: Boolean(row?.reset_completed),
    userId: row?.user_id ?? null,
    sessionsRevoked: Number(row?.sessions_revoked ?? 0)
  };
}

export async function listWorkspaceMembers(
  client: PoolClient,
  workspaceId: string
): Promise<WorkspaceMemberProjection[]> {
  interface Row extends QueryResultRow {
    user_id: string;
    email: string;
    display_name: string;
    avatar_url: string | null;
    status: AccountStatus;
    role: WorkspaceRole;
    joined_at: Date | string;
    invited_by_user_id: string | null;
  }
  const res = await client.query<Row>('SELECT * FROM sp_list_workspace_members($1)', [workspaceId]);
  return res.rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name,
    avatarUrl: r.avatar_url,
    status: r.status,
    role: r.role,
    joinedAt: toIsoString(r.joined_at),
    invitedByUserId: r.invited_by_user_id
  }));
}

export async function lookupWorkspaceInvitationByTokenHash(
  db: PostgresQueryExecutor,
  tokenHash: string
): Promise<WorkspaceInvitationLookup | null> {
  interface Row extends QueryResultRow {
    invitation_id: string;
    workspace_id: string;
    workspace_name: string;
    workspace_type: 'personal' | 'shared';
    email: string;
    role: Exclude<WorkspaceRole, 'OWNER'>;
    expires_at: Date | string;
    accepted_at: Date | string | null;
    revoked_at: Date | string | null;
    is_valid: boolean;
  }
  const res = await db.query<Row>('SELECT * FROM sp_lookup_workspace_invitation_by_token_hash($1)', [
    tokenHash
  ]);
  const row = res.rows[0];
  if (!row) return null;
  return {
    invitationId: row.invitation_id,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    workspaceType: row.workspace_type,
    email: row.email,
    role: row.role,
    expiresAt: toIsoString(row.expires_at),
    acceptedAt: toNullableIsoString(row.accepted_at),
    revokedAt: toNullableIsoString(row.revoked_at),
    isValid: Boolean(row.is_valid)
  };
}

export async function acceptWorkspaceInvitation(
  client: PoolClient,
  tokenHash: string
): Promise<AcceptedWorkspaceInvitation> {
  interface Row extends QueryResultRow {
    invitation_id: string;
    workspace_id: string;
    role: Exclude<WorkspaceRole, 'OWNER'>;
    accepted_at: Date | string;
  }
  const res = await client.query<Row>('SELECT * FROM sp_accept_workspace_invitation($1)', [tokenHash]);
  const row = res.rows[0];
  return {
    invitationId: row.invitation_id,
    workspaceId: row.workspace_id,
    role: row.role,
    acceptedAt: toIsoString(row.accepted_at)
  };
}

export async function transferWorkspaceOwnership(
  client: PoolClient,
  workspaceId: string,
  newOwnerUserId: string
): Promise<void> {
  await client.query('SELECT sp_transfer_workspace_ownership($1, $2)', [
    workspaceId,
    newOwnerUserId
  ]);
}

export async function softDeleteProject(
  client: PoolClient,
  projectId: string
): Promise<SoftDeletedProjectResult> {
  interface Row extends QueryResultRow {
    deleted: boolean;
    project_id: string;
    ownership_scope: 'personal' | 'workspace' | null;
    workspace_id: string | null;
  }
  const res = await client.query<Row>('SELECT * FROM sp_soft_delete_project($1)', [projectId]);
  const row = res.rows[0];
  return {
    deleted: Boolean(row?.deleted),
    projectId: row?.project_id ?? projectId,
    ownershipScope: row?.ownership_scope ?? null,
    workspaceId: row?.workspace_id ?? null
  };
}

export async function listMyPendingWorkspaceInvitations(
  client: PoolClient
): Promise<MyPendingWorkspaceInvitation[]> {
  interface Row extends QueryResultRow {
    invitation_id: string;
    workspace_id: string;
    workspace_name: string;
    role: Exclude<WorkspaceRole, 'OWNER'>;
    expires_at: Date | string;
    created_at: Date | string;
  }
  const res = await client.query<Row>('SELECT * FROM sp_list_my_workspace_invitations()');
  return res.rows.map((r) => ({
    invitationId: r.invitation_id,
    workspaceId: r.workspace_id,
    workspaceName: r.workspace_name,
    role: r.role,
    expiresAt: toIsoString(r.expires_at),
    createdAt: toIsoString(r.created_at)
  }));
}
