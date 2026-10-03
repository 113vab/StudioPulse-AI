import React from 'react';
import {
  Database,
  Sliders
} from 'lucide-react';

interface AboutProjectPageProps {
  onNavigateToMethodology: () => void;
}

export const AboutProjectPage: React.FC<AboutProjectPageProps> = ({
  onNavigateToMethodology
}) => {
  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              PLATFORM SYSTEM CONFIGURATION
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              SETTINGS & SYSTEM REFERENCE
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-xl">
              StudioPulse architecture, dataset reference scope, and system preferences.
            </p>
          </div>

          <button
            onClick={onNavigateToMethodology}
            className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-md"
          >
            Dataset Methodology →
          </button>
        </div>
      </div>

      {/* Settings Sections */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Appearance & Design System Settings */}
        <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="flex items-center gap-2 border-b border-[#252525] pb-3">
            <Sliders className="w-4 h-4 text-[#C8A45D]" />
            <h3 className="text-sm font-bold text-[#F5F1E8]">Visual Theme & Design System</h3>
          </div>

          <div className="space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[#9A958D]">Theme Palette</span>
              <span className="font-bold text-[#C8A45D]">Cinematic Dark Gold</span>
            </div>
            <div className="flex justify-between items-center p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[#9A958D]">Editorial Typography</span>
              <span className="font-bold text-[#F5F1E8]">Playfair Display</span>
            </div>
            <div className="flex justify-between items-center p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[#9A958D]">Interface Font</span>
              <span className="font-bold text-[#F5F1E8]">Plus Jakarta Sans</span>
            </div>
          </div>
        </div>

        {/* Data & Analysis Engine */}
        <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="flex items-center gap-2 border-b border-[#252525] pb-3">
            <Database className="w-4 h-4 text-[#C8A45D]" />
            <h3 className="text-sm font-bold text-[#F5F1E8]">Analytical Engine & Data Truth</h3>
          </div>

          <div className="space-y-3 text-xs font-mono">
            <div className="flex justify-between items-center p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[#9A958D]">Standard Specification</span>
              <span className="font-bold text-[#3FAF7A]">ITU-T P.1203</span>
            </div>
            <div className="flex justify-between items-center p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[#9A958D]">Dataset Mean Baseline</span>
              <span className="font-bold text-[#F5F1E8]">3.37 MOS</span>
            </div>
            <div className="flex justify-between items-center p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[#9A958D]">AI Evidence Engine</span>
              <span className="font-bold text-[#E1C27A]">Gemini Active</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
