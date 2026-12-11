import React, { useCallback, useEffect, useState } from 'react';
import { usePlatform } from '../../context/PlatformContext';
import {
  ApiClientError,
  datasetsApi,
  investigationsApi,
  reportsApi,
  type DatasetSummary,
  type ProjectInvestigationSummary,
  type ProjectReportSummary
} from '../../lib/apiClient';
import {
  AlertTriangle,
  Download,
  FileCheck2,
  FilePlus2,
  Lock
} from 'lucide-react';

interface ActionCenterPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToEvidenceGraph: () => void;
  onNavigateToMethodology: () => void;
}

export const ActionCenterPage: React.FC<ActionCenterPageProps> = ({
  onNavigateToInvestigator,
  onNavigateToEvidenceGraph
}) => {
  const { user, activeProject, activeProjectId } = usePlatform();

  const [reports, setReports] = useState<ProjectReportSummary[]>([]);
  const [investigations, setInvestigations] = useState<ProjectInvestigationSummary[]>([]);
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [title, setTitle] = useState('');
  const [selectedInvestigationId, setSelectedInvestigationId] = useState('');
  const [reportType, setReportType] = useState<ProjectReportSummary['reportType']>('combined');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadReportsData = useCallback(async () => {
    if (!user || !activeProjectId) {
      setReports([]);
      setInvestigations([]);
      setDatasets([]);
      return;
    }
    try {
      const [repRes, invRes, dsRes] = await Promise.all([
        reportsApi.list(activeProjectId),
        investigationsApi.list(activeProjectId),
        datasetsApi.list(activeProjectId)
      ]);
      setReports(repRes.reports ?? []);
      setInvestigations(invRes.investigations ?? []);
      setDatasets(dsRes.datasets ?? []);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Unable to load reports and investigations.'
      );
    }
  }, [activeProjectId, user]);

  useEffect(() => {
    void loadReportsData();
  }, [loadReportsData]);

  const handleCreateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProjectId || !title.trim()) return;
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await reportsApi.create({
        projectId: activeProjectId,
        title: title.trim(),
        reportType,
        investigationId: selectedInvestigationId || undefined
      });
      setReports((prev) => [res.report, ...prev]);
      setTitle('');
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Report creation failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownload = async (reportId: string, format: 'pdf' | 'csv' | 'json') => {
    setErrorMsg(null);
    try {
      const { blob, filename } = await reportsApi.download(reportId, format);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Download failed.');
    }
  };

  if (!user) {
    return (
      <div className="p-10 rounded-2xl border border-[#252525] bg-[#111111] text-center space-y-3">
        <Lock className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h2 className="text-lg font-bold text-[#F5F1E8]">Sign In Required for Project Reports</h2>
        <p className="text-xs text-[#9A958D]">
          Snapshot reports, SHA-256 checksums, and PDF/CSV/JSON exports are managed per authenticated workspace project.
        </p>
      </div>
    );
  }

  const canWrite = activeProject && ['OWNER', 'ADMIN', 'ANALYST'].includes(activeProject.effectiveRole);

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              REPRODUCIBLE REPORTING ENGINE • {activeProject?.name ?? 'NO PROJECT'}
            </span>
            <h1 className="text-3xl font-display font-extrabold text-[#F5F1E8]">
              REPORTS & EVIDENCE SUMMARIES
            </h1>
            <p className="text-xs text-[#9A958D] max-w-xl">
              Generate immutable, SHA-256 fingerprinted snapshots linked to PostgreSQL investigations and download PDF, CSV, or JSON artifacts.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onNavigateToEvidenceGraph}
              className="px-4 py-2.5 rounded-lg bg-[#111111] border border-[#252525] text-xs font-semibold"
            >
              Evidence Graph
            </button>
            <button
              type="button"
              onClick={onNavigateToInvestigator}
              className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition"
            >
              Run Investigation →
            </button>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-[#351416] border border-[#9E2F2F] text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#C84A4A]" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Generate Report Form */}
      <form
        onSubmit={(e) => void handleCreateReport(e)}
        className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4"
      >
        <h2 className="text-xs font-mono font-bold uppercase text-[#C8A45D] flex items-center gap-2">
          <FilePlus2 className="w-4 h-4" />
          <span>Create Reproducible Report Snapshot ({datasets.length} datasets available)</span>
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Report title (e.g. Q1 Streaming QoE Audit)"
            disabled={!canWrite || isSubmitting}
            className="md:col-span-2 bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
          />
          <select
            value={reportType}
            onChange={(e) => setReportType(e.target.value as ProjectReportSummary['reportType'])}
            className="bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
          >
            <option value="combined">Combined Intelligence</option>
            <option value="data_analysis">Data Analysis</option>
            <option value="video_intelligence">Video Intelligence</option>
            <option value="investigation">AI Investigation</option>
          </select>
          <select
            value={selectedInvestigationId}
            onChange={(e) => setSelectedInvestigationId(e.target.value)}
            className="bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
          >
            <option value="">No Linked Investigation</option>
            {investigations.map((inv) => (
              <option key={inv.id} value={inv.id}>
                Link: {inv.question.slice(0, 40)}
              </option>
            ))}
          </select>
        </div>

        <button
          type="submit"
          disabled={!canWrite || isSubmitting || title.trim().length < 2}
          className="px-5 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs"
        >
          {isSubmitting ? 'Publishing Snapshot...' : 'Publish Snapshot Report'}
        </button>
      </form>

      {/* Persisted Reports List */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
        <h2 className="text-xs font-mono font-bold uppercase text-[#C8A45D]">
          Published Reports ({reports.length})
        </h2>
        {reports.length === 0 ? (
          <p className="text-xs text-[#9A958D]">No reports generated for this project yet.</p>
        ) : (
          <div className="space-y-3 text-xs font-mono">
            {reports.map((r) => (
              <div
                key={r.id}
                className="p-4 rounded-xl bg-[#161616] border border-[#252525] flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="font-bold text-[#F5F1E8] flex items-center gap-2">
                    <FileCheck2 className="w-4 h-4 text-[#3FAF7A]" />
                    <span>{r.title}</span>
                  </div>
                  <div className="text-[10px] text-[#9A958D]">
                    v{r.versionNumber} • {r.reportType} • SHA-256: {r.snapshotSha256?.slice(0, 16) ?? 'n/a'}...
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {(['pdf', 'csv', 'json'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => void handleDownload(r.id, fmt)}
                      className="px-3 py-1.5 rounded-lg bg-[#111111] hover:bg-[#222222] border border-[#292929] text-[#E1C27A] flex items-center gap-1 uppercase text-[11px]"
                    >
                      <Download className="w-3 h-3" />
                      <span>{fmt}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
