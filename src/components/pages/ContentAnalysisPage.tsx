import React, { useCallback, useEffect, useState } from 'react';
import { usePlatform } from '../../context/PlatformContext';
import {
  ApiClientError,
  projectJobsApi,
  projectVideosApi,
  storageApi,
  type ProjectJobSummary,
  type ProjectVideoSummary
} from '../../lib/apiClient';
import type { ContentAnalysisRecord, RuntimeCapabilitiesSnapshot } from '../../types/video';
import {
  AlertTriangle,
  Eye,
  FileText,
  Film,
  Layers,
  Link2,
  Lock,
  Mic,
  RefreshCw,
  Search,
  Sparkles,
  Upload
} from 'lucide-react';

function formatSec(sec: number | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return '0:00';
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function readFileAsBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const ContentAnalysisPage: React.FC = () => {
  const { user, activeProject, activeProjectId } = usePlatform();

  const [capabilities, setCapabilities] = useState<RuntimeCapabilitiesSnapshot | null>(null);
  const [videos, setVideos] = useState<ProjectVideoSummary[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string>('');
  const [analyses, setAnalyses] = useState<ContentAnalysisRecord[]>([]);
  const [activeJob, setActiveJob] = useState<ProjectJobSummary | null>(null);

  const [sourceUrl, setSourceUrl] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [userConsent, setUserConsent] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [useBackgroundQueue, setUseBackgroundQueue] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [maxFrames, setMaxFrames] = useState<number>(8);
  const [samplingIntervalSec, setSamplingIntervalSec] = useState<number>(10);

  const loadProjectVideos = useCallback(async () => {
    try {
      const connRes = await fetch('/api/connectors');
      if (connRes.ok) {
        const connData = (await connRes.json()) as { capabilities: RuntimeCapabilitiesSnapshot };
        setCapabilities(connData.capabilities);
      }
    } catch {
      // ignore static preview failure
    }

    if (!user || !activeProjectId) {
      setVideos([]);
      setSelectedVideoId('');
      setAnalyses([]);
      return;
    }

    try {
      const vidRes = await projectVideosApi.list(activeProjectId);
      const list = vidRes.videos ?? [];
      setVideos(list);
      if (list.length > 0) {
        setSelectedVideoId((prev) => (prev && list.some((v) => v.id === prev) ? prev : list[0].id));
      } else {
        setSelectedVideoId('');
        setAnalyses([]);
      }
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Unable to load project video assets.'
      );
    }
  }, [activeProjectId, user]);

  useEffect(() => {
    void loadProjectVideos();
  }, [loadProjectVideos]);

  const loadVideoDetail = useCallback(
    async (videoId: string, q?: string) => {
      if (!user || !videoId) {
        setAnalyses([]);
        return;
      }
      try {
        const res = await projectVideosApi.get(videoId, q);
        const detail = res.video as { analyses?: ContentAnalysisRecord[] };
        setAnalyses(detail.analyses ?? []);
      } catch (err) {
        setErrorMsg(
          err instanceof ApiClientError ? err.message : 'Unable to load video analysis details.'
        );
      }
    },
    [user]
  );

  useEffect(() => {
    if (!selectedVideoId || !user) return;
    const t = setTimeout(() => {
      void loadVideoDetail(selectedVideoId, transcriptQuery);
    }, 150);
    return () => clearTimeout(t);
  }, [loadVideoDetail, selectedVideoId, transcriptQuery, user]);

  // Poll queued project background jobs when active
  useEffect(() => {
    if (
      !activeJob ||
      !activeProjectId ||
      (activeJob.status !== 'queued' && activeJob.status !== 'processing')
    ) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const jobsRes = await projectJobsApi.list(activeProjectId);
        const updated = (jobsRes.jobs ?? []).find((j) => j.id === activeJob.id) ?? null;
        if (updated) {
          setActiveJob(updated);
          if (
            updated.status === 'completed' ||
            updated.status === 'degraded' ||
            updated.status === 'failed'
          ) {
            await loadProjectVideos();
            if (selectedVideoId) {
              await loadVideoDetail(selectedVideoId, transcriptQuery);
            }
          }
        }
      } catch {
        // retry next tick
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [activeJob, activeProjectId, loadProjectVideos, loadVideoDetail, selectedVideoId, transcriptQuery]);

  const handleRegisterUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProjectId) return;
    setErrorMsg(null);
    if (!sourceUrl.trim()) {
      setErrorMsg('Enter a valid public video URL.');
      return;
    }
    if (!userConsent) {
      setErrorMsg('Confirm user consent before ingesting an external video source.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await projectVideosApi.ingest({
        projectId: activeProjectId,
        userConsent: true,
        sourceUrl: sourceUrl.trim(),
        title: titleInput.trim() || undefined
      });
      setVideos((prev) => [res.video, ...prev.filter((v) => v.id !== res.video.id)]);
      setSelectedVideoId(res.video.id);
      setSourceUrl('');
      setTitleInput('');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Failed to register video URL.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUploadFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProjectId) return;
    setErrorMsg(null);
    if (!selectedFile) {
      setErrorMsg('Select an MP4 or MOV file to upload.');
      return;
    }
    if (!userConsent) {
      setErrorMsg('Confirm user consent before uploading media.');
      return;
    }

    setIsSubmitting(true);
    try {
      // Attempt S3 presigned direct upload first; fall back cleanly to inline base64 when local storage is active
      let ingestedVideo: ProjectVideoSummary | null = null;
      try {
        const presign = await storageApi.presign({
          projectId: activeProjectId,
          operation: 'upload',
          filename: selectedFile.name,
          contentType: selectedFile.type || 'video/mp4',
          maxBytes: selectedFile.size + 1024
        });
        const putRes = await fetch(presign.presigned.url, {
          method: 'PUT',
          headers: { 'Content-Type': selectedFile.type || 'video/mp4' },
          body: selectedFile
        });
        if (!putRes.ok) {
          throw new Error(`Direct cloud storage PUT failed (${putRes.status}).`);
        }
        const res = await projectVideosApi.ingest({
          projectId: activeProjectId,
          userConsent: true,
          title: titleInput.trim() || selectedFile.name,
          uploadIntentId: presign.uploadIntentId,
          storageKey: presign.presigned.key
        });
        ingestedVideo = res.video;
      } catch (presignErr) {
        if (
          presignErr instanceof ApiClientError &&
          presignErr.code === 'CLOUD_STORAGE_NOT_CONFIGURED'
        ) {
          if (selectedFile.size > 15 * 1024 * 1024) {
            throw new Error(
              'Files over 15 MB require S3 cloud storage (presigned upload) configuration.'
            );
          }
          const contentBase64 = await readFileAsBase64(selectedFile);
          const res = await projectVideosApi.ingest({
            projectId: activeProjectId,
            userConsent: true,
            title: titleInput.trim() || selectedFile.name,
            contentBase64
          });
          ingestedVideo = res.video;
        } else {
          throw presignErr;
        }
      }

      if (ingestedVideo) {
        setVideos((prev) => [
          ingestedVideo!,
          ...prev.filter((v) => v.id !== ingestedVideo!.id)
        ]);
        setSelectedVideoId(ingestedVideo.id);
        setSelectedFile(null);
        setTitleInput('');
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRunAnalysis = async () => {
    if (!selectedVideoId) return;
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await projectVideosApi.analyze(selectedVideoId, {
        maxFrames,
        samplingIntervalSec,
        async: useBackgroundQueue,
        force: true
      });
      if (res.queued && res.job) {
        setActiveJob(res.job);
      } else {
        await loadProjectVideos();
        await loadVideoDetail(selectedVideoId, transcriptQuery);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Video analysis execution failed.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!user) {
    return (
      <div className="p-10 rounded-2xl border border-[#252525] bg-[#111111] text-center space-y-3">
        <Lock className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h2 className="text-lg font-bold text-[#F5F1E8]">
          Sign In Required for Project Video Intelligence
        </h2>
        <p className="text-xs text-[#9A958D] max-w-md mx-auto">
          Video ingestion, FFmpeg/FFprobe media extraction, transcripts, and scene analyses are isolated in PostgreSQL per authenticated workspace project.
        </p>
      </div>
    );
  }

  const canWrite =
    activeProject && ['OWNER', 'ADMIN', 'ANALYST'].includes(activeProject.effectiveRole);
  const selectedVideo = videos.find((v) => v.id === selectedVideoId) ?? null;
  const latestAnalysis = analyses[0] ?? null;

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 font-sans text-[#F5F1E8]">
      {/* Page Hero */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#3FAF7A] uppercase block">
              PROJECT VIDEO INTELLIGENCE • {activeProject?.name ?? 'NO PROJECT'}
            </span>
            <h1 className="text-3xl font-display font-extrabold text-[#F5F1E8]">
              CONTENT ANALYSIS WORKSPACE
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-2xl">
              Authenticated project media ingestion, S3/local storage pipeline, FFmpeg/FFprobe extraction, transcript search, OCR, scenes, and chapters.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadProjectVideos()}
            className="px-4 py-2 rounded-lg bg-[#111111] hover:bg-[#181818] text-[#F5F1E8] border border-[#252525] text-xs font-mono flex items-center gap-2 self-start md:self-auto"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Refresh Project Videos</span>
          </button>
        </div>

        {capabilities && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 font-mono text-[11px]">
            <div className="p-3 rounded-xl bg-[#111111] border border-[#252525] flex items-center justify-between">
              <span className="text-[#9A958D]">FFprobe / FFmpeg</span>
              <span className={capabilities.mediaProcessing.ffmpegAvailable ? 'text-[#3FAF7A]' : 'text-[#E1C27A]'}>
                {capabilities.mediaProcessing.ffmpegAvailable ? 'READY' : 'UNAVAILABLE'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#111111] border border-[#252525] flex items-center justify-between">
              <span className="text-[#9A958D]">Gemini Multimodal</span>
              <span className={capabilities.ai.geminiConfigured ? 'text-[#3FAF7A]' : 'text-[#E1C27A]'}>
                {capabilities.ai.geminiConfigured ? 'ACTIVE' : 'FALLBACK'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#111111] border border-[#252525] flex items-center justify-between">
              <span className="text-[#9A958D]">Project Assets</span>
              <span className="text-[#F5F1E8] font-bold">{videos.length}</span>
            </div>
            <div className="p-3 rounded-xl bg-[#111111] border border-[#252525] flex items-center justify-between">
              <span className="text-[#9A958D]">Role Access</span>
              <span className="text-[#3FAF7A] font-bold">{activeProject?.effectiveRole ?? 'VIEWER'}</span>
            </div>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-[#351416] border border-[#9E2F2F] text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#C84A4A]" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Ingestion Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={(e) => void handleRegisterUrl(e)}
          className="p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-3 text-xs"
        >
          <h2 className="font-mono font-bold uppercase text-[#C8A45D] flex items-center gap-2">
            <Link2 className="w-4 h-4" />
            <span>Register External Video URL (SSRF-Protected)</span>
          </h2>
          <input
            type="text"
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder="Optional custom title"
            disabled={!canWrite || isSubmitting}
            className="w-full bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
          />
          <div className="flex gap-2">
            <input
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://example.com/media.mp4 or YouTube/Vimeo/Twitch URL"
              disabled={!canWrite || isSubmitting}
              className="flex-1 bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
            />
            <button
              type="submit"
              disabled={!canWrite || isSubmitting}
              className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold"
            >
              Ingest URL
            </button>
          </div>
          <label className="flex items-center gap-2 text-[11px] text-[#9A958D]">
            <input
              type="checkbox"
              checked={userConsent}
              onChange={(e) => setUserConsent(e.target.checked)}
            />
            <span>I confirm authorization and explicit user consent to ingest & analyze this media.</span>
          </label>
        </form>

        <form
          onSubmit={(e) => void handleUploadFile(e)}
          className="p-5 rounded-2xl bg-[#111111] border border-[#252525] space-y-3 text-xs"
        >
          <h2 className="font-mono font-bold uppercase text-[#C8A45D] flex items-center gap-2">
            <Upload className="w-4 h-4" />
            <span>Upload MP4 / MOV Asset (S3 Presigned or Inline)</span>
          </h2>
          <input
            type="file"
            accept="video/mp4,video/quicktime,.mp4,.mov"
            disabled={!canWrite || isSubmitting}
            onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            className="w-full bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-mono text-[#9A958D]">
              {selectedFile ? `${selectedFile.name} (${Math.round(selectedFile.size / 1024)} KB)` : 'MP4/MOV container signature verified server-side'}
            </span>
            <button
              type="submit"
              disabled={!canWrite || isSubmitting || !selectedFile}
              className="px-4 py-2 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold"
            >
              Upload Media
            </button>
          </div>
        </form>
      </div>

      {/* Asset Selector + Analyze Controls */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#252525] pb-4">
          <div className="flex items-center gap-2 text-xs font-mono">
            <Film className="w-4 h-4 text-[#C8A45D]" />
            <select
              value={selectedVideoId}
              onChange={(e) => setSelectedVideoId(e.target.value)}
              disabled={videos.length === 0}
              className="bg-[#161616] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
            >
              {videos.length === 0 ? (
                <option value="">No project videos uploaded yet</option>
              ) : (
                videos.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title} ({v.sourceType} • {v.status})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
            <label className="flex items-center gap-1.5 text-[#9A958D]">
              <span>Frames:</span>
              <input
                type="number"
                min={1}
                max={30}
                value={maxFrames}
                onChange={(e) => setMaxFrames(Number(e.target.value) || 8)}
                className="w-16 bg-[#161616] border border-[#292929] rounded px-2 py-1 text-[#F5F1E8]"
              />
            </label>
            <label className="flex items-center gap-1.5 text-[#9A958D]">
              <span>Step (s):</span>
              <input
                type="number"
                min={2}
                max={60}
                value={samplingIntervalSec}
                onChange={(e) => setSamplingIntervalSec(Number(e.target.value) || 10)}
                className="w-16 bg-[#161616] border border-[#292929] rounded px-2 py-1 text-[#F5F1E8]"
              />
            </label>
            <label className="flex items-center gap-1.5 text-[#9A958D]">
              <input
                type="checkbox"
                checked={useBackgroundQueue}
                onChange={(e) => setUseBackgroundQueue(e.target.checked)}
              />
              <span>Async Worker Queue</span>
            </label>
            <button
              type="button"
              onClick={() => void handleRunAnalysis()}
              disabled={!canWrite || !selectedVideo || isSubmitting}
              className="px-4 py-2 rounded-lg bg-[#3FAF7A] hover:bg-[#4ec58d] disabled:opacity-50 text-[#070707] font-bold flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Analyzing...' : 'Analyze Content'}</span>
            </button>
          </div>
        </div>

        {activeJob && (
          <div className="p-3 rounded-xl bg-[#161616] border border-[#C8A45D]/40 text-xs font-mono flex items-center justify-between">
            <span>
              Background Job {activeJob.id.slice(0, 8)} • Stage: {activeJob.stage}
            </span>
            <span className="text-[#E1C27A] font-bold">{activeJob.status.toUpperCase()}</span>
          </div>
        )}

        {!latestAnalysis ? (
          <div className="py-10 text-center text-xs text-[#9A958D]">
            {selectedVideo
              ? `Asset "${selectedVideo.title}" has not been analyzed yet. Click "Analyze Content" above to extract metadata, transcript, OCR, scenes, and limitations.`
              : 'Ingest a video URL or upload an MP4/MOV file to inspect video intelligence.'}
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <span className="px-2.5 py-1 rounded bg-[#161616] border border-[#252525]">
                Analysis Status:{' '}
                <strong className={latestAnalysis.status === 'degraded' ? 'text-[#E1C27A]' : 'text-[#3FAF7A]'}>
                  {latestAnalysis.status.toUpperCase()}
                </strong>
              </span>
              <span className="text-[#9A958D]">
                Analyzed: {new Date(latestAnalysis.analyzedAt).toLocaleString()}
              </span>
            </div>

            {/* Warnings & Limitations */}
            {(latestAnalysis.warnings.length > 0 || latestAnalysis.limitations.length > 0) && (
              <div className="p-4 rounded-xl bg-[#181412] border border-[#C8A45D]/40 space-y-1 text-xs font-mono">
                <span className="text-[#E1C27A] font-bold block">Pipeline Limitations & Warnings</span>
                {latestAnalysis.warnings.map((w, idx) => (
                  <div key={`w-${idx}`} className="text-[#D4CFC7]">
                    • {w}
                  </div>
                ))}
                {latestAnalysis.limitations.map((l, idx) => (
                  <div key={`l-${idx}`} className="text-[#9A958D]">
                    • {l}
                  </div>
                ))}
              </div>
            )}

            {/* Transcript Search + Timeline */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-mono font-bold uppercase text-[#C8A45D] flex items-center gap-2">
                  <Mic className="w-4 h-4" />
                  <span>Transcript Segments ({latestAnalysis.transcript.length})</span>
                </h3>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#9A958D] absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={transcriptQuery}
                    onChange={(e) => setTranscriptQuery(e.target.value)}
                    placeholder="Filter transcript keywords..."
                    className="bg-[#161616] border border-[#292929] rounded-lg pl-8 pr-3 py-1 text-xs"
                  />
                </div>
              </div>
              {latestAnalysis.transcript.length === 0 ? (
                <p className="text-xs text-[#9A958D]">No speech transcript segments extracted.</p>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {latestAnalysis.transcript.map((seg) => (
                    <div
                      key={seg.id}
                      className="p-2.5 rounded-lg bg-[#161616] border border-[#252525] text-xs flex gap-3"
                    >
                      <span className="font-mono text-[#C8A45D] shrink-0">
                        [{formatSec(seg.startSec)}–{formatSec(seg.endSec)}]
                      </span>
                      <span>{seg.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Scenes, OCR & Visual Detections */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
                <span className="font-mono font-bold text-[#C8A45D] flex items-center gap-1.5">
                  <Layers className="w-4 h-4" />
                  <span>Scenes & Chapters ({latestAnalysis.scenes.length} / {latestAnalysis.chapters.length})</span>
                </span>
                {latestAnalysis.scenes.length === 0 ? (
                  <p className="text-[#9A958D]">No scene detections recorded.</p>
                ) : (
                  latestAnalysis.scenes.slice(0, 6).map((sc) => (
                    <div key={sc.id} className="p-2 rounded bg-[#111111] border border-[#252525]">
                      <div className="font-semibold">
                        [{formatSec(sc.startSec)}] {sc.title}
                      </div>
                      <div className="text-[11px] text-[#9A958D]">{sc.description}</div>
                    </div>
                  ))
                )}
              </div>

              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
                <span className="font-mono font-bold text-[#3FAF7A] flex items-center gap-1.5">
                  <Eye className="w-4 h-4" />
                  <span>OCR & Visual Findings ({latestAnalysis.ocrDetections.length} / {latestAnalysis.visualFindings.length})</span>
                </span>
                {latestAnalysis.ocrDetections.length === 0 && latestAnalysis.visualFindings.length === 0 ? (
                  <p className="text-[#9A958D]">No OCR or visual object detections recorded.</p>
                ) : (
                  <>
                    {latestAnalysis.ocrDetections.slice(0, 4).map((o) => (
                      <div key={o.id} className="p-2 rounded bg-[#111111] border border-[#252525] font-mono text-[11px]">
                        <FileText className="w-3 h-3 inline mr-1 text-[#C8A45D]" />
                        [{formatSec(o.timestampSec)}] OCR: {o.text}
                      </div>
                    ))}
                    {latestAnalysis.visualFindings.slice(0, 4).map((vf) => (
                      <div key={vf.id} className="p-2 rounded bg-[#111111] border border-[#252525] font-mono text-[11px]">
                        [{formatSec(vf.timestampSec)}] {vf.label}: {vf.details}
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
