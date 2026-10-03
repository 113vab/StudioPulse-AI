import React from 'react';

interface StudioPulseLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showSubtitle?: boolean;
  className?: string;
}

export const StudioPulseLogo: React.FC<StudioPulseLogoProps> = ({
  size = 'md',
  showSubtitle = false,
  className = ''
}) => {
  const iconSizes = {
    sm: 'w-6 h-6',
    md: 'w-8 h-8',
    lg: 'w-10 h-10'
  };

  const textSizes = {
    sm: 'text-sm',
    md: 'text-base',
    lg: 'text-xl'
  };

  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      {/* Cinematic Geometric Pulse Waveform Icon */}
      <div
        className={`${iconSizes[size]} rounded-xl bg-[#111111] border border-[#C8A45D]/30 flex items-center justify-center text-[#C8A45D] shrink-0 relative shadow-sm shadow-[#C8A45D]/10`}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="w-4 h-4 text-[#C8A45D]"
        >
          {/* Signal waveform geometric path */}
          <path d="M3 12h3.2l2.3-5 3.5 10 3-7.5 2 2.5h4" />
        </svg>

        {/* Subtle Deep Red Critical Indicator Dot */}
        <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#9E2F2F] border border-[#070707]"></span>
      </div>

      {/* Wordmark */}
      <div className="flex flex-col">
        <div className="flex items-center gap-0.5">
          <span className={`font-heading font-extrabold ${textSizes[size]} tracking-tight text-[#F5F1E8] leading-none`}>
            Studio<span className="text-[#C8A45D]">Pulse</span>
          </span>
          <span className="w-1 h-1 rounded-full bg-[#C8A45D] inline-block ml-0.5"></span>
        </div>
        {showSubtitle && (
          <span className="text-[10px] text-[#A7A29A] font-medium tracking-wide mt-1">
            Streaming Quality Intelligence Platform
          </span>
        )}
      </div>
    </div>
  );
};
