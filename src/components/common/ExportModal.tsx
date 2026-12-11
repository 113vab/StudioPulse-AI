import React, { useEffect, useState } from 'react';
import { X, Download, FileText, CheckCircle2, AlertTriangle } from 'lucide-react';
import type { FilterState } from '../../types';
import { INITIAL_PROFILES, getFilteredProfiles, getFilteredMetrics } from '../../data/mockData';
import { usePlatform } from '../../context/PlatformContext';
import { ApiClientError, reportsApi, type ProjectReportSummary } from '../../lib/apiClient';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  filters: FilterState;
}

export const ExportModal: React.FC<ExportModalProps> = ({ isOpen, onClose, filters }) => {
  const { user, activeProject, activeProjectId } = usePlatform();
  const [format, setFormat] = useState<'pdf' | 'csv' | 'json'>('pdf');
  const [reports, setReports] = useState<ProjectReportSummary[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<string>('');
  const [newTitle, setNewTitle] = useState<string>('Project Intelligence Snapshot');
  const [downloaded, setDownloaded] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadReports = async () => {
      if (!isOpen || !user || !activeProjectId) return;
      try {
        const res = await reportsApi.list(activeProjectId);
        if (!active) return;
        const list = res.reports ?? [];
        setReports(list);
        if (list.length > 0) setSelectedReportId(list[0].id);
      } catch (err) {
        if (active) {
          setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to fetch project reports.');
        }
      }
    };
    void loadReports();
    return () => {
      active = false;
    };
  }, [activeProjectId, isOpen, user]);

  if (!isOpen) return null;

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setDownloaded(true);
    setTimeout(() => {
      setDownloaded(false);
      onClose();
    }, 1200);
  };

  const handleExport = async () => {
    setErrorMsg(null);
    if (!user || !activeProjectId) {
      // Unauthenticated P.1203 Reference Benchmark download (explicitly marked)
      const filteredProfiles = getFilteredProfiles(INITIAL_PROFILES, filters);
      const metrics = getFilteredMetrics(filteredProfiles);
      const benchFmt = format === 'pdf' ? 'json' : format;
      let content = '';
      let mimeType = 'application/json';
      if (benchFmt === 'json') {
        content = JSON.stringify({ benchmarkReference: true, metadata: metrics, profiles: filteredProfiles }, null, 2);
      } else {
        mimeType = 'text/csv';
        const headers = ['PVS ID', 'Profile Name', 'Context', 'Bitrate (kbps)', 'Stall (s)', 'MOS', 'O.46 QoE'];
        const rows = filteredProfiles.map((p) =>
          [p.pvsId, `"${p.profileName}"`, p.context, p.bitrateKbps, p.stallDurationSec, p.subjectiveMOS, p.integratedQoEO46].join(',')
        );
        content = [headers.join(','), ...rows].join('\n');
      }
      triggerDownload(
        new Blob([content], { type: mimeType }),
        `studiopulse-p1203-benchmark-export.${benchFmt}`
      );
      return;
    }

    setIsBusy(true);
    try {
      let reportId = selectedReportId;
      if (!reportId) {
        const created = await reportsApi.create({
          projectId: activeProjectId,
          title: newTitle.trim() || `${activeProject?.name ?? 'Project'} Snapshot`,
          reportType: 'combined'
        });
        reportId = created.report.id;
      }
      const { blob, filename } = await reportsApi.download(reportId, format);
      triggerDownload(blob, filename);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Report export failed.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
      <div className="bg-[#111111] border border-[#292929] rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5 text-[#F5F1E8]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-[#181412] text-[#C8A45D] border border-[#C8A45D]/30">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">Export Report Artifact</h3>
              <p className="text-xs text-[#9A958D]">
                {user
                  ? `Project: ${activeProject?.name ?? 'Active Workspace'}`
                  : 'Benchmark Reference Export (Sign in for private reports)'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-[#9A958D] hover:text-white rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {errorMsg && (
          <div className="p-2.5 rounded-lg bg-[#351416] border border-[#9E2F2F] text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#C84A4A]" />
            <span>{errorMsg}</span>
          </div>
        )}

        {user && activeProjectId && (
          <div className="space-y-2 text-xs">
            <label className="text-[11px] font-mono text-[#9A958D] block">TARGET REPORT</label>
            {reports.length > 0 ? (
              <select
                value={selectedReportId}
                onChange={(e) => setSelectedReportId(e.target.value)}
                className="w-full bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
              >
                {reports.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title} (v{r.versionNumber})
                  </option>
                ))}
                <option value="">+ Create new snapshot report</option>
              </select>
            ) : null}
            {(!selectedReportId || reports.length === 0) && (
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Snapshot report title"
                className="w-full bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
              />
            )}
          </div>
        )}

        <div className="space-y-2">
          <label className="text-[11px] font-mono text-[#9A958D]">FORMAT</label>
          <div className="grid grid-cols-3 gap-2">
            {(['pdf', 'csv', 'json'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={!user && fmt === 'pdf'}
                onClick={() => setFormat(fmt)}
                className={`p-2.5 rounded-xl border text-xs font-mono uppercase transition ${
                  format === fmt
                    ? 'bg-[#181412] border-[#C8A45D] text-[#E1C27A]'
                    : 'bg-[#161616] border-[#252525] text-[#9A958D]'
                } disabled:opacity-40`}
              >
                <FileText className="w-4 h-4 mx-auto mb-1" />
                {fmt}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={downloaded || isBusy}
          className="w-full py-2.5 rounded-xl bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs flex items-center justify-center gap-2"
        >
          {downloaded ? (
            <>
              <CheckCircle2 className="w-4 h-4" />
              <span>Export Complete</span>
            </>
          ) : (
            <>
              <Download className="w-4 h-4" />
              <span>{isBusy ? 'Preparing Export...' : `Download ${format.toUpperCase()}`}</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
