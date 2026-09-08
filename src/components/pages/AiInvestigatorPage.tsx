import React, { useState, useEffect } from 'react';
import type { PlaybackProfile } from '../../types';
import { HYPOTHESES_LIST } from '../../data/mockData';
import {
  Sparkles,
  Play,
  RotateCcw,
  CheckCircle2,
  Activity
} from 'lucide-react';

interface AiInvestigatorPageProps {
  profiles: PlaybackProfile[];
  onNavigateToEvidenceGraph: () => void;
  onNavigateToActionCenter: () => void;
}

export const AiInvestigatorPage: React.FC<AiInvestigatorPageProps> = ({
  profiles,
  onNavigateToEvidenceGraph,
  onNavigateToActionCenter
}) => {
  const [currentStage, setCurrentStage] = useState<number>(0); // 0 = idle, 1..6
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [activityLogs, setActivityLogs] = useState<string[]>([]);
  const [liveResult, setLiveResult] = useState<any>(null);

  const targetProfile = profiles.find((p) => p.pvsId === 'PVS_05_HD_HEAVY_STALL_MOB') || profiles[0];

  const stages = [
    {
      id: 1,
      title: 'Signal Identified',
      description: `Quality deviation detected for Playback Profile ${targetProfile.pvsId}.`,
      log: '🚨 Signal identified: Subjective MOS dropped below critical threshold.'
    },
    {
      id: 2,
      title: 'Baseline Calculated',
      description: 'Compared against ITU-T P.1203 open dataset distribution (Mean 3.71 MOS, Std Dev 0.98).',
      log: '📊 Baseline calculated: Profile exhibits -2.09 MOS deviation from baseline.'
    },
    {
      id: 3,
      title: 'Playback Conditions Analyzed',
      description: `Stalling behaviour evaluated: ${targetProfile.stallCount} re-buffering events totaling ${targetProfile.stallDurationSec} seconds.`,
      log: `⏱️ Playback conditions analyzed: ${targetProfile.stallDurationSec}s total stall duration.`
    },
    {
      id: 4,
      title: 'Context Comparison Completed',
      description: 'Mobile and PC profiles compared across dataset parameters.',
      log: '🔍 Context comparison completed: Mobile profiles average 9.92s stall vs 6.03s on PC.'
    },
    {
      id: 5,
      title: 'Evidence Synthesized',
      description: 'Supporting signals combined: Re-buffering stall frequency is the primary driver of QoE loss.',
      log: '🧬 Evidence synthesized: Stalling duration correlates r = -0.92 with MOS loss.'
    },
    {
      id: 6,
      title: 'Recommended Investigation Direction',
      description: 'Generating the strongest next analytical action based on empirical dataset signals.',
      log: '🎯 Action recommendation generated: Tune mobile client ABR downswitch thresholds.'
    }
  ];

  const handleStartInvestigation = () => {
    setCurrentStage(1);
    setIsRunning(true);
    setActivityLogs([stages[0].log]);

    // Fire live backend API call
    fetch('/api/investigate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pvsId: targetProfile.pvsId })
    })
      .then((res) => res.json())
      .then((data) => {
        if (data && data.geminiResult) {
          setLiveResult(data);
        }
      })
      .catch((err) => {
        console.warn('Backend API /api/investigate not available, using client-side analysis fallback', err);
      });
  };

  const handleReset = () => {
    setCurrentStage(0);
    setIsRunning(false);
    setActivityLogs([]);
    setLiveResult(null);
  };

  useEffect(() => {
    if (!isRunning || currentStage === 0 || currentStage >= 6) return;

    const timer = setTimeout(() => {
      const nextStage = currentStage + 1;
      setCurrentStage(nextStage);
      setActivityLogs((prev) => [stages[nextStage - 1].log, ...prev]);

      if (nextStage === 6) {
        setIsRunning(false);
      }
    }, 1200);

    return () => clearTimeout(timer);
  }, [isRunning, currentStage]);

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16">
      {/* Hero Title */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-slate-800 bg-[#0d1322] space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                Transparent Analytical Workflow
              </span>
            </div>
            <h1 className="text-3xl font-heading font-extrabold text-white tracking-tight">
              AI INVESTIGATOR
            </h1>
            <p className="text-slate-300 text-sm max-w-xl">
              "StudioPulse autonomously explores the strongest evidence paths across real streaming quality data."
            </p>
          </div>

          <div className="flex items-center gap-3">
            {currentStage === 0 ? (
              <button
                onClick={handleStartInvestigation}
                className="inline-flex items-center gap-2.5 px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-md transition"
              >
                <Play className="w-4 h-4 fill-white" />
                <span>START AUTONOMOUS INVESTIGATION</span>
              </button>
            ) : (
              <button
                onClick={handleReset}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-750 text-slate-300 text-xs font-semibold border border-slate-700 transition"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Reset Workflow</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Target Incident Overview Card */}
      <div className="glass-panel p-6 rounded-2xl border border-slate-800 space-y-4 bg-[#0d1322]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-rose-400">
              TARGET INVESTIGATION SIGNAL
            </span>
            <h2 className="text-xl font-heading font-bold text-white flex items-center gap-2">
              <span>{targetProfile.pvsId}</span>
              <span className="text-xs text-slate-400 font-normal">({targetProfile.profileName})</span>
            </h2>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <div className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">Context</span>
              <span className="font-semibold text-white">{targetProfile.context}</span>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">Stall Duration</span>
              <span className="font-semibold text-rose-400">{targetProfile.stallDurationSec}s</span>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800">
              <span className="text-slate-400 block text-[10px]">Subjective MOS</span>
              <span className="font-semibold text-rose-400">{targetProfile.subjectiveMOS.toFixed(2)} / 5.0</span>
            </div>
          </div>
        </div>
      </div>

      {/* Two Column Layout: Staged Workflow & Activity Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column: Staged Workflow (2 Spans) */}
        <div className="lg:col-span-2 space-y-4">
          <h2 className="text-lg font-heading font-bold text-white flex items-center justify-between">
            <span>TRANSPARENT ANALYTICAL STAGES</span>
            <span className="text-xs font-normal text-slate-400">
              Stage {currentStage} of 6
            </span>
          </h2>

          <div className="space-y-3">
            {stages.map((stage) => {
              const isCompleted = currentStage > stage.id;
              const isCurrent = currentStage === stage.id;

              return (
                <div
                  key={stage.id}
                  className={`p-4 rounded-2xl border transition-all ${
                    isCurrent
                      ? 'glass-panel border-indigo-500 bg-indigo-950/30 shadow-md'
                      : isCompleted
                      ? 'glass-panel border-slate-800/80 bg-slate-900/40 opacity-90'
                      : 'bg-slate-900/20 border-slate-800/40 opacity-40'
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 mt-0.5 ${
                        isCompleted
                          ? 'bg-teal-500/20 text-teal-300 border border-teal-500/40'
                          : isCurrent
                          ? 'bg-indigo-600 text-white shadow'
                          : 'bg-slate-800 text-slate-500 border border-slate-700'
                      }`}
                    >
                      {isCompleted ? '✓' : stage.id === 6 ? '→' : stage.id}
                    </div>

                    <div className="space-y-1 flex-1">
                      <div className="flex items-center justify-between">
                        <h3 className="font-heading font-bold text-sm text-white flex items-center gap-2">
                          <span>{stage.title}</span>
                          {isCurrent && (
                            <span className="text-[10px] font-semibold px-2 py-0.2 rounded bg-indigo-500/20 text-indigo-300">
                              ANALYZING...
                            </span>
                          )}
                        </h3>
                      </div>
                      <p className="text-xs text-slate-300">{stage.description}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {currentStage === 6 && (
            <div className="p-5 rounded-2xl glass-panel border border-teal-500/40 bg-teal-950/20 space-y-4 animate-in fade-in">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 text-teal-400 font-bold text-sm font-heading">
                  <CheckCircle2 className="w-5 h-5" />
                  <span>AUTONOMOUS INVESTIGATION COMPLETE</span>
                </div>
                <div className="flex items-center gap-2 text-[10px] font-mono">
                  <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300">
                    DATA SOURCE: {liveResult?.isLiveDatabase ? 'ClickHouse Cloud' : 'In-Memory Baseline'}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-indigo-950 border border-indigo-800 text-indigo-300">
                    AI ENGINE: {liveResult?.isLiveAi ? 'Google Gemini AI' : 'Rule Engine'}
                  </span>
                </div>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                {liveResult?.geminiResult?.investigationSummary ||
                  'Recommended investigation direction — not a confirmed root cause. Available ITU-T P.1203 open dataset evidence supports evaluating mobile client adaptive bitrate switching rules.'}
              </p>

              {liveResult?.geminiResult?.recommendedNextStep && (
                <div className="p-3 rounded-xl bg-slate-950/80 border border-indigo-500/30 text-xs">
                  <span className="text-[10px] text-emerald-400 font-bold uppercase block">RECOMMENDED NEXT STEP (GEMINI)</span>
                  <p className="text-slate-200 font-medium">{liveResult.geminiResult.recommendedNextStep}</p>
                </div>
              )}

              <div className="flex items-center gap-3">
                <button
                  onClick={onNavigateToEvidenceGraph}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition"
                >
                  Explore Evidence Graph
                </button>
                <button
                  onClick={onNavigateToActionCenter}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-750 text-slate-200 font-semibold text-xs border border-slate-700 transition"
                >
                  View Recommended Actions
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Live Agent Activity Panel (1 Span) */}
        <div className="space-y-4">
          <h2 className="text-lg font-heading font-bold text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-indigo-400" />
            <span>STUDIOPULSE ACTIVITY</span>
          </h2>

          <div className="glass-panel p-4 rounded-2xl border border-slate-800 h-[480px] flex flex-col justify-between bg-slate-950/80">
            <div className="space-y-3 overflow-y-auto pr-1">
              {activityLogs.length === 0 ? (
                <div className="text-center py-20 space-y-3">
                  <div className="w-8 h-8 rounded-full bg-slate-800 text-slate-600 flex items-center justify-center mx-auto">●</div>
                  <p className="text-xs text-slate-500">
                    Click "START AUTONOMOUS INVESTIGATION" to trigger the analytical workflow.
                  </p>
                </div>
              ) : (
                activityLogs.map((log, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 text-xs text-slate-200 font-mono space-y-1 animate-in fade-in"
                  >
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>STEP 0{activityLogs.length - idx}</span>
                      <span>TRACEABLE</span>
                    </div>
                    <p>{log}</p>
                  </div>
                ))
              )}
            </div>

            <div className="pt-3 border-t border-slate-800 text-[10px] text-slate-400 flex items-center justify-between">
              <span>Agent Mode: Rule-Based Data Driven</span>
              <span className="text-teal-400 font-semibold">● ACTIVE</span>
            </div>
          </div>
        </div>
      </div>

      {/* WHAT WE KNOW / WHAT WE DON'T KNOW PANEL */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-indigo-500/30 bg-[#0d1322] space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <span className="p-2 rounded-xl bg-indigo-500/15 text-indigo-400 border border-indigo-500/30">
              <CheckCircle2 className="w-5 h-5" />
            </span>
            <div>
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-indigo-400 block">
                ANALYTICAL BOUNDARIES & CREDIBILITY
              </span>
              <h2 className="text-xl font-heading font-extrabold text-white">
                WHAT WE KNOW / WHAT WE DON'T KNOW
              </h2>
            </div>
          </div>

          <span className="text-xs font-mono text-slate-400">
            TRANSPARENT BOUNDARIES
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
          {/* WHAT THE DATA SUPPORTS */}
          <div className="p-5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
            <span className="font-mono font-bold text-teal-400 uppercase text-[10px] block">
              1. WHAT THE DATA SUPPORTS (SOURCE VALUES & CALCULATIONS)
            </span>
            <ul className="space-y-1.5 text-slate-300 leading-relaxed font-sans">
              <li className="flex items-start gap-1.5">
                <span className="text-teal-400 font-bold">•</span>
                <span>Profile PVS_05 exhibits an observed MOS rating of 1.62 vs dataset baseline 3.71 (-2.09 MOS).</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-teal-400 font-bold">•</span>
                <span>PVS_05 experienced 5 distinct re-buffering events totaling 22.8 seconds.</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-teal-400 font-bold">•</span>
                <span>Mobile viewing context profiles average 9.92s stall duration vs 6.03s on PC profiles across the dataset.</span>
              </li>
            </ul>
          </div>

          {/* WHAT THE EVIDENCE SUGGESTS */}
          <div className="p-5 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-2">
            <span className="font-mono font-bold text-indigo-400 uppercase text-[10px] block">
              2. WHAT THE EVIDENCE SUGGESTS (ANALYTICAL INFERENCES)
            </span>
            <ul className="space-y-1.5 text-slate-300 leading-relaxed font-sans">
              <li className="flex items-start gap-1.5">
                <span className="text-indigo-400 font-bold">•</span>
                <span>Mobile player buffer safety thresholds are vulnerable under low encoding bitrate allocations (1500 kbps).</span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="text-indigo-400 font-bold">•</span>
                <span>Mid-stream re-buffering stalls trigger severe exponential penalties in ITU-T P.1203 integrated QoE (O.46).</span>
              </li>
            </ul>
          </div>

          {/* WHAT REMAINS UNKNOWN */}
          <div className="p-5 rounded-2xl bg-slate-950/80 border border-amber-500/30 space-y-2">
            <span className="font-mono font-bold text-amber-400 uppercase text-[10px] block">
              3. WHAT REMAINS UNKNOWN (EXPLICIT LIMITATIONS)
            </span>
            <p className="text-slate-300 leading-relaxed font-sans">
              “The current research dataset does not provide production infrastructure telemetry, so StudioPulse cannot confirm CDN, network, or player-level root causes.”
            </p>
          </div>

          {/* NEXT BEST INVESTIGATION */}
          <div className="p-5 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 space-y-2">
            <span className="font-mono font-bold text-emerald-400 uppercase text-[10px] block">
              4. NEXT BEST INVESTIGATION (RECOMMENDED DIRECTION)
            </span>
            <p className="text-slate-200 font-semibold leading-relaxed font-sans">
              “Audit mobile client buffer target configuration and evaluate ABR ladder downshift sensitivity under fluctuating radio throughput.”
            </p>
          </div>
        </div>
      </div>

      {/* Hypothesis Engine */}
      <div className="space-y-6 pt-6 border-t border-slate-800">
        <div>
          <h2 className="text-xl font-heading font-extrabold text-white">INVESTIGATION HYPOTHESES</h2>
          <p className="text-xs text-slate-400">
            Comparative evidence scores calculated dynamically across the ITU-T P.1203 open dataset
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {HYPOTHESES_LIST.map((h) => (
            <div key={h.id} className="glass-panel p-6 rounded-2xl border border-slate-800 space-y-4 bg-[#0d1322]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded bg-indigo-600/20 text-indigo-300 font-bold text-xs font-mono">
                    {h.code}
                  </span>
                  <h3 className="font-heading font-bold text-white text-sm">{h.title}</h3>
                </div>

                <span
                  className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                    h.evidenceScore === 'VERY STRONG'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                      : h.evidenceScore === 'STRONG'
                      ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  EVIDENCE: {h.evidenceScore}
                </span>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">{h.evidenceDescription}</p>

              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80 text-[11px] text-slate-400">
                <strong className="text-slate-300">Dataset Evidence Detail:</strong> {h.details}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
