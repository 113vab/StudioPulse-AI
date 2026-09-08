import React, { useState } from 'react';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Database,
  AlertTriangle,
  GitFork,
  CheckCircle2,
  Sparkles,
  Cpu
} from 'lucide-react';

interface DemoWalkthroughModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigatePage: (pageId: any) => void;
}

export const DemoWalkthroughModal: React.FC<DemoWalkthroughModalProps> = ({
  isOpen,
  onClose,
  onNavigatePage
}) => {
  const [currentStep, setCurrentStep] = useState<number>(1);

  if (!isOpen) return null;

  const totalSteps = 5;

  const handleNext = () => {
    if (currentStep < totalSteps) {
      const nextStep = currentStep + 1;
      setCurrentStep(nextStep);
      // Navigate background page for contextual demo
      if (nextStep === 1) onNavigatePage('command');
      else if (nextStep === 2) onNavigatePage('performance');
      else if (nextStep === 3) onNavigatePage('investigator');
      else if (nextStep === 4) onNavigatePage('evidence-graph');
      else if (nextStep === 5) onNavigatePage('action-center');
    } else {
      onClose();
    }
  };

  const handlePrev = () => {
    if (currentStep > 1) {
      const prevStep = currentStep - 1;
      setCurrentStep(prevStep);
      if (prevStep === 1) onNavigatePage('command');
      else if (prevStep === 2) onNavigatePage('performance');
      else if (prevStep === 3) onNavigatePage('investigator');
      else if (prevStep === 4) onNavigatePage('evidence-graph');
      else if (prevStep === 5) onNavigatePage('action-center');
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200 select-none">
      <div className="w-full max-w-2xl bg-[#0d1322] border border-indigo-500/30 rounded-3xl p-6 sm:p-8 space-y-6 shadow-2xl text-slate-100 relative">
        {/* Header Bar */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <span className="p-2 rounded-xl bg-indigo-500/15 text-indigo-400 border border-indigo-500/30">
              <Sparkles className="w-5 h-5" />
            </span>
            <div>
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-indigo-400 block">
                HACKATHON DEMO WALKTHROUGH
              </span>
              <h2 className="text-xl font-heading font-extrabold text-white">
                STEP {currentStep} OF {totalSteps}
              </h2>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white bg-slate-900 border border-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Progress Dots */}
        <div className="flex items-center justify-between gap-2 px-2">
          {[1, 2, 3, 4, 5].map((step) => (
            <div
              key={step}
              className={`h-2 flex-1 rounded-full transition-all ${
                step === currentStep
                  ? 'bg-indigo-500 shadow-sm shadow-indigo-500/50'
                  : step < currentStep
                  ? 'bg-indigo-900/80'
                  : 'bg-slate-800'
              }`}
            />
          ))}
        </div>

        {/* STEP CONTENT */}
        <div className="min-h-[220px] flex flex-col justify-center space-y-4">
          {currentStep === 1 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-indigo-400 font-mono text-xs font-bold uppercase">
                <Database className="w-4 h-4" />
                <span>STEP 1: DATA FOUNDATION</span>
              </div>
              <h3 className="text-lg font-heading font-bold text-white">
                Real Research Data Foundation (ITU-T P.1203 Open Dataset)
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed font-sans">
                StudioPulse AI does not use fictional streaming sessions or fake telemetry. It is built directly on the standardized ITU-T P.1203 open dataset (Robitza et al.), comprising 12 real HAS playback profiles evaluated under controlled subjective viewing conditions.
              </p>
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 font-mono text-xs text-teal-400 flex items-center justify-between">
                <span>Dataset Scale: 1.0 - 5.0 Subjective MOS</span>
                <span className="text-[10px] text-slate-400">SOURCE VALUE</span>
              </div>
            </div>
          )}

          {currentStep === 2 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-rose-400 font-mono text-xs font-bold uppercase">
                <AlertTriangle className="w-4 h-4" />
                <span>STEP 2: SIGNAL DETECTED</span>
              </div>
              <h3 className="text-lg font-heading font-bold text-white">
                Deterministic Outlier Signal (Profile PVS_05)
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed font-sans">
                The Rule-Based Signal Engine compares each profile against calculated dataset baselines (μ = 3.71 MOS, σ = 0.98). It identifies Profile PVS_05_HD_HEAVY_STALL_MOB as a critical outlier with an observed MOS of 1.62 (-2.09 MOS variance, Z = -2.13σ).
              </p>
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 font-mono text-xs text-rose-400 flex items-center justify-between">
                <span>Stalling Impact: 22.8 seconds total stall duration</span>
                <span className="text-[10px] text-slate-400">CALCULATED VALUE</span>
              </div>
            </div>
          )}

          {currentStep === 3 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-purple-400 font-mono text-xs font-bold uppercase">
                <Cpu className="w-4 h-4" />
                <span>STEP 3: AUTONOMOUS STAGED INVESTIGATION</span>
              </div>
              <h3 className="text-lg font-heading font-bold text-white">
                6-Stage AI Investigator Pipeline
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed font-sans">
                Instead of requiring manual chart inspection, StudioPulse executes a 6-stage investigation workflow: Signal Identified → Baseline Calculated → Playback Conditions Analyzed → Context Comparison Completed → Evidence Synthesized → Recommended Investigation Direction.
              </p>
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 font-mono text-xs text-purple-300 flex items-center justify-between">
                <span>Contextual Sensitivity: Mobile stall duration is 64.5% higher than PC</span>
                <span className="text-[10px] text-slate-400">ANALYTICAL INFERENCE</span>
              </div>
            </div>
          )}

          {currentStep === 4 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-amber-400 font-mono text-xs font-bold uppercase">
                <GitFork className="w-4 h-4" />
                <span>STEP 4: EVIDENCE GRAPH & PROVENANCE</span>
              </div>
              <h3 className="text-lg font-heading font-bold text-white">
                Transparent Evidence Topology
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed font-sans">
                Every analytical claim is linked directly to a topological evidence node. The Evidence Inspector drawer displays the exact metric variance, rule triggered, and statistical weight for complete judge auditability.
              </p>
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 font-mono text-xs text-amber-400 flex items-center justify-between">
                <span>Evidence Strength: VERY STRONG (Rule O.46 Stalling Penalty)</span>
                <span className="text-[10px] text-slate-400">PROVENANCE TAGGED</span>
              </div>
            </div>
          )}

          {currentStep === 5 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-emerald-400 font-mono text-xs font-bold uppercase">
                <CheckCircle2 className="w-4 h-4" />
                <span>STEP 5: RECOMMENDED NEXT ACTION</span>
              </div>
              <h3 className="text-lg font-heading font-bold text-white">
                Actionable Engineering Roadmap
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed font-sans">
                StudioPulse turns evidence into prioritized technical recommendations: "Audit mobile client buffer safety thresholds and ABR step-down sensitivity to prevent mid-stream re-buffering collapse."
              </p>
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 font-mono text-xs text-emerald-300 flex items-center justify-between">
                <span>Status: Evidence-Linked Technical Action Ready</span>
                <span className="text-[10px] text-emerald-400 font-bold">WORKFLOW COMPLETE</span>
              </div>
            </div>
          )}
        </div>

        {/* Footer Navigation Buttons */}
        <div className="flex items-center justify-between border-t border-slate-800 pt-4">
          <button
            onClick={handlePrev}
            disabled={currentStep === 1}
            className={`flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-semibold border transition ${
              currentStep === 1
                ? 'opacity-40 cursor-not-allowed bg-slate-900 border-slate-800 text-slate-500'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200'
            }`}
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Previous</span>
          </button>

          <span className="text-xs font-mono text-slate-400">
            Step {currentStep} of {totalSteps}
          </span>

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-3 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-white transition"
            >
              Exit Demo
            </button>

            <button
              onClick={handleNext}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition shadow-sm"
            >
              <span>{currentStep === totalSteps ? 'Finish Walkthrough' : 'Next Step'}</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
