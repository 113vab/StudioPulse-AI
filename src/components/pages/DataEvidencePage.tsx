import React, { useEffect, useState } from 'react';
import type {
  EvidenceGraphQueryResult,
  EvidenceProvenanceTier,
  PersistenceHealthReport
} from '../../types/evidence';
import type { PlaybackSessionRecord } from '../../types/qoe';
import type { AnalysisJobRecord, VideoAssetRecord } from '../../types/video';
import {
  AlertTriangle,
  Database,
  FileCode2,
  GitFork,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Trash2
} from 'lucide-react';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DataEvidencePage: React.FC = () => {
  const [health, setHealth] = useState<PersistenceHealthReport | null>(null);
  const [recentJobs, setRecentJobs] = useState<AnalysisJobRecord[]>([]);
  const [videos, setVideos] = useState<VideoAssetRecord[]>([]);
  const [sessions, setSessions] = useState<PlaybackSessionRecord[]>([]);
  const [scopes, setScopes] = useState<Array<{ scopeId: string; nodeCount: number }>>([]);
  const [selectedScope, setSelectedScope] = useState<string>('');
  const [provenanceFilter, setProvenanceFilter] = useState<string>('');
  const [graph, setGraph] = useState<EvidenceGraphQueryResult | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('');
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      try {
        const [hRes, vRes, sRes, eRes] = await Promise.all([
          fetch('/api/storage/health'),
          fetch('/api/videos?limit=25'),
          fetch('/api/sessions?limit=25'),
          fetch('/api/evidence')
        ]);
        if (!active) return;

        if (hRes.ok) {
          const hData = (await hRes.json()) as {
            health: PersistenceHealthReport;
            recentJobs: AnalysisJobRecord[];
          };
          if (active) {
            setHealth(hData.health);
            setRecentJobs(hData.recentJobs || []);
          }
        }
        if (vRes.ok) {
          const vData = (await vRes.json()) as { videos: VideoAssetRecord[] };
          if (active) setVideos(vData.videos || []);
        }
        if (sRes.ok) {
          const sData = (await sRes.json()) as { sessions: PlaybackSessionRecord[] };
          if (active) setSessions(sData.sessions || []);
        }
        if (eRes.ok) {
          const eData = (await eRes.json()) as {
            scopes?: Array<{ scopeId: string; nodeCount: number }>;
          };
          const list = eData.scopes || [];
          if (active) {
            setScopes(list);
            if (list.length > 0) {
              setSelectedScope((prev) => prev || list[0].scopeId);
            }
          }
        }
      } catch {
        // Backend unavailable in static preview
      }
    };
    void loadAll();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadGraph = async () => {
      if (!selectedScope) {
        if (active) setGraph(null);
        return;
      }
      const params = new URLSearchParams({ scopeId: selectedScope, limit: '60' });
      if (provenanceFilter) params.set('provenance', provenanceFilter);
      if (selectedNodeId) {
        params.set('nodeId', selectedNodeId);
        params.set('depth', '2');
      }
      try {
        const res = await fetch(`/api/evidence?${params.toString()}`);
        if (!res.ok || !active) return;
        const data = (await res.json()) as { graph: EvidenceGraphQueryResult };
        if (active) setGraph(data.graph);
      } catch {
        // Ignore transient fetch errors
      }
    };
    void loadGraph();
    return () => {
      active = false;
    };
  }, [selectedScope, provenanceFilter, selectedNodeId]);

  const handleRefresh = async () => {
    setActionMessage(null);
    try {
      const [hRes, vRes, sRes, eRes] = await Promise.all([
        fetch('/api/storage/health'),
        fetch('/api/videos?limit=25'),
        fetch('/api/sessions?limit=25'),
        fetch('/api/evidence')
      ]);
      if (hRes.ok) {
        const hData = (await hRes.json()) as {
          health: PersistenceHealthReport;
          recentJobs: AnalysisJobRecord[];
        };
        setHealth(hData.health);
        setRecentJobs(hData.recentJobs || []);
      }
      if (vRes.ok) {
        const vData = (await vRes.json()) as { videos: VideoAssetRecord[] };
        setVideos(vData.videos || []);
      }
      if (sRes.ok) {
        const sData = (await sRes.json()) as { sessions: PlaybackSessionRecord[] };
        setSessions(sData.sessions || []);
      }
      if (eRes.ok) {
        const eData = (await eRes.json()) as {
          scopes?: Array<{ scopeId: string; nodeCount: number }>;
        };
        setScopes(eData.scopes || []);
      }
    } catch {
      setActionMessage('Unable to refresh persistence health.');
    }
  };

  const handlePruneExpired = async () => {
    setActionMessage(null);
    try {
      const res = await fetch('/api/storage/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'prune_expired' })
      });
      if (res.ok) {
        const data = (await res.json()) as { deletedCount: number; freedBytes: number };
        setActionMessage(
          `Retention prune scanned objects: deleted ${data.deletedCount} expired object(s), freed ${formatBytes(data.freedBytes)}.`
        );
        await handleRefresh();
      } else {
        const errData = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setActionMessage(
          errData?.error?.message ||
            `Retention prune requires admin authorization (HTTP ${res.status}).`
        );
      }
    } catch {
      setActionMessage('Failed to execute retention prune.');
    }
  };

  const renderProvenanceBadge = (p: EvidenceProvenanceTier) => {
    const cls =
      p === 'OBSERVED_EVIDENCE'
        ? 'bg-[#0F1E16] text-[#3FAF7A] border-[#3FAF7A]/40'
        : p === 'CALCULATED_METRIC'
        ? 'bg-[#181412] text-[#E1C27A] border-[#C8A45D]/40'
        : p === 'AI_INTERPRETATION'
        ? 'bg-[#351416] text-[#C84A4A] border-[#9E2F2F]/40'
        : 'bg-[#161616] text-[#9A958D] border-[#252525]';
    return (
      <span className={`text-[9px] font-mono font-bold px-2 py-0.5 rounded border ${cls}`}>
        {p}
      </span>
    );
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Hero */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              PERSISTENCE & PROVENANCE • PHASE 6
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              DATA & EVIDENCE LAYER
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-2xl">
              Transactional metadata store, non-destructive ClickHouse analytical tables, object storage lifecycle, and traceable evidence graph.
            </p>
          </div>
          <div className="flex items-center gap-2 self-start md:self-auto">
            <button
              onClick={() => void handleRefresh()}
              className="px-4 py-2 rounded-lg bg-[#111111] hover:bg-[#181818] border border-[#252525] text-xs font-mono flex items-center gap-2"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#C8A45D]" />
              <span>Refresh</span>
            </button>
            <button
              onClick={() => void handlePruneExpired()}
              className="px-4 py-2 rounded-lg bg-[#161616] hover:bg-[#1E1E1E] border border-[#252525] text-xs font-mono flex items-center gap-2"
            >
              <Trash2 className="w-3.5 h-3.5 text-[#C8A45D]" />
              <span>Run Retention Prune</span>
            </button>
          </div>
        </div>
        {actionMessage && (
          <div className="p-3 rounded-xl bg-[#181412] border border-[#C8A45D]/40 text-xs font-mono text-[#E1C27A]">
            {actionMessage}
          </div>
        )}
      </div>

      {/* Health Cards */}
      {health && (
        <div className="space-y-4">
          {health.warnings.length > 0 && (
            <div className="p-4 rounded-xl bg-[#181412] border border-[#C8A45D]/40 space-y-1.5 text-xs">
              <div className="flex items-center gap-2 font-mono font-bold text-[#E1C27A] uppercase text-[10px]">
                <AlertTriangle className="w-4 h-4 text-[#C8A45D]" />
                <span>Persistence & Environment Disclosures ({health.overallStatus})</span>
              </div>
              <ul className="list-disc pl-5 text-[#9A958D] space-y-1">
                {health.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Metadata DB */}
            <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <div className="flex items-center justify-between border-b border-[#252525] pb-3">
                <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                  <Database className="w-4 h-4 text-[#C8A45D]" />
                  <span>Transactional Metadata DB</span>
                </h2>
                <span className="text-[10px] font-mono text-[#3FAF7A]">
                  v{health.metadataDb.schemaVersion}
                </span>
              </div>
              <div className="space-y-2 text-xs font-mono">
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Engine</span>
                  <span className="text-[#F5F1E8]">{health.metadataDb.engine}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Restart Durable</span>
                  <span className={health.metadataDb.durableAcrossRestarts ? 'text-[#3FAF7A]' : 'text-[#E1C27A]'}>
                    {health.metadataDb.durableAcrossRestarts ? 'YES' : 'EPHEMERAL'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Assets / Jobs / Analyses</span>
                  <span className="text-[#E1C27A]">
                    {health.metadataDb.counts.videoAssets} / {health.metadataDb.counts.analysisJobs} /{' '}
                    {health.metadataDb.counts.contentAnalyses}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Sessions / Events</span>
                  <span className="text-[#E1C27A]">
                    {health.metadataDb.counts.playbackSessions} / {health.metadataDb.counts.playbackEvents}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Evidence Nodes / Edges</span>
                  <span className="text-[#C8A45D]">
                    {health.metadataDb.counts.evidenceNodes} / {health.metadataDb.counts.evidenceEdges}
                  </span>
                </div>
              </div>
            </div>

            {/* ClickHouse */}
            <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <div className="flex items-center justify-between border-b border-[#252525] pb-3">
                <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#C8A45D]" />
                  <span>ClickHouse Analytical Layer</span>
                </h2>
                <span
                  className={`text-[10px] font-mono font-bold ${
                    health.clickhouse.lastSyncStatus === 'synced'
                      ? 'text-[#3FAF7A]'
                      : 'text-[#E1C27A]'
                  }`}
                >
                  {health.clickhouse.lastSyncStatus.toUpperCase()}
                </span>
              </div>
              <div className="space-y-2 text-xs font-mono">
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Configured</span>
                  <span className={health.clickhouse.configured ? 'text-[#3FAF7A]' : 'text-[#C84A4A]'}>
                    {health.clickhouse.configured ? 'YES' : 'NO'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">p1203_profiles Table</span>
                  <span className="text-[#3FAF7A]">PRESERVED</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Phase 6 Tables</span>
                  <span className="text-[#F5F1E8]">{health.clickhouse.tablesDeclared.length}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Pending Outbox</span>
                  <span className="text-[#E1C27A]">{health.clickhouse.pendingOutboxCount}</span>
                </div>
              </div>
            </div>

            {/* Object Storage */}
            <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <div className="flex items-center justify-between border-b border-[#252525] pb-3">
                <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[#C8A45D]" />
                  <span>Object Storage</span>
                </h2>
                <span className="text-[10px] font-mono text-[#E1C27A]">
                  {health.objectStorage.mode}
                </span>
              </div>
              <div className="space-y-2 text-xs font-mono">
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Provider</span>
                  <span className="text-[#F5F1E8]">{health.objectStorage.providerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Objects / Bytes</span>
                  <span className="text-[#E1C27A]">
                    {health.objectStorage.objectCount} ({formatBytes(health.objectStorage.totalSizeBytes)})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Retention Window</span>
                  <span className="text-[#F5F1E8]">{health.objectStorage.retentionDays} days</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#9A958D]">Cloud Verified</span>
                  <span className="text-[#9A958D]">NO (Local Dev Active)</span>
                </div>
              </div>
              <p className="text-[11px] text-[#9A958D]">{health.objectStorage.notes}</p>
            </div>
          </div>
        </div>
      )}

      {/* Persisted Records Lists */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-3">
          <h3 className="text-xs font-mono font-bold text-[#C8A45D] uppercase flex items-center gap-2">
            <FileCode2 className="w-4 h-4" />
            <span>Persisted Assets ({videos.length})</span>
          </h3>
          {videos.length === 0 ? (
            <p className="text-xs text-[#6F6A63]">No video assets persisted yet.</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
              {videos.map((v) => (
                <div key={v.id} className="p-2.5 rounded-lg bg-[#161616] border border-[#252525] flex justify-between gap-2">
                  <span className="truncate font-medium text-[#F5F1E8]">{v.title}</span>
                  <span className="font-mono text-[10px] text-[#E1C27A] shrink-0">{v.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-3">
          <h3 className="text-xs font-mono font-bold text-[#C8A45D] uppercase">
            Persisted Jobs ({recentJobs.length})
          </h3>
          {recentJobs.length === 0 ? (
            <p className="text-xs text-[#6F6A63]">No analysis jobs persisted yet.</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto text-xs font-mono">
              {recentJobs.map((j) => (
                <div key={j.id} className="p-2.5 rounded-lg bg-[#161616] border border-[#252525] flex justify-between gap-2">
                  <span className="truncate text-[#F5F1E8]">{j.id}</span>
                  <span className="text-[10px] text-[#C8A45D] shrink-0">
                    {j.status} ({j.progressPct}%)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-3">
          <h3 className="text-xs font-mono font-bold text-[#C8A45D] uppercase">
            Persisted Sessions ({sessions.length})
          </h3>
          {sessions.length === 0 ? (
            <p className="text-xs text-[#6F6A63]">No playback sessions persisted yet.</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
              {sessions.map((s) => (
                <div key={s.id} className="p-2.5 rounded-lg bg-[#161616] border border-[#252525] flex justify-between gap-2">
                  <span className="truncate text-[#F5F1E8]">{s.title}</span>
                  <span className="font-mono text-[10px] text-[#3FAF7A] shrink-0">
                    {s.eventCount} ev ({s.status})
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Evidence Graph Explorer */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252525] pb-3">
          <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
            <GitFork className="w-4 h-4 text-[#C8A45D]" />
            <span>PERSISTED EVIDENCE GRAPH EXPLORER</span>
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <select
              value={selectedScope}
              onChange={(e) => {
                setSelectedScope(e.target.value);
                setSelectedNodeId('');
              }}
              className="bg-[#161616] text-[#F5F1E8] px-3 py-1.5 rounded-lg border border-[#252525]"
            >
              <option value="">Select evidence scope...</option>
              {scopes.map((sc) => (
                <option key={sc.scopeId} value={sc.scopeId}>
                  {sc.scopeId} ({sc.nodeCount} nodes)
                </option>
              ))}
            </select>

            <select
              value={provenanceFilter}
              onChange={(e) => {
                setProvenanceFilter(e.target.value);
                setSelectedNodeId('');
              }}
              className="bg-[#161616] text-[#F5F1E8] px-3 py-1.5 rounded-lg border border-[#252525]"
            >
              <option value="">All Provenance Tiers</option>
              <option value="OBSERVED_EVIDENCE">OBSERVED_EVIDENCE</option>
              <option value="CALCULATED_METRIC">CALCULATED_METRIC</option>
              <option value="ANALYTICAL_INFERENCE">ANALYTICAL_INFERENCE</option>
              <option value="AI_INTERPRETATION">AI_INTERPRETATION</option>
            </select>

            {selectedNodeId && (
              <button
                onClick={() => setSelectedNodeId('')}
                className="px-2.5 py-1.5 rounded-lg bg-[#181412] border border-[#C8A45D]/40 text-[#C8A45D]"
              >
                Clear Traversal ({selectedNodeId})
              </button>
            )}
          </div>
        </div>

        {!graph || graph.nodes.length === 0 ? (
          <p className="text-xs text-[#9A958D]">
            No persisted evidence graph nodes for the selected scope yet. Register, upload, or analyze a video to populate evidence nodes.
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 space-y-2 max-h-96 overflow-y-auto pr-1 text-xs">
              {graph.nodes.map((n) => (
                <div
                  key={n.id}
                  onClick={() => setSelectedNodeId(n.id)}
                  className={`p-3 rounded-xl border cursor-pointer space-y-1 ${
                    selectedNodeId === n.id
                      ? 'bg-[#181412] border-[#C8A45D]'
                      : 'bg-[#161616] border-[#252525] hover:border-[#C8A45D]/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-[#E1C27A]">{n.evidenceType}</span>
                    {renderProvenanceBadge(n.provenance)}
                  </div>
                  <div className="font-semibold text-[#F5F1E8]">{n.label}</div>
                  {n.summary && <p className="text-[#9A958D]">{n.summary}</p>}
                  <div className="text-[10px] font-mono text-[#6F6A63]">
                    id: {n.id} • ref: {n.sourceRefId}
                    {typeof n.timestampSec === 'number' ? ` • t=${n.timestampSec}s` : ''}
                  </div>
                </div>
              ))}
            </div>

            <div className="lg:col-span-5 space-y-2 max-h-96 overflow-y-auto pr-1 text-xs font-mono">
              <div className="text-[10px] text-[#9A958D] uppercase">
                Directed Relationships ({graph.edges.length})
              </div>
              {graph.edges.map((ed) => (
                <div key={ed.id} className="p-2.5 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-[#C8A45D] font-bold">{ed.relationshipType}</span>
                    {ed.nonCausal && (
                      <span className="text-[#E1C27A] border border-[#C8A45D]/30 px-1.5 rounded">
                        NON-CAUSAL
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#9A958D] truncate">
                    {ed.sourceNodeId} → {ed.targetNodeId}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
