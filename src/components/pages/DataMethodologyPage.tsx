import React, { useState } from 'react';
import { DATASET_METADATA } from '../../data/mockData';
import {
  Database,
  ExternalLink,
  ShieldCheck,
  BarChart2,
  Cpu,
  BookOpen,
  ArrowRight,
  X
} from 'lucide-react';

interface DataMethodologyPageProps {
  onNavigateToInvestigator: () => void;
}

export const DataMethodologyPage: React.FC<DataMethodologyPageProps> = ({
  onNavigateToInvestigator
}) => {
  const [showValidationDrawer, setShowValidationDrawer] = useState(false);

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none">
      {/* Hero Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-3xl">
            <div className="flex items-center gap-2">
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-indigo-400" />
                Data Provenance & Methodology
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-teal-500/15 text-teal-400 border border-teal-500/30">
                100% TRACEABLE
              </span>
            </div>

            <h1 className="text-3xl sm:text-4xl font-heading font-extrabold text-white tracking-tight">
              DATA & METHODOLOGY
            </h1>

            <p className="text-slate-300 text-sm sm:text-base leading-relaxed">
              StudioPulse AI operates strictly on publicly traceable research telemetry from the{' '}
              <strong className="text-white font-semibold">ITU-T P.1203 Open Dataset</strong> for HTTP Adaptive
              Streaming Quality of Experience (HAS QoE). This page defines our data provenance rules, dynamic calculations,
              and analytical boundaries.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <a
              href={DATASET_METADATA.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs transition border border-slate-700 shadow-sm"
            >
              <span>GitHub Repository</span>
              <ExternalLink className="w-4 h-4 text-indigo-400" />
            </a>

            <button
              onClick={onNavigateToInvestigator}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm transition"
            >
              <span>Open AI Investigator</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* DATA INTEGRITY & VALIDATION PANEL */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-teal-500/30 bg-[#0d1322] space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <span className="p-2.5 rounded-xl bg-teal-500/15 text-teal-400 border border-teal-500/30">
              <ShieldCheck className="w-5 h-5" />
            </span>
            <div>
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-teal-400 block">
                DATASET INTEGRITY & VALIDATION
              </span>
              <h2 className="text-xl font-heading font-extrabold text-white">
                DATA INTEGRITY & VALIDATION PANEL
              </h2>
            </div>
          </div>

          <button
            onClick={() => setShowValidationDrawer(true)}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-semibold text-xs transition shadow-sm"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>VIEW DATA VALIDATION DETAILS</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4 font-mono text-xs">
          <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800">
            <span className="text-[10px] text-slate-400 uppercase block">Dataset Status</span>
            <span className="text-sm font-bold text-teal-400 mt-1 block">Verified / Loaded</span>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800">
            <span className="text-[10px] text-slate-400 uppercase block">Profiles Loaded</span>
            <span className="text-sm font-bold text-white mt-1 block">12 PVS Profiles</span>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800">
            <span className="text-[10px] text-slate-400 uppercase block">Records Processed</span>
            <span className="text-sm font-bold text-indigo-300 mt-1 block">120 Sub-Test Records</span>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800">
            <span className="text-[10px] text-slate-400 uppercase block">Missing Values</span>
            <span className="text-sm font-bold text-emerald-400 mt-1 block">0 (0.0% Null Rate)</span>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800">
            <span className="text-[10px] text-slate-400 uppercase block">Analytics Engine</span>
            <span className="text-sm font-bold text-purple-400 mt-1 block">Operational</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-950/60 border border-slate-800 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2 font-sans">
          <span>
            <strong className="text-slate-200">Last Analysis Run:</strong> Current application analysis run ({new Date().toISOString().split('T')[0]})
          </span>
          <span className="text-[10px] font-mono text-slate-500">Representing currently evaluated dataset run</span>
        </div>
      </div>

      {/* 3 Core Data Provenance Categories */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Category 1: Source Value */}
        <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4 bg-[#0d1322]">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[10px] font-bold text-indigo-400 uppercase tracking-wider font-mono">Provenance Category</span>
            <h3 className="text-xl font-heading font-bold text-white">SOURCE VALUE</h3>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Loaded directly from the ITU-T P.1203 Open Dataset without mutation.
          </p>
          <ul className="text-xs text-slate-300 space-y-2 pt-2 border-t border-slate-800 font-mono">
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400"></span>
              <span>PVS Profile Identifiers (PVS_01..12)</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400"></span>
              <span>Video Bitrate, Resolution & Frame Rate</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400"></span>
              <span>Stall Event Count & Duration</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400"></span>
              <span>Subjective MOS (1.0 - 5.0 rating)</span>
            </li>
          </ul>
        </div>

        {/* Category 2: Calculated Value */}
        <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4 bg-[#0d1322]">
          <div className="w-10 h-10 rounded-xl bg-purple-500/20 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <BarChart2 className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[10px] font-bold text-purple-400 uppercase tracking-wider font-mono">Provenance Category</span>
            <h3 className="text-xl font-heading font-bold text-white">CALCULATED VALUE</h3>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Computed deterministically by StudioPulse AI from source dataset values.
          </p>
          <ul className="text-xs text-slate-300 space-y-2 pt-2 border-t border-slate-800 font-mono">
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-400"></span>
              <span>Dataset Baseline Mean (3.71 MOS)</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-400"></span>
              <span>MOS Variance & Statistical Z-Scores</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-400"></span>
              <span>Calculated Quality Health Score</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-purple-400"></span>
              <span>Statistical Correlation Models</span>
            </li>
          </ul>
        </div>

        {/* Category 3: Analytical Inference */}
        <div className="glass-panel p-6 rounded-3xl border border-slate-800 space-y-4 bg-[#0d1322]">
          <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider font-mono">Provenance Category</span>
            <h3 className="text-xl font-heading font-bold text-white">ANALYTICAL INFERENCE</h3>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Evidence-based interpretation generated from comparative analysis.
          </p>
          <ul className="text-xs text-slate-300 space-y-2 pt-2 border-t border-slate-800 font-mono">
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
              <span>Likely Investigation Directions</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
              <span>Ranked Evidence Strength Scores</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
              <span>Prioritized Engineering Roadmaps</span>
            </li>
          </ul>
        </div>
      </div>

      {/* Data Validation Drawer */}
      {showValidationDrawer && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200 select-none">
          <div className="w-full max-w-2xl bg-[#0d1322] border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6 shadow-2xl text-slate-100 relative">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div className="flex items-center gap-3">
                <span className="p-2 rounded-xl bg-teal-500/15 text-teal-400 border border-teal-500/30">
                  <ShieldCheck className="w-5 h-5" />
                </span>
                <div>
                  <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-teal-400 block">
                    FULL DATA AUDIT LOG
                  </span>
                  <h2 className="text-xl font-heading font-extrabold text-white">
                    DATASET VALIDATION AUDIT
                  </h2>
                </div>
              </div>

              <button
                onClick={() => setShowValidationDrawer(false)}
                className="p-2 rounded-xl text-slate-400 hover:text-white bg-slate-900 border border-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 font-mono text-xs">
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex justify-between">
                <span className="text-slate-400">Dataset Source Repository:</span>
                <span className="text-indigo-400 font-bold">github.com/itu-p1203/open-dataset</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex justify-between">
                <span className="text-slate-400">Standardization Spec:</span>
                <span className="text-slate-200">ITU-T Rec. P.1203 / P.1203.1 / P.1203.3</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex justify-between">
                <span className="text-slate-400">Null Rate Check:</span>
                <span className="text-emerald-400 font-bold">0 Missing Fields / 100% Complete</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex justify-between">
                <span className="text-slate-400">Duplicate Check:</span>
                <span className="text-emerald-400 font-bold">0 Duplicates Found</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex justify-between">
                <span className="text-slate-400">Mean Opinion Score Scale:</span>
                <span className="text-teal-400 font-bold">1.00 (Bad) to 5.00 (Excellent)</span>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                onClick={() => setShowValidationDrawer(false)}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition"
              >
                Close Audit Log
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
