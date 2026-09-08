import React from 'react';
import type { PlaybackProfile } from '../../types';
import { DATASET_METADATA } from '../../data/mockData';
import {
  X,
  Database,
  Activity,
  AlertTriangle,
  ArrowRight,
  Cpu,
  Smartphone,
  Tv,
  Zap,
  Info
} from 'lucide-react';

interface ProfileInvestigationDrawerProps {
  profile: PlaybackProfile | null;
  onClose: () => void;
  onNavigateToInvestigator?: () => void;
}

export const ProfileInvestigationDrawer: React.FC<ProfileInvestigationDrawerProps> = ({
  profile,
  onClose,
  onNavigateToInvestigator
}) => {
  if (!profile) return null;

  const datasetAvgMOS = 3.71;
  const datasetStdDev = 0.98;
  const variance = Number((profile.subjectiveMOS - datasetAvgMOS).toFixed(2));
  const zScore = Number((variance / datasetStdDev).toFixed(2));

  const isDegraded = profile.subjectiveMOS < 2.5 || profile.stallDurationSec > 10;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-slate-950/70 backdrop-blur-sm flex justify-end animate-in fade-in duration-200">
      <div
        className="w-full max-w-2xl bg-[#0d1322] border-l border-slate-800 text-slate-100 h-full flex flex-col shadow-2xl overflow-y-auto select-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="sticky top-0 z-10 bg-[#0d1322]/95 backdrop-blur-md px-6 py-5 border-b border-slate-800 flex items-center justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-xs text-indigo-400 font-bold px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/20">
                {profile.pvsId}
              </span>
              <span
                className={`text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded-full border ${
                  profile.riskLevel === 'CRITICAL'
                    ? 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                    : profile.riskLevel === 'ATTENTION NEEDED'
                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                    : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                }`}
              >
                ● {profile.riskLevel}
              </span>
            </div>
            <h2 className="text-lg font-heading font-bold text-white tracking-tight">
              {profile.profileName}
            </h2>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white bg-slate-900 hover:bg-slate-800 border border-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="p-6 space-y-8 flex-1">
          {/* Provenance Banner */}
          <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-2 text-xs">
            <div className="flex items-center justify-between text-slate-300 font-semibold">
              <div className="flex items-center gap-1.5 text-indigo-400">
                <Database className="w-4 h-4" />
                <span>Dataset Profile Provenance</span>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                SOURCE VALUE
              </span>
            </div>
            <p className="text-slate-400 text-[11px] leading-relaxed">
              Target profile parameters were directly loaded from {DATASET_METADATA.name} ({profile.provenance.reference}).
            </p>
          </div>

          {/* 1. SOURCE DATA */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
                <Database className="w-3.5 h-3.5 text-indigo-400" />
                <span>1. SOURCE DATA</span>
              </h3>
              <span className="text-[10px] font-mono text-teal-400 bg-teal-500/10 border border-teal-500/20 px-2 py-0.5 rounded">
                SOURCE VALUE
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block mb-1">Viewing Context</span>
                <div className="flex items-center gap-1.5 text-white font-semibold text-sm">
                  {profile.context === 'Mobile' ? <Smartphone className="w-4 h-4 text-indigo-400" /> : <Tv className="w-4 h-4 text-purple-400" />}
                  <span>{profile.context}</span>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block mb-1">Resolution & Codec</span>
                <span className="text-white font-semibold text-sm block">
                  {profile.resolution} <span className="text-xs text-slate-400">({profile.codec})</span>
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block mb-1">Encoding Bitrate</span>
                <span className="text-indigo-300 font-mono font-bold text-sm block">
                  {profile.bitrateKbps} kbps
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block mb-1">Stalling Events</span>
                <span className={`font-mono font-bold text-sm block ${profile.stallCount > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                  {profile.stallCount} stalls
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block mb-1">Total Stall Duration</span>
                <span className={`font-mono font-bold text-sm block ${profile.stallDurationSec > 10 ? 'text-rose-400' : profile.stallDurationSec > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                  {profile.stallDurationSec} sec
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block mb-1">Subjective MOS</span>
                <span className="text-white font-heading font-extrabold text-sm block">
                  {profile.subjectiveMOS.toFixed(2)} / 5.00
                </span>
              </div>
            </div>
          </div>

          {/* 2. BASELINE COMPARISON & DEVIATION */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
                <Activity className="w-3.5 h-3.5 text-purple-400" />
                <span>2. BASELINE COMPARISON & DEVIATION</span>
              </h3>
              <span className="text-[10px] font-mono text-purple-400 bg-purple-500/10 border border-purple-500/20 px-2 py-0.5 rounded">
                CALCULATED VALUE
              </span>
            </div>

            <div className="p-5 rounded-2xl bg-slate-900/80 border border-slate-800 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-center">
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-mono block">Observed Rating</span>
                  <span className="text-xl font-heading font-bold text-white mt-1 block">
                    {profile.subjectiveMOS.toFixed(2)} MOS
                  </span>
                </div>

                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-mono block">Dataset Baseline</span>
                  <span className="text-xl font-heading font-bold text-slate-300 mt-1 block">
                    {datasetAvgMOS.toFixed(2)} MOS
                  </span>
                </div>

                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-mono block">Variance</span>
                  <span className={`text-xl font-heading font-bold mt-1 block ${variance < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {variance > 0 ? `+${variance}` : variance} MOS
                  </span>
                </div>

                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-mono block">Z-Score Deviation</span>
                  <span className={`text-xl font-heading font-bold mt-1 block ${zScore <= -1.5 ? 'text-rose-400' : zScore < 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {zScore} σ
                  </span>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-xs text-slate-300 leading-relaxed font-sans">
                <span className="font-semibold text-white">Statistical Assessment:</span> Profile {profile.pvsId} deviates by{' '}
                <span className="font-mono text-indigo-300 font-bold">{Math.abs(variance).toFixed(2)} MOS points</span> ({Math.abs(zScore)} standard deviations) from the dataset baseline ($\mu = 3.71$).
              </div>
            </div>
          </div>

          {/* 3. EVIDENCE & INTERPRETATION */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                <span>3. EVIDENCE & LIKELY INTERPRETATION</span>
              </h3>
              <span className="text-[10px] font-mono text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded">
                ANALYTICAL INFERENCE
              </span>
            </div>

            <div className="p-5 rounded-2xl bg-slate-900/80 border border-slate-800 space-y-3 text-xs">
              <div className="flex items-start gap-2.5">
                <Info className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-slate-200 block mb-1">Supporting Dataset Evidence:</span>
                  <p className="text-slate-400 leading-relaxed">
                    {profile.stallDurationSec > 0
                      ? `Playback recorded ${profile.stallCount} re-buffering stall events totaling ${profile.stallDurationSec} seconds. ITU-T P.1203 model O.46 imposes exponential penalties on mid-stream stalls.`
                      : `Playback maintained uninterrupted streaming with 0.0s stalls at ${profile.bitrateKbps} kbps bitrate.`}
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-800/80 flex items-start gap-2.5">
                <Cpu className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-slate-200 block mb-1">Likely Investigation Direction:</span>
                  <p className="text-slate-300 leading-relaxed font-medium">
                    {isDegraded
                      ? `Investigate client buffer safety thresholds for ${profile.context} devices operating under low encoding bitrates (${profile.bitrateKbps} kbps) during network throughput drops.`
                      : `Profile demonstrates high QoE stability. Maintain current encoding ladder parameters for ${profile.context} playback context.`}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* 4. NEXT BEST ACTION */}
          <div className="space-y-3">
            <h3 className="text-xs font-mono font-bold text-slate-400 tracking-wider uppercase flex items-center gap-2">
              <Zap className="w-3.5 h-3.5 text-emerald-400" />
              <span>4. RECOMMENDED ENGINEERING ACTION</span>
            </h3>

            <div className="p-5 rounded-2xl bg-emerald-500/5 border border-emerald-500/20 space-y-3 text-xs">
              <p className="text-slate-200 font-semibold">
                {isDegraded
                  ? `Audit client player ABR switching sensitivity and increase minimum buffer threshold before scaling up to ${profile.resolution}.`
                  : `Validate ladder bitrates across high-density client sessions to maintain low initial delay (${profile.initialDelaySec}s).`}
              </p>

              {onNavigateToInvestigator && (
                <button
                  onClick={() => {
                    onClose();
                    onNavigateToInvestigator();
                  }}
                  className="mt-2 flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition shadow-sm"
                >
                  <span>Launch Deep AI Investigation</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
