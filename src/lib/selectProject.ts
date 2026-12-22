import type { ProjectSummary, WorkspaceSummary } from './apiClient.ts';

export function selectProject(
  projects: Pick<ProjectSummary, 'id' | 'status' | 'workspaceId' | 'ownershipScope'>[],
  workspace: Pick<WorkspaceSummary, 'id' | 'workspaceType'> | undefined,
  preferred?: string | null
): string | null {
  if (!workspace) return null;
  const matches = projects.filter(p => p.status === 'active' &&
    (workspace.workspaceType === 'personal'
      ? p.ownershipScope === 'personal'
      : p.ownershipScope === 'workspace' && p.workspaceId === workspace.id));
  return (matches.find(p => p.id === preferred) ?? matches[0])?.id ?? null;
}
