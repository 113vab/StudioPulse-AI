import React from 'react';
import type { FilterState } from '../../types';
import { usePlatform } from '../../context/PlatformContext';
import {
  Download,
  Search,
  Database,
  Building2,
  LogIn,
  LogOut
} from 'lucide-react';

interface HeaderProps {
  filters: FilterState;
  onFilterChange: (newFilters: FilterState) => void;
  onResetFilters: () => void;
  onOpenSessionModal: () => void;
  onOpenExportModal: () => void;
  onOpenMethodologyModal: () => void;
  onOpenDemoWalkthrough?: () => void;
  onOpenAuthPortal?: () => void;
  onOpenWorkspaces?: () => void;
  subtitle: string;
  title?: string;
  isLiveSimulating?: boolean;
  onToggleLiveSim?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  filters,
  onFilterChange,
  onOpenExportModal,
  onOpenAuthPortal,
  onOpenWorkspaces,
  subtitle,
  title
}) => {
  const { user, workspaces, activeWorkspaceId, activeProject, setActiveWorkspaceId, logout } =
    usePlatform();
  return (
    <header className="sticky top-0 z-30 bg-[#070707]/95 backdrop-blur-md border-b border-[#292929] px-6 py-3 space-y-0 select-none">
      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Left: Page Context Title & Subtitle */}
        <div>
          <h1 className="text-xs font-bold text-[#F5F1E8] uppercase tracking-wider">
            {title || 'Streaming Quality Intelligence'}
          </h1>
          <p className="text-[11px] text-[#A7A29A] mt-0.5">{subtitle}</p>
        </div>

        {/* Center & Right: Search, Dataset Metadata & Primary Actions */}
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {/* Global Search Input */}
          <div className="relative w-48 sm:w-64">
            <input
              type="text"
              placeholder="Search profiles, signals, metrics..."
              value={filters.searchQuery}
              onChange={(e) => onFilterChange({ ...filters, searchQuery: e.target.value })}
              className="w-full bg-[#101010] text-[#F5F1E8] text-xs pl-8 pr-3 py-1.5 rounded-lg border border-[#292929] focus:border-[#C8A45D] focus:outline-none placeholder-[#6F6A63] font-sans transition"
              aria-label="Search profiles, signals, metrics"
            />
            <Search className="w-3.5 h-3.5 text-[#A7A29A] absolute left-2.5 top-2 pointer-events-none" />
          </div>

          {/* Dataset Status Badge */}
          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#101010] border border-[#292929] text-xs font-mono">
            <Database className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span className="text-[#A7A29A]">ITU-T P.1203</span>
            <span className="text-[#292929]">•</span>
            <span className="text-[#3FAF7A] font-semibold">Dataset Loaded</span>
          </div>

          {/* Active Tenant Context / Auth CTA */}
          {user ? (
            <div className="flex items-center gap-2">
              {workspaces.length > 0 && (
                <select
                  aria-label="Header active workspace"
                  value={activeWorkspaceId ?? ''}
                  onChange={(e) => setActiveWorkspaceId(e.target.value || null)}
                  className="bg-[#101010] text-[#F5F1E8] text-xs px-2.5 py-1.5 rounded-lg border border-[#292929] focus:border-[#C8A45D] outline-none"
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name} ({ws.role})
                    </option>
                  ))}
                </select>
              )}
              {activeProject && (
                <button
                  type="button"
                  onClick={onOpenWorkspaces}
                  className="hidden xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161616] border border-[#292929] text-[11px] font-mono text-[#E1C27A]"
                >
                  <Building2 className="w-3 h-3 text-[#C8A45D]" />
                  <span className="max-w-[120px] truncate">{activeProject.name}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void logout()}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#111111] hover:bg-[#1A1A1A] border border-[#292929] text-[#A7A29A] hover:text-[#F5F1E8] text-xs"
                title={`Signed in as ${user.email}`}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Sign Out</span>
              </button>
            </div>
          ) : (
            onOpenAuthPortal && (
              <button
                type="button"
                onClick={onOpenAuthPortal}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#161616] hover:bg-[#1F1A15] border border-[#C8A45D]/40 text-[#E1C27A] font-semibold text-xs transition"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            )
          )}

          {/* Export Action */}
          <button
            onClick={onOpenExportModal}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-sm"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>
        </div>
      </div>
    </header>
  );
};
