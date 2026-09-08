import React, { useState } from 'react';
import { X, Download, FileText, CheckCircle2, Copy } from 'lucide-react';
import type { FilterState } from '../../types';
import { INITIAL_PROFILES, getFilteredProfiles, getFilteredMetrics } from '../../data/mockData';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  filters: FilterState;
}

export const ExportModal: React.FC<ExportModalProps> = ({ isOpen, onClose, filters }) => {
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  const [downloaded, setDownloaded] = useState(false);

  if (!isOpen) return null;

  const filteredProfiles = getFilteredProfiles(INITIAL_PROFILES, filters);
  const metrics = getFilteredMetrics(filteredProfiles);

  const handleExport = () => {
    let content = '';
    let mimeType = '';
    let fileName = `studiopulse-p1203-export-${Date.now()}`;

    if (format === 'json') {
      content = JSON.stringify({ metadata: metrics, profiles: filteredProfiles }, null, 2);
      mimeType = 'application/json';
      fileName += '.json';
    } else {
      const headers = ['PVS ID', 'Profile Name', 'Context', 'Resolution', 'Bitrate (kbps)', 'Stall Duration (s)', 'Subjective MOS', 'Integrated QoE (O.46)', 'Status'];
      const rows = filteredProfiles.map(p => [
        p.pvsId,
        `"${p.profileName}"`,
        p.context,
        p.resolution,
        p.bitrateKbps,
        p.stallDurationSec,
        p.subjectiveMOS,
        p.integratedQoEO46,
        p.status
      ].join(','));
      content = [headers.join(','), ...rows].join('\n');
      mimeType = 'text/csv';
      fileName += '.csv';
    }

    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setDownloaded(true);
    setTimeout(() => {
      setDownloaded(false);
      onClose();
    }, 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold font-heading text-white">Export Analytics Report</h3>
              <p className="text-xs text-slate-400">Download formatted ITU-T P.1203 telemetry metrics.</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-2">
          <label className="text-xs font-semibold text-slate-300">Select Export Format</label>
          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={() => setFormat('csv')}
              className={`p-3 rounded-xl border flex items-center gap-3 text-xs font-semibold transition-all ${
                format === 'csv'
                  ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300 shadow'
                  : 'bg-slate-800 border-slate-700/60 text-slate-400 hover:bg-slate-750'
              }`}
            >
              <FileText className="w-4 h-4 text-indigo-400" />
              <div className="text-left">
                <div>CSV File</div>
                <div className="text-[10px] text-slate-400 font-normal font-mono">Spreadsheet format</div>
              </div>
            </button>

            <button
              onClick={() => setFormat('json')}
              className={`p-3 rounded-xl border flex items-center gap-3 text-xs font-semibold transition-all ${
                format === 'json'
                  ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300 shadow'
                  : 'bg-slate-800 border-slate-700/60 text-slate-400 hover:bg-slate-750'
              }`}
            >
              <Copy className="w-4 h-4 text-cyan-400" />
              <div className="text-left">
                <div>JSON Raw</div>
                <div className="text-[10px] text-slate-400 font-normal font-mono">Dataset payload</div>
              </div>
            </button>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-800/60 border border-slate-700/50 space-y-1.5 text-xs text-slate-300">
          <div className="font-semibold text-slate-200">Active Scope</div>
          <div className="grid grid-cols-2 gap-1 text-slate-400 text-[11px]">
            <div>Context: <span className="text-slate-200 font-medium">{filters.context}</span></div>
            <div>Resolution: <span className="text-slate-200 font-medium">{filters.resolution}</span></div>
            <div>Stall Condition: <span className="text-slate-200 font-medium">{filters.stallCondition}</span></div>
            <div>Profiles: <span className="text-slate-200 font-medium">{filteredProfiles.length} Profiles</span></div>
          </div>
        </div>

        <button
          onClick={handleExport}
          disabled={downloaded}
          className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm shadow-lg shadow-indigo-600/25 flex items-center justify-center gap-2 transition-all"
        >
          {downloaded ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-emerald-300" />
              <span>Report Downloaded!</span>
            </>
          ) : (
            <>
              <Download className="w-4 h-4" />
              <span>Download {format.toUpperCase()} Report</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
