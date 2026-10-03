import React from 'react';
import {
  GitFork
} from 'lucide-react';

interface EvidenceGraphPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToActionCenter: () => void;
}

export const EvidenceGraphPage: React.FC<EvidenceGraphPageProps> = ({
  onNavigateToInvestigator,
  onNavigateToActionCenter
}) => {
  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#9E2F2F]"></div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              SIGNAL-TO-EVIDENCE TOPOLOGY
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              EVIDENCE GRAPH
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-xl">
              Interactive relationship map linking streaming quality signals to empirical ITU-T P.1203 evidence.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={onNavigateToInvestigator}
              className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-md"
            >
              AI Investigator →
            </button>
          </div>
        </div>
      </div>

      {/* Dark Graph Workspace */}
      <div className="p-8 rounded-2xl bg-[#0C0C0C] border border-[#252525] relative overflow-hidden space-y-8 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#252525] pb-4">
          <div className="flex items-center gap-2">
            <GitFork className="w-5 h-5 text-[#C8A45D]" />
            <span className="text-sm font-bold text-[#F5F1E8]">Profile Topology (PVS_05 Heavy Stall)</span>
          </div>
          <span className="text-[10px] font-mono text-[#C8A45D] border border-[#C8A45D]/30 px-2 py-0.5 rounded bg-[#181412]">
            r = -0.94 CALCULATED CORRELATION
          </span>
        </div>

        {/* Topology Node Flow */}
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4 relative z-10 font-mono text-xs">
          {/* Node 1: Profile */}
          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-2 relative">
            <span className="text-[9px] text-[#9A958D] uppercase block">1. TARGET PROFILE</span>
            <div className="font-bold text-[#F5F1E8]">PVS_05</div>
            <div className="text-[10px] text-[#E1C27A]">Mobile 720p</div>
          </div>

          {/* Node 2: Observed Signal */}
          <div className="p-4 rounded-xl bg-[#161616] border border-[#9E2F2F]/40 space-y-2 relative">
            <span className="text-[9px] text-[#C84A4A] uppercase block">2. OBSERVED SIGNAL</span>
            <div className="font-bold text-[#C84A4A]">MOS Drop (1.62)</div>
            <div className="text-[10px] text-[#9A958D]">Critical Anomaly</div>
          </div>

          {/* Node 3: Calculated Association */}
          <div className="p-4 rounded-xl bg-[#181412] border border-[#C8A45D]/40 space-y-2 relative">
            <span className="text-[9px] text-[#C8A45D] uppercase block">3. ASSOCIATION</span>
            <div className="font-bold text-[#E1C27A]">Stall Duration</div>
            <div className="text-[10px] text-[#9A958D]">22.8s across 5 stalls</div>
          </div>

          {/* Node 4: Empirical Evidence */}
          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-2 relative">
            <span className="text-[9px] text-[#9A958D] uppercase block">4. EVIDENCE</span>
            <div className="font-bold text-[#F5F1E8]">Model O.46</div>
            <div className="text-[10px] text-[#3FAF7A]">Verified Baseline</div>
          </div>

          {/* Node 5: Recommended Direction */}
          <div className="p-4 rounded-xl bg-[#0F1E16] border border-[#3FAF7A]/40 space-y-2 relative">
            <span className="text-[9px] text-[#3FAF7A] uppercase block">5. DIRECTION</span>
            <div className="font-bold text-[#3FAF7A]">Tune ABR Buffer</div>
            <div className="text-[10px] text-[#9A958D]">Mobile Client Threshold</div>
          </div>
        </div>

        {/* Analytical Legend */}
        <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] flex flex-wrap items-center justify-between gap-4 text-xs font-mono text-[#9A958D]">
          <span className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#C8A45D]"></span>
            <span>Primary Correlation Path</span>
          </span>
          <span className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#9E2F2F]"></span>
            <span>Quality Anomaly Source</span>
          </span>
          <span className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#3FAF7A]"></span>
            <span>Recommended Engineering Fix</span>
          </span>

          <button
            onClick={onNavigateToActionCenter}
            className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition"
          >
            Open Action Center →
          </button>
        </div>
      </div>
    </div>
  );
};
