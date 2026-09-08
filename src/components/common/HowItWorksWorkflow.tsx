import React, { useState } from 'react';
import {
  Database,
  Cpu,
  Activity,
  AlertTriangle,
  GitFork,
  Compass,
  CheckCircle2
} from 'lucide-react';
import type { ProvenanceCategory } from '../../types';

interface WorkflowStage {
  id: string;
  stepNumber: number;
  title: string;
  provenance: ProvenanceCategory;
  icon: React.ReactNode;
  input: string;
  process: string;
  output: string;
}

export const HowItWorksWorkflow: React.FC = () => {
  const stages: WorkflowStage[] = [
    {
      id: 'stage-1',
      stepNumber: 1,
      title: 'ITU-T P.1203 OPEN DATASET',
      provenance: 'SOURCE VALUE',
      icon: <Database className="w-4 h-4 text-indigo-400" />,
      input: 'Public HAS QoE standardization research dataset (Robitza et al.).',
      process: 'Load PVS test profile parameters (MOS, bitrate, stalls, resolution, context).',
      output: 'Verified raw research dataset records (12 PVS test profiles).'
    },
    {
      id: 'stage-2',
      stepNumber: 2,
      title: 'DATA PROCESSING',
      provenance: 'SOURCE VALUE',
      icon: <Cpu className="w-4 h-4 text-indigo-400" />,
      input: 'Raw PVS test parameters.',
      process: 'Structure records into standardized mobile and PC viewing context schemas.',
      output: 'Cleaned & indexed playback profile dataset.'
    },
    {
      id: 'stage-3',
      stepNumber: 3,
      title: 'QoE BASELINE CALCULATION',
      provenance: 'CALCULATED VALUE',
      icon: <Activity className="w-4 h-4 text-purple-400" />,
      input: 'Source QoE and MOS values.',
      process: 'Calculate dataset mean (μ = 3.71 MOS) and statistical deviation (σ = 0.98).',
      output: 'Expected performance baseline for comparative analysis.'
    },
    {
      id: 'stage-4',
      stepNumber: 4,
      title: 'RULE-BASED SIGNAL DETECTION',
      provenance: 'CALCULATED VALUE',
      icon: <AlertTriangle className="w-4 h-4 text-purple-400" />,
      input: 'Playback profile metrics vs calculated baselines.',
      process: 'Evaluate Z-scores (Z ≤ -1.0) and stall duration thresholds (>10s).',
      output: 'Statistically significant performance signals & severity classification.'
    },
    {
      id: 'stage-5',
      stepNumber: 5,
      title: 'EVIDENCE ANALYSIS',
      provenance: 'ANALYTICAL INFERENCE',
      icon: <GitFork className="w-4 h-4 text-amber-400" />,
      input: 'Detected signals and profile metric dimensions.',
      process: 'Aggregate supporting metrics (stall count, bitrate allocation, context sensitivity).',
      output: 'Ranked evidence nodes and evidence strength scores (0% - 100%).'
    },
    {
      id: 'stage-6',
      stepNumber: 6,
      title: 'INVESTIGATION DIRECTION',
      provenance: 'ANALYTICAL INFERENCE',
      icon: <Compass className="w-4 h-4 text-amber-400" />,
      input: 'Ranked evidence nodes and contextual variance.',
      process: 'Synthesize evidence to determine primary area of concern.',
      output: 'Targeted investigation directions (e.g. mobile player buffer safety).'
    },
    {
      id: 'stage-7',
      stepNumber: 7,
      title: 'RECOMMENDED NEXT ACTION',
      provenance: 'ANALYTICAL INFERENCE',
      icon: <CheckCircle2 className="w-4 h-4 text-emerald-400" />,
      input: 'Prioritized investigation directions.',
      process: 'Map analytical findings to engineering remediation steps.',
      output: 'Evidence-linked action items and technical roadmap.'
    }
  ];

  const [activeStageId, setActiveStageId] = useState<string>('stage-3');
  const activeStage = stages.find((s) => s.id === activeStageId) || stages[2];

  return (
    <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-6 select-none">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-indigo-400 block">
            INTERACTIVE METHODOLOGY PIPELINE
          </span>
          <h2 className="text-xl font-heading font-extrabold text-white">
            HOW STUDIOPULSE WORKS
          </h2>
        </div>
        <span className="text-xs text-slate-400 italic">Click any stage to view Input / Process / Output breakdown</span>
      </div>

      {/* Stage Chips Flow Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2.5">
        {stages.map((s) => {
          const isActive = s.id === activeStageId;

          return (
            <button
              key={s.id}
              onClick={() => setActiveStageId(s.id)}
              className={`p-3 rounded-2xl border text-left transition-all flex flex-col justify-between space-y-2 ${
                isActive
                  ? 'bg-indigo-600/20 border-indigo-500 shadow-md ring-1 ring-indigo-500/40'
                  : 'bg-slate-900/80 border-slate-800 hover:border-slate-700 hover:bg-slate-800/60'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono font-bold text-slate-400">0{s.stepNumber}</span>
                {s.icon}
              </div>

              <div>
                <span className="font-heading font-bold text-white text-[11px] block leading-tight">
                  {s.title}
                </span>
                <span
                  className={`text-[9px] font-mono block mt-1 ${
                    s.provenance === 'SOURCE VALUE'
                      ? 'text-teal-400'
                      : s.provenance === 'CALCULATED VALUE'
                      ? 'text-purple-400'
                      : 'text-amber-400'
                  }`}
                >
                  {s.provenance}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Active Stage Details Panel */}
      <div className="p-6 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <span className="font-mono text-xs font-bold text-indigo-400 px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/20">
              STAGE 0{activeStage.stepNumber}
            </span>
            <h3 className="font-heading font-bold text-white text-base">{activeStage.title}</h3>
          </div>

          <span
            className={`text-[10px] font-mono font-bold px-2.5 py-0.5 rounded border ${
              activeStage.provenance === 'SOURCE VALUE'
                ? 'bg-teal-500/10 text-teal-400 border-teal-500/20'
                : activeStage.provenance === 'CALCULATED VALUE'
                ? 'bg-purple-500/10 text-purple-400 border-purple-500/20'
                : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
            }`}
          >
            {activeStage.provenance}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-sans">
          <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">INPUT</span>
            <p className="text-slate-200 leading-relaxed">{activeStage.input}</p>
          </div>

          <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
            <span className="text-[10px] font-mono font-bold text-indigo-300 uppercase block">PROCESS</span>
            <p className="text-slate-200 leading-relaxed">{activeStage.process}</p>
          </div>

          <div className="p-4 rounded-xl bg-indigo-500/10 border border-indigo-500/20 space-y-1">
            <span className="text-[10px] font-mono font-bold text-emerald-400 uppercase block">OUTPUT</span>
            <p className="text-slate-100 font-semibold leading-relaxed">{activeStage.output}</p>
          </div>
        </div>
      </div>
    </div>
  );
};
