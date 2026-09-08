import React from 'react';
import { INCIDENTS_LIST } from '../../data/mockData';
import {
  AlertOctagon,
  ArrowRight,
  Activity
} from 'lucide-react';

interface IncidentsPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToActionCenter: () => void;
}

export const IncidentsPage: React.FC<IncidentsPageProps> = ({
  onNavigateToInvestigator
}) => {
  const mainIncident = INCIDENTS_LIST[0];

  return (
    <div className="space-y-8 animate-in fade-in duration-300 pb-16">
      {/* Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-rose-500/20 bg-gradient-to-br from-slate-900/90 via-rose-950/20 to-slate-900/90 relative">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40 uppercase tracking-wider flex items-center gap-1.5 w-fit">
              <AlertOctagon className="w-3.5 h-3.5 text-rose-400" />
              Prioritized Telemetry Signals
            </span>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              INCIDENT INTELLIGENCE
            </h1>
            <p className="text-slate-300 text-sm max-w-xl">
              "Performance signals prioritized for investigation from the ITU-T P.1203 open dataset."
            </p>
          </div>

          <button
            onClick={onNavigateToInvestigator}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-lg shadow-rose-600/30 transition"
          >
            <span>INVESTIGATE WITH STUDIOPULSE</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Incident Card */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-rose-500/30 space-y-6 bg-slate-900/80">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="px-3 py-1 rounded-full text-xs font-mono font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
              INCIDENT {mainIncident.code}
            </span>
            <h2 className="text-xl font-heading font-bold text-white">{mainIncident.title}</h2>
          </div>

          <div className="flex items-center gap-2">
            <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-rose-500/20 text-rose-300 border border-rose-500/40">
              🔴 SEVERITY: {mainIncident.severity}
            </span>
            <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
              EVIDENCE STRENGTH: {mainIncident.evidenceStrength}
            </span>
          </div>
        </div>

        {/* Incident Lifecycle Visualizer */}
        <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
            INCIDENT LIFECYCLE STAGE
          </span>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-center text-xs font-bold pt-1">
            <div className="p-2.5 rounded-xl bg-indigo-600/20 text-indigo-300 border border-indigo-500/40">
              ✓ DETECTED
            </div>
            <div className="p-2.5 rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-600/30 animate-pulse">
              ● INVESTIGATING
            </div>
            <div className="p-2.5 rounded-xl bg-slate-900 text-slate-500 border border-slate-800">
              EVIDENCE COLLECTED
            </div>
            <div className="p-2.5 rounded-xl bg-slate-900 text-slate-500 border border-slate-800">
              ACTION RECOMMENDED
            </div>
          </div>
        </div>

        {/* Signal & Key Telemetry */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
            <span className="text-slate-400 font-semibold block text-[10px]">DETECTION SIGNAL</span>
            <p className="text-slate-200">{mainIncident.detectionSignal}</p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
            <span className="text-slate-400 font-semibold block text-[10px]">OBSERVED MOS VS BASELINE</span>
            <p className="text-rose-400 font-mono font-bold text-sm">
              {mainIncident.observedMOS.toFixed(2)} MOS vs {mainIncident.baselineMOS.toFixed(2)} Baseline
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-1">
            <span className="text-slate-400 font-semibold block text-[10px]">TOTAL STALL DURATION</span>
            <p className="text-amber-400 font-mono font-bold text-sm">
              {mainIncident.stallDurationSec} seconds (5 stall events)
            </p>
          </div>
        </div>

        {/* Impact Assessment Card */}
        <div className="p-5 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Activity className="w-4 h-4 text-indigo-400" />
              IMPACT ASSESSMENT
            </span>
            <span className="text-[10px] text-slate-400">Based on ITU-T P.1203 Model O.46</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">Viewer Experience</span>
              <span className="font-bold text-rose-400">🔴 HIGH RISK</span>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">Quality Score Drop</span>
              <span className="font-bold text-amber-400">📉 MOS LOSS (-2.09)</span>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">Technical Priority</span>
              <span className="font-bold text-rose-400">🔥 IMMEDIATE INVESTIGATION</span>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">Potential Churn Impact</span>
              <span className="font-bold text-slate-200">High Abandonment Risk</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
