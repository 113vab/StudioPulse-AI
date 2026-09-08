import React, { useState } from 'react';
import type { PlaybackProfile } from '../../types';
import { getDetectedAnomalies } from '../../data/mockData';
import { DataProvenanceBar } from '../common/DataProvenanceBar';
import { ProfileInvestigationDrawer } from '../common/ProfileInvestigationDrawer';
import { Activity, AlertOctagon, ArrowRight, Cpu, ChevronRight } from 'lucide-react';

interface PerformanceMonitoringPageProps {
  profiles: PlaybackProfile[];
  onNavigateToInvestigator: () => void;
  onNavigateToMethodology?: () => void;
}

export const PerformanceMonitoringPage: React.FC<PerformanceMonitoringPageProps> = ({
  profiles,
  onNavigateToInvestigator,
  onNavigateToMethodology
}) => {
  const [selectedDrawerProfile, setSelectedDrawerProfile] = useState<PlaybackProfile | null>(null);
  const anomalies = getDetectedAnomalies(profiles);

  return (
    <div className="space-y-8 animate-in fade-in duration-300 pb-16 select-none">
      {/* Top Provenance Bar */}
      <DataProvenanceBar onOpenMethodology={onNavigateToMethodology} />

      {/* Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5 w-fit">
              <Activity className="w-3.5 h-3.5 text-indigo-400" />
              Rule-Based Statistical Detection Engine
            </span>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              PERFORMANCE MONITORING
            </h1>
            <p className="text-slate-300 text-sm max-w-xl">
              "Automated signal detection comparing playback profiles against ITU-T P.1203 statistical baselines."
            </p>
          </div>

          <button
            onClick={onNavigateToInvestigator}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm transition"
          >
            <span>LAUNCH AI INVESTIGATOR</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* METHODOLOGY BADGE */}
      <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 text-indigo-300 font-semibold">
          <Cpu className="w-4 h-4 text-indigo-400" />
          <span>ENGINE METHODOLOGY:</span>
          <span className="text-white font-mono">
            Rule-Based Signal Detection • Statistical Comparative Analysis • Evidence-Based Investigation
          </span>
        </div>
        <span className="text-[10px] font-mono text-indigo-400 bg-indigo-500/20 px-2.5 py-0.5 rounded font-bold">
          CALCULATED VALUE
        </span>
      </div>

      {/* STATISTICAL ANOMALY DETECTION PIPELINE */}
      <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4 bg-[#0d1322]">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase">
            DETECTION PIPELINE STEPS
          </h2>
          <span className="text-[10px] font-mono text-indigo-300">Z-SCORE THRESHOLD EVALUATION</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 text-center text-xs">
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <span className="text-[10px] font-mono font-bold text-indigo-400 block mb-1">STEP 1</span>
            <span className="text-slate-200 font-semibold block">Dataset Baseline</span>
            <span className="text-[10px] text-slate-400 font-mono block">μ = 3.71 MOS</span>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <span className="text-[10px] font-mono font-bold text-indigo-400 block mb-1">STEP 2</span>
            <span className="text-slate-200 font-semibold block">Standard Deviation</span>
            <span className="text-[10px] text-slate-400 font-mono block">σ = 0.98 MOS</span>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <span className="text-[10px] font-mono font-bold text-indigo-400 block mb-1">STEP 3</span>
            <span className="text-slate-200 font-semibold block">Threshold Check</span>
            <span className="text-[10px] text-slate-400 font-mono block">Z ≤ -1.0 σ</span>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <span className="text-[10px] font-mono font-bold text-indigo-400 block mb-1">STEP 4</span>
            <span className="text-slate-200 font-semibold block">Evidence Strength</span>
            <span className="text-[10px] text-slate-400 font-mono block">0% - 100% Score</span>
          </div>
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <span className="text-[10px] font-mono font-bold text-emerald-400 block mb-1">STEP 5</span>
            <span className="text-emerald-300 font-semibold block">Investigation Direction</span>
            <span className="text-[10px] text-emerald-400/80 font-mono block">Remediation Roadmap</span>
          </div>
        </div>
      </div>

      {/* Detected Anomalies List */}
      <div className="space-y-4">
        <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
          <AlertOctagon className="w-4 h-4 text-rose-400" />
          <span>DETECTED QUALITY DEVIATIONS</span>
        </h2>

        <div className="space-y-4">
          {anomalies.map((anom) => {
            const matchingProfile = profiles.find((p) => anom.targetName.includes(p.pvsId));

            return (
              <div key={anom.id} className="glass-panel p-6 rounded-2xl border border-rose-500/30 space-y-4 bg-[#0d1322]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="p-2.5 rounded-xl bg-rose-500/15 text-rose-400 border border-rose-500/30">
                      <AlertOctagon className="w-5 h-5" />
                    </span>
                    <div>
                      <h3 className="font-heading font-bold text-white text-base">{anom.title}</h3>
                      <span className="text-xs text-slate-400 font-mono">Target: {anom.targetName}</span>
                    </div>
                  </div>

                  <span className="px-3 py-1 rounded-full text-xs font-mono font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">
                    Z-SCORE: {anom.zScore} ({anom.severity})
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800">
                    <span className="text-slate-400 block text-[10px] font-mono">Observed MOS</span>
                    <span className="font-mono font-bold text-rose-400 text-sm mt-0.5 block">{anom.observedValue}</span>
                    <span className="text-[9px] text-slate-500 font-mono block mt-1">SOURCE VALUE</span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800">
                    <span className="text-slate-400 block text-[10px] font-mono">Dataset Baseline</span>
                    <span className="font-mono font-semibold text-slate-300 text-sm mt-0.5 block">{anom.expectedBaseline}</span>
                    <span className="text-[9px] text-slate-500 font-mono block mt-1">CALCULATED VALUE</span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800">
                    <span className="text-slate-400 block text-[10px] font-mono">Impact & Variance</span>
                    <span className="font-mono font-bold text-amber-400 text-sm mt-0.5 block">{anom.performanceImpact}</span>
                    <span className="text-[9px] text-slate-500 font-mono block mt-1">CALCULATED VALUE</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 text-xs text-slate-300 space-y-1">
                  <span className="font-bold text-indigo-300 block font-mono text-[10px]">RECOMMENDED INVESTIGATION</span>
                  <p className="leading-relaxed">{anom.recommendedInvestigation}</p>
                </div>

                <div className="flex justify-end gap-3">
                  {matchingProfile && (
                    <button
                      onClick={() => setSelectedDrawerProfile(matchingProfile)}
                      className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-200 font-semibold text-xs border border-slate-800 transition"
                    >
                      Inspect Profile Data
                    </button>
                  )}
                  <button
                    onClick={onNavigateToInvestigator}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition shadow-sm"
                  >
                    <span>Investigate with AI</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Investigation Drawer Component */}
      <ProfileInvestigationDrawer
        profile={selectedDrawerProfile}
        onClose={() => setSelectedDrawerProfile(null)}
        onNavigateToInvestigator={onNavigateToInvestigator}
      />
    </div>
  );
};
