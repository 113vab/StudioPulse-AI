import React from 'react';
import { CheckCircle2, XCircle, Sparkles } from 'lucide-react';

export const WhyStudioPulseCard: React.FC = () => {
  return (
    <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-indigo-500/30 bg-[#0d1322] space-y-6 select-none">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <span className="p-2.5 rounded-xl bg-indigo-500/15 text-indigo-400 border border-indigo-500/30">
            <Sparkles className="w-5 h-5" />
          </span>
          <div>
            <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-indigo-400 block">
              PRODUCT DIFFERENTIATION & INNOVATION
            </span>
            <h2 className="text-xl font-heading font-extrabold text-white">
              WHY STUDIOPULSE?
            </h2>
          </div>
        </div>

        <span className="px-3 py-1 rounded-full text-xs font-mono font-bold bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
          INVESTIGATION WORKFLOW
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Traditional Analytics Column */}
        <div className="p-5 rounded-2xl bg-slate-950/60 border border-slate-800 space-y-4">
          <div className="flex items-center gap-2 text-slate-400 font-mono text-xs font-bold uppercase tracking-wider">
            <XCircle className="w-4 h-4 text-slate-500" />
            <span>TRADITIONAL ANALYTICS</span>
          </div>

          <div className="space-y-3 font-sans text-xs">
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/60 border border-slate-800/80 text-slate-400">
              <span className="font-mono text-slate-500 font-bold">1.</span>
              <span>Shows raw metric counts & line charts</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/60 border border-slate-800/80 text-slate-400">
              <span className="font-mono text-slate-500 font-bold">2.</span>
              <span>Displays static dashboard widgets</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/60 border border-slate-800/80 text-slate-400">
              <span className="font-mono text-slate-500 font-bold">3.</span>
              <span>Requires engineers to manually find root cause</span>
            </div>
          </div>
        </div>

        {/* StudioPulse Column */}
        <div className="p-5 rounded-2xl bg-indigo-500/5 border border-indigo-500/30 space-y-4">
          <div className="flex items-center gap-2 text-indigo-300 font-mono text-xs font-bold uppercase tracking-wider">
            <CheckCircle2 className="w-4 h-4 text-indigo-400" />
            <span>STUDIOPULSE AI WORKFLOW</span>
          </div>

          <div className="space-y-2 font-sans text-xs">
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/90 border border-indigo-500/20 text-slate-200">
              <span className="font-mono text-indigo-400 font-bold">1.</span>
              <span>Analyzes raw streaming data deterministically</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/90 border border-indigo-500/20 text-slate-200">
              <span className="font-mono text-indigo-400 font-bold">2.</span>
              <span>Detects unusual performance signals & Z-scores</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/90 border border-indigo-500/20 text-slate-200">
              <span className="font-mono text-indigo-400 font-bold">3.</span>
              <span>Compares profiles against calculated baselines</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/90 border border-indigo-500/20 text-slate-200">
              <span className="font-mono text-indigo-400 font-bold">4.</span>
              <span>Collects & ranks supporting signal evidence</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-900/90 border border-indigo-500/20 text-slate-200">
              <span className="font-mono text-indigo-400 font-bold">5.</span>
              <span>Identifies the strongest investigation direction</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-indigo-600/20 border border-indigo-500/40 text-indigo-200 font-semibold">
              <span className="font-mono text-indigo-400 font-bold">6.</span>
              <span>Recommends the prioritized next best action</span>
            </div>
          </div>
        </div>
      </div>

      <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 text-center text-xs text-slate-300 font-medium italic">
        “StudioPulse goes beyond visualization by turning streaming QoE data into an evidence-backed investigation workflow.”
      </div>
    </div>
  );
};
