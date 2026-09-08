import React, { useState } from 'react';
import type { FilterState, ViewingContext } from '../../types';
import { DATASET_METADATA } from '../../data/mockData';
import {
  Filter,
  RotateCcw,
  Download,
  Terminal,
  Search,
  Database,
  BookOpen,
  SlidersHorizontal,
  Sparkles
} from 'lucide-react';

interface HeaderProps {
  filters: FilterState;
  onFilterChange: (newFilters: FilterState) => void;
  onResetFilters: () => void;
  onOpenSessionModal: () => void;
  onOpenExportModal: () => void;
  onOpenMethodologyModal: () => void;
  onOpenDemoWalkthrough?: () => void;
  subtitle: string;
  title?: string;
  isLiveSimulating?: boolean;
  onToggleLiveSim?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  filters,
  onFilterChange,
  onResetFilters,
  onOpenSessionModal,
  onOpenExportModal,
  onOpenMethodologyModal,
  onOpenDemoWalkthrough,
  subtitle,
  title,
  isLiveSimulating,
  onToggleLiveSim
}) => {
  const [showFilterBar, setShowFilterBar] = useState(false);

  const isAnyFilterActive =
    filters.context !== 'All' ||
    filters.resolution !== 'All' ||
    filters.stallCondition !== 'All' ||
    filters.searchQuery !== '';

  const contexts: (ViewingContext | 'All')[] = ['All', 'Mobile', 'PC'];
  const resolutions = ['All', '480p', '720p', '1080p', '4K (2160p)'];
  const stallConditions = ['All', 'No Stalls', 'Moderate Stalls', 'Heavy Stalls'];

  return (
    <header className="sticky top-0 z-30 bg-[#0d1322]/95 backdrop-blur-md border-b border-slate-800/80 px-6 py-3.5 space-y-3 select-none">
      {/* 1. Global Workspace Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Left: Product & Current Page Identity */}
        <div className="flex items-center gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="font-heading font-extrabold text-xl text-white tracking-tight">
                StudioPulse <span className="text-indigo-400">AI</span>
              </span>
              <span className="text-slate-600 font-light">|</span>
              <h1 className="text-sm font-semibold text-slate-200">
                {title || 'Streaming Quality Intelligence'}
              </h1>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">{subtitle}</p>
          </div>
        </div>

        {/* Center: Dataset Status Badge */}
        <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800 text-xs">
          <Database className="w-3.5 h-3.5 text-indigo-400" />
          <span className="text-slate-400">Status:</span>
          <span className="text-teal-400 font-bold tracking-wider font-mono">
            Research Dataset Loaded ({DATASET_METADATA.shortName})
          </span>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-2.5">
          {/* Search Input */}
          <div className="relative w-40 sm:w-52">
            <input
              type="text"
              placeholder="Search PVS profile..."
              value={filters.searchQuery}
              onChange={(e) => onFilterChange({ ...filters, searchQuery: e.target.value })}
              className="w-full bg-slate-900 text-slate-200 text-xs pl-8 pr-3 py-1.5 rounded-xl border border-slate-800 focus:border-indigo-500 focus:outline-none placeholder-slate-500 font-sans"
            />
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2 pointer-events-none" />
          </div>

          <button
            onClick={() => setShowFilterBar((prev) => !prev)}
            className={`p-2 rounded-xl text-xs font-semibold border transition-all ${
              isAnyFilterActive || showFilterBar
                ? 'bg-indigo-600/20 text-indigo-300 border-indigo-500/40'
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
            }`}
            title="Toggle Filter Bar"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>

          {onOpenDemoWalkthrough && (
            <button
              onClick={onOpenDemoWalkthrough}
              className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-xs font-semibold transition"
            >
              <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
              <span>DEMO WALKTHROUGH</span>
            </button>
          )}

          <button
            onClick={onOpenMethodologyModal}
            className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs font-semibold transition"
          >
            <BookOpen className="w-3.5 h-3.5 text-indigo-400" />
            <span>Data Methodology</span>
          </button>

          <button
            onClick={onOpenExportModal}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition shadow-sm"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Analysis</span>
          </button>
        </div>
      </div>

      {/* 2. SUBTLE DATA VERIFIED BAR & SIMULATION STATUS */}
      <div className="px-4 py-1.5 rounded-xl bg-slate-900/60 border border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-[11px]">
        <div className="flex items-center gap-2 font-mono text-slate-300">
          <span className="w-2 h-2 rounded-full bg-teal-400"></span>
          <span className="text-teal-400 font-bold tracking-wider">DATA VERIFIED</span>
          <span className="text-slate-600">•</span>
          <span className="text-slate-300 font-sans">ITU-T P.1203 Open Dataset Loaded</span>
          <span className="text-slate-600">•</span>
          <span className="text-indigo-300 font-sans">Analytics engine ready</span>
        </div>

        <div className="flex items-center gap-3">
          {onToggleLiveSim && (
            <button
              onClick={onToggleLiveSim}
              className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold tracking-wide uppercase transition border ${
                isLiveSimulating
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                  : 'bg-slate-800 text-slate-400 border-slate-700'
              }`}
            >
              {isLiveSimulating ? '● SIMULATION ACTIVE' : '○ STATIC DATA'}
            </button>
          )}

          <button
            onClick={onOpenSessionModal}
            className="text-indigo-400 hover:text-indigo-300 text-[11px] font-semibold flex items-center gap-1 transition"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>PVS Profile Inspector</span>
          </button>
        </div>
      </div>

      {/* 3. Collapsible Filter Bar */}
      {showFilterBar && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80 animate-in fade-in">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 text-slate-400 font-semibold border border-slate-800">
              <Filter className="w-3.5 h-3.5 text-indigo-400" />
              <span>Filters</span>
            </div>

            <div className="relative">
              <select
                value={filters.context}
                onChange={(e) =>
                  onFilterChange({ ...filters, context: e.target.value as ViewingContext | 'All' })
                }
                className="bg-slate-900 text-slate-200 text-xs px-2.5 py-1 rounded-lg border border-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                {contexts.map((c) => (
                  <option key={c} value={c}>
                    Context: {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative">
              <select
                value={filters.resolution}
                onChange={(e) => onFilterChange({ ...filters, resolution: e.target.value })}
                className="bg-slate-900 text-slate-200 text-xs px-2.5 py-1 rounded-lg border border-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                {resolutions.map((r) => (
                  <option key={r} value={r}>
                    Resolution: {r}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative">
              <select
                value={filters.stallCondition}
                onChange={(e) =>
                  onFilterChange({
                    ...filters,
                    stallCondition: e.target.value as FilterState['stallCondition']
                  })
                }
                className="bg-slate-900 text-slate-200 text-xs px-2.5 py-1 rounded-lg border border-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                {stallConditions.map((s) => (
                  <option key={s} value={s}>
                    Stalls: {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {isAnyFilterActive && (
            <button
              onClick={onResetFilters}
              className="flex items-center gap-1 text-slate-400 hover:text-rose-400 text-xs font-semibold transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Filters</span>
            </button>
          )}
        </div>
      )}
    </header>
  );
};
