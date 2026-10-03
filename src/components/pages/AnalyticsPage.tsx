import React, { useState } from 'react';
import type { PlaybackProfile, FilterState } from '../../types';
import {
  getFilteredProfiles,
  getFilteredMetrics,
  calculateHealthScore,
  getCalculatedCorrelations
} from '../../data/mockData';
import { ProfileInvestigationDrawer } from '../common/ProfileInvestigationDrawer';
import {
  BarChart2,
  Activity,
  Download,
  TrendingDown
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
  onOpenExportModal?: () => void;
}

export const AnalyticsPage: React.FC<AnalyticsPageProps> = ({
  profiles,
  filters,
  onNavigateToInvestigator,
  onOpenExportModal
}) => {
  const [selectedDrawerProfile, setSelectedDrawerProfile] = useState<PlaybackProfile | null>(null);

  const filteredProfiles = getFilteredProfiles(profiles, filters);
  const metrics = getFilteredMetrics(filteredProfiles);
  const healthScore = calculateHealthScore(filteredProfiles);
  const correlations = getCalculatedCorrelations(filteredProfiles);

  const baselineMOS = metrics.baselineMOS; // 3.37 MOS dataset mean
  const stdDevMOS = metrics.stdDevMOS || 1.00;

  const corrStallSecItem = correlations.find((c) => c.id === 'corr-01') || correlations[0];

  const profilesBelowBaseline = filteredProfiles
    .filter((p) => p.subjectiveMOS < baselineMOS)
    .sort((a, b) => a.subjectiveMOS - b.subjectiveMOS);

  const scatterData = filteredProfiles.map((p) => ({
    pvsId: p.pvsId,
    profileName: p.profileName,
    stallDuration: p.stallDurationSec,
    subjectiveMOS: p.subjectiveMOS,
    bitrateKbps: p.bitrateKbps,
    resolution: p.resolution,
    context: p.context,
    riskLevel: p.riskLevel,
    fullProfile: p
  }));

  const profileMosChartData = filteredProfiles.map((p) => {
    const diff = p.subjectiveMOS - baselineMOS;
    const zScore = Number((diff / stdDevMOS).toFixed(2));
    return {
      pvsId: p.pvsId.split('_')[0] + '_' + p.pvsId.split('_')[1],
      fullId: p.pvsId,
      subjectiveMOS: p.subjectiveMOS,
      integratedQoE: p.integratedQoEO46,
      stallDuration: p.stallDurationSec,
      baselineMOS,
      zScore,
      isBelow: p.subjectiveMOS < baselineMOS,
      fullProfile: p
    };
  });

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#9E2F2F]"></div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              MULTIVARIATE STATISTICAL EXPLORER
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              ANALYTICS & STATISTICAL EXPLORER
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-xl">
              Multivariate statistical breakdown, Z-score evaluations, correlation modeling, and quality distribution derived from the ITU-T P.1203 dataset.
            </p>
          </div>

          <div className="flex items-center gap-3">
            {onOpenExportModal && (
              <button
                onClick={onOpenExportModal}
                className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-md flex items-center gap-2"
              >
                <Download className="w-4 h-4" />
                <span>Export Analytics</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 1. OVERALL QOE SUMMARY METRICS (6 KEY METRICS) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between border-b border-[#252525] pb-2">
          <h2 className="text-xs font-mono font-bold text-[#C8A45D] uppercase flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#C8A45D]" />
            <span>1. OVERALL QOE SUMMARY METRICS</span>
          </h2>
          <span className="text-[10px] font-mono text-[#9A958D]">
            {metrics.totalProfiles} PROFILES EVALUATED
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-1 font-mono">
            <span className="text-[10px] text-[#9A958D] font-sans block">Average MOS</span>
            <div className="text-2xl font-bold text-[#F5F1E8]">{metrics.avgMOS.toFixed(2)}</div>
            <span className="text-[10px] text-[#6F6A63] block">Baseline Mean</span>
          </div>

          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-1 font-mono">
            <span className="text-[10px] text-[#9A958D] font-sans block">P.1203 QoE (O.46)</span>
            <div className="text-2xl font-bold text-[#E1C27A]">{metrics.avgIntegratedQoEO46.toFixed(2)}</div>
            <span className="text-[10px] text-[#6F6A63] block">Integrated Score</span>
          </div>

          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-1 font-mono">
            <span className="text-[10px] text-[#9A958D] font-sans block">Avg Stall Duration</span>
            <div className="text-2xl font-bold text-[#C84A4A]">{metrics.avgStallDurationSec.toFixed(1)}s</div>
            <span className="text-[10px] text-[#6F6A63] block">Per Stream Session</span>
          </div>

          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-1 font-mono">
            <span className="text-[10px] text-[#9A958D] font-sans block">Avg Stall Count</span>
            <div className="text-2xl font-bold text-[#C84A4A]">
              {(filteredProfiles.reduce((acc, p) => acc + p.stallCount, 0) / (filteredProfiles.length || 1)).toFixed(1)}
            </div>
            <span className="text-[10px] text-[#6F6A63] block">Rebuffers / Session</span>
          </div>

          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-1 font-mono">
            <span className="text-[10px] text-[#9A958D] font-sans block">Average Bitrate</span>
            <div className="text-2xl font-bold text-[#E1C27A]">{metrics.avgBitrateKbps.toLocaleString()}</div>
            <span className="text-[10px] text-[#6F6A63] block">kbps Bandwidth</span>
          </div>

          <div className="p-4 rounded-xl bg-[#111111] border border-[#C8A45D]/30 space-y-1 font-mono">
            <span className="text-[10px] text-[#C8A45D] font-sans block">QoE Health</span>
            <div className="text-2xl font-bold text-[#C8A45D]">{healthScore.score.toFixed(1)}</div>
            <span className="text-[10px] text-[#C8A45D] block">{healthScore.rating}</span>
          </div>
        </div>
      </div>

      {/* 2. MOS ANALYSIS & BASELINE COMPARISON */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Profile-level MOS Chart */}
        <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4 lg:col-span-2 flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <div>
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                <BarChart2 className="w-4 h-4 text-[#C8A45D]" />
                <span>Profile-Level MOS vs Baseline ({baselineMOS.toFixed(2)} MOS)</span>
              </h3>
              <p className="text-xs text-[#9A958D]">Reference line indicates dataset mean baseline (3.37 MOS). Red bars indicate below baseline.</p>
            </div>
            <span className="text-[10px] font-mono text-[#C8A45D]">ITU-T P.1203</span>
          </div>

          <div className="h-64 w-full pt-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={profileMosChartData} margin={{ top: 15, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#252525" opacity={0.6} />
                <XAxis dataKey="pvsId" stroke="#6F6A63" tick={{ fontSize: 9 }} />
                <YAxis domain={[0, 5]} stroke="#6F6A63" tick={{ fontSize: 9 }} />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const d = payload[0].payload;
                    return (
                      <div className="p-3 bg-[#181412] border border-[#252525] rounded-xl shadow-xl text-xs space-y-1 font-sans select-none">
                        <div className="font-mono font-bold text-[#F5F1E8]">{d.fullId}</div>
                        <div className="text-[#C8A45D]">Subjective MOS: <strong className="text-white">{d.subjectiveMOS.toFixed(2)}</strong></div>
                        <div className="text-[#9A958D]">Dataset Baseline: {d.baselineMOS.toFixed(2)} MOS</div>
                        <div className={d.isBelow ? 'text-[#C84A4A] font-bold font-mono' : 'text-[#3FAF7A] font-bold font-mono'}>
                          Variance: {(d.subjectiveMOS - d.baselineMOS).toFixed(2)} MOS (Z = {d.zScore})
                        </div>
                      </div>
                    );
                  }}
                />
                <ReferenceLine y={baselineMOS} stroke="#4A4742" strokeDasharray="4 4" />
                <Bar
                  dataKey="subjectiveMOS"
                  radius={[3, 3, 0, 0]}
                  className="cursor-pointer"
                  onClick={(entry: any) => {
                    if (entry && entry.fullProfile) {
                      setSelectedDrawerProfile(entry.fullProfile);
                    }
                  }}
                >
                  {profileMosChartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.isBelow ? '#9E2F2F' : '#C8A45D'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Outlier Profiles Below Baseline */}
        <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4 flex flex-col justify-between">
          <div className="space-y-1 border-b border-[#252525] pb-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                <TrendingDown className="w-4 h-4 text-[#9E2F2F]" />
                <span>Below Baseline Outliers</span>
              </h3>
              <span className="text-[10px] font-mono text-[#C84A4A] bg-[#351416] px-2 py-0.5 rounded border border-[#9E2F2F]/40 font-bold">
                {profilesBelowBaseline.length} Profiles
              </span>
            </div>
            <p className="text-xs text-[#9A958D]">
              Profiles rating below dataset mean (3.37 MOS).
            </p>
          </div>

          <div className="space-y-2 overflow-y-auto max-h-60 pr-1">
            {profilesBelowBaseline.map((p) => {
              const diff = p.subjectiveMOS - baselineMOS;
              const zScore = (diff / stdDevMOS).toFixed(2);

              return (
                <div
                  key={p.id}
                  onClick={() => setSelectedDrawerProfile(p)}
                  className="p-3 rounded-xl bg-[#161616] border border-[#252525] hover:border-[#C8A45D]/40 cursor-pointer transition flex items-center justify-between text-xs"
                >
                  <div>
                    <div className="font-mono font-bold text-[#F5F1E8]">{p.pvsId}</div>
                    <div className="text-[10px] text-[#9A958D]">{p.context} • {p.resolution}</div>
                  </div>

                  <div className="text-right font-mono">
                    <div className="font-bold text-[#C84A4A]">{p.subjectiveMOS.toFixed(2)} MOS</div>
                    <div className="text-[10px] text-[#6F6A63]">Z = {zScore}</div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] text-[10px] text-[#9A958D] font-mono">
            Standard deviation σ = {stdDevMOS.toFixed(2)}. Z-scores ≤ -1.0 indicate significant drops.
          </div>
        </div>
      </div>

      {/* 3. STALLING IMPACT ANALYSIS */}
      <div className="p-6 sm:p-8 rounded-2xl bg-[#111111] border border-[#252525] space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252525] pb-4">
          <div>
            <h3 className="text-base font-bold text-[#F5F1E8]">
              Stalling Duration vs. Subjective MOS Rating
            </h3>
            <p className="text-xs text-[#9A958D]">
              Scatter mapping total stall duration (seconds) against subjective MOS. Bubble size represents encoding bitrate.
            </p>
          </div>
          <div className="px-3 py-1 rounded text-xs font-mono font-bold bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40">
            Pearson r = {corrStallSecItem.rValue} (Strong Negative Association)
          </div>
        </div>

        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 20, right: 20, bottom: 20, left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#252525" opacity={0.6} />
              <XAxis type="number" dataKey="stallDuration" name="Stall Duration" unit="s" stroke="#6F6A63" tick={{ fontSize: 10 }} />
              <YAxis type="number" dataKey="subjectiveMOS" name="Subjective MOS" domain={[1.0, 5.0]} stroke="#6F6A63" tick={{ fontSize: 10 }} />
              <ZAxis type="number" dataKey="bitrateKbps" range={[100, 800]} name="Bitrate" />
              <Tooltip
                content={({ active, payload }: any) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload;
                    return (
                      <div className="p-3 bg-[#181412] border border-[#252525] rounded-xl shadow-xl text-xs space-y-1 font-sans select-none">
                        <div className="font-mono font-bold text-[#F5F1E8]">{data.pvsId}</div>
                        <div className="text-[#C8A45D]">Subjective MOS: <strong className="text-white">{data.subjectiveMOS.toFixed(2)}</strong></div>
                        <div className="text-[#9A958D]">Stall Duration: {data.stallDuration}s</div>
                        <div className="text-[#E1C27A]">Bitrate: {data.bitrateKbps} kbps</div>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <ReferenceLine y={baselineMOS} stroke="#4A4742" strokeDasharray="4 4" />
              <Scatter name="PVS Profiles" data={scatterData}>
                {scatterData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.subjectiveMOS < 3.37 ? '#9E2F2F' : '#C8A45D'} />
                ))}
              </Scatter>
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Profile Investigation Drawer Component */}
      <ProfileInvestigationDrawer
        profile={selectedDrawerProfile}
        onClose={() => setSelectedDrawerProfile(null)}
        onNavigateToInvestigator={onNavigateToInvestigator}
      />
    </div>
  );
};
