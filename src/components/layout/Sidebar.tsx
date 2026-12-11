import React from 'react';
import type { PageId } from '../../types';
import { StudioPulseLogo } from '../common/StudioPulseLogo';
import {
  LayoutDashboard,
  AlertOctagon,
  Sparkles,
  GitFork,
  BarChart3,
  FileText,
  Settings,
  Database,
  Search,
  Film,
  Activity,
  Building2
} from 'lucide-react';

interface SidebarProps {
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  isLiveSimulating?: boolean;
}

interface NavGroup {
  category: string;
  items: { id: PageId; label: string; icon: React.ReactNode; badge?: string }[];
}

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  onNavigate
}) => {
  const navGroups: NavGroup[] = [
    {
      category: 'OVERVIEW',
      items: [
        { id: 'command', label: 'Command Center', icon: <LayoutDashboard className="w-4 h-4" /> },
        { id: 'workspaces', label: 'Workspaces & Auth', icon: <Building2 className="w-4 h-4" /> }
      ]
    },
    {
      category: 'VIDEO INTELLIGENCE',
      items: [
        { id: 'content-analysis', label: 'Content Analysis', icon: <Film className="w-4 h-4" /> },
        { id: 'streaming-monitor', label: 'Streaming Monitor', icon: <Activity className="w-4 h-4" /> },
        { id: 'data-evidence', label: 'Data & Evidence', icon: <Database className="w-4 h-4" /> }
      ]
    },
    {
      category: 'ANALYZE',
      items: [
        { id: 'dataset-studio', label: 'Data Intelligence', icon: <BarChart3 className="w-4 h-4" /> },
        { id: 'analytics', label: 'QoE Analytics', icon: <BarChart3 className="w-4 h-4" /> },
        { id: 'data-methodology', label: 'P.1203 Reference', icon: <Search className="w-4 h-4" /> }
      ]
    },
    {
      category: 'INVESTIGATE',
      items: [
        { id: 'incidents', label: 'Signals & Incidents', icon: <AlertOctagon className="w-4 h-4" />, badge: '3' },
        { id: 'investigator', label: 'AI Investigator', icon: <Sparkles className="w-4 h-4" /> },
        { id: 'evidence-graph', label: 'Evidence Graph', icon: <GitFork className="w-4 h-4" /> }
      ]
    },
    {
      category: 'REPORT',
      items: [
        { id: 'action-center', label: 'Reports', icon: <FileText className="w-4 h-4" /> }
      ]
    },
    {
      category: 'SYSTEM',
      items: [
        { id: 'performance', label: 'Performance', icon: <Database className="w-4 h-4" /> },
        { id: 'about', label: 'Settings', icon: <Settings className="w-4 h-4" /> }
      ]
    }
  ];

  return (
    <aside className="w-[240px] bg-[#080808] border-r border-[#252525] flex flex-col justify-between h-screen sticky top-0 z-40 select-none shrink-0">
      <div>
        {/* Brand Header */}
        <div className="p-4 border-b border-[#252525] flex items-center justify-between">
          <StudioPulseLogo size="md" showSubtitle={false} />
        </div>

        {/* Categorized Navigation List */}
        <nav className="p-3 space-y-4 overflow-y-auto max-h-[calc(100vh-180px)]">
          {navGroups.map((group) => (
            <div key={group.category} className="space-y-1">
              <span className="text-[9px] font-mono font-bold tracking-widest text-[#6F6A63] uppercase px-3 block">
                {group.category}
              </span>
              {group.items.map((item) => {
                const isActive = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => onNavigate(item.id)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg font-medium text-xs transition-all duration-150 ${
                      isActive
                        ? 'bg-[#181412] text-[#F5F1E8] border-l-2 border-[#C8A45D] font-semibold shadow-sm pl-2.5'
                        : 'text-[#9A958D] hover:text-[#F5F1E8] hover:bg-[#111111]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 truncate">
                      <span className={isActive ? 'text-[#C8A45D]' : 'text-[#6F6A63]'}>
                        {item.icon}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </div>
                    {item.badge && (
                      <span className="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40">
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

      {/* Settings & System Footer */}
      <div className="p-3 border-t border-[#252525]">
        {/* ITU-T P.1203 Open Dataset Badge */}
        <div className="p-2.5 rounded-lg bg-[#111111] border border-[#252525] flex items-center justify-between text-[10px] text-[#9A958D] font-mono">
          <div className="flex items-center gap-1.5">
            <Database className="w-3 h-3 text-[#C8A45D]" />
            <span>P.1203 DATASET</span>
          </div>
          <span className="text-[#3FAF7A] font-semibold">● READY</span>
        </div>
      </div>
    </aside>
  );
};
