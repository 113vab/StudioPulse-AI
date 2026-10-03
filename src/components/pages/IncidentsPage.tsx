import React from 'react';
import { INCIDENTS_LIST } from '../../data/mockData';
import {
  AlertOctagon,
  ArrowRight,
  Activity,
  FileBarChart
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
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Page Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#9E2F2F]"></div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <span className="px-2.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40 uppercase tracking-wider inline-flex items-center gap-1.5">
              <AlertOctagon className="w-3.5 h-3.5 text-[#9E2F2F]" />
              Prioritized Telemetry Signals
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              SIGNALS & INCIDENTS
            </h1>
            <p className="text-[#9A958D] text-xs sm:text-sm max-w-xl">
              Active quality degradation signals and anomaly events identified across dataset profiles.
            </p>
          </div>

          <button
            onClick={onNavigateToInvestigator}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs shadow-lg transition"
          >
            <span>INVESTIGATE WITH STUDIOPULSE</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Incident Workspace */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#9E2F2F]/40 bg-[#111111] space-y-6 shadow-xl relative overflow-hidden">
        <div className="w-1 h-full bg-[#9E2F2F] absolute left-0 top-0 bottom-0"></div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#252525] pb-4">
          <div className="flex items-center gap-3">
            <span className="px-2.5 py-1 rounded text-xs font-mono font-bold bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/50">
              INCIDENT {mainIncident.code}
            </span>
            <h2 className="text-lg font-bold text-[#F5F1E8]">{mainIncident.title}</h2>
          </div>

          <div className="flex items-center gap-2 font-mono text-xs">
            <span className="px-2.5 py-1 rounded bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40 font-bold">
              CRITICAL SEVERITY
            </span>
            <span className="px-2.5 py-1 rounded bg-[#181412] text-[#E1C27A] border border-[#C8A45D]/40 font-bold">
              EVIDENCE: HIGH (r = -0.94)
            </span>
          </div>
        </div>

        {/* Incident Lifecycle Visualizer */}
        <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
          <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#9A958D] block">
            INCIDENT LIFECYCLE STAGE
          </span>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-center text-xs font-mono font-bold pt-1">
            <div className="p-2.5 rounded-lg bg-[#181412] text-[#E1C27A] border border-[#C8A45D]/40">
              ✓ DETECTED
            </div>
            <div className="p-2.5 rounded-lg bg-[#C8A45D] text-[#070707] font-extrabold shadow-sm">
              ● INVESTIGATING
            </div>
            <div className="p-2.5 rounded-lg bg-[#0C0C0C] text-[#6F6A63] border border-[#252525]">
              EVIDENCE COLLECTED
            </div>
            <div className="p-2.5 rounded-lg bg-[#0C0C0C] text-[#6F6A63] border border-[#252525]">
              ACTION RECOMMENDED
            </div>
          </div>
        </div>

        {/* Signal & Key Telemetry */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono">
          <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
            <span className="text-[#9A958D] block text-[10px]">DETECTION SIGNAL</span>
            <p className="text-[#F5F1E8] font-semibold">{mainIncident.detectionSignal}</p>
          </div>

          <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
            <span className="text-[#9A958D] block text-[10px]">OBSERVED MOS VS BASELINE</span>
            <p className="text-[#C84A4A] font-bold text-sm">
              {mainIncident.observedMOS.toFixed(2)} MOS vs {mainIncident.baselineMOS.toFixed(2)} Baseline
            </p>
          </div>

          <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
            <span className="text-[#9A958D] block text-[10px]">TOTAL STALL DURATION</span>
            <p className="text-[#E1C27A] font-bold text-sm">
              {mainIncident.stallDurationSec} seconds (5 stall events)
            </p>
          </div>
        </div>

        {/* Impact Assessment Card */}
        <div className="p-5 rounded-xl bg-[#161616] border border-[#252525] space-y-4">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-[#F5F1E8] flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#C8A45D]" />
              <span>IMPACT ASSESSMENT</span>
            </span>
            <span className="text-[10px] font-mono text-[#9A958D]">Standard ITU-T P.1203 Model</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs font-mono">
            <div className="p-3 rounded-lg bg-[#111111] border border-[#252525]">
              <span className="text-[#9A958D] block text-[10px]">Viewer Experience</span>
              <span className="font-bold text-[#C84A4A]">HIGH RISK</span>
            </div>
            <div className="p-3 rounded-lg bg-[#111111] border border-[#252525]">
              <span className="text-[#9A958D] block text-[10px]">Quality Score Drop</span>
              <span className="font-bold text-[#E1C27A]">MOS LOSS (-2.09)</span>
            </div>
            <div className="p-3 rounded-lg bg-[#111111] border border-[#252525]">
              <span className="text-[#9A958D] block text-[10px]">Technical Priority</span>
              <span className="font-bold text-[#C84A4A]">IMMEDIATE ACTION</span>
            </div>
            <div className="p-3 rounded-lg bg-[#111111] border border-[#252525]">
              <span className="text-[#9A958D] block text-[10px]">Potential Churn Impact</span>
              <span className="font-bold text-[#F5F1E8]">High Abandonment</span>
            </div>
          </div>
        </div>

        {/* Action Button */}
        <div className="pt-2 text-right">
          <button
            onClick={onNavigateToInvestigator}
            className="px-6 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition inline-flex items-center gap-2 shadow-md"
          >
            <span>Launch AI Investigation</span>
            <FileBarChart className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
