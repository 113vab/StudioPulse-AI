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
import { ContentAnalysisPage } from './components/pages/ContentAnalysisPage';
import { StreamingMonitorPage } from './components/pages/StreamingMonitorPage';
import { DataEvidencePage } from './components/pages/DataEvidencePage';

// Common Modals & Widgets
import { SessionModal } from './components/common/SessionModal';
import { ExportModal } from './components/common/ExportModal';
import { DemoWalkthroughModal } from './components/common/DemoWalkthroughModal';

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
      'Dataset Baseline Verified: 3.37 MOS across 12 HAS profiles.',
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
      case 'content-analysis':
        return {
          title: 'Content Intelligence Engine',
          subtitle: 'Timestamped transcription, OCR, object/activity findings, scenes, and chapters.'
        };
      case 'streaming-monitor':
        return {
          title: 'Streaming QoE Monitor',
          subtitle: 'Source-specific playback instrumentation, buffering detection, and session QoE reports.'
        };
      case 'data-evidence':
        return {
          title: 'Data & Evidence Persistence Layer',
          subtitle: 'Repository health, ClickHouse schema status, object storage lifecycle, and evidence graph.'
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
    <div className="min-h-screen bg-[#070707] text-[#F5F1E8] flex flex-col md:flex-row font-sans selection:bg-[#C8A45D] selection:text-[#070707] relative">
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
              onOpenExportModal={() => setIsExportModalOpen(true)}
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

          {activePage === 'content-analysis' && <ContentAnalysisPage />}

          {activePage === 'streaming-monitor' && <StreamingMonitorPage />}

          {activePage === 'data-evidence' && <DataEvidencePage />}
        </main>
      </div>

      {/* Simulation Feed Toast Notification */}
      {liveToastMessage && (
        <div className="fixed bottom-5 left-5 z-40 p-3.5 rounded-xl border border-[#292929] text-xs font-mono text-[#F5F1E8] shadow-2xl flex items-center gap-3 bg-[#101010]">
          <span className="w-2 h-2 rounded-full bg-[#C8A45D] animate-ping"></span>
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
