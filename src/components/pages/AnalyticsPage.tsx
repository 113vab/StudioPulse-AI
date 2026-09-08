import React, { useState } from 'react';
import type { PlaybackProfile, FilterState } from '../../types';
import {
  getFilteredProfiles,
  INITIAL_CONTEXTS,
  INITIAL_RESOLUTIONS,
  calculateHealthScore,
  getCalculatedCorrelations
} from '../../data/mockData';
import { DataProvenanceBar } from '../common/DataProvenanceBar';
import { ProfileInvestigationDrawer } from '../common/ProfileInvestigationDrawer';
import {
  BarChart2,
  Smartphone,
  Film,
  Activity,
  Cpu
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ScatterChart,
  Scatter,
  ZAxis,
  Cell,
  ReferenceLine
} from 'recharts';

interface AnalyticsPageProps {
  profiles: PlaybackProfile[];
  filters: FilterState;
  onNavigateToMethodology?: () => void;
  onNavigateToInvestigator?: () => void;
}

export const AnalyticsPage: React.FC<AnalyticsPageProps> = ({
  profiles,
  filters,
  onNavigateToMethodology,
  onNavigateToInvestigator
}) => {
  const [selectedDrawerProfile, setSelectedDrawerProfile] = useState<PlaybackProfile | null>(null);

  const filtered = getFilteredProfiles(profiles, filters);
  const healthScore = calculateHealthScore(filtered);
  const correlations = getCalculatedCorrelations();

  // Prepare scatter chart data from real dataset profiles
  const scatterData = filtered.map((p) => ({
    name: p.pvsId,
    profileName: p.profileName,
    stallDuration: p.stallDurationSec,
    subjectiveMOS: p.subjectiveMOS,
    bitrateKbps: p.bitrateKbps,
    resolution: p.resolution,
    context: p.context,
    riskLevel: p.riskLevel,
    fullProfile: p
  }));

  // Scatter Custom Tooltip with explicit SOURCE VALUE provenance tag
  const ScatterCustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="glass-panel p-4 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl text-xs space-y-2 select-none min-w-[240px]">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <div>
              <div className="font-mono font-bold text-white text-xs">{data.name}</div>
              <div className="text-[10px] text-slate-400">{data.context} • {data.resolution}</div>
            </div>
            <span className="text-[9px] font-mono text-teal-400 bg-teal-500/10 px-2 py-0.5 rounded border border-teal-500/20">
              SOURCE VALUE
            </span>
          </div>

          <div className="space-y-1 font-mono text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">Subjective MOS:</span>
              <span className="font-bold text-white">{data.subjectiveMOS.toFixed(2)} / 5.0</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Stall Duration:</span>
              <span className={`font-bold ${data.stallDuration > 10 ? 'text-rose-400' : data.stallDuration > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                {data.stallDuration}s
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Encoding Bitrate:</span>
              <span className="font-bold text-indigo-300">{data.bitrateKbps} kbps</span>
            </div>
          </div>

          <div className="pt-1 border-t border-slate-800 flex justify-between items-center text-[10px]">
            <span className="text-slate-400">Risk Assessment:</span>
            <span
              className={`font-mono font-bold px-2 py-0.5 rounded-full ${
                data.riskLevel === 'CRITICAL'
                  ? 'bg-rose-500/20 text-rose-300'
                  : data.riskLevel === 'ATTENTION NEEDED'
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'bg-emerald-500/20 text-emerald-300'
              }`}
            >
              ● {data.riskLevel}
            </span>
          </div>
        </div>
      );
    }
    return null;
  };

  const BarCustomTooltip = ({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="glass-panel p-3 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl text-xs space-y-1">
          <div className="font-bold text-slate-200 border-b border-slate-800 pb-1 mb-1">{label || payload[0].name}</div>
          {payload.map((entry: any, index: number) => (
            <div key={`item-${index}`} className="flex items-center justify-between gap-4">
              <span style={{ color: entry.color }}>{entry.name}:</span>
              <span className="font-mono font-bold text-white">{entry.value}</span>
            </div>
          ))}
        </div>
      );
    }
    return null;
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none">
      {/* Top Provenance Bar */}
      <DataProvenanceBar onOpenMethodology={onNavigateToMethodology} />

      {/* Page Title */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-2">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5 w-fit">
              <BarChart2 className="w-3.5 h-3.5 text-indigo-400" />
              QoE Relationship & Statistical Explorer
            </span>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              ANALYTICS ENGINE
            </h1>
            <p className="text-slate-300 text-sm max-w-xl">
              "Statistical quality breakdown and correlation models derived strictly from the ITU-T P.1203 open dataset."
            </p>
          </div>

          <div className="px-4 py-2.5 rounded-2xl bg-purple-500/10 border border-purple-500/20 text-xs space-y-1">
            <span className="text-[10px] text-purple-400 font-bold uppercase block">HEALTH SCORE</span>
            <div className="flex items-baseline gap-1.5">
              <span className="font-heading font-extrabold text-2xl text-purple-300">{healthScore.score.toFixed(1)}</span>
              <span className="text-[10px] text-purple-400 font-mono">/ 100</span>
            </div>
            <span className="text-[9px] text-slate-400 block font-mono italic">Calculated by StudioPulse AI</span>
          </div>
        </div>
      </div>

      {/* 1. QoE INTELLIGENCE LAYER CARD */}
      <div className="glass-panel p-6 rounded-3xl border border-purple-500/30 bg-[#0d1322] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-5 h-5 text-purple-400" />
            <h2 className="text-base font-heading font-bold text-white">
              Calculated Streaming Quality Health Score
            </h2>
          </div>
          <span className="text-[10px] font-mono text-purple-400 bg-purple-500/10 px-2.5 py-1 rounded-full border border-purple-500/20 font-semibold">
            Calculated by StudioPulse AI
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-1">
          <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
            <span className="text-[10px] font-mono text-slate-400 uppercase block">MOS Component (40%)</span>
            <span className="text-xl font-heading font-bold text-white">
              {healthScore.breakdown.mosContribution.toFixed(1)} pts
            </span>
          </div>

          <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
            <span className="text-[10px] font-mono text-slate-400 uppercase block">P.1203 QoE Component (30%)</span>
            <span className="text-xl font-heading font-bold text-indigo-300">
              {healthScore.breakdown.qoeContribution.toFixed(1)} pts
            </span>
          </div>

          <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
            <span className="text-[10px] font-mono text-slate-400 uppercase block">Stalling Retention (20%)</span>
            <span className="text-xl font-heading font-bold text-amber-400">
              {healthScore.breakdown.stallPenalty.toFixed(1)} pts
            </span>
          </div>

          <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
            <span className="text-[10px] font-mono text-slate-400 uppercase block">Bitrate Allocation (10%)</span>
            <span className="text-xl font-heading font-bold text-emerald-400">
              {healthScore.breakdown.bitrateContribution.toFixed(1)} pts
            </span>
          </div>
        </div>
      </div>

      {/* 2. QoE vs TOTAL STALL DURATION BUBBLE CHART */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Activity className="w-5 h-5 text-indigo-400" />
              <h2 className="text-lg font-heading font-bold text-white">
                QoE vs Total Stall Duration Relationship
              </h2>
            </div>
            <p className="text-slate-400 text-xs mt-0.5">
              Scatter plot of subjective MOS vs total stall duration (seconds). Bubble size represents encoding bitrate (kbps).
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-[10px] font-mono text-teal-400 bg-teal-500/10 px-2.5 py-1 rounded-full border border-teal-500/20 font-semibold">
              SOURCE VALUE TOOLTIPS
            </span>
          </div>
        </div>

        {/* Recharts Scatter Chart */}
        <div className="h-80 w-full pt-2">
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 20, right: 20, bottom: 20, left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis
                type="number"
                dataKey="stallDuration"
                name="Stall Duration"
                unit="s"
                stroke="#64748b"
                tick={{ fontSize: 11 }}
                label={{ value: 'Total Stalling Duration (seconds)', position: 'insideBottom', offset: -10, fill: '#94a3b8', fontSize: 11 }}
              />
              <YAxis
                type="number"
                dataKey="subjectiveMOS"
                name="Subjective MOS"
                domain={[1.0, 5.0]}
                stroke="#64748b"
                tick={{ fontSize: 11 }}
                label={{ value: 'Subjective MOS Rating', angle: -90, position: 'insideLeft', fill: '#94a3b8', fontSize: 11 }}
              />
              <ZAxis type="number" dataKey="bitrateKbps" range={[100, 800]} name="Bitrate" />
              <Tooltip content={<ScatterCustomTooltip />} cursor={{ strokeDasharray: '3 3', stroke: '#6366f1' }} />
              <ReferenceLine y={3.71} stroke="#6366f1" strokeDasharray="5 5" label={{ value: 'Dataset Baseline (3.71 MOS)', fill: '#818cf8', fontSize: 10 }} />
              <Scatter name="PVS Profiles" data={scatterData}>
                {scatterData.map((entry, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={
                      entry.subjectiveMOS < 2.5
                        ? '#f43f5e'
                        : entry.subjectiveMOS < 3.5
                        ? '#f59e0b'
                        : '#10b981'
                    }
                  />
                ))}
              </Scatter>
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 3. CORRELATION ANALYSIS CARDS */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
            <Cpu className="w-4 h-4 text-purple-400" />
            <span>CORRELATION ANALYSIS CARDS (DETERMINISTIC STATISTICAL MODELS)</span>
          </h2>
          <span className="text-[10px] font-mono text-purple-400 bg-purple-500/10 px-2 py-0.5 rounded border border-purple-500/20">
            CALCULATED VALUE
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {correlations.map((c) => (
            <div key={c.id} className="glass-panel p-5 rounded-2xl border border-slate-800 bg-[#0d1322] space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
                <span className="font-heading font-bold text-white text-sm">{c.pair}</span>
                <span
                  className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded ${
                    c.direction === 'Negative'
                      ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                      : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                  }`}
                >
                  r = {c.rValue.toFixed(2)} ({c.direction})
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center font-mono text-xs">
                <div className="p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="text-[9px] text-slate-500 block">Pearson r</span>
                  <span className="font-bold text-white">{c.rValue}</span>
                </div>
                <div className="p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="text-[9px] text-slate-500 block">R² Variance</span>
                  <span className="font-bold text-indigo-300">{(c.rSquared * 100).toFixed(0)}%</span>
                </div>
                <div className="p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <span className="text-[9px] text-slate-500 block">p-Value</span>
                  <span className="font-bold text-teal-400">{c.pValueStr}</span>
                </div>
              </div>

              <p className="text-slate-300 text-xs leading-relaxed font-sans font-medium bg-slate-950/60 p-3 rounded-xl border border-slate-800/80">
                “{c.interpretation}”
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* 4. BAR CHARTS: CONTEXT & RESOLUTION COMPARISONS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Context Chart */}
        <div className="glass-panel p-6 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-heading font-bold text-white text-sm flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-indigo-400" />
              <span>Viewing Context MOS Breakdown</span>
            </h3>
            <span className="text-[10px] font-mono text-teal-400">SOURCE VALUE</span>
          </div>

          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={INITIAL_CONTEXTS}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="context" stroke="#64748b" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 5]} stroke="#64748b" tick={{ fontSize: 11 }} />
                <Tooltip content={<BarCustomTooltip />} />
                <Bar dataKey="avgMOS" name="Subjective MOS" fill="#6366f1" radius={[6, 6, 0, 0]} />
                <Bar dataKey="avgIntegratedQoE" name="P.1203 QoE" fill="#a855f7" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Resolution Chart */}
        <div className="glass-panel p-6 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-heading font-bold text-white text-sm flex items-center gap-2">
              <Film className="w-4 h-4 text-purple-400" />
              <span>Resolution Tier MOS Breakdown</span>
            </h3>
            <span className="text-[10px] font-mono text-teal-400">SOURCE VALUE</span>
          </div>

          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={INITIAL_RESOLUTIONS}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="resolution" stroke="#64748b" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 5]} stroke="#64748b" tick={{ fontSize: 11 }} />
                <Tooltip content={<BarCustomTooltip />} />
                <Bar dataKey="avgMOS" name="Subjective MOS" fill="#10b981" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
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
