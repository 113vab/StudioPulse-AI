import React from 'react';

export const StudioPulseSignalVisual: React.FC<{ className?: string }> = ({ className = '' }) => {
  return (
    <div className={`relative w-full h-[260px] sm:h-[300px] rounded-2xl bg-[#0C0C0C] border border-[#252525] overflow-hidden p-5 flex flex-col justify-between select-none shadow-2xl ${className}`}>
      {/* Background Subtle Grid Lines */}
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#25252520_1px,transparent_1px),linear-gradient(to_bottom,#25252520_1px,transparent_1px)] bg-[size:28px_28px] pointer-events-none"></div>

      {/* Floating Ambient Glow */}
      <div className="absolute -top-10 -right-10 w-48 h-48 bg-[#C8A45D]/10 rounded-full blur-3xl pointer-events-none"></div>
      <div className="absolute -bottom-10 -left-10 w-48 h-48 bg-[#9E2F2F]/15 rounded-full blur-3xl pointer-events-none"></div>

      {/* Header Label */}
      <div className="relative z-10 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#C8A45D] animate-pulse"></span>
          <span className="text-[10px] font-mono text-[#9A958D] uppercase tracking-wider font-semibold">
            STREAMING QOE SIGNAL FLOW • P.1203 TELEMETRY
          </span>
        </div>
        <span className="text-[10px] font-mono text-[#C8A45D] border border-[#C8A45D]/30 px-2 py-0.5 rounded bg-[#181412] font-semibold">
          12 PROFILES
        </span>
      </div>

      {/* SVG Waveform Signal Visualization */}
      <div className="relative z-10 w-full h-36 my-auto flex items-center">
        <svg viewBox="0 0 800 140" className="w-full h-full" fill="none" preserveAspectRatio="none">
          <defs>
            {/* Gold Stream Gradient */}
            <linearGradient id="goldGradient" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#C8A45D" stopOpacity="0.3" />
              <stop offset="35%" stopColor="#E1C27A" stopOpacity="0.95" />
              <stop offset="65%" stopColor="#9E2F2F" stopOpacity="0.9" />
              <stop offset="100%" stopColor="#C8A45D" stopOpacity="0.5" />
            </linearGradient>

            <linearGradient id="secondaryGold" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#8D6B32" stopOpacity="0.2" />
              <stop offset="50%" stopColor="#C8A45D" stopOpacity="0.6" />
              <stop offset="100%" stopColor="#8D6B32" stopOpacity="0.2" />
            </linearGradient>

            {/* Area Fill Gradient */}
            <linearGradient id="areaGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#C8A45D" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#070707" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Baseline Reference Line (3.37 MOS) */}
          <line x1="0" y1="50" x2="800" y2="50" stroke="#4A4742" strokeDasharray="4 4" strokeWidth="1" opacity="0.6" />
          <text x="790" y="44" textAnchor="end" fill="#9A958D" fontSize="9" fontFamily="monospace">
            MEAN BASELINE (3.37 MOS)
          </text>

          {/* Secondary Streaming Wave (Behind) */}
          <path
            d="M 0 75 Q 120 35, 240 55 T 480 35 T 640 85 T 800 45"
            stroke="url(#secondaryGold)"
            strokeWidth="1.5"
            strokeDasharray="6 3"
            fill="none"
          />

          {/* Area Fill */}
          <path
            d="M 0 70 Q 100 25, 200 50 T 400 30 T 540 105 T 700 45 L 800 55 L 800 140 L 0 140 Z"
            fill="url(#areaGradient)"
          />

          {/* Primary Signal Stream Line */}
          <path
            d="M 0 70 Q 100 25, 200 50 T 400 30 T 540 105 T 700 45 L 800 55"
            stroke="url(#goldGradient)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />

          {/* Signal Stream Nodes */}
          <circle cx="200" cy="50" r="4.5" fill="#C8A45D" stroke="#0C0C0C" strokeWidth="2" />
          <circle cx="400" cy="30" r="4.5" fill="#E1C27A" stroke="#0C0C0C" strokeWidth="2" />

          {/* Anomaly Signal Pulse Node */}
          <circle cx="540" cy="105" r="5" fill="#9E2F2F" stroke="#0C0C0C" strokeWidth="2" />
          <circle cx="540" cy="105" r="10" stroke="#9E2F2F" strokeWidth="1.5" opacity="0.8" className="animate-ping" />
          
          <circle cx="700" cy="45" r="4.5" fill="#C8A45D" stroke="#0C0C0C" strokeWidth="2" />
        </svg>
      </div>

      {/* Floating Anomaly Callout Overlay (Connected to visualization) */}
      <div className="absolute bottom-12 right-6 z-20 p-3 rounded-xl bg-[#160D0E]/90 border border-[#9E2F2F]/50 backdrop-blur-md space-y-1 shadow-xl max-w-[210px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[9px] font-mono font-bold tracking-widest text-[#E1C27A] uppercase">QUALITY SIGNAL</span>
          <span className="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded bg-[#9E2F2F] text-[#F5F1E8]">Critical</span>
        </div>
        <div className="font-mono font-bold text-xs text-[#F5F1E8]">PVS_05 (Mobile 720p)</div>
        <div className="text-[11px] font-mono font-bold text-[#C84A4A]">MOS 1.62 <span className="text-[#9A958D] font-normal">• 22.8s stall</span></div>
        <div className="text-[10px] text-[#9A958D] pt-0.5 border-t border-[#9E2F2F]/30">Heavy stall degradation</div>
      </div>

      {/* Bottom Footer Telemetry Legend */}
      <div className="relative z-10 flex items-center justify-between text-[10px] text-[#9A958D] font-mono border-t border-[#252525] pt-2.5">
        <span className="flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-[#C8A45D]"></span>
          <span>HAS Telemetry Stream</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-[#9E2F2F]"></span>
          <span>Active Quality Deviations</span>
        </span>
        <span className="hidden sm:inline text-[#6F6A63]">Standard ITU-T P.1203</span>
      </div>
    </div>
  );
};
