import React from 'react';
import { DATASET_METADATA } from '../../data/mockData';
import { DataProvenanceBar } from '../common/DataProvenanceBar';
import { WhyStudioPulseCard } from '../common/WhyStudioPulseCard';
import { Database, ArrowRight, CheckCircle2, HelpCircle } from 'lucide-react';

interface AboutProjectPageProps {
  onNavigateToMethodology: () => void;
}

export const AboutProjectPage: React.FC<AboutProjectPageProps> = ({
  onNavigateToMethodology
}) => {
  return (
    <div className="space-y-8 animate-in fade-in duration-300 pb-16 select-none">
      {/* Top Provenance Bar */}
      <DataProvenanceBar onOpenMethodology={onNavigateToMethodology} />

      {/* Hero Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5 w-fit">
              <Database className="w-3.5 h-3.5 text-indigo-400" />
              Platform Architecture & Identity
            </span>
            <h1 className="text-3xl sm:text-4xl font-heading font-extrabold text-white tracking-tight">
              ABOUT STUDIOPULSE AI
            </h1>
            <p className="text-slate-300 text-sm sm:text-base leading-relaxed">
              "StudioPulse doesn't just show what's wrong. It investigates why."
            </p>
          </div>

          <button
            onClick={onNavigateToMethodology}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm transition"
          >
            <span>View Data & Methodology</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* JUDGE-FRIENDLY PROJECT OVERVIEW */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-6">
        <h2 className="text-xl font-heading font-extrabold text-white">
          PROJECT OVERVIEW & FOUNDATIONAL PARADIGM
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs font-sans">
          {/* THE PROBLEM */}
          <div className="p-5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
            <span className="font-mono font-bold text-rose-400 uppercase text-[10px] block flex items-center gap-1.5">
              <HelpCircle className="w-3.5 h-3.5" />
              <span>THE PROBLEM</span>
            </span>
            <p className="text-slate-300 leading-relaxed font-medium">
              Streaming quality data can contain many performance metrics, but identifying where engineers should begin investigating can require significant manual analysis across disparate charts.
            </p>
          </div>

          {/* THE SOLUTION */}
          <div className="p-5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
            <span className="font-mono font-bold text-emerald-400 uppercase text-[10px] block flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>THE SOLUTION</span>
            </span>
            <p className="text-slate-300 leading-relaxed font-medium">
              StudioPulse transforms QoE research data into a structured, evidence-backed investigation workflow that turns raw metrics into prioritized technical next steps.
            </p>
          </div>
        </div>

        {/* THE DIFFERENCE */}
        <div className="p-5 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 space-y-3">
          <span className="font-mono font-bold text-indigo-300 uppercase text-[10px] block">
            THE DIFFERENCE: BEYOND STATIC DASHBOARDS
          </span>

          <div className="text-xs text-slate-300 space-y-2 font-sans">
            <p>Instead of stopping at <strong className="text-white">“What happened?”</strong>, StudioPulse continues with:</p>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
              <li className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-indigo-300 font-bold">
                1. “Where is the strongest signal?”
              </li>
              <li className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-indigo-300 font-bold">
                2. “What evidence supports it?”
              </li>
              <li className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-amber-300 font-bold">
                3. “What remains uncertain?”
              </li>
              <li className="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800 text-emerald-300 font-bold">
                4. “What should be investigated next?”
              </li>
            </ul>
          </div>
        </div>

        {/* THE DATA & THE ANALYTICS */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
          <div className="p-5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
            <span className="font-mono font-bold text-teal-400 uppercase text-[10px] block">
              THE DATA (ITU-T P.1203 OPEN DATASET)
            </span>
            <p className="text-slate-300 leading-relaxed">
              Public research dataset created for HTTP Adaptive Streaming Quality of Experience (HAS QoE) standardization.
            </p>
            <p className="text-indigo-400 font-mono text-[11px] pt-1">{DATASET_METADATA.paperCitation}</p>
          </div>

          <div className="p-5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
            <span className="font-mono font-bold text-purple-400 uppercase text-[10px] block">
              THE ANALYTICS (STUDIOPULSE ENGINE)
            </span>
            <p className="text-slate-300 leading-relaxed font-mono text-[11px]">
              StudioPulse calculates: QoE baselines • Performance deviations • Statistical comparisons • Rule-based signals • Evidence strength • Prioritized next steps.
            </p>
          </div>
        </div>
      </div>

      {/* WHY STUDIOPULSE CARD */}
      <WhyStudioPulseCard />
    </div>
  );
};
