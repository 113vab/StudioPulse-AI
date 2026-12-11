import React, { useState } from 'react';
import type { PageId, FilterState } from './types';
import { INITIAL_PROFILES } from './data/mockData';
import { PlatformProvider, usePlatform } from './context/PlatformContext';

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
import { WorkspacePlatformPage } from './components/pages/WorkspacePlatformPage';
import { AuthPortalView } from './components/pages/AuthPortalView';
import { DatasetStudioPage } from './components/pages/DatasetStudioPage';

// Common Modals & Widgets
import { SessionModal } from './components/common/SessionModal';
import { ExportModal } from './components/common/ExportModal';
import { DemoWalkthroughModal } from './components/common/DemoWalkthroughModal';

export const AppShell: React.FC = () => {
  const { user, sessionExpiredBanner } = usePlatform();
  const [activePage, setActivePage] = useState<PageId>('command');
  const [showAuthPortal, setShowAuthPortal] = useState<boolean>(false);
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
  const [isLiveSimulating, setIsLiveSimulating] = useState<boolean>(false);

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
      case 'workspaces':
        return {
          title: 'Workspaces, Projects & Team Security',
          subtitle: 'Multi-tenant personal and shared workspaces, role-based collaboration, invitations & audit logs.'
        };
      case 'dataset-studio':
        return {
          title: 'Universal Data Intelligence Studio',
          subtitle: 'CSV, XLSX, JSON & Parquet ingestion, descriptive/inferential stats, regression, clustering & forecasting.'
        };
      default:
        return {
          title: 'Streaming Quality Intelligence',
          subtitle: 'ITU-T P.1203 Open Dataset Investigation Platform'
        };
    }
  };

  const pageMeta = getPageMeta(activePage);

  if (showAuthPortal && !user) {
    return (
      <AuthPortalView
        onAuthenticated={() => {
          setShowAuthPortal(false);
          setActivePage('workspaces');
        }}
        onExploreDemo={() => setShowAuthPortal(false)}
      />
    );
  }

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
          onOpenAuthPortal={() => setShowAuthPortal(true)}
          onOpenWorkspaces={() => setActivePage('workspaces')}
          title={pageMeta.title}
          subtitle={pageMeta.subtitle}
        />

        {/* Dynamic Page Views */}
        <main className="flex-1 p-6 sm:p-8 max-w-7xl w-full mx-auto">
          {sessionExpiredBanner && !user && (
            <div className="mb-4 p-3 rounded-xl bg-[#351416] border border-[#C84A4A] text-xs flex flex-wrap items-center justify-between gap-2">
              <span>{sessionExpiredBanner}</span>
              <button
                type="button"
                onClick={() => setShowAuthPortal(true)}
                className="px-3 py-1 rounded-lg bg-[#C8A45D] text-[#070707] font-bold"
              >
                Sign In
              </button>
            </div>
          )}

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

          {activePage === 'dataset-studio' && <DatasetStudioPage />}

          {activePage === 'workspaces' && (
            user ? (
              <WorkspacePlatformPage onOpenProjectWorkspace={() => setActivePage('command')} />
            ) : (
              <AuthPortalView
                onAuthenticated={() => setActivePage('workspaces')}
                onExploreDemo={() => setActivePage('command')}
              />
            )
          )}
        </main>
      </div>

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

export const App: React.FC = () => (
  <PlatformProvider>
    <AppShell />
  </PlatformProvider>
);

export default App;
