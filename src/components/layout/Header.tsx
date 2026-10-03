import React from 'react';
import type { FilterState } from '../../types';
import {
  Download,
  Search,
  Database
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
  onOpenExportModal,
  subtitle,
  title
}) => {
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
