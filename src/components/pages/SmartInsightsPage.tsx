import React, { useState } from 'react';
import { SMART_INSIGHTS } from '../../data/mockData';
import { Lightbulb, ArrowRight, ChevronDown, ChevronUp } from 'lucide-react';

interface SmartInsightsPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToPerformance: () => void;
}

export const SmartInsightsPage: React.FC<SmartInsightsPageProps> = ({
  onNavigateToInvestigator
}) => {
  const [openDrawerId, setOpenDrawerId] = useState<string | null>(null);

  const toggleDrawer = (id: string) => {
    setOpenDrawerId(openDrawerId === id ? null : id);
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-300 pb-16">
      {/* Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-indigo-500/20 bg-gradient-to-br from-slate-900/90 via-indigo-950/20 to-slate-900/90 relative">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5 w-fit">
              <Lightbulb className="w-3.5 h-3.5 text-indigo-400" />
              Evidence-Based Intelligence
            </span>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              INTELLIGENT INSIGHTS
            </h1>
            <p className="text-slate-300 text-sm max-w-xl">
              "Data-backed signals discovered across streaming quality telemetry from the ITU-T P.1203 open dataset."
            </p>
          </div>

          <button
            onClick={onNavigateToInvestigator}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition"
          >
            <span>Open AI Investigator</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Structured 4-Part Insights Cards */}
      <div className="space-y-6">
        {SMART_INSIGHTS.map((insight) => {
          const isOpen = openDrawerId === insight.id;

          return (
            <div
              key={insight.id}
              className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 space-y-6 bg-slate-900/80 hover:border-slate-700 transition"
            >
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-400">
                    CATEGORY: {insight.category}
                  </span>
                  <h2 className="text-xl font-heading font-bold text-white">{insight.title}</h2>
                </div>

                <span
                  className={`px-3 py-1 rounded-full text-xs font-extrabold ${
                    insight.severity === 'Critical'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      : insight.severity === 'Warning'
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  }`}
                >
                  SEVERITY: {insight.severity}
                </span>
              </div>

              {/* 4-Part Structured Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
                  <span className="text-[10px] font-bold uppercase text-indigo-400 block">1. SIGNAL</span>
                  <p className="text-slate-200 font-medium leading-relaxed">{insight.signal}</p>
                </div>

                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
                  <span className="text-[10px] font-bold uppercase text-cyan-400 block">2. EVIDENCE</span>
                  <p className="text-slate-200 font-medium leading-relaxed">{insight.evidence}</p>
                </div>

                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
                  <span className="text-[10px] font-bold uppercase text-amber-400 block">3. WHY IT MATTERS</span>
                  <p className="text-slate-200 font-medium leading-relaxed">{insight.whyItMatters}</p>
                </div>

                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
                  <span className="text-[10px] font-bold uppercase text-emerald-400 block">
                    4. RECOMMENDED ACTION
                  </span>
                  <p className="text-slate-200 font-medium leading-relaxed">{insight.recommendedAction}</p>
                </div>
              </div>

              {/* Expandable Evidence Drawer Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-800">
                <button
                  onClick={() => toggleDrawer(insight.id)}
                  className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-400 hover:text-indigo-300 transition"
                >
                  <span>[ VIEW EVIDENCE DETAILS ]</span>
                  {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>

                <span className="text-[10px] text-slate-500 font-mono">
                  PROVENANCE: ITU-T P.1203 MODEL O.46
                </span>
              </div>

              {/* Drawer Content */}
              {isOpen && insight.evidenceDetails && (
                <div className="p-5 rounded-2xl bg-slate-950 border border-indigo-500/30 space-y-3 text-xs animate-in fade-in">
                  <h4 className="font-bold text-white text-xs uppercase tracking-wider text-indigo-300">
                    EVIDENCE DRAWER & TELEMETRY RULES
                  </h4>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">Observed Value</span>
                      <span className="font-mono font-bold text-rose-400">{insight.evidenceDetails.observedValue}</span>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">Baseline Value</span>
                      <span className="font-mono font-semibold text-slate-300">{insight.evidenceDetails.baselineValue}</span>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">Variance</span>
                      <span className="font-mono font-bold text-amber-400">{insight.evidenceDetails.variance}</span>
                    </div>

                    <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">Affected Dimension</span>
                      <span className="font-semibold text-indigo-300">{insight.evidenceDetails.affectedDimension}</span>
                    </div>
                  </div>

                  <p className="text-slate-400 text-[11px]">
                    <strong>Detection Rule Triggered:</strong> {insight.evidenceDetails.ruleTriggered}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
