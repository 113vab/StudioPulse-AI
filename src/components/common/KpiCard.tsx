import React from 'react';
import { HelpCircle, TrendingUp, TrendingDown } from 'lucide-react';

interface KpiCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  change?: string;
  isPositive?: boolean;
  icon: React.ReactNode;
  accentColor?: 'indigo' | 'emerald' | 'amber' | 'rose' | 'cyan';
  tooltipText?: string;
  badgeText?: string;
  badgeColor?: string;
}

export const KpiCard: React.FC<KpiCardProps> = ({
  title,
  value,
  subtitle,
  change,
  isPositive = true,
  icon,
  accentColor = 'indigo',
  tooltipText,
  badgeText,
  badgeColor
}) => {
  const borderAccents = {
    indigo: 'hover:border-indigo-500/40 focus:border-indigo-500/50',
    emerald: 'hover:border-emerald-500/40 focus:border-emerald-500/50',
    amber: 'hover:border-amber-500/40 focus:border-amber-500/50',
    rose: 'hover:border-rose-500/40 focus:border-rose-500/50',
    cyan: 'hover:border-cyan-500/40 focus:border-cyan-500/50'
  };

  const iconBgs = {
    indigo: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20',
    emerald: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
    amber: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
    rose: 'bg-rose-500/10 text-rose-400 border-rose-500/20',
    cyan: 'bg-cyan-500/10 text-cyan-400 border-cyan-500/20'
  };

  return (
    <div
      className={`glass-panel-interactive p-5 rounded-2xl relative group overflow-hidden border border-slate-800/80 ${borderAccents[accentColor]}`}
    >
      {/* Top Header Row */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
          {title}
          {tooltipText && (
            <span className="group/tooltip relative inline-block">
              <HelpCircle className="w-3.5 h-3.5 text-slate-400 hover:text-slate-200 cursor-help transition-colors" />
              <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1 hidden group-hover/tooltip:block w-48 p-2 bg-slate-950 text-[11px] text-slate-300 rounded-lg shadow-xl border border-slate-800 z-50 text-center leading-snug">
                {tooltipText}
              </span>
            </span>
          )}
        </span>

        <div className={`p-2.5 rounded-xl border ${iconBgs[accentColor]}`}>
          {icon}
        </div>
      </div>

      {/* Main KPI Value */}
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-3xl font-extrabold font-heading text-white tracking-tight">
          {value}
        </div>

        {badgeText && (
          <span
            className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
              badgeColor || 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
            }`}
          >
            {badgeText}
          </span>
        )}
      </div>

      {/* Subtitle & Trend */}
      {(subtitle || change) && (
        <div className="mt-2.5 flex items-center justify-between text-xs pt-2 border-t border-slate-800/60 text-slate-400">
          {subtitle && <span>{subtitle}</span>}
          {change && (
            <span
              className={`flex items-center gap-1 font-semibold ${
                isPositive ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {isPositive ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
              {change}
            </span>
          )}
        </div>
      )}
    </div>
  );
};
