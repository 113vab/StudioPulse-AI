import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiClientError,
  authApi,
  invitationsApi,
  projectsApi,
  workspacesApi,
  type AuditLogEventSummary,
  type InspectedInvitation,
  type ProjectSummary,
  type WorkspaceInvitationSummary,
  type WorkspaceMemberSummary,
  type WorkspaceRole
} from '../../lib/apiClient';
import { usePlatform } from '../../context/PlatformContext';
import {
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  FolderGit2,
  KeyRound,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  ScrollText,
  Shield,
  ShieldAlert,
  Trash2,
  UserPlus,
  Users
} from 'lucide-react';

interface WorkspacePlatformPageProps {
  initialInviteToken?: string;
  onInviteLoaded?: () => void;
  onOpenProjectWorkspace?: (project: ProjectSummary) => void;
}

export const WorkspacePlatformPage: React.FC<WorkspacePlatformPageProps> = ({
  initialInviteToken, onInviteLoaded, onOpenProjectWorkspace
}) => {
  const {
    user,
    session,
    workspaces,
    activeWorkspaceId,
    activeWorkspace,
    projects,
    activeProjectId,
    pendingInvitations,
    setActiveWorkspaceId,
    setActiveProjectId,
    refreshAuth,
    refreshTenantData
  } = usePlatform();

  const [tab, setTab] = useState<'overview' | 'members' | 'invitations' | 'audit' | 'account'>(initialInviteToken ? 'invitations' : 'overview');
  const [members, setMembers] = useState<WorkspaceMemberSummary[]>([]);
  const [wsInvites, setWsInvites] = useState<WorkspaceInvitationSummary[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditLogEventSummary[]>([]);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Workspace create & rename state
  const [newWsName, setNewWsName] = useState('');
  const [renameWsName, setRenameWsName] = useState('');

  // Project create state
  const [newProjName, setNewProjName] = useState('');
  const [newProjScopeOverride, setNewProjScopeOverride] = useState<'personal' | 'workspace' | null>(null);
  const [newProjDesc, setNewProjDesc] = useState('');
  const defaultProjScope: 'personal' | 'workspace' =
    activeWorkspace?.workspaceType === 'shared' &&
    (activeWorkspace.role === 'OWNER' || activeWorkspace.role === 'ADMIN')
      ? 'workspace'
      : 'personal';
  const newProjScope: 'personal' | 'workspace' =
    activeWorkspace?.workspaceType === 'shared' &&
    (activeWorkspace.role === 'OWNER' || activeWorkspace.role === 'ADMIN')
      ? (newProjScopeOverride ?? defaultProjScope)
      : 'personal';

  // Invite create state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Exclude<WorkspaceRole, 'OWNER'>>('ANALYST');

  // Token inspect / accept state
  const [inviteToken, setInviteToken] = useState(initialInviteToken ?? '');
  useEffect(() => {
    if (initialInviteToken) onInviteLoaded?.();
  }, [initialInviteToken, onInviteLoaded]);
  const [inspectedInvite, setInspectedInvite] = useState<InspectedInvitation | null>(null);

  // Ownership transfer state
  const [transferTargetId, setTransferTargetId] = useState('');

  // Email verification resend / confirm state
  const [verifyTokenInput, setVerifyTokenInput] = useState('');

  const clearFeedback = () => {
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const loadWorkspaceDetails = useCallback(async () => {
    if (!activeWorkspace) {
      setMembers([]);
      setWsInvites([]);
      setAuditEvents([]);
      return;
    }
    setRenameWsName(activeWorkspace.name);

    try {
      const mRes = await workspacesApi.listMembers(activeWorkspace.id);
      setMembers(mRes.members ?? []);
    } catch {
      setMembers([]);
    }

    if (activeWorkspace.role === 'OWNER' || activeWorkspace.role === 'ADMIN') {
      try {
        const [invRes, audRes] = await Promise.all([
          workspacesApi.listInvitations(activeWorkspace.id),
          workspacesApi.listAuditLogs(activeWorkspace.id)
        ]);
        setWsInvites(invRes.invitations ?? []);
        setAuditEvents(audRes.events ?? []);
      } catch {
        setWsInvites([]);
        setAuditEvents([]);
      }
    } else {
      setWsInvites([]);
      setAuditEvents([]);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    void loadWorkspaceDetails();
  }, [loadWorkspaceDetails]);

  const handleAction = async (fn: () => Promise<void>) => {
    clearFeedback();
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Operation failed unexpectedly.');
    } finally {
      setBusy(false);
    }
  };

  if (!user) {
    return (
      <div className="p-8 surface-card text-center space-y-3">
        <ShieldAlert className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h2 className="text-lg font-display font-bold text-[#F5F1E8]">
          Authentication Required
        </h2>
        <p className="text-xs text-[#A7A29A] max-w-md mx-auto">
          Sign in with your StudioPulse account to create workspaces, collaborate with team members,
          and manage private or shared projects.
        </p>
      </div>
    );
  }

  const isOwner = activeWorkspace?.role === 'OWNER';
  const isOwnerOrAdmin = activeWorkspace?.role === 'OWNER' || activeWorkspace?.role === 'ADMIN';
  const canCreateWorkspaceProject =
    activeWorkspace?.workspaceType === 'shared' && isOwnerOrAdmin;
  const visibleProjects = projects.filter((p) =>
    activeWorkspace?.workspaceType === 'shared'
      ? p.workspaceId === activeWorkspace.id
      : p.ownershipScope === 'personal'
  );

  return (
    <div className="space-y-6 pb-16 font-sans text-[#F5F1E8]">
      {/* Header Banner */}
      <section className="p-6 sm:p-7 rounded-2xl border border-[#292929] bg-[#0C0C0C] relative overflow-hidden shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]" />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase">
              MULTI-TENANT WORKSPACE &amp; PROJECT PLATFORM
            </span>
            <h1 className="text-3xl font-display font-bold text-[#F5F1E8]">
              {activeWorkspace ? activeWorkspace.name : 'Workspaces & Collaboration'}
            </h1>
            <p className="text-xs text-[#A7A29A]">
              Signed in as <strong className="text-[#F5F1E8]">{user.displayName}</strong> ({user.email})
              {' • '}
              <span className={user.emailVerified ? 'text-[#3FAF7A]' : 'text-[#C8953D]'}>
                {user.emailVerified ? 'Verified Email' : 'Email Verification Pending'}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Active workspace"
              value={activeWorkspaceId ?? ''}
              onChange={(e) => setActiveWorkspaceId(e.target.value || null)}
              className="bg-[#111111] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.workspaceType.toUpperCase()} • {ws.role})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() =>
                handleAction(async () => {
                  await refreshTenantData(activeWorkspaceId);
                  await loadWorkspaceDetails();
                  setStatusMsg('Workspace and project state refreshed from PostgreSQL.');
                })
              }
              disabled={busy}
              className="px-3 py-2 rounded-lg bg-[#161616] border border-[#292929] hover:border-[#C8A45D] text-xs flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#C8A45D]" />
              <span>Sync</span>
            </button>
          </div>
        </div>
      </section>

      {!user.emailVerified && (
        <div className="p-4 rounded-xl bg-[#181412] border border-[#C8953D]/50 text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Mail className="w-4 h-4 text-[#C8953D] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-[#F5F1E8]">Email verification required for shared invites &amp; ownership transfer</p>
              <p className="text-[#A7A29A] mt-0.5">
                You can browse your personal workspace now; verify your email in the Account &amp; Sessions tab before accepting invitations.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTab('account')}
            className="px-3 py-1.5 rounded-lg bg-[#C8A45D] text-[#070707] font-bold text-xs"
          >
            Verify Email →
          </button>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="p-3.5 rounded-xl bg-[#351416] border border-[#C84A4A] text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#C84A4A] shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-xl bg-[#11261C] border border-[#3FAF7A]/60 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#3FAF7A] shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#292929] pb-3 text-xs font-mono">
        {(
          [
            ['overview', 'Projects & Workspaces', FolderGit2],
            ['members', `Members (${members.length})`, Users],
            ['invitations', `Invitations (${pendingInvitations.length + wsInvites.length})`, UserPlus],
            ['audit', 'Audit Logs', ScrollText],
            ['account', 'Account & Sessions', KeyRound]
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              clearFeedback();
              setTab(id);
            }}
            className={`px-3.5 py-2 rounded-lg border flex items-center gap-2 transition ${
              tab === id
                ? 'bg-[#181412] border-[#C8A45D] text-[#E1C27A] font-semibold'
                : 'bg-[#111111] border-[#292929] text-[#A7A29A] hover:text-[#F5F1E8]'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Tab 1: Projects & Workspaces */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Workspace Directory & Create */}
          <div className="lg:col-span-5 space-y-5">
            <div className="surface-card p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#292929] pb-3">
                <h2 className="text-sm font-bold flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-[#C8A45D]" />
                  <span>Create Shared Workspace</span>
                </h2>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  placeholder="e.g., Streaming Reliability Team"
                  className="flex-1 bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
                <button
                  type="button"
                  disabled={busy || newWsName.trim().length < 2}
                  onClick={() =>
                    handleAction(async () => {
                      const created = await workspacesApi.create({ name: newWsName.trim() });
                      setNewWsName('');
                      await refreshTenantData(created.workspace.id);
                      setStatusMsg(`Created shared workspace "${created.workspace.name}".`);
                    })
                  }
                  className="px-3.5 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create</span>
                </button>
              </div>
            </div>

            {activeWorkspace && (
              <div className="surface-card p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-[#292929] pb-3">
                  <h2 className="text-sm font-bold flex items-center gap-2">
                    <Shield className="w-4 h-4 text-[#C8A45D]" />
                    <span>Workspace Settings</span>
                  </h2>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#181412] border border-[#C8A45D]/40 text-[#E1C27A]">
                    {activeWorkspace.role}
                  </span>
                </div>

                <div className="text-xs font-mono space-y-1.5 text-[#A7A29A]">
                  <div>Slug: <span className="text-[#F5F1E8]">{activeWorkspace.slug}</span></div>
                  <div>Type: <span className="text-[#F5F1E8]">{activeWorkspace.workspaceType}</span> (immutable)</div>
                </div>

                {isOwnerOrAdmin && (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={renameWsName}
                      onChange={(e) => setRenameWsName(e.target.value)}
                      className="flex-1 bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                    />
                    <button
                      type="button"
                      disabled={busy || renameWsName.trim().length < 2}
                      onClick={() =>
                        handleAction(async () => {
                          const res = await workspacesApi.update(activeWorkspace.id, {
                            name: renameWsName.trim()
                          });
                          await refreshTenantData(activeWorkspace.id);
                          setStatusMsg(`Updated workspace name to "${res.workspace.name}".`);
                        })
                      }
                      className="px-3 py-2 rounded-lg bg-[#161616] border border-[#292929] hover:border-[#C8A45D] text-xs font-semibold"
                    >
                      Rename
                    </button>
                  </div>
                )}

                {activeWorkspace.workspaceType === 'shared' && !isOwner && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      handleAction(async () => {
                        await workspacesApi.leave(activeWorkspace.id);
                        await refreshTenantData(null);
                        setStatusMsg(`Left workspace "${activeWorkspace.name}".`);
                      })
                    }
                    className="w-full py-2 rounded-lg bg-[#351416] border border-[#9E2F2F]/60 hover:border-[#C84A4A] text-xs font-semibold text-[#F5F1E8] flex items-center justify-center gap-2"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Leave Workspace</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right: Project Creation & List */}
          <div className="lg:col-span-7 space-y-5">
            <div className="surface-card p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#292929] pb-3">
                <h2 className="text-sm font-bold flex items-center gap-2">
                  <Plus className="w-4 h-4 text-[#C8A45D]" />
                  <span>Create Project</span>
                </h2>
                <span className="text-[10px] font-mono text-[#A7A29A]">
                  Shared creation: OWNER / ADMIN only
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder="Project name (e.g., Q1 Churn Investigation)"
                  className="bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
                <select
                  value={newProjScope}
                  onChange={(e) => setNewProjScopeOverride(e.target.value as 'personal' | 'workspace')}
                  className="bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                >
                  <option value="personal">Private Personal Project</option>
                  {canCreateWorkspaceProject && (
                    <option value="workspace">
                      Shared Workspace Project ({activeWorkspace?.name})
                    </option>
                  )}
                </select>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={newProjDesc}
                  onChange={(e) => setNewProjDesc(e.target.value)}
                  placeholder="Optional description..."
                  className="flex-1 bg-[#0D0D0D] border border-[#292929] focus:border-[#C8A45D] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] outline-none"
                />
                <button
                  type="button"
                  disabled={busy || newProjName.trim().length < 2}
                  onClick={() =>
                    handleAction(async () => {
                      const created = await projectsApi.create({
                        ownershipScope: newProjScope,
                        workspaceId:
                          newProjScope === 'workspace' && activeWorkspace
                            ? activeWorkspace.id
                            : undefined,
                        visibility: newProjScope === 'personal' ? 'private' : 'workspace',
                        name: newProjName.trim(),
                        description: newProjDesc.trim() || undefined
                      });
                      setNewProjName('');
                      setNewProjDesc('');
                      await refreshTenantData(activeWorkspaceId);
                      setActiveProjectId(created.project.id);
                      setStatusMsg(`Created project "${created.project.name}".`);
                    })
                  }
                  className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs"
                >
                  Create Project
                </button>
              </div>
            </div>

            <div className="surface-card p-5 space-y-3">
              <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
                Accessible Projects ({visibleProjects.length})
              </h2>

              {visibleProjects.length === 0 ? (
                <p className="text-xs text-[#A7A29A] py-4">
                  No projects in this view yet. Create one above to organize datasets, videos, and investigations.
                </p>
              ) : (
                <div className="space-y-3">
                  {visibleProjects.map((proj) => {
                    const isSelected = proj.id === activeProjectId;
                    const canManage = proj.effectiveRole === 'OWNER' || proj.effectiveRole === 'ADMIN';
                    const canDelete = proj.effectiveRole === 'OWNER';
                    return (
                      <div
                        key={proj.id}
                        className={`p-4 rounded-xl border transition flex flex-wrap items-center justify-between gap-3 ${
                          isSelected
                            ? 'bg-[#181412] border-[#C8A45D]/70'
                            : 'bg-[#0D0D0D] border-[#292929]'
                        }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setActiveProjectId(proj.id);
                                onOpenProjectWorkspace?.(proj);
                              }}
                              className="text-sm font-bold text-[#F5F1E8] hover:text-[#C8A45D] text-left"
                            >
                              {proj.name}
                            </button>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#161616] border border-[#292929] text-[#A7A29A]">
                              {proj.ownershipScope.toUpperCase()} • {proj.visibility.toUpperCase()}
                            </span>
                            <span
                              className={`text-[10px] font-mono px-2 py-0.5 rounded ${
                                proj.status === 'active'
                                  ? 'bg-[#11261C] text-[#3FAF7A]'
                                  : 'bg-[#292929] text-[#A7A29A]'
                              }`}
                            >
                              {proj.status}
                            </span>
                          </div>
                          {proj.description && (
                            <p className="text-xs text-[#A7A29A]">{proj.description}</p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveProjectId(proj.id);
                              onOpenProjectWorkspace?.(proj);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#C8A45D] text-[#070707] font-semibold"
                          >
                            {isSelected ? 'Active' : 'Select'}
                          </button>

                          {canManage && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleAction(async () => {
                                  await projectsApi.archive(proj.id, proj.status === 'active');
                                  await refreshTenantData(activeWorkspaceId);
                                  setStatusMsg(
                                    proj.status === 'active'
                                      ? `Archived "${proj.name}".`
                                      : `Restored "${proj.name}".`
                                  );
                                })
                              }
                              className="p-2 rounded-lg bg-[#161616] border border-[#292929] hover:border-[#C8A45D]"
                              title={proj.status === 'active' ? 'Archive project' : 'Restore project'}
                            >
                              <Archive className="w-3.5 h-3.5 text-[#A7A29A]" />
                            </button>
                          )}

                          {canDelete && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                handleAction(async () => {
                                  await projectsApi.remove(proj.id);
                                  await refreshTenantData(activeWorkspaceId);
                                  setStatusMsg(`Soft-deleted project "${proj.name}".`);
                                })
                              }
                              className="p-2 rounded-lg bg-[#351416] border border-[#9E2F2F]/50 hover:border-[#C84A4A]"
                              title="Soft-delete project (OWNER only)"
                            >
                              <Trash2 className="w-3.5 h-3.5 text-[#C84A4A]" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Members & Ownership Transfer */}
      {tab === 'members' && activeWorkspace && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 surface-card p-5 space-y-4">
            <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
              Workspace Members ({members.length})
            </h2>
            <div className="space-y-2.5">
              {members.map((m) => {
                const canChangeRole =
                  activeWorkspace.workspaceType === 'shared' &&
                  m.role !== 'OWNER' &&
                  ((isOwner && true) ||
                    (activeWorkspace.role === 'ADMIN' &&
                      m.role !== 'ADMIN'));
                const canRemove =
                  activeWorkspace.workspaceType === 'shared' &&
                  m.userId !== user.userId &&
                  ((isOwner && m.role !== 'OWNER') ||
                    (activeWorkspace.role === 'ADMIN' &&
                      (m.role === 'ANALYST' || m.role === 'VIEWER')));
                return (
                  <div
                    key={m.userId}
                    className="p-3.5 rounded-xl bg-[#0D0D0D] border border-[#292929] flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-bold text-[#F5F1E8] flex items-center gap-2">
                        <span>{m.displayName}</span>
                        {m.userId === user.userId && (
                          <span className="text-[10px] font-mono text-[#C8A45D]">(You)</span>
                        )}
                        <span
                          className={`text-[10px] font-mono ${
                            m.emailVerified ? 'text-[#3FAF7A]' : 'text-[#C8953D]'
                          }`}
                        >
                          {m.emailVerified ? 'verified' : 'unverified'}
                        </span>
                      </div>
                      <div className="text-[#A7A29A] font-mono">{m.email}</div>
                    </div>

                    <div className="flex items-center gap-2">
                      {canChangeRole ? (
                        <select
                          aria-label={`Role for ${m.displayName}`}
                          value={m.role}
                          disabled={busy}
                          onChange={(e) =>
                            handleAction(async () => {
                              await workspacesApi.updateMemberRole(
                                activeWorkspace.id,
                                m.userId,
                                e.target.value as Exclude<WorkspaceRole, 'OWNER'>
                              );
                              await loadWorkspaceDetails();
                              setStatusMsg(`Updated role for ${m.displayName}.`);
                            })
                          }
                          className="bg-[#161616] border border-[#292929] rounded-lg px-2.5 py-1.5 text-xs font-mono text-[#F5F1E8]"
                        >
                          {isOwner && <option value="ADMIN">ADMIN</option>}
                          <option value="ANALYST">ANALYST</option>
                          <option value="VIEWER">VIEWER</option>
                        </select>
                      ) : (
                        <span className="px-2.5 py-1 rounded bg-[#161616] border border-[#292929] font-mono text-[#E1C27A]">
                          {m.role}
                        </span>
                      )}

                      {canRemove && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            handleAction(async () => {
                              await workspacesApi.removeMember(activeWorkspace.id, m.userId);
                              await loadWorkspaceDetails();
                              setStatusMsg(`Removed ${m.displayName} from workspace.`);
                            })
                          }
                          className="p-2 rounded-lg bg-[#351416] border border-[#9E2F2F]/50 hover:border-[#C84A4A]"
                          title="Remove member"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-[#C84A4A]" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-4 surface-card p-5 space-y-4">
            <h2 className="text-sm font-bold border-b border-[#292929] pb-3 flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-[#C8A45D]" />
              <span>Transfer Ownership</span>
            </h2>
            <p className="text-xs text-[#A7A29A] leading-relaxed">
              Shared workspace ownership may be transferred atomically only to an existing, active,
              email-verified member. The current owner becomes ADMIN.
            </p>
            {isOwner && activeWorkspace.workspaceType === 'shared' ? (
              <div className="space-y-3">
                <select
                  value={transferTargetId}
                  onChange={(e) => setTransferTargetId(e.target.value)}
                  className="w-full bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2 text-xs text-[#F5F1E8]"
                >
                  <option value="">Select eligible verified member...</option>
                  {members
                    .filter((m) => m.userId !== user.userId && m.emailVerified)
                    .map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.displayName} ({m.role})
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  disabled={busy || !transferTargetId}
                  onClick={() =>
                    handleAction(async () => {
                      await workspacesApi.transferOwnership(activeWorkspace.id, transferTargetId);
                      setTransferTargetId('');
                      await refreshTenantData(activeWorkspace.id);
                      await loadWorkspaceDetails();
                      setStatusMsg('Ownership transferred atomically.');
                    })
                  }
                  className="w-full py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs"
                >
                  Transfer Ownership
                </button>
              </div>
            ) : (
              <p className="text-[11px] font-mono text-[#6F6A63]">
                {activeWorkspace.workspaceType === 'personal'
                  ? 'Personal workspaces cannot transfer ownership.'
                  : 'Only the workspace OWNER can initiate ownership transfer.'}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Invitations */}
      {tab === 'invitations' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 space-y-5">
            {activeWorkspace && activeWorkspace.workspaceType === 'shared' && isOwnerOrAdmin && (
              <div className="surface-card p-5 space-y-4">
                <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
                  Invite Member to {activeWorkspace.name}
                </h2>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="teammate@company.com"
                    className="flex-1 min-w-[180px] bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2 text-xs text-[#F5F1E8]"
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) =>
                      setInviteRole(e.target.value as Exclude<WorkspaceRole, 'OWNER'>)
                    }
                    className="bg-[#0D0D0D] border border-[#292929] rounded-lg px-2.5 py-2 text-xs font-mono text-[#F5F1E8]"
                  >
                    {isOwner && <option value="ADMIN">ADMIN</option>}
                    <option value="ANALYST">ANALYST</option>
                    <option value="VIEWER">VIEWER</option>
                  </select>
                  <button
                    type="button"
                    disabled={busy || !inviteEmail.includes('@')}
                    onClick={() =>
                      handleAction(async () => {
                        const res = await workspacesApi.createInvitation(activeWorkspace.id, {
                          email: inviteEmail.trim(),
                          role: inviteRole
                        });
                        setInviteEmail('');
                        await loadWorkspaceDetails();
                        setStatusMsg(`Invitation dispatched to ${res.invitation.email}.`);
                      })
                    }
                    className="px-4 py-2 rounded-lg bg-[#C8A45D] text-[#070707] font-bold text-xs"
                  >
                    Send Invite
                  </button>
                </div>

                {wsInvites.length > 0 && (
                  <div className="space-y-2 pt-2">
                    <h3 className="text-xs font-mono text-[#A7A29A] uppercase">
                      Workspace Invitations
                    </h3>
                    {wsInvites.map((inv) => (
                      <div
                        key={inv.id}
                        className="p-3 rounded-lg bg-[#0D0D0D] border border-[#292929] flex items-center justify-between text-xs"
                      >
                        <div>
                          <div className="font-semibold">{inv.email}</div>
                          <div className="text-[11px] font-mono text-[#A7A29A]">
                            {inv.role} •{' '}
                            {inv.acceptedAt
                              ? 'Accepted'
                              : inv.revokedAt
                                ? 'Revoked'
                                : `Expires ${new Date(inv.expiresAt).toLocaleDateString()}`}
                          </div>
                        </div>
                        {!inv.acceptedAt && !inv.revokedAt && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              handleAction(async () => {
                                await workspacesApi.revokeInvitation(activeWorkspace.id, inv.id);
                                await loadWorkspaceDetails();
                                setStatusMsg(`Revoked invitation for ${inv.email}.`);
                              })
                            }
                            className="px-2.5 py-1 rounded bg-[#351416] border border-[#9E2F2F]/50 text-[#C84A4A] text-[11px] font-mono"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="lg:col-span-6 space-y-5">
            <div className="surface-card p-5 space-y-4">
              <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
                Pending Invitations for {user.email}
              </h2>
              {pendingInvitations.length === 0 ? (
                <p className="text-xs text-[#A7A29A]">No pending invitations for your account.</p>
              ) : (
                <div className="space-y-2">
                  {pendingInvitations.map((inv) => (
                    <div
                      key={inv.invitationId}
                      className="p-3 rounded-lg bg-[#0D0D0D] border border-[#292929] text-xs flex justify-between items-center"
                    >
                      <div>
                        <div className="font-bold text-[#F5F1E8]">{inv.workspaceName}</div>
                        <div className="text-[11px] font-mono text-[#A7A29A]">
                          Role: {inv.role} • Expires {new Date(inv.expiresAt).toLocaleDateString()}
                        </div>
                      </div>
                      <span className="text-[10px] font-mono text-[#C8A45D]">
                        Use emailed token below to accept
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="pt-2 border-t border-[#292929] space-y-3">
                <h3 className="text-xs font-mono text-[#A7A29A] uppercase">
                  Inspect &amp; Accept Emailed Invitation Token
                </h3>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={inviteToken}
                    onChange={(e) => setInviteToken(e.target.value)}
                    placeholder="Paste invitation token from email"
                    className="flex-1 bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2 text-xs font-mono text-[#F5F1E8]"
                  />
                  <button
                    type="button"
                    disabled={busy || inviteToken.trim().length < 20}
                    onClick={() =>
                      handleAction(async () => {
                        const res = await invitationsApi.inspect(inviteToken.trim());
                        setInspectedInvite(res.invitation);
                      })
                    }
                    className="px-3 py-2 rounded-lg bg-[#161616] border border-[#292929] hover:border-[#C8A45D] text-xs"
                  >
                    Inspect
                  </button>
                </div>

                {inspectedInvite && (
                  <div className="p-3.5 rounded-xl bg-[#161616] border border-[#C8A45D]/40 space-y-2 text-xs">
                    <div className="font-bold text-[#F5F1E8]">
                      Workspace: {inspectedInvite.workspaceName} ({inspectedInvite.role})
                    </div>
                    <div className="text-[#A7A29A] font-mono">
                      Status: {inspectedInvite.isValid ? 'Valid & Ready' : 'Expired / Inactive'}
                    </div>
                    <button
                      type="button"
                      disabled={busy || !inspectedInvite.isValid || inspectedInvite.requiresEmailVerification}
                      onClick={() =>
                        handleAction(async () => {
                          const acc = await invitationsApi.accept(inviteToken.trim());
                          setInviteToken('');
                          setInspectedInvite(null);
                          await refreshTenantData(acc.workspaceId);
                          setStatusMsg(`Joined workspace with role ${acc.role}.`);
                        })
                      }
                      className="px-4 py-2 rounded-lg bg-[#3FAF7A] hover:bg-[#4cc68e] disabled:opacity-50 text-[#070707] font-bold text-xs"
                    >
                      {inspectedInvite.requiresEmailVerification
                        ? 'Verify Email First to Accept'
                        : 'Accept Invitation'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: Audit Logs */}
      {tab === 'audit' && (
        <div className="surface-card p-5 space-y-4">
          <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
            Workspace Security &amp; Audit Events
          </h2>
          {!isOwnerOrAdmin ? (
            <p className="text-xs text-[#A7A29A]">
              Only workspace OWNER or ADMIN roles may inspect workspace security audit trails.
            </p>
          ) : auditEvents.length === 0 ? (
            <p className="text-xs text-[#A7A29A]">No audit events recorded for this workspace yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono border-collapse">
                <thead>
                  <tr className="border-b border-[#292929] text-[#A7A29A]">
                    <th className="py-2 pr-4">Timestamp</th>
                    <th className="py-2 pr-4">Action</th>
                    <th className="py-2 pr-4">Resource</th>
                    <th className="py-2 pr-4">Outcome</th>
                    <th className="py-2">Correlation ID</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.map((ev) => (
                    <tr key={ev.id} className="border-b border-[#1A1A1A] text-[#F5F1E8]">
                      <td className="py-2 pr-4 text-[#A7A29A]">
                        {new Date(ev.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-4 text-[#E1C27A]">{ev.action}</td>
                      <td className="py-2 pr-4">{ev.resourceType}</td>
                      <td className="py-2 pr-4 text-[#3FAF7A]">{ev.outcome}</td>
                      <td className="py-2 text-[#6F6A63]">{ev.correlationId || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 5: Account & Sessions */}
      {tab === 'account' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="surface-card p-5 space-y-4">
            <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
              Email Verification &amp; Identity
            </h2>
            <div className="text-xs font-mono space-y-2 text-[#A7A29A]">
              <div>User ID: <span className="text-[#F5F1E8]">{user.userId}</span></div>
              <div>Email: <span className="text-[#F5F1E8]">{user.email}</span></div>
              <div>
                Verified:{' '}
                <span className={user.emailVerified ? 'text-[#3FAF7A]' : 'text-[#C8953D]'}>
                  {String(user.emailVerified)}
                </span>
              </div>
            </div>

            {!user.emailVerified && (
              <div className="space-y-3 pt-2 border-t border-[#292929]">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    handleAction(async () => {
                      const res = await authApi.requestVerification();
                      setStatusMsg(res.message);
                    })
                  }
                  className="px-3.5 py-2 rounded-lg bg-[#161616] border border-[#292929] hover:border-[#C8A45D] text-xs font-semibold"
                >
                  Request Verification Token
                </button>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={verifyTokenInput}
                    onChange={(e) => setVerifyTokenInput(e.target.value)}
                    placeholder="Paste verification token"
                    className="flex-1 bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2 text-xs font-mono text-[#F5F1E8]"
                  />
                  <button
                    type="button"
                    disabled={busy || verifyTokenInput.trim().length < 20}
                    onClick={() =>
                      handleAction(async () => {
                        await authApi.confirmVerification(verifyTokenInput.trim());
                        setVerifyTokenInput('');
                        await refreshAuth();
                        setStatusMsg('Email address verified!');
                      })
                    }
                    className="px-4 py-2 rounded-lg bg-[#3FAF7A] text-[#070707] font-bold text-xs"
                  >
                    Verify
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="surface-card p-5 space-y-4">
            <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
              Active Session Security Controls
            </h2>
            {session && (
              <div className="text-xs font-mono space-y-1.5 text-[#A7A29A]">
                <div>Session ID: <span className="text-[#F5F1E8]">{session.sessionId}</span></div>
                <div>Idle Expiry: <span className="text-[#F5F1E8]">{new Date(session.expiresAt).toLocaleString()}</span></div>
                <div>Absolute Expiry: <span className="text-[#F5F1E8]">{new Date(session.absoluteExpiresAt).toLocaleString()}</span></div>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  handleAction(async () => {
                    const res = await authApi.revokeSessions({ mode: 'others' });
                    setStatusMsg(`Revoked ${res.revokedCount} other active session(s).`);
                  })
                }
                className="px-3.5 py-2 rounded-lg bg-[#161616] border border-[#292929] hover:border-[#C8A45D] text-xs font-semibold"
              >
                Revoke Other Sessions
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  handleAction(async () => {
                    await authApi.revokeSessions({ mode: 'all' });
                    await refreshAuth();
                  })
                }
                className="px-3.5 py-2 rounded-lg bg-[#351416] border border-[#9E2F2F] text-[#F5F1E8] text-xs font-semibold"
              >
                Revoke All Sessions &amp; Sign Out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
