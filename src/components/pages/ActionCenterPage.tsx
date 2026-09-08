import React from 'react';
import { ACTION_PRIORITIES } from '../../data/mockData';
import { DataProvenanceBar } from '../common/DataProvenanceBar';
import { Zap, Sparkles, ArrowRight, GitFork, Info, CheckCircle2 } from 'lucide-react';

interface ActionCenterPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToEvidenceGraph?: () => void;
  onNavigateToMethodology?: () => void;
}

export const ActionCenterPage: React.FC<ActionCenterPageProps> = ({
  onNavigateToInvestigator,
  onNavigateToEvidenceGraph,
  onNavigateToMethodology
}) => {
  return (
    <div className="space-y-8 animate-in fade-in duration-300 pb-16 select-none">
      {/* Top Provenance Bar */}
      <DataProvenanceBar onOpenMethodology={onNavigateToMethodology} />

      {/* Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5 w-fit">
              <Zap className="w-3.5 h-3.5 text-indigo-400" />
              Evidence-Linked Remediation Roadmap
            </span>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              RECOMMENDED TECHNICAL ACTIONS
            </h1>
            <p className="text-slate-300 text-sm max-w-xl">
              "Prioritized next steps backed strictly by empirical evidence from the ITU-T P.1203 open dataset."
            </p>
          </div>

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

      {/* HIGHLIGHTED PRIMARY ACTION CARD */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-emerald-500/40 bg-[#0d1322] space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 text-emerald-400 font-mono font-bold text-xs uppercase tracking-wider">
            <Sparkles className="w-4 h-4" />
            <span>PRIMARY RECOMMENDED ACTION</span>
          </div>
          <span className="px-3 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
            EVIDENCE STRENGTH: VERY STRONG
          </span>
        </div>

        <h2 className="text-xl sm:text-2xl font-heading font-extrabold text-white">
          “Tune Mobile Client Buffer Safety Margins & ABR Downswitch Sensitivity”
        </h2>

        <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2 text-xs text-slate-300">
          <span className="font-semibold text-white block">WHY THIS ACTION?</span>
          <p className="leading-relaxed">
            ITU-T P.1203 dataset evidence proves that mobile playback profiles (PVS_05, PVS_01) suffer up to <span className="font-bold text-rose-400">-2.09 MOS points</span> of QoE loss due to 22.8s total stall duration under fluctuating wireless throughput.
          </p>
        </div>

        <div className="pt-2 flex flex-wrap items-center gap-3">
          <button
            onClick={onNavigateToInvestigator}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-lg shadow-emerald-600/20 transition"
          >
            <span>LAUNCH STAGED INVESTIGATION</span>
            <ArrowRight className="w-4 h-4" />
          </button>
          {onNavigateToEvidenceGraph && (
            <button
              onClick={onNavigateToEvidenceGraph}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-indigo-300 border border-slate-800 text-xs font-semibold transition"
            >
              <GitFork className="w-4 h-4" />
              <span>VIEW EVIDENCE GRAPH</span>
            </button>
          )}
        </div>
      </div>

      {/* Engineering Priority Stack */}
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-indigo-400" />
            <span>ENGINEERING PRIORITY STACK & SUPPORTING EVIDENCE</span>
          </h2>
          <span className="text-[10px] font-mono text-slate-400">
            EVIDENCE-LINKED ROADMAP
          </span>
        </div>

        <div className="space-y-5">
          {ACTION_PRIORITIES.map((item, idx) => (
            <div key={item.id} className="glass-panel p-6 rounded-2xl border border-slate-800 space-y-4 bg-[#0d1322]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                <div className="flex items-center gap-3">
                  <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-600/20 text-indigo-300 border border-indigo-500/40 font-mono">
                    {item.priorityCode}
                  </span>
                  <h3 className="font-heading font-bold text-white text-base">{item.priorityTitle}</h3>
                </div>

                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                    EVIDENCE STRENGTH: {idx === 0 ? 'VERY STRONG' : idx === 1 ? 'STRONG' : 'MODERATE'}
                  </span>
                </div>
              </div>

              {/* RECOMMENDED ACTION */}
              <div className="space-y-1 text-xs">
                <span className="font-mono font-bold text-indigo-400 uppercase text-[10px] block">RECOMMENDED ACTION</span>
                <p className="text-white font-semibold">{item.priorityTitle}</p>
              </div>

              {/* WHY THIS ACTION */}
              <div className="space-y-1 text-xs">
                <span className="font-mono font-bold text-purple-400 uppercase text-[10px] block">WHY THIS ACTION?</span>
                <p className="text-slate-300 leading-relaxed">{item.whySignal}</p>
              </div>

              {/* SUPPORTING EVIDENCE */}
              <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800/80 space-y-2 text-xs">
                <span className="font-mono font-bold text-teal-400 uppercase text-[10px] block">SUPPORTING EVIDENCE</span>
                <ul className="space-y-1 text-slate-300 text-[11px] font-mono">
                  <li>• Source MOS Rating: <span className="text-white font-bold">{idx === 0 ? '1.62 MOS (PVS_05)' : idx === 1 ? '2.05 MOS (PVS_11)' : '2.15 MOS (PVS_01)'}</span> (SOURCE VALUE)</li>
                  <li>• Dataset Baseline: <span className="text-indigo-300 font-bold">3.71 MOS</span> (CALCULATED VALUE)</li>
                  <li>• Calculated Variance: <span className="text-rose-400 font-bold">{idx === 0 ? '-2.09 MOS' : idx === 1 ? '-1.66 MOS' : '-1.56 MOS'}</span> (CALCULATED VALUE)</li>
                  <li>• Stalling Impact: <span className="text-amber-400 font-bold">{idx === 0 ? '22.8s total stall duration (5 stalls)' : idx === 1 ? '18.5s stall duration (4 stalls)' : '14.2s stall duration (3 stalls)'}</span> (SOURCE VALUE)</li>
                </ul>
              </div>

              {/* Action Button */}
              <div className="flex justify-end">
                <button
                  onClick={onNavigateToEvidenceGraph || onNavigateToInvestigator}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-indigo-300 border border-slate-800 text-xs font-semibold transition"
                >
                  <GitFork className="w-3.5 h-3.5 text-indigo-400" />
                  <span>VIEW SUPPORTING EVIDENCE</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Transparent Confidence Language Disclaimer */}
      <div className="p-5 rounded-2xl bg-slate-950 border border-slate-800 text-xs text-slate-400 space-y-1 font-sans">
        <div className="flex items-center gap-2 text-indigo-400 font-mono text-[10px] font-bold uppercase">
          <Info className="w-3.5 h-3.5" />
          <span>EVIDENCE STRENGTH METHODOLOGY & DISCLAIMER</span>
        </div>
        <p className="leading-relaxed">
          “Evidence strength represents the consistency and magnitude of supporting signals in the analyzed dataset. It does not represent a confirmed root cause probability.”
        </p>
      </div>
    </div>
  );
};
