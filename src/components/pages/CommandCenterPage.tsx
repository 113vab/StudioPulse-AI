import React, { useCallback, useEffect, useState } from 'react';
import type { PlaybackProfile } from '../../types';
import { getFilteredMetrics } from '../../data/mockData';
import { usePlatform } from '../../context/PlatformContext';
import {
  ApiClientError,
  datasetsApi,
  investigationsApi,
  projectJobsApi,
  projectVideosApi,
  reportsApi,
  type DatasetSummary,
  type ProjectInvestigationSummary,
  type ProjectJobSummary,
  type ProjectReportSummary,
  type ProjectVideoSummary
} from '../../lib/apiClient';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Database,
  FileSpreadsheet,
  Film,
  Lock,
  RefreshCw,
  Send,
  Sparkles
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';

interface CommandCenterPageProps {
  profiles: PlaybackProfile[];
  onNavigateToInvestigator: () => void;
  onNavigateToAnalytics: () => void;
  onNavigateToPerformance: () => void;
  onNavigateToMethodology: () => void;
}

export const CommandCenterPage: React.FC<CommandCenterPageProps> = ({
  profiles,
  onNavigateToInvestigator,
  onNavigateToAnalytics,
  onNavigateToMethodology
}) => {
  const { user, activeProject, activeProjectId, activeWorkspace } = usePlatform();

  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [videos, setVideos] = useState<ProjectVideoSummary[]>([]);
  const [investigations, setInvestigations] = useState<ProjectInvestigationSummary[]>([]);
  const [reports, setReports] = useState<ProjectReportSummary[]>([]);
  const [jobs, setJobs] = useState<ProjectJobSummary[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState<string>('');
  const [isInvestigating, setIsInvestigating] = useState<boolean>(false);
  const [investigateError, setInvestigateError] = useState<string | null>(null);
  const [latestInvestigation, setLatestInvestigation] =
    useState<ProjectInvestigationSummary | null>(null);

  const loadWorkspaceOverview = useCallback(async () => {
    if (!user || !activeProjectId) {
      setDatasets([]);
      setVideos([]);
      setInvestigations([]);
      setReports([]);
      setJobs([]);
      setLatestInvestigation(null);
      return;
    }

    setIsLoading(true);
    setLoadError(null);
    try {
      const [dsRes, vidRes, invRes, repRes, jobRes] = await Promise.all([
        datasetsApi.list(activeProjectId),
        projectVideosApi.list(activeProjectId),
        investigationsApi.list(activeProjectId),
        reportsApi.list(activeProjectId),
        projectJobsApi.list(activeProjectId)
      ]);
      setDatasets(dsRes.datasets ?? []);
      setVideos(vidRes.videos ?? []);
      const invList = invRes.investigations ?? [];
      setInvestigations(invList);
      setLatestInvestigation(invList[0] ?? null);
      setReports(repRes.reports ?? []);
      setJobs(jobRes.jobs ?? []);
      setLastUpdatedAt(new Date().toISOString());
    } catch (err) {
      setLoadError(
        err instanceof ApiClientError ? err.message : 'Unable to load project overview from backend.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [activeProjectId, user]);

  useEffect(() => {
    void loadWorkspaceOverview();
  }, [loadWorkspaceOverview]);

  const handleQuickInvestigate = async (question: string) => {
    if (!activeProjectId || !question.trim()) return;
    setInvestigateError(null);
    setIsInvestigating(true);
    try {
      const targetType =
        datasets.length > 0 ? 'dataset' : videos.length > 0 ? 'video' : 'project';
      const targetId =
        targetType === 'dataset'
          ? datasets[0].id
          : targetType === 'video'
            ? videos[0].id
            : undefined;
      const res = await investigationsApi.create({
        projectId: activeProjectId,
        question: question.trim(),
        targetType,
        targetId
      });
      setLatestInvestigation(res.investigation);
      setInvestigations((prev) => [res.investigation, ...prev]);
      setQueryInput('');
      setLastUpdatedAt(new Date().toISOString());
    } catch (err) {
      setInvestigateError(
        err instanceof ApiClientError ? err.message : 'Investigation execution failed.'
      );
    } finally {
      setIsInvestigating(false);
    }
  };

  // Unauthenticated Guest Mode -> Explicitly Labeled ITU-T P.1203 Open Dataset Benchmark
  if (!user) {
    const metrics = getFilteredMetrics(profiles);
    const baselineMOS = metrics.baselineMOS;
    const profileChartData = profiles.map((p) => ({
      name: p.pvsId.split('_')[0] + '_' + p.pvsId.split('_')[1],
      mos: p.subjectiveMOS,
      stall: p.stallDurationSec,
      isCritical: p.subjectiveMOS < 2.2
    }));

    return (
      <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
        <div className="p-6 sm:p-8 rounded-2xl border border-[#C8A45D]/40 bg-[#0C0C0C] space-y-3 shadow-2xl">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono font-bold tracking-widest text-[#E1C27A] uppercase">
                <Lock className="w-3.5 h-3.5" />
                ITU-T P.1203 OPEN BENCHMARK DEMO (UNAUTHENTICATED PREVIEW)
              </span>
              <h1 className="text-2xl sm:text-3xl font-display font-extrabold text-[#F5F1E8]">
                Reference Streaming Benchmark Overview
              </h1>
              <p className="text-xs text-[#9A958D] max-w-2xl">
                Viewing static open-dataset ITU-T P.1203 reference baselines ({profiles.length} HAS profiles). Sign in via Workspaces & Auth to load private customer datasets, video intelligence, jobs, and reproducible reports.
              </p>
            </div>
            <button
              type="button"
              onClick={onNavigateToMethodology}
              className="px-4 py-2 rounded-lg bg-[#161616] hover:bg-[#1E1E1E] border border-[#292929] text-xs font-mono text-[#E1C27A]"
            >
              Benchmark Methodology →
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-mono">
          <div className="p-5 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Benchmark Profiles</span>
            <div className="text-2xl font-bold text-[#F5F1E8] mt-1">{profiles.length}</div>
          </div>
          <div className="p-5 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Reference Mean MOS</span>
            <div className="text-2xl font-bold text-[#C8A45D] mt-1">{baselineMOS.toFixed(2)}</div>
          </div>
          <div className="p-5 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Average Stall (Benchmark)</span>
            <div className="text-2xl font-bold text-[#E1C27A] mt-1">{metrics.avgStallDurationSec.toFixed(1)}s</div>
          </div>
          <div className="p-5 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Data Mode</span>
            <div className="text-sm font-bold text-[#9A958D] mt-2">Static Reference Only</div>
          </div>
        </div>

        <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-xs font-mono font-bold uppercase text-[#C8A45D] flex items-center gap-2">
              <BarChart3 className="w-4 h-4" />
              <span>ITU-T P.1203 Reference Profile Distribution</span>
            </h2>
            <button
              type="button"
              onClick={onNavigateToAnalytics}
              className="text-xs font-mono text-[#E1C27A] hover:underline"
            >
              Open Explorer →
            </button>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={profileChartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#222222" />
                <XAxis dataKey="name" stroke="#9A958D" fontSize={10} />
                <YAxis stroke="#9A958D" fontSize={10} domain={[0, 5]} />
                <Tooltip
                  contentStyle={{ backgroundColor: '#0C0C0C', borderColor: '#292929', fontSize: 12 }}
                />
                <ReferenceLine y={baselineMOS} stroke="#C8A45D" strokeDasharray="4 4" />
                <Bar dataKey="mos" radius={[4, 4, 0, 0]}>
                  {profileChartData.map((entry, idx) => (
                    <Cell key={idx} fill={entry.isCritical ? '#9E2F2F' : '#C8A45D'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    );
  }

  const failedOrDegradedJobs = jobs.filter(
    (j) => j.status === 'failed' || j.status === 'degraded'
  );
  const degradedVideos = videos.filter(
    (v) => v.status === 'degraded' || v.status === 'failed' || !v.accessible
  );

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
      {/* Authenticated Project Command Banner */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] space-y-4 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#3FAF7A] uppercase block">
              PRODUCTION WORKSPACE TELEMETRY • {activeWorkspace?.name ?? 'PERSONAL'}
            </span>
            <h1 className="text-2xl sm:text-3xl font-display font-extrabold text-[#F5F1E8]">
              {activeProject ? activeProject.name : 'Select a Project'}
            </h1>
            <p className="text-xs text-[#9A958D]">
              Live project inventory, background worker status, video pipelines, and persisted evidence investigations.
            </p>
          </div>

          <div className="flex items-center gap-3">
            {lastUpdatedAt && (
              <span className="text-[11px] font-mono text-[#9A958D] flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111111] border border-[#252525]">
                <Clock className="w-3.5 h-3.5 text-[#3FAF7A]" />
                <span>Updated {new Date(lastUpdatedAt).toLocaleTimeString()}</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => void loadWorkspaceOverview()}
              disabled={isLoading}
              className="px-4 py-2 rounded-lg bg-[#161616] hover:bg-[#202020] border border-[#292929] text-xs font-mono flex items-center gap-2"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#C8A45D] ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {loadError && (
          <div className="p-3 rounded-xl bg-[#351416] border border-[#9E2F2F] text-xs text-[#F5F1E8] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#C84A4A]" />
            <span>{loadError}</span>
          </div>
        )}
      </div>

      {/* Real Project Metrics Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 font-mono">
        <div className="p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-1">
          <span className="text-[10px] text-[#9A958D] flex items-center gap-1.5">
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Datasets</span>
          </span>
          <div className="text-2xl font-bold text-[#F5F1E8]">{datasets.length}</div>
        </div>

        <div className="p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-1">
          <span className="text-[10px] text-[#9A958D] flex items-center gap-1.5">
            <Film className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Video Assets</span>
          </span>
          <div className="text-2xl font-bold text-[#F5F1E8]">{videos.length}</div>
        </div>

        <div className="p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-1">
          <span className="text-[10px] text-[#9A958D] flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Investigations</span>
          </span>
          <div className="text-2xl font-bold text-[#3FAF7A]">{investigations.length}</div>
        </div>

        <div className="p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-1">
          <span className="text-[10px] text-[#9A958D] flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Reports</span>
          </span>
          <div className="text-2xl font-bold text-[#E1C27A]">{reports.length}</div>
        </div>

        <div className="p-5 rounded-xl bg-[#111111] border border-[#252525] space-y-1">
          <span className="text-[10px] text-[#9A958D] flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Degraded / Failed</span>
          </span>
          <div className="text-2xl font-bold text-[#C84A4A]">
            {failedOrDegradedJobs.length + degradedVideos.length}
          </div>
        </div>
      </div>

      {/* Live AI Investigator Quick Prompt + Latest Persisted Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-xs font-mono font-bold uppercase text-[#C8A45D] flex items-center gap-2">
              <Sparkles className="w-4 h-4" />
              <span>AI Investigator Summary (Evidence-Grounded)</span>
            </h2>
            <button
              type="button"
              onClick={onNavigateToInvestigator}
              className="text-xs font-mono text-[#E1C27A] hover:underline flex items-center gap-1"
            >
              <span>Full Investigator</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleQuickInvestigate(queryInput);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Ask a question across your project's datasets & videos..."
              disabled={!activeProjectId || isInvestigating}
              className="flex-1 bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-xs text-[#F5F1E8] placeholder-[#6F6A63] focus:border-[#C8A45D] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!activeProjectId || isInvestigating || !queryInput.trim()}
              className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-semibold text-xs flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{isInvestigating ? 'Running...' : 'Investigate'}</span>
            </button>
          </form>

          {investigateError && (
            <div className="p-3 rounded-lg bg-[#351416] border border-[#9E2F2F] text-xs text-[#F5F1E8]">
              {investigateError}
            </div>
          )}

          {latestInvestigation ? (
            <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#F5F1E8]">{latestInvestigation.question}</span>
                <span className="text-[10px] font-mono text-[#3FAF7A] px-2 py-0.5 rounded bg-[#0F1E16] border border-[#3FAF7A]/30">
                  {latestInvestigation.modelUsed ?? 'verified'}
                </span>
              </div>
              <p className="text-[#D4CFC7] leading-relaxed whitespace-pre-line">
                {latestInvestigation.summary}
              </p>
              {latestInvestigation.conclusions.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-[#252525]">
                  {latestInvestigation.conclusions.slice(0, 3).map((c, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-[11px] font-mono">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#3FAF7A] shrink-0 mt-0.5" />
                      <span className="text-[#F5F1E8]">{c.claim}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="p-6 rounded-xl bg-[#161616] border border-[#252525] text-xs text-[#9A958D]">
              No investigations recorded yet for this project. Upload a dataset or video and run your first evidence-grounded investigation above.
            </div>
          )}
        </div>

        {/* Right: Active Signals / Assets */}
        <div className="lg:col-span-5 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-xs font-mono font-bold uppercase text-[#C8A45D]">
              Recent Project Assets & Signals
            </h2>
            <button
              type="button"
              onClick={onNavigateToAnalytics}
              className="text-xs font-mono text-[#E1C27A] hover:underline"
            >
              Analytics →
            </button>
          </div>

          {datasets.length === 0 && videos.length === 0 ? (
            <p className="text-xs text-[#9A958D]">
              No datasets or video assets in this project yet.
            </p>
          ) : (
            <div className="space-y-2.5 text-xs font-mono">
              {datasets.slice(0, 3).map((d) => (
                <div
                  key={d.id}
                  className="p-3 rounded-xl bg-[#161616] border border-[#252525] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-[#F5F1E8] truncate">{d.name}</div>
                    <div className="text-[10px] text-[#9A958D]">
                      {d.sourceType.toUpperCase()} • {d.rowCount ?? 0} rows × {d.columnCount ?? 0} cols
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded text-[10px] bg-[#0F1E16] text-[#3FAF7A] border border-[#3FAF7A]/30">
                    {d.status}
                  </span>
                </div>
              ))}
              {videos.slice(0, 3).map((v) => (
                <div
                  key={v.id}
                  className="p-3 rounded-xl bg-[#161616] border border-[#252525] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-[#F5F1E8] truncate">{v.title}</div>
                    <div className="text-[10px] text-[#9A958D]">
                      {v.sourceType} • {v.availability ?? 'unknown'}
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] border ${
                      v.status === 'degraded' || v.status === 'failed'
                        ? 'bg-[#351416] text-[#C84A4A] border-[#9E2F2F]/40'
                        : 'bg-[#181412] text-[#E1C27A] border-[#C8A45D]/40'
                    }`}
                  >
                    {v.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
