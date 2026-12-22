import React from 'react';
import type { PageId } from '../../types';
import { StudioPulseLogo } from '../common/StudioPulseLogo';
import {
  Menu, X, LayoutDashboard,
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
  const [open, setOpen] = React.useState(false);
  const navGroups: NavGroup[] = [
    {
      category: 'Workspace',
      items: [
        { id: 'workspaces', label: 'Projects & team', icon: <Building2 /> },
        { id: 'content-analysis', label: 'Video analysis', icon: <Film /> },
        { id: 'streaming-monitor', label: 'Playback monitor', icon: <Activity /> },
        { id: 'dataset-studio', label: 'Dataset studio', icon: <Database /> }
      ]
    },
    {
      category: 'P.1203 sample data',
      items: [
        { id: 'command', label: 'Overview', icon: <LayoutDashboard /> },
        { id: 'analytics', label: 'Quality analytics', icon: <BarChart3 /> },
        { id: 'incidents', label: 'Incidents', icon: <AlertOctagon /> },
        { id: 'investigator', label: 'AI investigator', icon: <Sparkles /> },
        { id: 'evidence-graph', label: 'Evidence graph', icon: <GitFork /> },
        { id: 'performance', label: 'Signal detection', icon: <Activity /> },
        { id: 'insights', label: 'Insights', icon: <Sparkles /> },
        { id: 'action-center', label: 'Recommendations', icon: <FileText /> },
        { id: 'data-methodology', label: 'Methodology', icon: <Search /> }
      ]
    },
    {
      category: 'Platform',
      items: [
        { id: 'data-evidence', label: 'Data & storage', icon: <Database /> },
        { id: 'about', label: 'About StudioPulse', icon: <Settings /> }
      ]
    }
  ];

  return (
    <aside onKeyDown={e => {
      if (e.key === 'Escape' && open) {
        setOpen(false);
        document.getElementById('navigation-toggle')?.focus();
      }
    }} className="w-full md:w-60 bg-[#0B0B0B] border-b md:border-r border-white/10 md:h-screen md:sticky md:top-0 z-40 shrink-0 flex flex-col">
      <div className="p-4 border-b border-white/10 flex items-center justify-between">
        <StudioPulseLogo size="md" showSubtitle={false} />
        <button id="navigation-toggle" type="button" className="md:hidden p-2" aria-label="Toggle navigation"
          aria-expanded={open} aria-controls="primary-navigation" onClick={() => setOpen(!open)}>
          {open ? <X /> : <Menu />}
        </button>
      </div>
      <nav id="primary-navigation" aria-label="Main" className={`${open ? 'block' : 'hidden'} md:block p-3 space-y-5 overflow-y-auto max-h-[68vh] md:max-h-none`}>
        {navGroups.map(group => (
          <div key={group.category} className="space-y-1">
            <h2 className="px-3 py-1 text-[11px] tracking-widest uppercase text-[#A7A29A]">{group.category}</h2>
            {group.items.map(item => (
              <button type="button" key={item.id} aria-current={activePage === item.id ? 'page' : undefined}
                onClick={() => { setOpen(false); onNavigate(item.id); }}
                className="flex w-full gap-3 items-center px-3 py-2.5 rounded-lg text-sm text-[#C5BFB6] hover:bg-white/5 aria-[current=page]:bg-[#2B2418] aria-[current=page]:text-[#F3D290] [&_svg]:size-4">
                {item.icon}{item.label}
              </button>
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
};
