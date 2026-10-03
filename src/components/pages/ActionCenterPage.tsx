import React from 'react';
// Common Action Center layout

interface ActionCenterPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToEvidenceGraph: () => void;
  onNavigateToMethodology: () => void;
}

export const ActionCenterPage: React.FC<ActionCenterPageProps> = ({
  onNavigateToInvestigator,
  onNavigateToEvidenceGraph
}) => {
  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              ENGINEERING ROADMAP & REPORTS
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              REPORTS & TECHNICAL ACTIONS
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-xl">
              Prioritized engineering recommendations derived from ITU-T P.1203 telemetry evidence.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={onNavigateToInvestigator}
              className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-md"
            >
              Run AI Investigation →
            </button>
          </div>
        </div>
      </div>

      {/* Recommended Technical Actions Table / Cards */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-6 shadow-xl">
        <div className="flex items-center justify-between border-b border-[#252525] pb-4">
          <div className="space-y-0.5">
            <h2 className="text-base font-bold text-[#F5F1E8]">Prioritized Technical Actions</h2>
            <p className="text-xs text-[#9A958D]">Targeted engineering fixes based on statistical findings</p>
          </div>
          <span className="text-[10px] font-mono text-[#3FAF7A] border border-[#3FAF7A]/30 px-2 py-0.5 rounded bg-[#0F1E16]">
            3 HIGH-PRIORITY ACTIONS
          </span>
        </div>

        <div className="space-y-4">
          {/* Action 1 */}
          <div className="p-5 rounded-xl bg-[#161616] border border-[#252525] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40">
                  PRIORITY 1 • CRITICAL
                </span>
                <h3 className="font-bold text-sm text-[#F5F1E8]">Tune Mobile Client ABR Downswitch Thresholds</h3>
              </div>
              <span className="text-xs font-mono text-[#E1C27A]">Estimated Impact: +0.85 MOS</span>
            </div>
            <p className="text-xs text-[#9A958D] leading-relaxed">
              Mobile profiles experience 64.5% higher average stall duration than PC profiles. Adjusting initial buffer target sizes and lowering resolution switch latency under degraded throughput will prevent persistent mid-stream re-buffering.
            </p>
            <div className="flex items-center justify-between pt-2 border-t border-[#252525] text-xs font-mono text-[#9A958D]">
              <span>Affected Profiles: PVS_05, PVS_11</span>
              <button
                onClick={onNavigateToEvidenceGraph}
                className="text-[#C8A45D] hover:underline font-semibold"
              >
                Inspect Evidence →
              </button>
            </div>
          </div>

          {/* Action 2 */}
          <div className="p-5 rounded-xl bg-[#161616] border border-[#252525] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded text-[9px] font-mono font-bold bg-[#181412] text-[#E1C27A] border border-[#C8A45D]/40">
                  PRIORITY 2 • HIGH
                </span>
                <h3 className="font-bold text-sm text-[#F5F1E8]">Optimize Low-Bitrate 720p Mobile Video Bitrate Ladder</h3>
              </div>
              <span className="text-xs font-mono text-[#E1C27A]">Estimated Impact: +0.42 MOS</span>
            </div>
            <p className="text-xs text-[#9A958D] leading-relaxed">
              720p profiles under low throughput conditions show excessive re-buffering triggers. Introducing an intermediate 540p tier will smooth bitrate transitions and eliminate stall spikes.
            </p>
            <div className="flex items-center justify-between pt-2 border-t border-[#252525] text-xs font-mono text-[#9A958D]">
              <span>Affected Profiles: PVS_08, PVS_01</span>
              <button
                onClick={onNavigateToEvidenceGraph}
                className="text-[#C8A45D] hover:underline font-semibold"
              >
                Inspect Evidence →
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
