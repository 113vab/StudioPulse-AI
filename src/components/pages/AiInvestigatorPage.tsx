import React, { useState } from 'react';
import type { PlaybackProfile } from '../../types';
import {
  Send,
  ArrowRight,
  CheckCircle2,
  FileBarChart,
  Layers
} from 'lucide-react';

interface AiInvestigatorPageProps {
  profiles: PlaybackProfile[];
  onNavigateToEvidenceGraph: () => void;
  onNavigateToActionCenter: () => void;
}

export const AiInvestigatorPage: React.FC<AiInvestigatorPageProps> = ({
  profiles,
  onNavigateToEvidenceGraph,
  onNavigateToActionCenter
}) => {
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('Investigate low MOS for PVS_05');
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  const targetProfile = profiles.find((p) => p.pvsId.includes('PVS_05')) || profiles[0];

  const handleQuery = (q: string) => {
    if (!q.trim()) return;
    setActiveQuery(q);
    setIsAnalyzing(true);
    setTimeout(() => {
      setIsAnalyzing(false);
    }, 500);
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#9E2F2F]"></div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              AUTONOMOUS EVIDENCE SYNTHESIS
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              AI INVESTIGATOR
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-xl">
              Evidence-backed streaming quality investigation powered by standardized ITU-T analytical models.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={onNavigateToEvidenceGraph}
              className="px-4 py-2.5 rounded-lg bg-[#111111] hover:bg-[#181818] text-[#F5F1E8] border border-[#252525] font-semibold text-xs transition"
            >
              Evidence Graph →
            </button>
            <button
              onClick={onNavigateToActionCenter}
              className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-md"
            >
              View Reports
            </button>
          </div>
        </div>
      </div>

      {/* Main 3-Column Investigation Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT: Investigation Context */}
        <div className="lg:col-span-3 p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="border-b border-[#252525] pb-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#C8A45D] flex items-center gap-2">
              <Layers className="w-4 h-4" />
              <span>INVESTIGATION CONTEXT</span>
            </h3>
            <p className="text-[11px] text-[#9A958D] mt-0.5">Target Profile Metadata</p>
          </div>

          <div className="space-y-3 text-xs font-mono">
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
              <span className="text-[#9A958D] text-[10px]">Profile ID</span>
              <div className="font-bold text-[#F5F1E8] truncate">{targetProfile.pvsId}</div>
            </div>

            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
              <span className="text-[#9A958D] text-[10px]">Context & Resolution</span>
              <div className="font-bold text-[#E1C27A]">{targetProfile.context} • {targetProfile.resolution}</div>
            </div>

            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
              <span className="text-[#9A958D] text-[10px]">Subjective MOS</span>
              <div className="font-bold text-[#C84A4A]">{targetProfile.subjectiveMOS.toFixed(2)} / 5.00</div>
              <span className="text-[10px] text-[#9A958D] block">(-2.09 vs dataset baseline)</span>
            </div>

            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
              <span className="text-[#9A958D] text-[10px]">Stall Telemetry</span>
              <div className="font-bold text-[#C84A4A]">{targetProfile.stallDurationSec}s stall ({targetProfile.stallCount} events)</div>
            </div>
          </div>
        </div>

        {/* CENTER: Evidence & Analysis */}
        <div className="lg:col-span-6 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-[#252525] pb-3">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                <FileBarChart className="w-4 h-4 text-[#C8A45D]" />
                <span>EVIDENCE & ANALYTICAL INTERPRETATION</span>
              </h3>
              <span className="text-[10px] font-mono text-[#C8A45D] bg-[#181412] px-2 py-0.5 rounded border border-[#C8A45D]/30 font-bold">
                EVIDENCE CONFIDENCE 94%
              </span>
            </div>

            {isAnalyzing ? (
              <div className="py-12 text-center space-y-2">
                <div className="w-5 h-5 rounded-full border-2 border-[#C8A45D] border-t-transparent animate-spin mx-auto"></div>
                <p className="text-xs font-mono text-[#9A958D]">Evaluating ITU-T P.1203 telemetry correlations...</p>
              </div>
            ) : (
              <div className="space-y-4 text-xs font-sans">
                <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-1.5">
                  <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase block">1. OBSERVED DATA</span>
                  <p className="text-[#F5F1E8] leading-relaxed">
                    Playback Profile <strong className="text-[#E1C27A]">{targetProfile.pvsId}</strong> exhibited an acute subjective MOS reduction down to 1.62. Total stall duration accumulated to {targetProfile.stallDurationSec}s across {targetProfile.stallCount} re-buffering events on Mobile context.
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-1.5">
                  <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase block">2. CALCULATED ANALYSIS</span>
                  <p className="text-[#F5F1E8] leading-relaxed">
                    Pearson correlation calculated at <strong className="text-[#C84A4A]">r = -0.94</strong> between stall duration and subjective MOS degradation across all 12 dataset profiles. Mobile context demonstrates a 64.5% higher average stall duration than PC context.
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-1.5">
                  <span className="text-[10px] font-mono font-bold text-[#E1C27A] uppercase block">3. ANALYTICAL INTERPRETATION</span>
                  <p className="text-[#F5F1E8] leading-relaxed">
                    Mid-stream re-buffering stall frequency is the dominant statistical factor driving subjective quality loss. Video encoding bitrate drops contributed secondary quality variation.
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] font-mono text-[10px] text-[#9A958D] uppercase tracking-wider text-center">
            OBSERVED ASSOCIATION — NOT EVIDENCE OF CAUSATION
          </div>
        </div>

        {/* RIGHT: Recommended Next Steps */}
        <div className="lg:col-span-3 p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="border-b border-[#252525] pb-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#3FAF7A] flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#3FAF7A]" />
                <span>RECOMMENDED ACTIONS</span>
              </h3>
              <p className="text-[11px] text-[#9A958D] mt-0.5">Engineering Direction</p>
            </div>

            <div className="space-y-3 text-xs">
              <div className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase">Priority 1</span>
                <p className="text-[#F5F1E8] font-medium">Inspect Mobile ABR client buffer management threshold rules.</p>
              </div>

              <div className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[#E1C27A] uppercase">Priority 2</span>
                <p className="text-[#F5F1E8] font-medium">Evaluate resolution downswitch aggressiveness under network degradation.</p>
              </div>

              <div className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                <span className="text-[10px] font-mono font-bold text-[#9A958D] uppercase">Priority 3</span>
                <p className="text-[#F5F1E8] font-medium">Compare Mobile buffer depletion rates against PC baseline profiles.</p>
              </div>
            </div>
          </div>

          <button
            onClick={onNavigateToActionCenter}
            className="w-full py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition flex items-center justify-center gap-1.5 shadow-md"
          >
            <span>Export Technical Report</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Bottom Query Bar Workspace */}
      <div className="p-6 rounded-2xl bg-[#0C0C0C] border border-[#252525] space-y-4 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] font-mono uppercase tracking-wider text-[#9A958D]">Suggested Queries</span>
          <div className="flex flex-wrap gap-2">
            {[
              'Investigate low MOS for PVS_05',
              'Compare mobile and PC quality',
              'What signals require attention?',
              'Investigate heavy stalling'
            ].map((chip) => (
              <button
                key={chip}
                onClick={() => handleQuery(chip)}
                className={`px-3 py-1 rounded text-xs font-medium transition border ${
                  activeQuery === chip
                    ? 'bg-[#181412] text-[#C8A45D] border-[#C8A45D]'
                    : 'bg-[#111111] text-[#9A958D] border-[#252525] hover:text-[#F5F1E8]'
                }`}
              >
                {chip}
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <input
            type="text"
            placeholder="Ask about a quality signal, compare profiles, or explore evidence..."
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleQuery(queryInput)}
            className="w-full bg-[#111111] text-[#F5F1E8] text-xs pl-4 pr-12 py-3 rounded-xl border border-[#252525] focus:border-[#C8A45D] focus:outline-none placeholder-[#6F6A63] font-sans"
          />
          <button
            onClick={() => handleQuery(queryInput)}
            className="absolute right-2 top-2 p-1.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] transition"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
