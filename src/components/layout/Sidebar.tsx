import React from 'react';
import type { PageId } from '../../types';
import {
  LayoutDashboard,
  AlertOctagon,
  Sparkles,
  GitFork,
  BarChart3,
  Activity,
  Lightbulb,
  Zap,
  Info,
  Radio,
  Database,
  BookOpen
} from 'lucide-react';

interface SidebarProps {
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  isLiveSimulating?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  onNavigate,
  isLiveSimulating
}) => {
  const sections: {
    title: string;
    items: { id: PageId; label: string; icon: React.ReactNode; badge?: string }[];
  }[] = [
    {
      title: 'WORKSPACE',
      items: [
        { id: 'command', label: 'Command Center', icon: <LayoutDashboard className="w-4 h-4" /> }
      ]
    },
    {
      title: 'INVESTIGATE',
      items: [
        { id: 'incidents', label: 'Signals & Incidents', icon: <AlertOctagon className="w-4 h-4" />, badge: '1 Signal' },
        { id: 'investigator', label: 'AI Investigator', icon: <Sparkles className="w-4 h-4" />, badge: 'HERO' },
        { id: 'evidence-graph', label: 'Evidence Graph', icon: <GitFork className="w-4 h-4" /> }
      ]
    },
    {
      title: 'ANALYZE',
      items: [
        { id: 'analytics', label: 'Analytics', icon: <BarChart3 className="w-4 h-4" /> },
        { id: 'performance', label: 'Performance Monitoring', icon: <Activity className="w-4 h-4" /> },
        { id: 'insights', label: 'Intelligent Insights', icon: <Lightbulb className="w-4 h-4" /> }
      ]
    },
    {
      title: 'ACT',
      items: [
        { id: 'action-center', label: 'Recommended Actions', icon: <Zap className="w-4 h-4" />, badge: 'Stack' }
      ]
    },
    {
      title: 'OTHER',
      items: [
        { id: 'data-methodology', label: 'Data & Methodology', icon: <BookOpen className="w-4 h-4" />, badge: 'P.1203' },
        { id: 'about', label: 'About StudioPulse', icon: <Info className="w-4 h-4" /> }
      ]
    }
  ];

  return (
    <aside className="w-64 bg-[#0d1322] border-r border-slate-800/80 flex flex-col justify-between h-screen sticky top-0 z-40 select-none">
      <div>
        {/* Brand Header */}
        <div className="p-4 border-b border-slate-800/80 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="relative flex items-center justify-center w-9 h-9 rounded-xl bg-indigo-600 text-white shadow-md shadow-indigo-500/20">
              <Radio className="w-4 h-4" />
              <div className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 bg-teal-400 border-2 border-slate-900 rounded-full"></div>
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-heading font-extrabold text-base tracking-tight text-white">
                  Studio<span className="text-indigo-400">Pulse</span>
                </span>
                <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  AI
                </span>
              </div>
              <p className="text-[9px] text-slate-400 uppercase tracking-wider font-medium">
                Quality Intelligence Platform
              </p>
            </div>
          </div>
        </div>

        {/* Sectioned Navigation Links */}
        <nav className="p-3 space-y-4 overflow-y-auto max-h-[calc(100vh-210px)]">
          {sections.map((sec) => (
            <div key={sec.title} className="space-y-1">
              <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                {sec.title}
              </div>
              {sec.items.map((item) => {
                const isActive = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => onNavigate(item.id)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl font-medium text-xs transition-all duration-150 ${
                      isActive
                        ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40 font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span className={isActive ? 'text-indigo-400' : 'text-slate-400'}>
                        {item.icon}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </div>
                    {item.badge && (
                      <span
                        className={`text-[9px] font-semibold px-1.5 py-0.2 rounded-full ${
                          isActive
                            ? 'bg-indigo-500/30 text-indigo-200 border border-indigo-400/40'
                            : item.badge === 'HERO'
                            ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-400/25'
                            : 'bg-slate-800/80 text-slate-400'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </div>

      {/* Sidebar Footer: ITU-T P.1203 Open Dataset Badge */}
      <div className="p-3.5 m-2.5 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-2 text-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-slate-300 font-semibold text-[11px]">
            <Database className="w-3.5 h-3.5 text-indigo-400" />
            <span>ITU-T P.1203 Open Dataset</span>
          </div>
        </div>

        <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[10px]">
          <span className="text-slate-400">Status:</span>
          <span className="text-teal-400 font-semibold flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-teal-400"></span>
            {isLiveSimulating ? '● Live Simulation' : '● Verified Dataset'}
          </span>
        </div>
      </div>
    </aside>
  );
};
