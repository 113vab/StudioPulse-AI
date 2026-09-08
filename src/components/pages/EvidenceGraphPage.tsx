import React, { useState } from 'react';
import type { EvidenceNode } from '../../types';
import { EVIDENCE_NODES } from '../../data/mockData';
import { GitFork, Info, ArrowRight } from 'lucide-react';

interface EvidenceGraphPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToActionCenter: () => void;
}

export const EvidenceGraphPage: React.FC<EvidenceGraphPageProps> = ({
  onNavigateToInvestigator,
  onNavigateToActionCenter
}) => {
  const [selectedNode, setSelectedNode] = useState<EvidenceNode>(EVIDENCE_NODES[0]);

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16">
      {/* Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-2">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5 w-fit">
              <GitFork className="w-3.5 h-3.5 text-indigo-400" />
              Signature Visual Topology
            </span>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              EVIDENCE GRAPH
            </h1>
            <p className="text-slate-300 text-sm max-w-xl">
              "Explore how StudioPulse reached its investigation direction across the ITU-T P.1203 open dataset."
            </p>
          </div>

          <button
            onClick={onNavigateToInvestigator}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition"
          >
            <span>Run AI Investigator</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Interactive Graph & Telemetry Inspector Split */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Side: Visual Interactive Node Graph Canvas (2 Spans) */}
        <div className="lg:col-span-2 glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] relative min-h-[560px] flex flex-col justify-between overflow-hidden">
          <div className="flex items-center justify-between text-xs text-slate-400 border-b border-slate-800 pb-3">
            <span>Graph Canvas: ITU-T P.1203 Telemetry Topology</span>
            <span className="text-indigo-400 font-mono">Click any node to inspect evidence drawer</span>
          </div>

          {/* Interactive Topology Graph */}
          <div className="my-8 flex flex-col items-center justify-center space-y-6">
            {/* Center Root Node */}
            <div className="w-full flex justify-center">
              <button
                onClick={() => setSelectedNode(EVIDENCE_NODES[0])}
                className={`p-4 rounded-2xl border transition-all text-center min-w-[260px] shadow-lg ${
                  selectedNode.id === EVIDENCE_NODES[0].id
                    ? 'bg-rose-950/80 border-rose-500 text-white ring-2 ring-rose-500/50'
                    : 'bg-slate-900 border-slate-800 text-slate-200 hover:border-slate-700'
                }`}
              >
                <span className="text-[10px] font-bold text-rose-400 uppercase tracking-wider block">
                  QUALITY SIGNAL
                </span>
                <span className="font-heading font-extrabold text-sm block">
                  PVS_05_HD_HEAVY_STALL_MOB
                </span>
              </button>
            </div>

            {/* Connector */}
            <div className="h-6 w-0.5 bg-slate-700"></div>

            {/* Connected Evidence Nodes */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 w-full text-center">
              <button
                onClick={() => setSelectedNode(EVIDENCE_NODES[2])}
                className={`p-3 rounded-xl border text-xs transition-all ${
                  selectedNode.id === EVIDENCE_NODES[2].id
                    ? 'bg-indigo-950 border-indigo-500 text-white ring-2 ring-indigo-500/40'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <span className="text-[9px] text-indigo-400 font-bold block">CONTEXT</span>
                <span className="font-bold">Mobile Viewing Context</span>
              </button>

              <button
                onClick={() => setSelectedNode(EVIDENCE_NODES[3])}
                className={`p-3 rounded-xl border text-xs transition-all ${
                  selectedNode.id === EVIDENCE_NODES[3].id
                    ? 'bg-indigo-950 border-indigo-500 text-white ring-2 ring-indigo-500/40'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <span className="text-[9px] text-amber-400 font-bold block">STALL FREQUENCY</span>
                <span className="font-bold">5 Stalling Events</span>
              </button>

              <button
                onClick={() => setSelectedNode(EVIDENCE_NODES[3])}
                className={`p-3 rounded-xl border text-xs transition-all ${
                  selectedNode.id === EVIDENCE_NODES[3].id
                    ? 'bg-indigo-950 border-indigo-500 text-white ring-2 ring-indigo-500/40'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <span className="text-[9px] text-amber-400 font-bold block">STALL DURATION</span>
                <span className="font-bold">22.8s Total Stall</span>
              </button>

              <button
                onClick={() => setSelectedNode(EVIDENCE_NODES[4])}
                className={`p-3 rounded-xl border text-xs transition-all ${
                  selectedNode.id === EVIDENCE_NODES[4].id
                    ? 'bg-indigo-950 border-indigo-500 text-white ring-2 ring-indigo-500/40'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <span className="text-[9px] text-rose-400 font-bold block">OBSERVED MOS</span>
                <span className="font-bold">1.62 / 5.0 MOS</span>
              </button>
            </div>

            {/* Connector */}
            <div className="h-6 w-0.5 bg-slate-700"></div>

            {/* Level 3: Evidence Strength & Action */}
            <div className="w-full space-y-3">
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-center text-xs">
                <span className="text-slate-400">Evidence Strength: </span>
                <strong className="text-indigo-300 font-bold">STRONG</strong>
              </div>

              <button
                onClick={() => setSelectedNode(EVIDENCE_NODES[6])}
                className={`w-full p-4 rounded-2xl border text-left transition-all ${
                  selectedNode.id === EVIDENCE_NODES[6].id
                    ? 'bg-teal-950 border-teal-500 ring-2 ring-teal-500/40'
                    : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                }`}
              >
                <span className="text-[10px] font-bold text-teal-400 uppercase tracking-wider block">
                  RECOMMENDED INVESTIGATION DIRECTION
                </span>
                <p className="text-xs text-slate-200 font-medium mt-1">
                  "Review buffering resilience and adaptive bitrate behaviour under repeated stall conditions."
                </p>
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-400 border-t border-slate-800 pt-3">
            <span>Topology Layout: Data Provenance Directed Graph</span>
            <span className="text-teal-400 font-semibold">100% Traceable to ITU-T P.1203</span>
          </div>
        </div>

        {/* Right Side: Telemetry Inspector Drawer (1 Span) */}
        <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-6 bg-[#0d1322]">
          <div className="flex items-center justify-between border-b border-slate-800 pb-4">
            <div className="flex items-center gap-2">
              <Info className="w-4 h-4 text-indigo-400" />
              <h3 className="font-heading font-bold text-white text-base">Evidence Inspector</h3>
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-mono">
              INSPECTOR ACTIVE
            </span>
          </div>

          <div className="space-y-4">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Selected Node
              </span>
              <h4 className="text-lg font-heading font-extrabold text-white">
                {selectedNode.label}
              </h4>
              <p className="text-xs text-indigo-400 font-semibold">{selectedNode.sublabel}</p>
            </div>

            <div className="space-y-3 pt-2">
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                <span className="text-slate-400 block text-[10px]">Source Value</span>
                <span className="font-mono font-bold text-rose-400 text-sm">{selectedNode.observedValue}</span>
                <span className="text-[9px] text-slate-500 block">DIRECT FROM DATASET</span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                <span className="text-slate-400 block text-[10px]">Calculated Baseline</span>
                <span className="font-mono font-semibold text-slate-300 text-sm">{selectedNode.baselineValue}</span>
                <span className="text-[9px] text-slate-500 block">CALCULATED VALUE</span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                <span className="text-slate-400 block text-[10px]">Variance</span>
                <span className="font-mono font-bold text-amber-400 text-sm">{selectedNode.variance}</span>
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-800 text-xs">
              <span className="font-bold text-slate-300 block">Explanation</span>
              <p className="text-slate-400 leading-relaxed">{selectedNode.evidenceText}</p>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-800 text-xs">
              <span className="font-bold text-slate-300 block">Detection Rule</span>
              <p className="text-indigo-300 font-mono text-[11px]">{selectedNode.ruleTriggered}</p>
            </div>

            <div className="pt-4">
              <button
                onClick={onNavigateToActionCenter}
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm transition"
              >
                View Action Priorities
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
