import React, { useEffect, useState } from 'react';
import type { FilterState, PlaybackProfile } from '../../types';
import {
  calculateHealthScore,
  getFilteredMetrics,
  getFilteredProfiles
} from '../../data/mockData';
import { usePlatform } from '../../context/PlatformContext';
import {
  ApiClientError,
  datasetsApi,
  projectVideosApi,
  reportsApi,
  type DatasetSummary,
  type ProjectReportSummary,
  type ProjectVideoSummary
} from '../../lib/apiClient';
import {
  Activity,
  AlertTriangle,
  BarChart2,
  Database,
  Download,
  Lock
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';

interface AnalyticsPageProps {
  profiles: PlaybackProfile[];
  filters: FilterState;
  onNavigateToMethodology?: () => void;
  onNavigateToInvestigator?: () => void;
  onOpenExportModal?: () => void;
}

interface DatasetRunRecord {
  id: string;
  runType: string;
  engine: string;
  status: string;
  metricsSummary: Record<string, unknown> | null;
  results: Record<string, unknown> | null;
  warnings: string[];
  createdAt: string;
}

export const AnalyticsPage: React.FC<AnalyticsPageProps> = ({
  profiles,
  filters,
  onNavigateToInvestigator,
  onOpenExportModal
}) => {
  const { user, activeProject, activeProjectId } = usePlatform();

  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>('');
  const [runs, setRuns] = useState<DatasetRunRecord[]>([]);
  const [videos, setVideos] = useState<ProjectVideoSummary[]>([]);
  const [reports, setReports] = useState<ProjectReportSummary[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showBenchmarkDemo, setShowBenchmarkDemo] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!user || !activeProjectId) {
        if (active) {
          setDatasets([]);
          setRuns([]);
          setVideos([]);
          setReports([]);
          setSelectedDatasetId('');
        }
        return;
      }
      try {
        const [dsRes, vidRes, repRes] = await Promise.all([
          datasetsApi.list(activeProjectId),
          projectVideosApi.list(activeProjectId),
          reportsApi.list(activeProjectId)
        ]);
        if (!active) return;
        const dsList = dsRes.datasets ?? [];
        setDatasets(dsList);
        setVideos(vidRes.videos ?? []);
        setReports(repRes.reports ?? []);
        if (dsList.length > 0) {
          const nextId =
            selectedDatasetId && dsList.some((d) => d.id === selectedDatasetId)
              ? selectedDatasetId
              : dsList[0].id;
          setSelectedDatasetId(nextId);
          const detail = await datasetsApi.get(nextId);
          if (active) {
            setRuns((detail.dataset.analysisRuns as DatasetRunRecord[] | undefined) ?? []);
          }
        } else {
          setSelectedDatasetId('');
          setRuns([]);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(
            err instanceof ApiClientError ? err.message : 'Unable to load project analytics.'
          );
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [activeProjectId, selectedDatasetId, user]);

  // Benchmark Demo view (explicitly labeled when unauthenticated or manually requested)
  if (!user || showBenchmarkDemo) {
    const filteredProfiles = getFilteredProfiles(profiles, filters);
    const metrics = getFilteredMetrics(filteredProfiles);
    const healthScore = calculateHealthScore(filteredProfiles);
    const mosData = filteredProfiles.map((p) => ({
      name: p.pvsId.split('_')[0] + '_' + p.pvsId.split('_')[1],
      mos: p.subjectiveMOS,
      stall: p.stallDurationSec,
      isBelow: p.subjectiveMOS < metrics.baselineMOS
    }));

    return (
      <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
        <div className="p-6 sm:p-8 rounded-2xl border border-[#C8A45D]/40 bg-[#0C0C0C] space-y-4 shadow-2xl">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono font-bold tracking-widest text-[#E1C27A] uppercase">
                <Lock className="w-3.5 h-3.5" />
                ITU-T P.1203 BENCHMARK EXPLORER (REFERENCE DATA)
              </span>
              <h1 className="text-3xl font-display font-extrabold text-[#F5F1E8]">
                ANALYTICS & STATISTICAL EXPLORER
              </h1>
              <p className="text-xs text-[#9A958D] max-w-2xl">
                {user
                  ? 'Viewing labelled ITU-T P.1203 open benchmark reference charts separately from private workspace data.'
                  : 'Sign in to inspect your project datasets, correlation matrices, regressions, and forecasts.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {user && (
                <button
                  type="button"
                  onClick={() => setShowBenchmarkDemo(false)}
                  className="px-4 py-2 rounded-lg bg-[#161616] border border-[#292929] text-xs font-mono text-[#3FAF7A]"
                >
                  Back to Project Analytics
                </button>
              )}
              {onOpenExportModal && (
                <button
                  type="button"
                  onClick={onOpenExportModal}
                  className="px-4 py-2 rounded-lg bg-[#C8A45D] text-[#070707] font-semibold text-xs flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  <span>Export</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Benchmark Profiles</span>
            <div className="text-2xl font-bold">{metrics.totalProfiles}</div>
          </div>
          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Mean MOS</span>
            <div className="text-2xl font-bold text-[#C8A45D]">{metrics.avgMOS.toFixed(2)}</div>
          </div>
          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Health Score</span>
            <div className="text-2xl font-bold text-[#3FAF7A]">{healthScore.score.toFixed(1)}</div>
          </div>
          <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
            <span className="text-[10px] text-[#9A958D] block">Mean Stall (s)</span>
            <div className="text-2xl font-bold text-[#E1C27A]">{metrics.avgStallDurationSec.toFixed(1)}s</div>
          </div>
        </div>

        <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] h-72">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={mosData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#222222" />
              <XAxis dataKey="name" stroke="#9A958D" fontSize={10} />
              <YAxis stroke="#9A958D" fontSize={10} domain={[0, 5]} />
              <Tooltip contentStyle={{ backgroundColor: '#0C0C0C', borderColor: '#292929', fontSize: 12 }} />
              <ReferenceLine y={metrics.baselineMOS} stroke="#C8A45D" strokeDasharray="4 4" />
              <Bar dataKey="mos" radius={[4, 4, 0, 0]}>
                {mosData.map((entry, idx) => (
                  <Cell key={idx} fill={entry.isBelow ? '#9E2F2F' : '#C8A45D'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    );
  }

  const latestComprehensive =
    runs.find((r) => r.runType === 'comprehensive' && r.results) ?? runs[0] ?? null;
  const corrPairs =
    (
      latestComprehensive?.results?.correlation as
        | { pairs?: Array<{ columnA: string; columnB: string; pearsonR: number; pearsonPValue: number }> }
        | undefined
    )?.pairs ?? [];
  const charts = latestComprehensive?.results?.charts as
    | {
        histograms?: Array<{ column: string; bins: Array<{ rangeStart: number; rangeEnd: number; count: number }> }>;
        scatter?: { xColumn: string; yColumn: string; pearsonR: number; points: Array<{ x: number; y: number }> } | null;
      }
    | undefined;
  const firstHistogram = charts?.histograms?.[0] ?? null;

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#3FAF7A] uppercase block">
              REAL PROJECT ANALYTICS • {activeProject?.name ?? 'NO PROJECT'}
            </span>
            <h1 className="text-3xl font-display font-extrabold text-[#F5F1E8]">
              ANALYTICS & STATISTICAL EXPLORER
            </h1>
            <p className="text-xs text-[#9A958D] max-w-2xl">
              Visualizes computed distributions, correlation pairs, video processing states, and published project reports stored in PostgreSQL.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowBenchmarkDemo(true)}
              className="px-3.5 py-2 rounded-lg bg-[#161616] border border-[#292929] text-xs font-mono text-[#E1C27A]"
            >
              View P.1203 Benchmark
            </button>
            {onOpenExportModal && (
              <button
                type="button"
                onClick={onOpenExportModal}
                className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs flex items-center gap-2"
              >
                <Download className="w-4 h-4" />
                <span>Export Report</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-[#351416] border border-[#9E2F2F] text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#C84A4A]" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Summary metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 font-mono">
        <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
          <span className="text-[10px] text-[#9A958D] block">Project Datasets</span>
          <div className="text-2xl font-bold">{datasets.length}</div>
        </div>
        <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
          <span className="text-[10px] text-[#9A958D] block">Computed Runs (Selected)</span>
          <div className="text-2xl font-bold text-[#C8A45D]">{runs.length}</div>
        </div>
        <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
          <span className="text-[10px] text-[#9A958D] block">Project Video Assets</span>
          <div className="text-2xl font-bold text-[#3FAF7A]">{videos.length}</div>
        </div>
        <div className="p-4 rounded-xl bg-[#111111] border border-[#252525]">
          <span className="text-[10px] text-[#9A958D] block">Published Reports</span>
          <div className="text-2xl font-bold text-[#E1C27A]">{reports.length}</div>
        </div>
      </div>

      {/* Dataset Selector */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252525] pb-3">
          <div className="flex items-center gap-2 text-xs font-mono">
            <Database className="w-4 h-4 text-[#C8A45D]" />
            <select
              value={selectedDatasetId}
              onChange={(e) => setSelectedDatasetId(e.target.value)}
              disabled={datasets.length === 0}
              className="bg-[#161616] border border-[#292929] rounded-lg px-3 py-1.5 text-[#F5F1E8]"
            >
              {datasets.length === 0 ? (
                <option value="">No datasets uploaded to project</option>
              ) : (
                datasets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.rowCount ?? 0} rows × {d.columnCount ?? 0} cols)
                  </option>
                ))
              )}
            </select>
          </div>
          {onNavigateToInvestigator && (
            <button
              type="button"
              onClick={onNavigateToInvestigator}
              className="text-xs font-mono text-[#E1C27A] hover:underline"
            >
              Investigate Dataset →
            </button>
          )}
        </div>

        {runs.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#9A958D] space-y-2">
            <Activity className="w-6 h-6 text-[#C8A45D] mx-auto" />
            <p>
              No computed analysis runs persisted yet for this dataset. Run an analysis in Dataset Studio first to generate verified distributions and correlations.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Real Histogram or Correlation Chart */}
            {firstHistogram && (
              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-3">
                <h3 className="text-xs font-mono font-bold text-[#C8A45D] flex items-center gap-2">
                  <BarChart2 className="w-4 h-4" />
                  <span>DISTRIBUTION: {firstHistogram.column}</span>
                </h3>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={firstHistogram.bins}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#222222" />
                      <XAxis dataKey="rangeStart" stroke="#9A958D" fontSize={10} />
                      <YAxis stroke="#9A958D" fontSize={10} />
                      <Tooltip contentStyle={{ backgroundColor: '#0C0C0C', borderColor: '#292929', fontSize: 12 }} />
                      <Bar dataKey="count" fill="#C8A45D" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {charts?.scatter && charts.scatter.points.length > 0 && (
              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-3">
                <h3 className="text-xs font-mono font-bold text-[#3FAF7A]">
                  SCATTER: {charts.scatter.xColumn} vs {charts.scatter.yColumn} (r ={' '}
                  {charts.scatter.pearsonR.toFixed(3)})
                </h3>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart>
                      <CartesianGrid strokeDasharray="3 3" stroke="#222222" />
                      <XAxis type="number" dataKey="x" name={charts.scatter.xColumn} stroke="#9A958D" fontSize={10} />
                      <YAxis type="number" dataKey="y" name={charts.scatter.yColumn} stroke="#9A958D" fontSize={10} />
                      <Tooltip contentStyle={{ backgroundColor: '#0C0C0C', borderColor: '#292929', fontSize: 12 }} />
                      <Scatter data={charts.scatter.points} fill="#3FAF7A" />
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>
        )}

        {corrPairs.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-xs font-mono font-bold text-[#C8A45D] uppercase">
              Calculated Correlation Pairs (Non-Causal)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs font-mono">
              {corrPairs.slice(0, 6).map((p, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-lg bg-[#161616] border border-[#252525] flex items-center justify-between"
                >
                  <span>
                    {p.columnA} ↔ {p.columnB}
                  </span>
                  <span className="text-[#E1C27A]">
                    r={p.pearsonR.toFixed(3)} (p={p.pearsonPValue.toExponential(2)})
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
