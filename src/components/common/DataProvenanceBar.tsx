import React from 'react';
import { Database, ShieldCheck, Cpu, BookOpen } from 'lucide-react';
import { DATASET_METADATA } from '../../data/mockData';

interface DataProvenanceBarProps {
  onOpenMethodology?: () => void;
}

export const DataProvenanceBar: React.FC<DataProvenanceBarProps> = ({ onOpenMethodology }) => {
  return (
    <div className="w-full bg-[#0d1322]/90 backdrop-blur-md border border-slate-800/90 rounded-2xl p-3.5 mb-6 shadow-sm select-none">
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        {/* Left Provenance Segment */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 font-semibold">
            <Database className="w-3.5 h-3.5 text-indigo-400" />
            <span className="text-[11px] text-slate-400">DATA FOUNDATION:</span>
            <span className="text-white font-bold">{DATASET_METADATA.name}</span>
          </div>

          <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-[11px] text-slate-400">TYPE:</span>
            <span className="text-slate-200 font-medium">{DATASET_METADATA.type}</span>
          </div>

          <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300">
            <Cpu className="w-3.5 h-3.5 text-purple-400" />
            <span className="text-[11px] text-slate-400">DATABASE:</span>
            <span className="text-purple-300 font-medium font-mono">ClickHouse</span>
          </div>

          <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300">
            <Cpu className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-[11px] text-slate-400">AI INVESTIGATOR:</span>
            <span className="text-cyan-300 font-medium font-mono">Google Gemini AI</span>
          </div>
        </div>

        {/* Right Methodology Link */}
        {onOpenMethodology && (
          <button
            onClick={onOpenMethodology}
            className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-indigo-400 hover:text-indigo-300 border border-slate-800 text-xs font-semibold transition"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>VIEW METHODOLOGY</span>
          </button>
        )}
      </div>
    </div>
  );
};
