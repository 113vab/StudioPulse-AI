import React, { useCallback, useEffect, useState } from 'react';
import { usePlatform } from '../../context/PlatformContext';
import {
  ApiClientError,
  investigationsApi,
  type ProjectInvestigationSummary
} from '../../lib/apiClient';
import { AlertTriangle, GitFork, Lock, RefreshCw } from 'lucide-react';

interface EvidenceGraphPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToActionCenter: () => void;
}

const PROVENANCE_STYLE: Record<string, string> = {
  OBSERVED_EVIDENCE: 'bg-[#161616] border-[#C8A45D]/50 text-[#E1C27A]',
  CALCULATED_METRIC: 'bg-[#131820] border-[#4A7EC8]/50 text-[#7DB0FF]',
  ANALYTICAL_INFERENCE: 'bg-[#16131D] border-[#9A6AD6]/50 text-[#C6A2FF]',
  AI_INTERPRETATION: 'bg-[#0F1E16] border-[#3FAF7A]/50 text-[#3FAF7A]'
};

export const EvidenceGraphPage: React.FC<EvidenceGraphPageProps> = ({
  onNavigateToInvestigator,
  onNavigateToActionCenter
}) => {
  const { user, activeProjectId } = usePlatform();
  const [investigations, setInvestigations] = useState<ProjectInvestigationSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [detail, setDetail] = useState<ProjectInvestigationSummary | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadInvestigations = useCallback(async () => {
    if (!user || !activeProjectId) {
      setInvestigations([]);
      setDetail(null);
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await investigationsApi.list(activeProjectId);
      const list = res.investigations ?? [];
      setInvestigations(list);
      if (list.length > 0) {
        const nextId = selectedId && list.some((i) => i.id === selectedId) ? selectedId : list[0].id;
        setSelectedId(nextId);
        const full = await investigationsApi.get(nextId);
        setDetail(full.investigation);
      } else {
        setDetail(null);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Unable to load evidence graph.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [activeProjectId, selectedId, user]);

  useEffect(() => {
    void loadInvestigations();
  }, [loadInvestigations]);

  const handleSelectInvestigation = async (id: string) => {
    setSelectedId(id);
    setSelectedNodeId('');
    setErrorMsg(null);
    try {
      const full = await investigationsApi.get(id);
      setDetail(full.investigation);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Unable to load investigation DAG.'
      );
    }
  };

  if (!user) {
    return (
      <div className="p-10 rounded-2xl border border-[#252525] bg-[#111111] text-center space-y-3">
        <Lock className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h2 className="text-lg font-bold text-[#F5F1E8]">Sign In Required for Project Evidence DAGs</h2>
        <p className="text-xs text-[#9A958D]">
          Evidence nodes and causal/non-causal edges are tenant-isolated in PostgreSQL per project investigation.
        </p>
      </div>
    );
  }

  const nodes = detail?.evidenceNodes ?? [];
  const edges = detail?.evidenceEdges ?? [];
  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? nodes[0] ?? null;

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              EVIDENCE PROVENANCE DAG
            </span>
            <h1 className="text-3xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              EVIDENCE GRAPH & LINEAGE
            </h1>
            <p className="text-xs text-[#9A958D] max-w-xl">
              Inspects persisted evidence nodes (`OBSERVED_EVIDENCE`, `CALCULATED_METRIC`, `ANALYTICAL_INFERENCE`, `AI_INTERPRETATION`) and directed edges from PostgreSQL.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onNavigateToInvestigator}
              className="px-4 py-2.5 rounded-lg bg-[#111111] hover:bg-[#181818] text-[#F5F1E8] border border-[#252525] font-semibold text-xs transition"
            >
              ← AI Investigator
            </button>
            <button
              type="button"
              onClick={onNavigateToActionCenter}
              className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition"
            >
              Reports Center →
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

      <div className="p-6 rounded-2xl bg-[#0C0C0C] border border-[#252525] space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252525] pb-4">
          <div className="flex items-center gap-2 text-xs font-mono">
            <GitFork className="w-4 h-4 text-[#C8A45D]" />
            <select
              value={selectedId}
              onChange={(e) => void handleSelectInvestigation(e.target.value)}
              disabled={investigations.length === 0}
              className="bg-[#161616] border border-[#292929] rounded-lg px-3 py-1.5 text-[#F5F1E8]"
            >
              {investigations.length === 0 ? (
                <option value="">No persisted investigations yet</option>
              ) : (
                investigations.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {inv.question} ({new Date(inv.createdAt).toLocaleDateString()})
                  </option>
                ))
              )}
            </select>
          </div>
          <button
            type="button"
            onClick={() => void loadInvestigations()}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-lg bg-[#161616] border border-[#292929] text-xs font-mono flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh DAG</span>
          </button>
        </div>

        {nodes.length === 0 ? (
          <div className="py-12 text-center space-y-3 text-xs text-[#9A958D]">
            <p>No evidence nodes found for this project yet.</p>
            <button
              type="button"
              onClick={onNavigateToInvestigator}
              className="px-4 py-2 rounded-lg bg-[#C8A45D] text-[#070707] font-bold"
            >
              Run Investigation to Generate Evidence DAG
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono">
              {nodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setSelectedNodeId(node.id)}
                  className={`text-left p-4 rounded-xl border transition space-y-2 ${
                    PROVENANCE_STYLE[node.provenance] || 'bg-[#111111] border-[#252525]'
                  } ${selectedNode?.id === node.id ? 'ring-2 ring-[#C8A45D]' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2 text-[9px] uppercase">
                    <span>{node.provenance}</span>
                    <span>conf {(node.confidence * 100).toFixed(0)}%</span>
                  </div>
                  <div className="font-bold text-[#F5F1E8]">{node.label}</div>
                  <div className="text-[10px] text-[#D4CFC7] line-clamp-3">{node.summary}</div>
                </button>
              ))}
            </div>

            {edges.length > 0 && (
              <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-2 text-xs font-mono">
                <span className="text-[10px] text-[#C8A45D] uppercase font-bold block">
                  Directed Evidence Edges ({edges.length})
                </span>
                <div className="space-y-1.5">
                  {edges.map((edge) => {
                    const src = nodes.find((n) => n.id === edge.source_node_id)?.label ?? edge.source_node_id;
                    const dst = nodes.find((n) => n.id === edge.target_node_id)?.label ?? edge.target_node_id;
                    return (
                      <div
                        key={edge.id}
                        className="p-2 rounded bg-[#161616] border border-[#252525] flex flex-wrap items-center justify-between gap-2 text-[11px]"
                      >
                        <span>
                          {src} <span className="text-[#C8A45D]">—[{edge.relationship_type}]→</span> {dst}
                        </span>
                        <span className="text-[10px] text-[#E1C27A]">
                          {edge.non_causal ? 'NON-CAUSAL LINK' : 'OBSERVED'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
