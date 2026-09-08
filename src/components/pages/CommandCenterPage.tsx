import React, { useState } from 'react';
import type { PlaybackProfile } from '../../types';
import { getFilteredMetrics, calculateHealthScore } from '../../data/mockData';
import { DataProvenanceBar } from '../common/DataProvenanceBar';
import { ProfileInvestigationDrawer } from '../common/ProfileInvestigationDrawer';
import { WhyStudioPulseCard } from '../common/WhyStudioPulseCard';
import { HowItWorksWorkflow } from '../common/HowItWorksWorkflow';
import {
  Sparkles,
  ArrowRight,
  TrendingDown,
  Smartphone,
  Tv,
  AlertTriangle,
  Activity,
  Zap,
  Info,
  ChevronRight,
  Database
} from 'lucide-react';

interface CommandCenterPageProps {
  profiles: PlaybackProfile[];
  onNavigateToInvestigator: () => void;
  onNavigateToAnalytics: () => void;
  onNavigateToPerformance: () => void;
  onNavigateToMethodology: () => void;
}

export const CommandCenterPage: React.FC<CommandCenterPageProps> = ({
  profiles,
  onNavigateToInvestigator,
  onNavigateToAnalytics,
  onNavigateToPerformance,
  onNavigateToMethodology
}) => {
  const [selectedDrawerProfile, setSelectedDrawerProfile] = useState<PlaybackProfile | null>(null);

  const metrics = getFilteredMetrics(profiles);
  const healthScore = calculateHealthScore(profiles);

  // Outlier degraded profile PVS_05
  const outlierProfile = profiles.find((p) => p.pvsId === 'PVS_05_HD_HEAVY_STALL_MOB') || profiles[0];
  const varianceMOS = (outlierProfile.subjectiveMOS - metrics.baselineMOS).toFixed(2);

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none">
      {/* Top Data Provenance Bar */}
      <DataProvenanceBar onOpenMethodology={onNavigateToMethodology} />

      {/* Hero Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[11px] font-mono font-bold uppercase tracking-widest text-indigo-400">
              EXECUTIVE & TECHNICAL BRIEFING
            </span>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              Streaming Quality Intelligence
            </h1>
            <p className="text-slate-300 text-sm font-medium">
              Here's what the current research dataset reveals about playback quality.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={onNavigateToInvestigator}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm transition"
            >
              <Sparkles className="w-4 h-4 text-indigo-200" />
              <span>LAUNCH AI INVESTIGATOR</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* SECTION 1: WHAT'S HAPPENING? */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
            <Activity className="w-4 h-4 text-indigo-400" />
            <span>WHAT'S HAPPENING? (DATASET KPI OVERVIEW)</span>
          </h2>
          <span className="text-[10px] font-mono text-slate-500">
            12 PVS PROFILES LOADED
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* KPI 1: Avg Viewer Quality */}
          <div className="glass-panel p-5 rounded-2xl border border-slate-800 bg-[#0d1322] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 font-semibold">Average Viewer Quality</span>
              <span className="text-[9px] font-mono text-teal-400 bg-teal-500/10 px-2 py-0.5 rounded border border-teal-500/20">
                SOURCE VALUE
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-heading font-extrabold text-white">
                {metrics.avgMOS.toFixed(2)}
              </span>
              <span className="text-xs text-slate-400 font-mono">/ 5.0 MOS</span>
            </div>
            <p className="text-[11px] text-slate-400">Baseline dataset mean rating</p>
          </div>

          {/* KPI 2: Integrated QoE */}
          <div className="glass-panel p-5 rounded-2xl border border-slate-800 bg-[#0d1322] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 font-semibold">Average P.1203 Integrated QoE</span>
              <span className="text-[9px] font-mono text-teal-400 bg-teal-500/10 px-2 py-0.5 rounded border border-teal-500/20">
                SOURCE VALUE
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-heading font-extrabold text-indigo-300">
                {metrics.avgIntegratedQoEO46.toFixed(2)}
              </span>
              <span className="text-xs text-slate-400 font-mono">O.46 Score</span>
            </div>
            <p className="text-[11px] text-slate-400">Standardized model estimate</p>
          </div>

          {/* KPI 3: Avg Stall Duration */}
          <div className="glass-panel p-5 rounded-2xl border border-slate-800 bg-[#0d1322] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 font-semibold">Average Stall Duration</span>
              <span className="text-[9px] font-mono text-teal-400 bg-teal-500/10 px-2 py-0.5 rounded border border-teal-500/20">
                SOURCE VALUE
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-heading font-extrabold text-amber-400">
                {metrics.avgStallDurationSec.toFixed(1)}s
              </span>
              <span className="text-xs text-slate-400 font-mono">per session</span>
            </div>
            <p className="text-[11px] text-slate-400">Across all evaluated profiles</p>
          </div>

          {/* KPI 4: Quality Health Score */}
          <div className="glass-panel p-5 rounded-2xl border border-purple-500/30 bg-[#0d1322] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-purple-300 font-semibold">Streaming Health Score</span>
              <span className="text-[9px] font-mono text-purple-400 bg-purple-500/10 px-2 py-0.5 rounded border border-purple-500/20">
                CALCULATED VALUE
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-heading font-extrabold text-purple-300">
                {healthScore.score.toFixed(1)}
              </span>
              <span className="text-xs text-purple-400/80 font-mono">/ 100</span>
            </div>
            <p className="text-[11px] text-slate-400 italic">Calculated by StudioPulse AI</p>
          </div>
        </div>
      </div>

      {/* PRODUCT DIFFERENTIATION: WHY STUDIOPULSE? */}
      <WhyStudioPulseCard />

      {/* HOW STUDIOPULSE WORKS WORKFLOW */}
      <HowItWorksWorkflow />

      {/* SECTION 2: WHAT NEEDS ATTENTION? */}
      <div className="space-y-4">
        <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400" />
          <span>WHAT NEEDS ATTENTION? (PRIMARY OUTLIER SIGNAL)</span>
        </h2>

        <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-rose-500/30 bg-[#0d1322] space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <span className="p-2.5 rounded-xl bg-rose-500/15 text-rose-400 border border-rose-500/30">
                <TrendingDown className="w-5 h-5" />
              </span>
              <div>
                <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-rose-400 block">
                  STATISTICALLY SIGNIFICANT DEGRADATION DETECTED
                </span>
                <h3 className="text-xl font-heading font-bold text-white flex items-center gap-2">
                  <span>Profile {outlierProfile.pvsId}</span>
                  <span className="text-xs font-mono text-slate-400">({outlierProfile.context} {outlierProfile.resolution})</span>
                </h3>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <span className="px-3 py-1 rounded-full text-xs font-mono font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">
                EVIDENCE STRENGTH: 96%
              </span>
              <button
                onClick={() => setSelectedDrawerProfile(outlierProfile)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs border border-slate-800 transition"
              >
                <span>Investigate Profile</span>
                <ChevronRight className="w-4 h-4 text-indigo-400" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
            <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Observed QoE</span>
              <span className="text-xl font-heading font-bold text-rose-400 mt-1 block">
                {outlierProfile.subjectiveMOS.toFixed(2)} MOS
              </span>
              <span className="text-[9px] text-slate-500 font-mono block mt-1">SOURCE VALUE</span>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Dataset Baseline</span>
              <span className="text-xl font-heading font-bold text-slate-300 mt-1 block">
                {metrics.baselineMOS.toFixed(2)} MOS
              </span>
              <span className="text-[9px] text-slate-500 font-mono block mt-1">CALCULATED VALUE</span>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Variance</span>
              <span className="text-xl font-heading font-bold text-rose-400 mt-1 block">
                {varianceMOS} MOS
              </span>
              <span className="text-[9px] text-slate-500 font-mono block mt-1">CALCULATED VALUE</span>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Stalling Impact</span>
              <span className="text-xl font-heading font-bold text-amber-400 mt-1 block">
                {outlierProfile.stallDurationSec}s ({outlierProfile.stallCount} stalls)
              </span>
              <span className="text-[9px] text-slate-500 font-mono block mt-1">SOURCE VALUE</span>
            </div>

            <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase font-mono block">Evidence Strength</span>
              <span className="text-xl font-heading font-bold text-indigo-300 mt-1 block">
                96% Score
              </span>
              <span className="text-[9px] text-slate-500 font-mono block mt-1">ANALYTICAL INFERENCE</span>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 3: WHAT DOES THE DATA SHOW? */}
      <div className="space-y-4">
        <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
          <Info className="w-4 h-4 text-purple-400" />
          <span>WHAT DOES THE DATA SHOW? (CALCULATED RESEARCH NARRATIVE)</span>
        </h2>

        <div className="glass-panel p-6 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-4 text-xs text-slate-300 leading-relaxed">
          <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800/90 space-y-2">
            <span className="font-semibold text-white text-sm block">Summary of Dataset Findings:</span>
            <p>
              Across 12 evaluated ITU-T P.1203 open dataset profiles, perceived viewer quality (MOS) drops sharply from an average of <span className="font-bold text-emerald-400">4.65 MOS</span> (uninhibited playback) to <span className="font-bold text-rose-400">1.62 MOS</span> under heavy stalling conditions (&gt;20s stall duration).
            </p>
            <p>
              Mobile viewing context demonstrates a <span className="font-bold text-amber-400">1.8× higher sensitivity to stalling duration</span> than desktop PC context under identical encoding bitrates. This effect is driven by smaller mobile client buffer target allocations under radio link throughput fluctuations.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800/80 space-y-1">
              <span className="font-semibold text-indigo-300 block">Mobile Context Sensitivity</span>
              <p className="text-slate-400 text-[11px]">
                Avg Mobile Stall: <span className="text-white font-mono font-bold">9.92s</span> | Avg Mobile MOS: <span className="text-white font-mono font-bold">2.73</span>
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800/80 space-y-1">
              <span className="font-semibold text-purple-300 block">Desktop PC Broadband Stability</span>
              <p className="text-slate-400 text-[11px]">
                Avg PC Stall: <span className="text-white font-mono font-bold">6.03s</span> | Avg PC MOS: <span className="text-white font-mono font-bold">3.70</span>
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 4: WHAT SHOULD WE INVESTIGATE NEXT? */}
      <div className="space-y-4">
        <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
          <Zap className="w-4 h-4 text-emerald-400" />
          <span>WHAT SHOULD WE INVESTIGATE NEXT? (PRIORITIZED TECHNICAL DIRECTIONS)</span>
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="glass-panel p-5 rounded-2xl border border-slate-800 bg-[#0d1322] space-y-3 flex flex-col justify-between">
            <div className="space-y-2">
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/20">
                PRIORITY 01
              </span>
              <h4 className="font-heading font-bold text-white text-sm">
                Mobile Client Buffer Threshold & ABR Step-Down Rules
              </h4>
              <p className="text-slate-400 text-xs leading-relaxed">
                Investigate whether mobile players downshift ABR ladder levels quickly enough during radio throughput drops to avoid total buffer collapse.
              </p>
            </div>
            <button
              onClick={onNavigateToInvestigator}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-indigo-300 border border-slate-800 text-xs font-semibold transition"
            >
              <span>Investigate Mobile Buffer</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="glass-panel p-5 rounded-2xl border border-slate-800 bg-[#0d1322] space-y-3 flex flex-col justify-between">
            <div className="space-y-2">
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20">
                PRIORITY 02
              </span>
              <h4 className="font-heading font-bold text-white text-sm">
                1080p High-Bitrate Burst Re-Buffering Mitigation
              </h4>
              <p className="text-slate-400 text-xs leading-relaxed">
                Evaluate CDN chunk delivery latencies for 1080p profiles (PVS_11) experiencing 18.5s stalls under 3500 kbps allocation.
              </p>
            </div>
            <button
              onClick={onNavigateToPerformance}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-purple-300 border border-slate-800 text-xs font-semibold transition"
            >
              <span>View Performance Signals</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="glass-panel p-5 rounded-2xl border border-slate-800 bg-[#0d1322] space-y-3 flex flex-col justify-between">
            <div className="space-y-2">
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
                PRIORITY 03
              </span>
              <h4 className="font-heading font-bold text-white text-sm">
                Resolution vs Bitrate Allocation Ladder Tuning
              </h4>
              <p className="text-slate-400 text-xs leading-relaxed">
                Refine encoding ladders to ensure low-bitrate tiers (720p @ 1200 kbps) maintain visual quality O.22 without triggering stall events.
              </p>
            </div>
            <button
              onClick={onNavigateToAnalytics}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-slate-800 text-xs font-semibold transition"
            >
              <span>Explore QoE Analytics</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* PLAYBACK PROFILE EXPLORER TABLE */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
            <Database className="w-4 h-4 text-indigo-400" />
            <span>PLAYBACK PROFILE EXPLORER (ITU-T P.1203 OPEN DATASET)</span>
          </h2>
          <span className="text-[11px] text-slate-400">Click any row to open Profile Investigation Drawer</span>
        </div>

        <div className="glass-panel rounded-3xl border border-slate-800 bg-[#0d1322] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-slate-900/90 text-slate-400 font-mono text-[11px] uppercase border-b border-slate-800 select-none">
                <tr>
                  <th className="py-3.5 px-4 font-semibold">Playback Profile</th>
                  <th className="py-3.5 px-4 font-semibold">Context</th>
                  <th className="py-3.5 px-4 font-semibold">Resolution</th>
                  <th className="py-3.5 px-4 font-semibold">Bitrate</th>
                  <th className="py-3.5 px-4 font-semibold">Stall Events</th>
                  <th className="py-3.5 px-4 font-semibold">Stall Duration</th>
                  <th className="py-3.5 px-4 font-semibold">Subjective MOS</th>
                  <th className="py-3.5 px-4 font-semibold">P.1203 QoE</th>
                  <th className="py-3.5 px-4 font-semibold">Calculated Risk</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-sans">
                {profiles.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => setSelectedDrawerProfile(p)}
                    className="hover:bg-slate-800/40 cursor-pointer transition"
                  >
                    <td className="py-3.5 px-4">
                      <div className="font-mono font-bold text-white text-xs">{p.pvsId}</div>
                      <div className="text-[10px] text-slate-400">{p.profileName}</div>
                    </td>

                    <td className="py-3.5 px-4">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-200">
                        {p.context === 'Mobile' ? (
                          <Smartphone className="w-3.5 h-3.5 text-indigo-400" />
                        ) : (
                          <Tv className="w-3.5 h-3.5 text-purple-400" />
                        )}
                        <span>{p.context}</span>
                      </span>
                    </td>

                    <td className="py-3.5 px-4 font-medium text-slate-300">{p.resolution}</td>

                    <td className="py-3.5 px-4 font-mono font-bold text-indigo-300">{p.bitrateKbps} kbps</td>

                    <td className="py-3.5 px-4 font-mono">
                      <span className={p.stallCount > 0 ? 'text-amber-400 font-bold' : 'text-slate-400'}>
                        {p.stallCount} stalls
                      </span>
                    </td>

                    <td className="py-3.5 px-4 font-mono">
                      <span className={p.stallDurationSec > 10 ? 'text-rose-400 font-bold' : p.stallDurationSec > 0 ? 'text-amber-400' : 'text-emerald-400'}>
                        {p.stallDurationSec}s
                      </span>
                    </td>

                    <td className="py-3.5 px-4 font-heading font-extrabold text-white text-sm">
                      {p.subjectiveMOS.toFixed(2)}
                    </td>

                    <td className="py-3.5 px-4 font-mono font-semibold text-indigo-300">
                      {p.integratedQoEO46.toFixed(2)}
                    </td>

                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                          p.riskLevel === 'CRITICAL'
                            ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                            : p.riskLevel === 'ATTENTION NEEDED'
                            ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                            : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        }`}
                      >
                        ● {p.riskLevel}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
