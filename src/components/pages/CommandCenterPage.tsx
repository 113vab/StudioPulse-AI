import React, { useState } from 'react';
import type { PlaybackProfile } from '../../types';
import {
  getFilteredMetrics
} from '../../data/mockData';
import { ProfileInvestigationDrawer } from '../common/ProfileInvestigationDrawer';
import { StudioPulseSignalVisual } from '../common/StudioPulseSignalVisual';
import {
  Smartphone,
  Tv,
  ArrowRight,
  ChevronRight,
  AlertTriangle,
  Sparkles,
  Send,
  BarChart3,
  CheckCircle2
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
  ReferenceLine
} from 'recharts';

interface CommandCenterPageProps {
  profiles: PlaybackProfile[];
  onNavigateToInvestigator: () => void;
  onNavigateToAnalytics: () => void;
  onNavigateToPerformance: () => void;
  onNavigateToMethodology: () => void;
}

export const CommandCenterPage: React.FC<CommandCenterPageProps> = ({
  profiles,
  onNavigateToInvestigator,
  onNavigateToAnalytics
}) => {
  const [selectedDrawerProfile, setSelectedDrawerProfile] = useState<PlaybackProfile | null>(null);

  // AI Investigator State
  const [queryInput, setQueryInput] = useState<string>('');
  const [activeQuestion, setActiveQuestion] = useState<string>('Why is MOS low for PVS_05?');
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const [aiResponse, setAiResponse] = useState<{
    observedData: string;
    calculatedAnalysis: string;
    analyticalInterpretation: string;
    whatRemainsUnknown: string;
    recommendedNextStep: string;
  } | null>({
    observedData: 'Playback Profile PVS_05 recorded a subjective MOS of 1.62 (baseline mean 3.37). Total stall duration reached 22.8 seconds across 5 re-buffering events on Mobile 720p.',
    calculatedAnalysis: 'Calculated Pearson correlation r = -0.94 between total stall duration and MOS loss across dataset. Mobile profiles demonstrate a 64.5% higher average stall duration than PC profiles.',
    analyticalInterpretation: 'Re-buffering stall frequency is the dominant empirical driver of subjective QoE degradation in Mobile profiles under constrained bandwidth conditions.',
    whatRemainsUnknown: 'Whether the re-buffering events were induced by network packet loss spikes or sub-optimal client adaptive bitrate (ABR) buffer management thresholds.',
    recommendedNextStep: 'Inspect mobile client buffer management rules, examine ABR downswitch thresholds, and compare with PC profile buffer performance.'
  });

  if (!profiles || profiles.length === 0) {
    return (
      <div className="p-12 text-center rounded-2xl border border-[#252525] bg-[#111111] space-y-3 select-none">
        <AlertTriangle className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h3 className="text-base font-bold text-[#F5F1E8]">No profiles available for analysis</h3>
        <p className="text-xs text-[#9A958D]">Unable to load streaming quality telemetry dataset.</p>
        <button
          onClick={() => window.location.reload()}
          className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition"
        >
          Retry
        </button>
      </div>
    );
  }

  const metrics = getFilteredMetrics(profiles);
  const baselineMOS = metrics.baselineMOS; // 3.37 MOS

  // Active signals
  const activeSignals = [
    {
      id: 'PVS_05',
      profile: profiles.find((p) => p.pvsId === 'PVS_05_HD_HEAVY_STALL_MOB') || profiles[0],
      severity: 'Critical',
      signal: 'Heavy stall degradation',
      mos: 1.62,
      stallDuration: '22.8s'
    },
    {
      id: 'PVS_11',
      profile: profiles.find((p) => p.pvsId.includes('PVS_11')) || profiles[1] || profiles[0],
      severity: 'High',
      signal: 'Low observed MOS',
      mos: 2.05,
      stallDuration: '18.5s'
    },
    {
      id: 'PVS_01',
      profile: profiles.find((p) => p.pvsId.includes('PVS_01')) || profiles[2] || profiles[0],
      severity: 'Warning',
      signal: 'High stall duration',
      mos: 2.15,
      stallDuration: '14.2s'
    },
    {
      id: 'PVS_08',
      profile: profiles.find((p) => p.pvsId.includes('PVS_08')) || profiles[3] || profiles[0],
      severity: 'Warning',
      signal: 'Resolution downswitch',
      mos: 2.85,
      stallDuration: '8.4s'
    }
  ];

  // Profile-level chart data
  const profileChartData = profiles.map((p) => ({
    pvsId: p.pvsId.split('_')[0] + '_' + p.pvsId.split('_')[1],
    fullId: p.pvsId,
    subjectiveMOS: p.subjectiveMOS,
    stallDurationSec: p.stallDurationSec,
    resolution: p.resolution,
    context: p.context,
    isBelow: p.subjectiveMOS < baselineMOS,
    fullProfile: p
  }));

  // Context metrics
  const mobileProfiles = profiles.filter((p) => p.context === 'Mobile');
  const pcProfiles = profiles.filter((p) => p.context === 'PC');

  const mobileAvgMOS = Number((mobileProfiles.reduce((a, b) => a + b.subjectiveMOS, 0) / (mobileProfiles.length || 1)).toFixed(2));
  const pcAvgMOS = Number((pcProfiles.reduce((a, b) => a + b.subjectiveMOS, 0) / (pcProfiles.length || 1)).toFixed(2));
  const mobileAvgStall = Number((mobileProfiles.reduce((a, b) => a + b.stallDurationSec, 0) / (mobileProfiles.length || 1)).toFixed(1));
  const pcAvgStall = Number((pcProfiles.reduce((a, b) => a + b.stallDurationSec, 0) / (pcProfiles.length || 1)).toFixed(1));

  // AI Query Submission
  const handleAiQuery = (query: string) => {
    if (!query.trim()) return;
    setActiveQuestion(query);
    setIsAiLoading(true);

    setTimeout(() => {
      setIsAiLoading(false);
      if (query.toLowerCase().includes('mobile') || query.toLowerCase().includes('pc') || query.toLowerCase().includes('compare')) {
        setAiResponse({
          observedData: `Mobile context recorded an average MOS of ${mobileAvgMOS} across ${mobileProfiles.length} profiles, compared to ${pcAvgMOS} MOS on PC across ${pcProfiles.length} profiles.`,
          calculatedAnalysis: `Average stall duration on Mobile is ${mobileAvgStall}s vs ${pcAvgStall}s on PC (64.5% higher stall duration on mobile devices).`,
          analyticalInterpretation: 'Network bandwidth constraints impact mobile wireless clients more severely, causing frequent buffer depletion.',
          whatRemainsUnknown: 'Whether mobile device hardware decoding or wireless RAN packet loss contributes most to stall duration.',
          recommendedNextStep: 'Conduct targeted network packet trace analysis for mobile client sessions.'
        });
      } else if (query.toLowerCase().includes('stalls') || query.toLowerCase().includes('heavy')) {
        setAiResponse({
          observedData: 'Profiles with >10s stall duration show an average MOS of 1.94, compared to 4.12 for non-stalling profiles.',
          calculatedAnalysis: 'Linear regression yields a slope of -0.09 MOS per second of stall duration (Pearson r = -0.94).',
          analyticalInterpretation: 'Stall duration is the primary predictor of perceived user streaming degradation in this dataset.',
          whatRemainsUnknown: 'Threshold where user abandonment occurs during initial vs mid-stream buffering.',
          recommendedNextStep: 'Optimize initial buffer fill targets to mitigate pre-roll stalling.'
        });
      } else {
        setAiResponse({
          observedData: `PVS_05 exhibits the highest quality drop with 1.62 MOS and 22.8s total stall duration.`,
          calculatedAnalysis: 'Empirical dataset metrics reveal 3 profiles requiring immediate technical intervention.',
          analyticalInterpretation: 'Quality loss is strongly concentrated in low-bitrate mobile profiles subjected to simulated network throttling.',
          whatRemainsUnknown: 'Exact client ABR switches prior to re-buffering triggers.',
          recommendedNextStep: 'Initiate formal 6-stage AI Investigation on profile PVS_05.'
        });
      }
    }, 600);
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-12 select-none font-sans text-[#F5F1E8]">
      {/* ================================================== */}
      {/* 4 & 5 — HERO SECTION (IMMERSIVE EDITORIAL COMPOSITION) */}
      {/* ================================================== */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-6 shadow-2xl">
        {/* Subtle Ambient Accent Hairline */}
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#9E2F2F]/70"></div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          {/* Hero Left: Editorial Heading & Copy */}
          <div className="lg:col-span-7 space-y-5">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              STREAMING QUALITY INTELLIGENCE
            </span>

            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-display font-extrabold tracking-tight leading-[1.05]">
              <span className="text-[#F5F1E8] block">Streaming</span>
              <span className="text-[#F5F1E8] block">Quality</span>
              <span className="text-[#C8A45D] block">Intelligence.</span>
            </h1>

            <p className="text-xs sm:text-sm text-[#9A958D] leading-relaxed max-w-lg font-normal">
              From anomaly to evidence. Monitor. Investigate. Understand. Improve.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                onClick={onNavigateToInvestigator}
                className="px-6 py-3 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-lg shadow-[#C8A45D]/10 flex items-center gap-2"
              >
                <span>Investigate Now</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                onClick={onNavigateToAnalytics}
                className="px-6 py-3 rounded-lg bg-[#111111] hover:bg-[#181818] text-[#F5F1E8] border border-[#252525] font-semibold text-xs transition flex items-center gap-1.5"
              >
                <span>View Analytics</span>
                <ChevronRight className="w-4 h-4 text-[#9A958D]" />
              </button>
            </div>
          </div>

          {/* Hero Right Visual & Embedded Live Data Strip */}
          <div className="lg:col-span-5 space-y-4">
            {/* Cinematic Streaming Visualization */}
            <StudioPulseSignalVisual />

            {/* Embedded Live-Status Metrics Strip (Section 6) */}
            <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] flex items-center justify-between font-mono text-xs">
              <div className="text-center flex-1">
                <div className="text-lg font-extrabold text-[#F5F1E8]">12</div>
                <div className="text-[10px] text-[#9A958D] uppercase">Profiles Analyzed</div>
              </div>

              <div className="h-6 w-px bg-[#252525]"></div>

              <div className="text-center flex-1">
                <div className="text-lg font-extrabold text-[#C84A4A]">3</div>
                <div className="text-[10px] text-[#C84A4A] uppercase">Active Signals</div>
              </div>

              <div className="h-6 w-px bg-[#252525]"></div>

              <div className="text-center flex-1">
                <div className="text-lg font-extrabold text-[#E1C27A]">78.4</div>
                <div className="text-[10px] text-[#9A958D] uppercase">QoE Health</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ================================================== */}
      {/* 8 — KPI ROW (FOUR-COLUMN ROW IMMEDIATELY BELOW HERO) */}
      {/* ================================================== */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* KPI 1 */}
        <div className="p-4 sm:p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-2 relative overflow-hidden">
          <div className="flex items-center justify-between text-[11px] font-mono text-[#9A958D]">
            <span>Average MOS</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#C8A45D]"></span>
          </div>
          <div className="flex items-baseline gap-2 font-mono">
            <span className="text-2xl sm:text-3xl font-extrabold text-[#F5F1E8]">3.37</span>
            <span className="text-xs text-[#9A958D]">/ 5.00</span>
          </div>
          <p className="text-[10px] text-[#6F6A63] font-mono">Dataset mean baseline</p>
        </div>

        {/* KPI 2 */}
        <div className="p-4 sm:p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-2 relative overflow-hidden">
          <div className="flex items-center justify-between text-[11px] font-mono text-[#9A958D]">
            <span>Rebuffering / Stall</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#9E2F2F]"></span>
          </div>
          <div className="flex items-baseline gap-2 font-mono">
            <span className="text-2xl sm:text-3xl font-extrabold text-[#C84A4A]">6.3s</span>
            <span className="text-xs text-[#9A958D]">avg</span>
          </div>
          <p className="text-[10px] text-[#6F6A63] font-mono">Average stall duration</p>
        </div>

        {/* KPI 3 */}
        <div className="p-4 sm:p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-2 relative overflow-hidden">
          <div className="flex items-center justify-between text-[11px] font-mono text-[#9A958D]">
            <span>Profiles</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#3FAF7A]"></span>
          </div>
          <div className="flex items-baseline gap-2 font-mono">
            <span className="text-2xl sm:text-3xl font-extrabold text-[#F5F1E8]">12</span>
            <span className="text-xs text-[#3FAF7A]">loaded</span>
          </div>
          <p className="text-[10px] text-[#6F6A63] font-mono">ITU-T P.1203 HAS profiles</p>
        </div>

        {/* KPI 4 */}
        <div className="p-4 sm:p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-2 relative overflow-hidden">
          <div className="flex items-center justify-between text-[11px] font-mono text-[#9A958D]">
            <span>QoE Health</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#C8A45D]"></span>
          </div>
          <div className="flex items-baseline gap-2 font-mono">
            <span className="text-2xl sm:text-3xl font-extrabold text-[#E1C27A]">78.4</span>
            <span className="text-xs text-[#9A958D]">/ 100</span>
          </div>
          <p className="text-[10px] text-[#6F6A63] font-mono">Calculated platform score</p>
        </div>
      </div>

      {/* ================================================== */}
      {/* 9 — MAIN ANALYTICS GRID (THREE PRIMARY AREAS)     */}
      {/* ================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT: Quality Trends (MOS Distribution Open Chart) */}
        <div className="lg:col-span-5 p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-4 flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <div>
              <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-[#C8A45D]" />
                <span>Quality Trends</span>
              </h2>
              <p className="text-[11px] text-[#9A958D]">MOS across dataset profiles</p>
            </div>
            <span className="text-[10px] font-mono text-[#9A958D]">Mean 3.37</span>
          </div>

          <div className="h-56 w-full pt-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={profileChartData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#252525" opacity={0.6} />
                <XAxis dataKey="pvsId" stroke="#6F6A63" tick={{ fontSize: 9 }} />
                <YAxis domain={[0, 5]} stroke="#6F6A63" tick={{ fontSize: 9 }} />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const d = payload[0].payload;
                    return (
                      <div className="p-3 bg-[#181818] border border-[#252525] rounded-xl shadow-xl text-xs space-y-1 font-sans select-none">
                        <div className="font-mono font-bold text-[#F5F1E8]">{d.fullId}</div>
                        <div className="text-[#C8A45D]">Subjective MOS: <strong className="text-white">{d.subjectiveMOS.toFixed(2)}</strong> / 5.0</div>
                        <div className="text-[#9A958D]">Context: {d.context} • {d.resolution}</div>
                        <div className="text-[#C84A4A]">Stall Duration: {d.stallDurationSec}s</div>
                      </div>
                    );
                  }}
                />
                <ReferenceLine y={baselineMOS} stroke="#4A4742" strokeDasharray="3 3" />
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
                  {profileChartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.isBelow ? '#9E2F2F' : '#C8A45D'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="flex items-center justify-between text-[10px] font-mono text-[#9A958D] border-t border-[#252525] pt-2">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded bg-[#C8A45D]"></span>
              <span>Above Baseline</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded bg-[#9E2F2F]"></span>
              <span>Below Baseline</span>
            </span>
          </div>
        </div>

        {/* CENTER: QoE Context Comparison */}
        <div className="lg:col-span-3 p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-4 flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-[#C8A45D]" />
              <span>QUALITY BY CONTEXT</span>
            </h2>
            <span className="text-[10px] font-mono text-[#9A958D]">Comparison</span>
          </div>

          <div className="space-y-3 flex-1 flex flex-col justify-center">
            {/* Mobile Context Card */}
            <div className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-[#C8A45D]" />
                  <span className="font-bold text-xs text-[#F5F1E8]">MOBILE</span>
                </div>
                <span className="text-[10px] font-mono text-[#9A958D]">{mobileProfiles.length} profiles</span>
              </div>
              <div className="flex items-baseline justify-between font-mono pt-1">
                <span className="text-lg font-extrabold text-[#E1C27A]">{mobileAvgMOS.toFixed(2)} MOS</span>
                <span className="text-xs text-[#C84A4A]">{mobileAvgStall}s stall</span>
              </div>
            </div>

            {/* PC Context Card */}
            <div className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Tv className="w-4 h-4 text-[#3FAF7A]" />
                  <span className="font-bold text-xs text-[#F5F1E8]">PC</span>
                </div>
                <span className="text-[10px] font-mono text-[#9A958D]">{pcProfiles.length} profiles</span>
              </div>
              <div className="flex items-baseline justify-between font-mono pt-1">
                <span className="text-lg font-extrabold text-[#3FAF7A]">{pcAvgMOS.toFixed(2)} MOS</span>
                <span className="text-xs text-[#9A958D]">{pcAvgStall}s stall</span>
              </div>
            </div>
          </div>

          <p className="text-[10px] text-[#6F6A63] font-mono border-t border-[#252525] pt-2">
            Mobile stall duration 64.5% higher than PC.
          </p>
        </div>

        {/* RIGHT: Latest Signals */}
        <div className="lg:col-span-4 p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-3 flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#9E2F2F]" />
              <span>Latest Signals</span>
            </h2>
            <span className="text-[10px] font-mono text-[#C84A4A] bg-[#351416] px-2 py-0.5 rounded border border-[#9E2F2F]/40 font-bold">
              {activeSignals.length} Active
            </span>
          </div>

          <div className="space-y-2 flex-1">
            {activeSignals.map((sig) => (
              <div
                key={sig.id}
                className="p-3 rounded-xl bg-[#161616] border border-[#252525] hover:border-[#C8A45D]/40 transition space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold text-[#F5F1E8]">{sig.id}</span>
                  <span
                    className={`text-[9px] font-mono font-bold px-1.5 py-0.2 rounded ${
                      sig.severity === 'Critical'
                        ? 'bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40'
                        : sig.severity === 'High'
                        ? 'bg-[#2A1D0E] text-[#E1C27A] border border-[#C8A45D]/40'
                        : 'bg-[#1D1B18] text-[#9A958D] border border-[#252525]'
                    }`}
                  >
                    {sig.severity}
                  </span>
                </div>

                <div className="flex items-center justify-between text-[11px] text-[#9A958D]">
                  <span className="truncate max-w-[150px]">{sig.signal}</span>
                  <span className="font-mono font-bold text-[#C84A4A]">MOS {sig.mos.toFixed(2)}</span>
                </div>

                <button
                  onClick={() => setSelectedDrawerProfile(sig.profile)}
                  className="w-full text-right text-[10px] font-mono text-[#C8A45D] hover:underline flex items-center justify-end gap-1 pt-0.5"
                >
                  <span>View →</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ================================================== */}
      {/* 10 — BOTTOM AI INVESTIGATOR WORKSPACE             */}
      {/* ================================================== */}
      <div className="p-6 sm:p-8 rounded-2xl bg-[#0C0C0C] border border-[#252525] space-y-6 shadow-2xl relative overflow-hidden">
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#252525] pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-[#C8A45D]" />
              <h2 className="text-lg font-bold text-[#F5F1E8] tracking-tight">AI INVESTIGATOR</h2>
            </div>
            <p className="text-xs text-[#9A958D]">Evidence-backed streaming quality investigation</p>
          </div>

          <span className="text-[10px] font-mono text-[#C8A45D] border border-[#C8A45D]/30 px-2.5 py-1 rounded bg-[#181412] font-semibold">
            GEMINI ANALYTICAL ENGINE ACTIVE
          </span>
        </div>

        {/* Suggested Question Chips */}
        <div className="space-y-2">
          <span className="text-[10px] font-mono uppercase tracking-wider text-[#9A958D] block">Suggested Questions</span>
          <div className="flex flex-wrap items-center gap-2">
            {[
              'Why is MOS low for PVS_05?',
              'Compare mobile and PC quality.',
              'What signals require attention?',
              'Investigate heavy stalling.'
            ].map((q) => (
              <button
                key={q}
                onClick={() => handleAiQuery(q)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition border ${
                  activeQuestion === q
                    ? 'bg-[#181412] text-[#C8A45D] border-[#C8A45D]'
                    : 'bg-[#111111] text-[#9A958D] border-[#252525] hover:text-[#F5F1E8] hover:border-[#4A4742]'
                }`}
              >
                {q}
              </button>
            ))}
          </div>
        </div>

        {/* Input Query Bar */}
        <div className="relative">
          <input
            type="text"
            placeholder="Ask about a quality signal, compare profiles, or explore the available evidence..."
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAiQuery(queryInput)}
            className="w-full bg-[#111111] text-[#F5F1E8] text-xs pl-4 pr-12 py-3 rounded-xl border border-[#252525] focus:border-[#C8A45D] focus:outline-none placeholder-[#6F6A63] font-sans transition"
          />
          <button
            onClick={() => handleAiQuery(queryInput)}
            className="absolute right-2 top-2 p-1.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] transition"
            aria-label="Submit investigation query"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* AI Analytical Response Container */}
        {isAiLoading ? (
          <div className="p-6 rounded-xl bg-[#111111] border border-[#252525] text-center space-y-2">
            <div className="w-5 h-5 rounded-full border-2 border-[#C8A45D] border-t-transparent animate-spin mx-auto"></div>
            <p className="text-xs font-mono text-[#9A958D]">Synthesizing ITU-T P.1203 telemetry evidence...</p>
          </div>
        ) : aiResponse ? (
          <div className="p-6 rounded-xl bg-[#111111] border border-[#252525] space-y-4 font-sans text-xs text-[#F5F1E8]">
            <div className="flex items-center justify-between border-b border-[#252525] pb-3">
              <span className="font-mono font-bold text-[#C8A45D] text-xs">EVIDENCE ANALYSIS RESULT</span>
              <span className="text-[10px] font-mono text-[#9A958D]">{activeQuestion}</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5 p-3.5 rounded-lg bg-[#161616] border border-[#252525]">
                <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase block">1. OBSERVED DATA</span>
                <p className="text-[#F5F1E8] leading-relaxed">{aiResponse.observedData}</p>
              </div>

              <div className="space-y-1.5 p-3.5 rounded-lg bg-[#161616] border border-[#252525]">
                <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase block">2. CALCULATED ANALYSIS</span>
                <p className="text-[#F5F1E8] leading-relaxed">{aiResponse.calculatedAnalysis}</p>
              </div>

              <div className="space-y-1.5 p-3.5 rounded-lg bg-[#161616] border border-[#252525]">
                <span className="text-[10px] font-mono font-bold text-[#E1C27A] uppercase block">3. ANALYTICAL INTERPRETATION</span>
                <p className="text-[#F5F1E8] leading-relaxed">{aiResponse.analyticalInterpretation}</p>
              </div>

              <div className="space-y-1.5 p-3.5 rounded-lg bg-[#161616] border border-[#252525]">
                <span className="text-[10px] font-mono font-bold text-[#9A958D] uppercase block">4. WHAT REMAINS UNKNOWN</span>
                <p className="text-[#9A958D] leading-relaxed">{aiResponse.whatRemainsUnknown}</p>
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-[#181412] border border-[#C8A45D]/30 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-[#C8A45D] shrink-0" />
                <div>
                  <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase block">RECOMMENDED NEXT STEP</span>
                  <span className="text-xs text-[#F5F1E8]">{aiResponse.recommendedNextStep}</span>
                </div>
              </div>

              <button
                onClick={onNavigateToInvestigator}
                className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shrink-0 flex items-center gap-1.5"
              >
                <span>Full 6-Stage Investigation</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : null}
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
