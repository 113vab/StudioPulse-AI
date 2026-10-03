import React, { useState } from 'react';
import { INITIAL_PROFILES } from '../../data/mockData';
import {
  Database,
  Search,
  Filter,
  FileText,
  CheckCircle2
} from 'lucide-react';

interface DataMethodologyPageProps {
  onNavigateToInvestigator: () => void;
}

export const DataMethodologyPage: React.FC<DataMethodologyPageProps> = ({
  onNavigateToInvestigator
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [contextFilter, setContextFilter] = useState<'All' | 'Mobile' | 'PC'>('All');

  const filteredProfiles = INITIAL_PROFILES.filter((p) => {
    const matchesSearch = p.pvsId.toLowerCase().includes(searchQuery.toLowerCase()) ||
                          p.context.toLowerCase().includes(searchQuery.toLowerCase()) ||
                          p.resolution.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesContext = contextFilter === 'All' || p.context === contextFilter;
    return matchesSearch && matchesContext;
  });

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              ITU-T P.1203 OPEN DATASET
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              DATASET EXPLORER
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-xl">
              Explore the analyzed ITU-T P.1203 research profiles and verified quality telemetry metrics.
            </p>
          </div>

          <button
            onClick={onNavigateToInvestigator}
            className="px-5 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-md self-start sm:self-auto"
          >
            Run AI Investigation →
          </button>
        </div>
      </div>

      {/* Dataset Filter & Search Bar */}
      <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] flex flex-wrap items-center justify-between gap-4 font-mono text-xs">
        <div className="flex items-center gap-3 w-full sm:w-auto flex-1 max-w-md">
          <div className="relative w-full">
            <input
              type="text"
              placeholder="Search by Profile ID, context, resolution..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-[#161616] text-[#F5F1E8] text-xs pl-8 pr-3 py-2 rounded-lg border border-[#252525] focus:border-[#C8A45D] focus:outline-none placeholder-[#6F6A63]"
            />
            <Search className="w-3.5 h-3.5 text-[#9A958D] absolute left-2.5 top-2.5" />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Filter className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span className="text-[#9A958D]">Context:</span>
            {(['All', 'Mobile', 'PC'] as const).map((ctx) => (
              <button
                key={ctx}
                onClick={() => setContextFilter(ctx)}
                className={`px-2.5 py-1 rounded text-xs transition ${
                  contextFilter === ctx
                    ? 'bg-[#181412] text-[#C8A45D] border border-[#C8A45D]/40 font-bold'
                    : 'bg-[#161616] text-[#9A958D] hover:text-[#F5F1E8]'
                }`}
              >
                {ctx}
              </button>
            ))}
          </div>

          <span className="text-[#6F6A63]">|</span>

          <span className="text-[#9A958D]">
            Showing <strong className="text-[#F5F1E8]">{filteredProfiles.length}</strong> of {INITIAL_PROFILES.length} profiles
          </span>
        </div>
      </div>

      {/* Dataset Telemetry Table */}
      <div className="rounded-xl border border-[#252525] bg-[#111111] overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="bg-[#161616] border-b border-[#252525] text-[#9A958D] uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Profile ID</th>
                <th className="py-3 px-4">Context</th>
                <th className="py-3 px-4">Resolution</th>
                <th className="py-3 px-4">Bitrate</th>
                <th className="py-3 px-4">MOS (0-5.0)</th>
                <th className="py-3 px-4">Stall Events</th>
                <th className="py-3 px-4">Stall Duration</th>
                <th className="py-3 px-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#252525]">
              {filteredProfiles.map((p) => {
                const isBelow = p.subjectiveMOS < 3.37;
                return (
                  <tr key={p.id} className="hover:bg-[#161616] transition-colors">
                    <td className="py-3.5 px-4 font-bold text-[#F5F1E8]">{p.pvsId}</td>
                    <td className="py-3.5 px-4 text-[#9A958D]">{p.context}</td>
                    <td className="py-3.5 px-4 text-[#9A958D]">{p.resolution}</td>
                    <td className="py-3.5 px-4 text-[#E1C27A]">{p.bitrateKbps.toLocaleString()} kbps</td>
                    <td className="py-3.5 px-4 font-bold">
                      <span className={isBelow ? 'text-[#C84A4A]' : 'text-[#C8A45D]'}>
                        {p.subjectiveMOS.toFixed(2)}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-[#9A958D]">{p.stallCount}</td>
                    <td className="py-3.5 px-4 font-bold">
                      <span className={p.stallDurationSec > 10 ? 'text-[#C84A4A]' : p.stallDurationSec > 0 ? 'text-[#E1C27A]' : 'text-[#3FAF7A]'}>
                        {p.stallDurationSec}s
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`text-[9px] px-2 py-0.5 rounded font-bold uppercase ${
                          p.riskLevel === 'CRITICAL'
                            ? 'bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40'
                            : isBelow
                            ? 'bg-[#181412] text-[#E1C27A] border border-[#C8A45D]/40'
                            : 'bg-[#0F1E16] text-[#3FAF7A] border border-[#3FAF7A]/40'
                        }`}
                      >
                        {p.riskLevel === 'CRITICAL' ? 'Critical' : isBelow ? 'Attention' : 'Optimal'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dataset Specification & Methodology Reference Section */}
      <div className="p-6 rounded-2xl border border-[#252525] bg-[#111111] space-y-4">
        <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
          <Database className="w-4 h-4 text-[#C8A45D]" />
          <span>ITU-T Recommendation P.1203 Technical Specifications</span>
        </h3>
        <p className="text-xs text-[#9A958D] leading-relaxed">
          Standardized ITU-T P.1203 model predicts overall subjective Quality of Experience (QoE) for HTTP adaptive streaming video sessions based on audio/video encoding parameters, framerate, resolution switches, and re-buffering stall events.
        </p>
        <div className="flex flex-wrap items-center gap-4 text-xs font-mono pt-2">
          <div className="flex items-center gap-2 text-[#3FAF7A]">
            <CheckCircle2 className="w-4 h-4" />
            <span>Open Research Dataset Verified</span>
          </div>
          <div className="flex items-center gap-2 text-[#C8A45D]">
            <FileText className="w-4 h-4" />
            <span>Model O.46 Integrated</span>
          </div>
        </div>
      </div>
    </div>
  );
};
