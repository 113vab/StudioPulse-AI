import React, { useState } from 'react';
import { INITIAL_PROFILES, DATASET_METADATA } from '../../data/mockData';
import { X, Search, Database } from 'lucide-react';

interface SessionModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SessionModal: React.FC<SessionModalProps> = ({ isOpen, onClose }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState<string>('All');

  if (!isOpen) return null;

  const filteredProfiles = INITIAL_PROFILES.filter((prof) => {
    const matchesSearch =
      prof.pvsId.toLowerCase().includes(searchTerm.toLowerCase()) ||
      prof.profileName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      prof.context.toLowerCase().includes(searchTerm.toLowerCase()) ||
      prof.resolution.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesStatus = filterStatus === 'All' || prof.status === filterStatus;

    return matchesSearch && matchesStatus;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-4xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900/90">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold font-heading text-white">
                ITU-T P.1203 Open Dataset Inspector
              </h3>
              <p className="text-xs text-slate-400">
                Inspect raw PVS profile parameters, stall event durations, and subjective MOS scores.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter Controls */}
        <div className="p-4 border-b border-slate-800 bg-slate-900/50 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="relative flex-1 min-w-[200px]">
            <input
              type="text"
              placeholder="Search PVS ID, resolution, context..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-slate-800 text-slate-200 pl-8 pr-3 py-2 rounded-xl border border-slate-700 focus:outline-none focus:border-indigo-500"
            />
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-400 font-semibold">Status:</span>
            {['All', 'ABOVE BASELINE', 'NORMAL RANGE', 'BELOW BASELINE'].map((st) => (
              <button
                key={st}
                onClick={() => setFilterStatus(st)}
                className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                  filterStatus === st
                    ? 'bg-indigo-600 text-white shadow'
                    : 'bg-slate-800 text-slate-400 hover:bg-slate-750'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {/* Table Body */}
        <div className="flex-1 overflow-y-auto p-5">
          <div className="border border-slate-800 rounded-xl overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-800/80 text-slate-300 font-semibold border-b border-slate-700">
                <tr>
                  <th className="py-3 px-4">PVS ID</th>
                  <th className="py-3 px-4">Context</th>
                  <th className="py-3 px-4">Resolution</th>
                  <th className="py-3 px-4">Bitrate</th>
                  <th className="py-3 px-4">Stall Duration</th>
                  <th className="py-3 px-4">Subjective MOS</th>
                  <th className="py-3 px-4">O.46 Score</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono text-slate-300">
                {filteredProfiles.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-850 transition-colors">
                    <td className="py-3 px-4 font-bold text-indigo-300">{p.pvsId}</td>
                    <td className="py-3 px-4 font-sans">{p.context}</td>
                    <td className="py-3 px-4 font-sans">{p.resolution}</td>
                    <td className="py-3 px-4">{p.bitrateKbps} kbps</td>
                    <td className="py-3 px-4">
                      <span className={p.stallDurationSec > 10 ? 'text-rose-400 font-bold' : 'text-slate-300'}>
                        {p.stallDurationSec}s ({p.stallCount} stalls)
                      </span>
                    </td>
                    <td className="py-3 px-4 font-bold text-white">{p.subjectiveMOS.toFixed(2)}</td>
                    <td className="py-3 px-4">{p.integratedQoEO46.toFixed(2)}</td>
                    <td className="py-3 px-4 font-sans">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                          p.status === 'ABOVE BASELINE'
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                            : p.status === 'NORMAL RANGE'
                            ? 'bg-slate-800 text-slate-300 border border-slate-700'
                            : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-slate-800 bg-slate-900/90 flex items-center justify-between text-xs text-slate-400">
          <span>Showing {filteredProfiles.length} PVS profiles from {DATASET_METADATA.shortName}</span>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-750 text-slate-200 font-semibold rounded-xl transition-all"
          >
            Close Inspector
          </button>
        </div>
      </div>
    </div>
  );
};
