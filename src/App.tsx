import React, { useState, useEffect } from 'react';
import type { PageId, FilterState } from './types';
import { INITIAL_PROFILES } from './data/mockData';

// Layout Components
import { Sidebar } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';

// Page Components
import { CommandCenterPage } from './components/pages/CommandCenterPage';
import { IncidentsPage } from './components/pages/IncidentsPage';
import { AiInvestigatorPage } from './components/pages/AiInvestigatorPage';
import { EvidenceGraphPage } from './components/pages/EvidenceGraphPage';
import { AnalyticsPage } from './components/pages/AnalyticsPage';
import { PerformanceMonitoringPage } from './components/pages/PerformanceMonitoringPage';
import { SmartInsightsPage } from './components/pages/SmartInsightsPage';
import { ActionCenterPage } from './components/pages/ActionCenterPage';
import { DataMethodologyPage } from './components/pages/DataMethodologyPage';
import { AboutProjectPage } from './components/pages/AboutProjectPage';

// Common Modals & Widgets
import { SessionModal } from './components/common/SessionModal';
import { ExportModal } from './components/common/ExportModal';
import { DemoWalkthroughModal } from './components/common/DemoWalkthroughModal';
import { AskStudioPulseCopilot } from './components/common/AskStudioPulseCopilot';
import { ExternalLink } from 'lucide-react';

export const App: React.FC = () => {
  const [activePage, setActivePage] = useState<PageId>('command');
  const [filters, setFilters] = useState<FilterState>({
    context: 'All',
    resolution: 'All',
    stallCondition: 'All',
    minBitrateKbps: 0,
    searchQuery: ''
  });

  const [isSessionModalOpen, setIsSessionModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isDemoWalkthroughOpen, setIsDemoWalkthroughOpen] = useState(false);
  const [isLiveSimulating, setIsLiveSimulating] = useState<boolean>(true);
  const [liveToastMessage, setLiveToastMessage] = useState<string | null>(null);

  // Live simulation tick feed
  useEffect(() => {
    if (!isLiveSimulating) return;

    const messages = [
      'ITU-T P.1203 telemetry stream: Profile PVS_05 Heavy Stall verified (22.8s total stall duration).',
      'Calculated Streaming Quality Health Score updated: 78.4 / 100.',
      'Dataset Baseline Verified: 3.71 MOS across 12 HAS profiles.',
      'Mobile context variance check: Mobile stall duration 64.5% higher than PC.'
    ];

    let idx = 0;
    const interval = setInterval(() => {
      setLiveToastMessage(messages[idx % messages.length]);
      idx++;

      setTimeout(() => {
        setLiveToastMessage(null);
      }, 4000);
    }, 15000);

    return () => clearInterval(interval);
  }, [isLiveSimulating]);

  const resetFilters = () => {
    setFilters({
      context: 'All',
      resolution: 'All',
      stallCondition: 'All',
      minBitrateKbps: 0,
      searchQuery: ''
    });
  };

  const getPageMeta = (page: PageId): { title: string; subtitle: string } => {
    switch (page) {
      case 'command':
        return {
          title: 'Streaming Quality Intelligence Briefing',
          subtitle: 'Executive & technical overview of loaded ITU-T P.1203 research profiles.'
        };
      case 'incidents':
        return {
          title: 'Signals & Incidents Center',
          subtitle: 'Active quality degradation signals detected across dataset profiles.'
        };
      case 'investigator':
        return {
          title: 'Autonomous AI Investigator Layer',
          subtitle: '6-stage evidence investigation on primary QoE outliers.'
        };
      case 'evidence-graph':
        return {
          title: 'Signature Evidence Graph',
          subtitle: 'Interactive signal-to-evidence topology for profile investigation.'
        };
      case 'analytics':
        return {
          title: 'QoE Relationship & Statistical Explorer',
          subtitle: 'Scatter plots, bubble charts, and correlation models for dataset metrics.'
        };
      case 'performance':
        return {
          title: 'Signal Detection Engine',
          subtitle: 'Rule-based threshold evaluation and Z-score anomaly classification.'
        };
      case 'insights':
        return {
          title: 'Intelligent Quality Insights',
          subtitle: 'Evidence-backed quality findings derived from standardized models.'
        };
      case 'action-center':
        return {
          title: 'Recommended Technical Actions',
          subtitle: 'Prioritized engineering roadmap based on analytical inferences.'
        };
      case 'data-methodology':
        return {
          title: 'Data Provenance & Methodology',
          subtitle: 'ITU-T P.1203 open dataset reference, paper citation, and scoring rules.'
        };
      case 'about':
        return {
          title: 'About StudioPulse AI Platform',
          subtitle: 'Platform architecture, standardization scope, and technical design.'
        };
      default:
        return {
          title: 'Streaming Quality Intelligence',
          subtitle: 'ITU-T P.1203 Open Dataset Investigation Platform'
        };
    }
  };

  const pageMeta = getPageMeta(activePage);

  return (
    <div className="min-h-screen bg-[#080c14] text-slate-100 flex flex-col md:flex-row font-sans selection:bg-indigo-500 selection:text-white relative">
      {/* Sidebar Navigation */}
      <Sidebar
        activePage={activePage}
        onNavigate={(page) => {
          setActivePage(page);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        isLiveSimulating={isLiveSimulating}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header with Workspace Bar */}
        <Header
          filters={filters}
          onFilterChange={setFilters}
          onResetFilters={resetFilters}
          isLiveSimulating={isLiveSimulating}
          onToggleLiveSim={() => setIsLiveSimulating((prev) => !prev)}
          onOpenSessionModal={() => setIsSessionModalOpen(true)}
          onOpenExportModal={() => setIsExportModalOpen(true)}
          onOpenMethodologyModal={() => setActivePage('data-methodology')}
          onOpenDemoWalkthrough={() => setIsDemoWalkthroughOpen(true)}
          title={pageMeta.title}
          subtitle={pageMeta.subtitle}
        />

        {/* Dynamic Page Views */}
        <main className="flex-1 p-6 sm:p-8 max-w-7xl w-full mx-auto">
          {activePage === 'command' && (
            <CommandCenterPage
              profiles={INITIAL_PROFILES}
              onNavigateToInvestigator={() => setActivePage('investigator')}
              onNavigateToAnalytics={() => setActivePage('analytics')}
              onNavigateToPerformance={() => setActivePage('performance')}
              onNavigateToMethodology={() => setActivePage('data-methodology')}
            />
          )}

          {activePage === 'incidents' && (
            <IncidentsPage
              onNavigateToInvestigator={() => setActivePage('investigator')}
              onNavigateToActionCenter={() => setActivePage('action-center')}
            />
          )}

          {activePage === 'investigator' && (
            <AiInvestigatorPage
              profiles={INITIAL_PROFILES}
              onNavigateToEvidenceGraph={() => setActivePage('evidence-graph')}
              onNavigateToActionCenter={() => setActivePage('action-center')}
            />
          )}

          {activePage === 'evidence-graph' && (
            <EvidenceGraphPage
              onNavigateToInvestigator={() => setActivePage('investigator')}
              onNavigateToActionCenter={() => setActivePage('action-center')}
            />
          )}

          {activePage === 'analytics' && (
            <AnalyticsPage
              profiles={INITIAL_PROFILES}
              filters={filters}
              onNavigateToMethodology={() => setActivePage('data-methodology')}
              onNavigateToInvestigator={() => setActivePage('investigator')}
            />
          )}

          {activePage === 'performance' && (
            <PerformanceMonitoringPage
              profiles={INITIAL_PROFILES}
              onNavigateToInvestigator={() => setActivePage('investigator')}
              onNavigateToMethodology={() => setActivePage('data-methodology')}
            />
          )}

          {activePage === 'insights' && (
            <SmartInsightsPage
              onNavigateToInvestigator={() => setActivePage('investigator')}
              onNavigateToPerformance={() => setActivePage('performance')}
            />
          )}

          {activePage === 'action-center' && (
            <ActionCenterPage
              onNavigateToInvestigator={() => setActivePage('investigator')}
              onNavigateToEvidenceGraph={() => setActivePage('evidence-graph')}
              onNavigateToMethodology={() => setActivePage('data-methodology')}
            />
          )}

          {activePage === 'data-methodology' && (
            <DataMethodologyPage
              onNavigateToInvestigator={() => setActivePage('investigator')}
            />
          )}

          {activePage === 'about' && (
            <AboutProjectPage
              onNavigateToMethodology={() => setActivePage('data-methodology')}
            />
          )}
        </main>

        {/* Professional Enterprise Footer */}
        <footer className="border-t border-slate-800/80 px-8 py-5 text-xs text-slate-400 bg-[#0d1322] space-y-3 select-none">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <strong className="text-white font-heading font-extrabold text-sm">StudioPulse AI</strong>
              <span className="text-slate-600 mx-2">|</span>
              <span className="text-slate-300 font-medium">Streaming Quality Intelligence & Investigation Platform</span>
            </div>

            <div className="flex items-center gap-2 text-slate-300 font-medium text-xs">
              <span className="text-slate-400">Data Foundation:</span>
              <span className="text-indigo-400 font-bold">ITU-T P.1203 Open Dataset</span>
              <span className="text-slate-600 mx-1">|</span>
              <span className="text-slate-400">Analytics:</span>
              <span className="text-purple-300 font-semibold">Source Values • Calculated Metrics • Evidence-Based Investigation</span>
            </div>

            <div className="flex items-center gap-4 text-xs font-semibold">
              <button
                onClick={() => setActivePage('data-methodology')}
                className="text-indigo-400 hover:text-indigo-300 transition"
              >
                Data Methodology
              </button>
              <button
                onClick={() => setActivePage('about')}
                className="text-slate-300 hover:text-white transition"
              >
                About StudioPulse
              </button>
              <a
                href="https://github.com/itu-p1203/open-dataset"
                target="_blank"
                rel="noreferrer"
                className="text-slate-400 hover:text-white transition flex items-center gap-1"
              >
                <span>Source Attribution</span>
                <ExternalLink className="w-3 h-3 text-slate-500" />
              </a>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-800/60 text-[11px] text-slate-400 text-center sm:text-left font-sans">
            StudioPulse analytical outputs are derived from the referenced research dataset and are not live production streaming telemetry.
          </div>
        </footer>
      </div>

      {/* Floating Copilot Chat Interface */}
      <AskStudioPulseCopilot profiles={INITIAL_PROFILES} />

      {/* Simulation Feed Toast Notification */}
      {liveToastMessage && (
        <div className="fixed bottom-5 left-5 z-40 p-3 rounded-2xl glass-panel border border-teal-500/40 text-xs font-semibold text-teal-300 shadow-xl flex items-center gap-2.5 bg-slate-900">
          <span className="w-2 h-2 rounded-full bg-teal-400 animate-ping"></span>
          <span>{liveToastMessage}</span>
        </div>
      )}

      {/* Raw Telemetry Inspector Modal */}
      <SessionModal
        isOpen={isSessionModalOpen}
        onClose={() => setIsSessionModalOpen(false)}
      />

      {/* Export Report Modal */}
      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        filters={filters}
      />

      {/* Hackathon Judge Demo Walkthrough Modal */}
      <DemoWalkthroughModal
        isOpen={isDemoWalkthroughOpen}
        onClose={() => setIsDemoWalkthroughOpen(false)}
        onNavigatePage={(page) => setActivePage(page)}
      />
    </div>
  );
};

export default App;
