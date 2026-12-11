import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  ApiClientError,
  authApi,
  invitationsApi,
  onSessionExpired,
  projectsApi,
  setInMemoryCsrfToken,
  workspacesApi,
  type AuthSessionSummary,
  type AuthUser,
  type PendingInvitationSummary,
  type ProjectSummary,
  type WorkspaceSummary
} from '../lib/apiClient';

interface PlatformContextValue {
  user: AuthUser | null;
  session: AuthSessionSummary | null;
  isAuthLoading: boolean;
  authBackendAvailable: boolean;
  sessionExpiredBanner: string | null;
  clearSessionExpiredBanner: () => void;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string | null;
  activeWorkspace: WorkspaceSummary | null;
  projects: ProjectSummary[];
  activeProjectId: string | null;
  activeProject: ProjectSummary | null;
  pendingInvitations: PendingInvitationSummary[];
  isTenantLoading: boolean;
  setActiveWorkspaceId: (workspaceId: string | null) => void;
  setActiveProjectId: (projectId: string | null) => void;
  refreshAuth: () => Promise<AuthUser | null>;
  refreshTenantData: (overrideWorkspaceId?: string | null) => Promise<void>;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (input: { email: string; password: string; displayName: string }) => Promise<{
    registered: boolean;
    verificationRequired: boolean;
  }>;
  logout: () => Promise<void>;
  dismissSession: () => void;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

export const PlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [session, setSession] = useState<AuthSessionSummary | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(true);
  const [authBackendAvailable, setAuthBackendAvailable] = useState<boolean>(true);
  const [sessionExpiredBanner, setSessionExpiredBanner] = useState<string | null>(null);

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectIdState] = useState<string | null>(null);
  const [pendingInvitations, setPendingInvitations] = useState<PendingInvitationSummary[]>([]);
  const [isTenantLoading, setIsTenantLoading] = useState<boolean>(false);

  const resetTenantState = useCallback(() => {
    setUser(null);
    setSession(null);
    setWorkspaces([]);
    setActiveWorkspaceIdState(null);
    setProjects([]);
    setActiveProjectIdState(null);
    setPendingInvitations([]);
    setInMemoryCsrfToken(null);
  }, []);

  useEffect(() => {
    onSessionExpired(() => {
      resetTenantState();
      setSessionExpiredBanner(
        'Your authenticated session expired or was revoked. Please sign in again to access private workspaces.'
      );
    });
    return () => onSessionExpired(null);
  }, [resetTenantState]);

  const refreshTenantData = useCallback(
    async (overrideWorkspaceId?: string | null) => {
      setIsTenantLoading(true);
      try {
        const [wsRes, projRes, invRes] = await Promise.all([
          workspacesApi.list(),
          projectsApi.list({ includeArchived: true }),
          invitationsApi.listPending()
        ]);

        const nextWorkspaces = wsRes.workspaces ?? [];
        const nextProjects = projRes.projects ?? [];
        setWorkspaces(nextWorkspaces);
        setProjects(nextProjects);
        setPendingInvitations(invRes.invitations ?? []);

        const preferredWs =
          overrideWorkspaceId !== undefined ? overrideWorkspaceId : activeWorkspaceId;
        const resolvedWs =
          nextWorkspaces.find((w) => w.id === preferredWs)?.id ??
          nextWorkspaces.find((w) => w.workspaceType === 'personal')?.id ??
          nextWorkspaces[0]?.id ??
          null;
        setActiveWorkspaceIdState(resolvedWs);

        const resolvedProj =
          nextProjects.find((p) => p.id === activeProjectId)?.id ??
          nextProjects.find((p) => p.workspaceId === resolvedWs && p.status === 'active')?.id ??
          nextProjects.find((p) => p.ownershipScope === 'personal' && p.status === 'active')?.id ??
          nextProjects[0]?.id ??
          null;
        setActiveProjectIdState(resolvedProj);
      } finally {
        setIsTenantLoading(false);
      }
    },
    [activeProjectId, activeWorkspaceId]
  );

  const refreshAuth = useCallback(async (): Promise<AuthUser | null> => {
    setIsAuthLoading(true);
    try {
      const me = await authApi.me();
      setAuthBackendAvailable(true);
      setUser(me.user);
      setSession(me.session);
      setSessionExpiredBanner(null);
      await refreshTenantData();
      return me.user;
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 503) {
        setAuthBackendAvailable(false);
      } else {
        setAuthBackendAvailable(true);
      }
      resetTenantState();
      return null;
    } finally {
      setIsAuthLoading(false);
    }
  }, [refreshTenantData, resetTenantState]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const login = useCallback(
    async (email: string, password: string): Promise<AuthUser> => {
      const res = await authApi.login({ email, password });
      setAuthBackendAvailable(true);
      setUser(res.user);
      setSession(res.session);
      setSessionExpiredBanner(null);
      await refreshTenantData();
      return res.user;
    },
    [refreshTenantData]
  );

  const register = useCallback(
    async (input: { email: string; password: string; displayName: string }) => {
      const res = await authApi.register(input);
      return {
        registered: res.registered,
        verificationRequired: res.verificationRequired
      };
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      resetTenantState();
    }
  }, [resetTenantState]);

  const setActiveWorkspaceId = useCallback(
    (workspaceId: string | null) => {
      setActiveWorkspaceIdState(workspaceId);
      if (workspaceId) {
        const wsProj = projects.find(
          (p) => p.workspaceId === workspaceId && p.status === 'active'
        );
        if (wsProj) {
          setActiveProjectIdState(wsProj.id);
        }
      }
    },
    [projects]
  );

  const setActiveProjectId = useCallback((projectId: string | null) => {
    setActiveProjectIdState(projectId);
  }, []);

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  return (
    <PlatformContext.Provider
      value={{
        user,
        session,
        isAuthLoading,
        authBackendAvailable,
        sessionExpiredBanner,
        clearSessionExpiredBanner: () => setSessionExpiredBanner(null),
        workspaces,
        activeWorkspaceId,
        activeWorkspace,
        projects,
        activeProjectId,
        activeProject,
        pendingInvitations,
        isTenantLoading,
        setActiveWorkspaceId,
        setActiveProjectId,
        refreshAuth,
        refreshTenantData,
        login,
        register,
        logout,
        dismissSession: resetTenantState
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
};

export function usePlatform(): PlatformContextValue {
  const ctx = useContext(PlatformContext);
  if (!ctx) {
    throw new Error('usePlatform must be used within a PlatformProvider');
  }
  return ctx;
}
