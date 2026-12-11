import React, { useEffect, useState } from 'react';
import { usePlatform } from '../../context/PlatformContext';
import {
  ApiClientError,
  investigationsApi,
  projectJobsApi,
  projectVideosApi,
  type ProjectInvestigationSummary,
  type ProjectJobSummary,
  type ProjectVideoSummary
} from '../../lib/apiClient';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Lock,
  RefreshCw
} from 'lucide-react';

interface IncidentsPageProps {
  onNavigateToInvestigator: () => void;
  onNavigateToActionCenter: () => void;
}

export const IncidentsPage: React.FC<IncidentsPageProps> = ({
  onNavigateToInvestigator,
  onNavigateToActionCenter
}) => {
  const { user, activeProject, activeProjectId } = usePlatform();
  const [jobs, setJobs] = useState<ProjectJobSummary[]>([]);
  const [videos, setVideos] = useState<ProjectVideoSummary[]>([]);
  const [investigations, setInvestigations] = useState<ProjectInvestigationSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadSignals = async () => {
      if (!user || !activeProjectId) {
        if (active) {
          setJobs([]);
          setVideos([]);
          setInvestigations([]);
        }
        return;
      }
      setIsLoading(true);
      try {
        const [jobRes, vidRes, invRes] = await Promise.all([
          projectJobsApi.list(activeProjectId),
          projectVideosApi.list(activeProjectId),
          investigationsApi.list(activeProjectId)
        ]);
        if (!active) return;
        setJobs(jobRes.jobs ?? []);
        setVideos(vidRes.videos ?? []);
        setInvestigations(invRes.investigations ?? []);
        setErrorMsg(null);
      } catch (err) {
        if (active) {
          setErrorMsg(
            err instanceof ApiClientError ? err.message : 'Failed to load signals and jobs.'
          );
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void loadSignals();
    return () => {
      active = false;
    };
  }, [activeProjectId, user]);

  if (!user) {
    return (
      <div className="p-10 rounded-2xl border border-[#252525] bg-[#111111] text-center space-y-3">
        <Lock className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h2 className="text-lg font-bold text-[#F5F1E8]">Sign In Required for Project Signals</h2>
        <p className="text-xs text-[#9A958D]">
          Job failures, degraded video assets, and detected anomaly investigations are scoped privately to your workspace project.
        </p>
      </div>
    );
  }

  const jobAlerts = jobs.filter((j) => j.status === 'failed' || j.status === 'degraded');
  const videoAlerts = videos.filter(
    (v) => v.status === 'failed' || v.status === 'degraded' || !v.accessible || v.drmProtected
  );

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#9E2F2F]"></div>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <span className="px-2.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/40 uppercase tracking-wider inline-flex items-center gap-1.5">
              <AlertOctagon className="w-3.5 h-3.5 text-[#9E2F2F]" />
              PROJECT SIGNALS & WORKER ALERTS • {activeProject?.name ?? 'NO PROJECT'}
            </span>
            <h1 className="text-3xl font-display font-extrabold text-[#F5F1E8]">
              SIGNALS & INCIDENTS
            </h1>
            <p className="text-[#9A958D] text-xs sm:text-sm max-w-xl">
              Live operational signals derived exclusively from failed/degraded jobs, inaccessible or degraded media assets, and completed AI investigations.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onNavigateToActionCenter}
              className="px-4 py-2.5 rounded-lg bg-[#161616] border border-[#292929] text-xs font-semibold"
            >
              View Reports
            </button>
            <button
              type="button"
              onClick={onNavigateToInvestigator}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] text-[#070707] font-semibold text-xs transition"
            >
              <span>Investigate in AI Layer</span>
              <ArrowRight className="w-4 h-4" />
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

      {isLoading && (
        <div className="text-xs font-mono text-[#9A958D] flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          <span>Loading workspace signals...</span>
        </div>
      )}

      {/* Job Failures / Dead Letters */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
        <h2 className="text-xs font-mono font-bold uppercase text-[#C8A45D]">
          Worker Job Failures & Degraded Runs ({jobAlerts.length})
        </h2>
        {jobAlerts.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#0F1E16]/40 border border-[#3FAF7A]/30 text-xs font-mono text-[#3FAF7A] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" />
            <span>No failed or degraded background jobs in this project ({jobs.length} total jobs tracked).</span>
          </div>
        ) : (
          <div className="space-y-2.5 text-xs font-mono">
            {jobAlerts.map((j) => (
              <div
                key={j.id}
                className="p-4 rounded-xl bg-[#351416]/40 border border-[#9E2F2F]/50 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <div className="font-bold text-[#F5F1E8]">
                    {j.jobType} • {j.status.toUpperCase()} ({j.stage})
                  </div>
                  <div className="text-[11px] text-[#D4CFC7] mt-0.5">
                    {j.errorCode ? `${j.errorCode}: ` : ''}
                    {j.errorMessage || 'Worker execution reported degraded/failed status.'}
                  </div>
                </div>
                <span className="text-[10px] text-[#9A958D]">
                  Attempt {j.attempts}/{j.maxAttempts}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Video Degraded / Restricted Signals */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
        <h2 className="text-xs font-mono font-bold uppercase text-[#C8A45D]">
          Video Pipeline & Accessibility Alerts ({videoAlerts.length})
        </h2>
        {videoAlerts.length === 0 ? (
          <p className="text-xs text-[#9A958D]">
            All {videos.length} registered project video asset(s) show accessible status.
          </p>
        ) : (
          <div className="space-y-2 text-xs font-mono">
            {videoAlerts.map((v) => (
              <div
                key={v.id}
                className="p-4 rounded-xl bg-[#161616] border border-[#9E2F2F]/40 flex items-center justify-between gap-3"
              >
                <div>
                  <div className="font-bold text-[#F5F1E8]">{v.title}</div>
                  <div className="text-[11px] text-[#9A958D]">
                    {v.sourceType} • availability: {v.availability ?? 'unknown'} • status: {v.status}
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded bg-[#351416] text-[#C84A4A] text-[10px]">
                  {v.drmProtected ? 'DRM_PROTECTED' : v.status.toUpperCase()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Persisted Investigation Conclusions */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
        <h2 className="text-xs font-mono font-bold uppercase text-[#3FAF7A]">
          Investigation Evidence Highlights ({investigations.length})
        </h2>
        {investigations.length === 0 ? (
          <p className="text-xs text-[#9A958D]">
            No investigations have been executed for this project yet.
          </p>
        ) : (
          <div className="space-y-3 text-xs">
            {investigations.slice(0, 5).map((inv) => (
              <div key={inv.id} className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
                <div className="font-bold text-[#F5F1E8]">{inv.question}</div>
                <p className="text-[#D4CFC7] leading-relaxed">{inv.summary}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
