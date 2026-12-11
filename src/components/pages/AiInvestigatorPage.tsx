import React, { useCallback, useEffect, useState } from 'react';
import type { PlaybackProfile } from '../../types';
import { usePlatform } from '../../context/PlatformContext';
import {
  ApiClientError,
  datasetsApi,
  investigationsApi,
  projectVideosApi,
  type DatasetSummary,
  type ProjectInvestigationSummary,
  type ProjectVideoSummary
} from '../../lib/apiClient';
import {
  AlertTriangle,
  CheckCircle2,
  FileBarChart,
  Layers,
  Lock,
  RefreshCw,
  Send,
  Sparkles,
  Wrench
} from 'lucide-react';

interface AiInvestigatorPageProps {
  profiles?: PlaybackProfile[];
  onNavigateToEvidenceGraph: () => void;
  onNavigateToActionCenter: () => void;
}

export const AiInvestigatorPage: React.FC<AiInvestigatorPageProps> = ({
  onNavigateToEvidenceGraph,
  onNavigateToActionCenter
}) => {
  const { user, activeProject, activeProjectId } = usePlatform();

  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [videos, setVideos] = useState<ProjectVideoSummary[]>([]);
  const [history, setHistory] = useState<ProjectInvestigationSummary[]>([]);
  const [selectedInvestigation, setSelectedInvestigation] =
    useState<ProjectInvestigationSummary | null>(null);

  const [question, setQuestion] = useState('');
  const [targetType, setTargetType] = useState<'project' | 'dataset' | 'video'>('project');
  const [targetId, setTargetId] = useState<string>('');
  const [isRunning, setIsRunning] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadWorkspaceContext = useCallback(async () => {
    if (!user || !activeProjectId) {
      setDatasets([]);
      setVideos([]);
      setHistory([]);
      setSelectedInvestigation(null);
      return;
    }

    setIsLoadingHistory(true);
    setErrorMsg(null);
    try {
      const [dsRes, vidRes, invRes] = await Promise.all([
        datasetsApi.list(activeProjectId),
        projectVideosApi.list(activeProjectId),
        investigationsApi.list(activeProjectId)
      ]);
      const dsList = dsRes.datasets ?? [];
      const vidList = vidRes.videos ?? [];
      const invList = invRes.investigations ?? [];
      setDatasets(dsList);
      setVideos(vidList);
      setHistory(invList);
      if (invList.length > 0) {
        const detail = await investigationsApi.get(invList[0].id);
        setSelectedInvestigation(detail.investigation);
      } else {
        setSelectedInvestigation(null);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Unable to load investigations.'
      );
    } finally {
      setIsLoadingHistory(false);
    }
  }, [activeProjectId, user]);

  useEffect(() => {
    void loadWorkspaceContext();
  }, [loadWorkspaceContext]);

  const handleSelectInvestigation = async (id: string) => {
    setErrorMsg(null);
    try {
      const res = await investigationsApi.get(id);
      setSelectedInvestigation(res.investigation);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Failed to load investigation details.'
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProjectId || !question.trim()) return;
    setErrorMsg(null);
    setIsRunning(true);
    try {
      const resolvedTargetId =
        targetType === 'dataset'
          ? targetId || datasets[0]?.id
          : targetType === 'video'
            ? targetId || videos[0]?.id
            : undefined;

      const created = await investigationsApi.create({
        projectId: activeProjectId,
        question: question.trim(),
        targetType,
        targetId: resolvedTargetId
      });
      setSelectedInvestigation(created.investigation);
      setHistory((prev) => [created.investigation, ...prev]);
      setQuestion('');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Investigation execution failed.'
      );
    } finally {
      setIsRunning(false);
    }
  };

  if (!user) {
    return (
      <div className="p-10 rounded-2xl border border-[#252525] bg-[#111111] text-center space-y-3">
        <Lock className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h2 className="text-lg font-bold text-[#F5F1E8]">Authentication Required</h2>
        <p className="text-xs text-[#9A958D] max-w-md mx-auto">
          Sign in to run evidence-grounded AI investigations against your project&apos;s PostgreSQL datasets and video assets.
        </p>
      </div>
    );
  }

  const canWrite = activeProject && ['OWNER', 'ADMIN', 'ANALYST'].includes(activeProject.effectiveRole);

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
      {/* Header */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              EVIDENCE-GROUNDED AI INVESTIGATOR • {activeProject?.name ?? 'NO PROJECT'}
            </span>
            <h1 className="text-3xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              AI INVESTIGATOR
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-2xl">
              Executes controlled analytical tools against real datasets and video pipelines, validates AI conclusions against recorded tool numbers, and persists full evidence graphs.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onNavigateToEvidenceGraph}
              className="px-4 py-2.5 rounded-lg bg-[#111111] hover:bg-[#181818] text-[#F5F1E8] border border-[#252525] font-semibold text-xs transition"
            >
              Evidence Graph →
            </button>
            <button
              type="button"
              onClick={onNavigateToActionCenter}
              className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition shadow-md"
            >
              Reports & Exports
            </button>
          </div>
        </div>
      </div>

      {/* Submit Investigation Form */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-[10px] font-mono text-[#9A958D] mb-1">TARGET SCOPE</label>
            <select
              value={targetType}
              onChange={(e) => {
                setTargetType(e.target.value as 'project' | 'dataset' | 'video');
                setTargetId('');
              }}
              className="w-full bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
            >
              <option value="project">Entire Project (Latest Dataset + Video)</option>
              <option value="dataset" disabled={datasets.length === 0}>
                Specific Dataset ({datasets.length})
              </option>
              <option value="video" disabled={videos.length === 0}>
                Specific Video Asset ({videos.length})
              </option>
            </select>
          </div>

          {targetType === 'dataset' && datasets.length > 0 && (
            <div>
              <label className="block text-[10px] font-mono text-[#9A958D] mb-1">DATASET</label>
              <select
                value={targetId || datasets[0].id}
                onChange={(e) => setTargetId(e.target.value)}
                className="w-full bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
              >
                {datasets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.rowCount ?? 0} rows)
                  </option>
                ))}
              </select>
            </div>
          )}

          {targetType === 'video' && videos.length > 0 && (
            <div>
              <label className="block text-[10px] font-mono text-[#9A958D] mb-1">VIDEO ASSET</label>
              <select
                value={targetId || videos[0].id}
                onChange={(e) => setTargetId(e.target.value)}
                className="w-full bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
              >
                {videos.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title} ({v.status})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={targetType === 'project' ? 'md:col-span-3' : 'md:col-span-2'}>
            <label className="block text-[10px] font-mono text-[#9A958D] mb-1">
              INVESTIGATION QUESTION
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask why quality dropped, which factors correlate, or inspect anomalies..."
                disabled={!canWrite || isRunning}
                className="flex-1 bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8] focus:border-[#C8A45D] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!canWrite || isRunning || !question.trim()}
                className="px-5 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold flex items-center gap-2"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isRunning ? 'Executing Tools...' : 'Run Investigation'}</span>
              </button>
            </div>
          </div>
        </div>

        {!canWrite && (
          <p className="text-[11px] font-mono text-[#E1C27A]">
            Read-only role ({activeProject?.effectiveRole ?? 'VIEWER'}): cannot create new investigations.
          </p>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl bg-[#351416] border border-[#9E2F2F] text-xs text-[#F5F1E8] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#C84A4A]" />
            <span>{errorMsg}</span>
          </div>
        )}
      </form>

      {/* Main Layout: Persisted History + Detailed Evidence Output */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: History */}
        <div className="lg:col-span-4 p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#C8A45D] flex items-center gap-2">
              <Layers className="w-4 h-4" />
              <span>Persisted History ({history.length})</span>
            </h2>
            <button
              type="button"
              onClick={() => void loadWorkspaceContext()}
              disabled={isLoadingHistory}
              className="text-[11px] font-mono text-[#9A958D] hover:text-[#F5F1E8]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingHistory ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {history.length === 0 ? (
            <p className="text-xs text-[#9A958D]">No saved investigations for this project yet.</p>
          ) : (
            <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
              {history.map((inv) => {
                const selected = selectedInvestigation?.id === inv.id;
                return (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => void handleSelectInvestigation(inv.id)}
                    className={`w-full text-left p-3 rounded-xl border transition space-y-1 ${
                      selected
                        ? 'bg-[#181412] border-[#C8A45D]'
                        : 'bg-[#161616] border-[#252525] hover:border-[#3A3A3A]'
                    }`}
                  >
                    <div className="text-xs font-bold text-[#F5F1E8] line-clamp-2">{inv.question}</div>
                    <div className="text-[10px] font-mono text-[#9A958D] flex items-center justify-between">
                      <span>{inv.targetType}</span>
                      <span>{new Date(inv.createdAt).toLocaleDateString()}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Selected Investigation Detail */}
        <div className="lg:col-span-8 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-5">
          {!selectedInvestigation ? (
            <div className="py-12 text-center text-xs text-[#9A958D]">
              Select or run an investigation to inspect tool executions, hypotheses, verified claims, and limitations.
            </div>
          ) : (
            <>
              <div className="border-b border-[#252525] pb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-[#F5F1E8]">{selectedInvestigation.question}</h2>
                  <p className="text-[11px] font-mono text-[#9A958D] mt-0.5">
                    ID: {selectedInvestigation.id} • Engine: {selectedInvestigation.modelUsed ?? 'deterministic'}
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded text-[10px] font-mono font-bold bg-[#0F1E16] text-[#3FAF7A] border border-[#3FAF7A]/40">
                  {selectedInvestigation.status.toUpperCase()}
                </span>
              </div>

              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
                <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Synthesis Summary</span>
                </span>
                <p className="text-xs text-[#F5F1E8] leading-relaxed whitespace-pre-line">
                  {selectedInvestigation.summary}
                </p>
              </div>

              {/* Hypotheses */}
              {selectedInvestigation.hypotheses.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-mono font-bold uppercase text-[#C8A45D]">
                    Evaluated Hypotheses
                  </h3>
                  <div className="space-y-2">
                    {selectedInvestigation.hypotheses.map((h) => (
                      <div
                        key={h.id}
                        className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] space-y-1 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#F5F1E8]">{h.statement}</span>
                          <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase bg-[#111111] border border-[#292929] text-[#E1C27A]">
                            {h.status} • {h.provenance}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-[#9A958D]">{h.rationale}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Verified Conclusions */}
              {selectedInvestigation.conclusions.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-mono font-bold uppercase text-[#3FAF7A]">
                    Verified Evidence Claims
                  </h3>
                  <div className="space-y-2">
                    {selectedInvestigation.conclusions.map((c, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-xl bg-[#0F1E16]/50 border border-[#3FAF7A]/30 flex items-start justify-between gap-3 text-xs"
                      >
                        <div className="flex items-start gap-2">
                          <CheckCircle2 className="w-4 h-4 text-[#3FAF7A] shrink-0 mt-0.5" />
                          <span>{c.claim}</span>
                        </div>
                        <div className="text-[10px] font-mono text-[#9A958D] shrink-0 text-right">
                          <div>{c.provenance}</div>
                          {c.nonCausal && <div className="text-[#E1C27A]">NON-CAUSAL</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Tool Invocations */}
              {selectedInvestigation.toolInvocations && selectedInvestigation.toolInvocations.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-mono font-bold uppercase text-[#C8A45D] flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5" />
                    <span>Tool Execution Trace ({selectedInvestigation.toolInvocations.length})</span>
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
                    {selectedInvestigation.toolInvocations.map((t, i) => (
                      <div key={i} className="p-3 rounded-lg bg-[#161616] border border-[#252525]">
                        <div className="flex items-center justify-between font-bold">
                          <span className="text-[#F5F1E8]">{t.tool_name || t.toolName}</span>
                          <span className={t.status === 'succeeded' ? 'text-[#3FAF7A]' : 'text-[#C84A4A]'}>
                            {t.status} ({t.duration_ms ?? t.durationMs ?? 0}ms)
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Unknowns / Rejected AI claims */}
              {selectedInvestigation.unknowns && selectedInvestigation.unknowns.length > 0 && (
                <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-1.5 text-xs">
                  <span className="text-[10px] font-mono font-bold uppercase text-[#E1C27A] flex items-center gap-1.5">
                    <FileBarChart className="w-3.5 h-3.5" />
                    <span>Limitations & Unverified Claim Guards</span>
                  </span>
                  {selectedInvestigation.unknowns.map((u, idx) => (
                    <div key={idx} className="text-[11px] font-mono text-[#9A958D]">
                      • {u}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
