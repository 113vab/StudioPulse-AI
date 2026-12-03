import React, { useEffect, useState } from 'react';
import type {
  AnalysisJobRecord,
  ContentAnalysisRecord,
  RuntimeCapabilitiesSnapshot,
  VideoAssetRecord
} from '../../types/video';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Film,
  Layers,
  Link2,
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

export const ContentAnalysisPage: React.FC = () => {
  const [capabilities, setCapabilities] = useState<RuntimeCapabilitiesSnapshot | null>(null);
  const [videos, setVideos] = useState<VideoAssetRecord[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string>('');
  const [analysis, setAnalysis] = useState<ContentAnalysisRecord | null>(null);
  const [activeJob, setActiveJob] = useState<AnalysisJobRecord | null>(null);

  // Source input state
  const [sourceUrl, setSourceUrl] = useState('');
  const [userConsent, setUserConsent] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filter / highlight state
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [highlightedEvidenceId, setHighlightedEvidenceId] = useState<string | null>(null);
  const [maxFrames, setMaxFrames] = useState<number>(8);
  const [samplingIntervalSec, setSamplingIntervalSec] = useState<number>(10);

  const loadCatalogAndVideos = async () => {
    try {
      const [connRes, vidRes] = await Promise.all([fetch('/api/connectors'), fetch('/api/videos')]);
      if (connRes.ok) {
        const connData = (await connRes.json()) as { capabilities: RuntimeCapabilitiesSnapshot };
        setCapabilities(connData.capabilities);
      }
      if (vidRes.ok) {
        const vidData = (await vidRes.json()) as { videos: VideoAssetRecord[] };
        const list = vidData.videos || [];
        setVideos(list);
        if (list.length > 0) {
          setSelectedVideoId((prev) => prev || list[0].id);
        }
      }
    } catch {
      // Backend unavailable in static preview
    }
  };

  const loadAnalysisForVideo = async (videoId: string) => {
    if (!videoId) return;
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(videoId)}/analysis`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        video: VideoAssetRecord;
        latestJob: AnalysisJobRecord | null;
        analysis: ContentAnalysisRecord | null;
      };
      setAnalysis(data.analysis);
      setActiveJob(data.latestJob);
      setVideos((prev) =>
        prev.some((v) => v.id === data.video.id)
          ? prev.map((v) => (v.id === data.video.id ? data.video : v))
          : [data.video, ...prev]
      );
    } catch {
      // Ignore transient fetch error
    }
  };

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const [connRes, vidRes] = await Promise.all([fetch('/api/connectors'), fetch('/api/videos')]);
        if (!active) return;
        if (connRes.ok) {
          const connData = (await connRes.json()) as { capabilities: RuntimeCapabilitiesSnapshot };
          if (active) setCapabilities(connData.capabilities);
        }
        if (vidRes.ok) {
          const vidData = (await vidRes.json()) as { videos: VideoAssetRecord[] };
          const list = vidData.videos || [];
          if (active) {
            setVideos(list);
            if (list.length > 0) {
              setSelectedVideoId((prev) => prev || list[0].id);
            }
          }
        }
      } catch {
        // Backend unavailable in static preview
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const syncSelected = async () => {
      if (!selectedVideoId) {
        if (active) {
          setAnalysis(null);
          setActiveJob(null);
        }
        return;
      }
      try {
        const res = await fetch(`/api/videos/${encodeURIComponent(selectedVideoId)}/analysis`);
        if (!res.ok || !active) return;
        const data = (await res.json()) as {
          video: VideoAssetRecord;
          latestJob: AnalysisJobRecord | null;
          analysis: ContentAnalysisRecord | null;
        };
        if (active) {
          setAnalysis(data.analysis);
          setActiveJob(data.latestJob);
        }
      } catch {
        // Ignore transient fetch error
      }
    };
    void syncSelected();
    return () => {
      active = false;
    };
  }, [selectedVideoId]);

  // Poll active job while queued or processing
  useEffect(() => {
    if (!activeJob || (activeJob.status !== 'queued' && activeJob.status !== 'processing')) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { job: AnalysisJobRecord };
        setActiveJob(data.job);
        if (
          data.job.status === 'completed' ||
          data.job.status === 'degraded' ||
          data.job.status === 'failed'
        ) {
          await loadAnalysisForVideo(data.job.videoId);
        }
      } catch {
        // Retry next tick
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [activeJob]);

  const handleRegisterUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!sourceUrl.trim()) {
      setErrorMsg('Enter a valid public video URL.');
      return;
    }
    if (!userConsent) {
      setErrorMsg('Confirm user consent before registering or inspecting an external source.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: sourceUrl.trim(), userConsent: true })
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data?.error?.message || 'Failed to register video source.');
        return;
      }
      const created = data.video as VideoAssetRecord;
      setVideos((prev) => [created, ...prev.filter((v) => v.id !== created.id)]);
      setSelectedVideoId(created.id);
      setSourceUrl('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error registering video.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUploadFile = async (e: React.FormEvent) => {
    e.preventDefault();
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
      const form = new FormData();
      form.set('userConsent', 'true');
      form.set('file', selectedFile);
      const res = await fetch('/api/videos/upload', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data?.error?.message || 'Upload validation failed.');
        return;
      }
      const created = data.video as VideoAssetRecord;
      setVideos((prev) => [created, ...prev.filter((v) => v.id !== created.id)]);
      setSelectedVideoId(created.id);
      setSelectedFile(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload request failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRunAnalysis = async () => {
    if (!selectedVideoId) return;
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/videos/${encodeURIComponent(selectedVideoId)}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          analysisMode: 'full',
          maxFrames,
          samplingIntervalSec,
          includeAudio: true,
          includeScenes: true,
          includeTranscription: true,
          includeOcr: true,
          includeVisualDetection: true,
          includeChapters: true,
          force: true
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data?.error?.message || 'Failed to enqueue content analysis job.');
        return;
      }
      setActiveJob(data.job as AnalysisJobRecord);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start analysis.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const selectedVideo = videos.find((v) => v.id === selectedVideoId) || null;
  const filteredTranscript = (analysis?.transcript || []).filter(
    (t) =>
      !transcriptQuery.trim() ||
      t.text.toLowerCase().includes(transcriptQuery.toLowerCase()) ||
      (t.speaker && t.speaker.toLowerCase().includes(transcriptQuery.toLowerCase()))
  );

  const renderStatusPill = (status: string) => {
    const isOk = status === 'completed';
    const isUnavailable = status === 'unavailable' || status === 'failed';
    return (
      <span
        className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border uppercase ${
          isOk
            ? 'bg-[#0F1E16] text-[#3FAF7A] border-[#3FAF7A]/40'
            : isUnavailable
            ? 'bg-[#351416] text-[#C84A4A] border-[#9E2F2F]/40'
            : 'bg-[#181412] text-[#E1C27A] border-[#C8A45D]/40'
        }`}
      >
        {status.replace(/_/g, ' ')}
      </span>
    );
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Page Hero */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#3FAF7A]"></div>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              CONTENT INTELLIGENCE ENGINE • PHASE 4
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              CONTENT ANALYSIS WORKSPACE
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-2xl">
              Timestamped speech transcription, OCR, object/activity findings, scene timelines, chapters, and evidence-grounded AI synthesis.
            </p>
          </div>
          <button
            onClick={() => void loadCatalogAndVideos()}
            className="px-4 py-2 rounded-lg bg-[#111111] hover:bg-[#181818] text-[#F5F1E8] border border-[#252525] text-xs font-mono flex items-center gap-2 self-start md:self-auto"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Refresh Status</span>
          </button>
        </div>

        {/* Runtime Capability Strip */}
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
              <span className="text-[#9A958D]">Registered Assets</span>
              <span className="text-[#F5F1E8] font-bold">{videos.length}</span>
            </div>
            <div className="p-3 rounded-xl bg-[#111111] border border-[#252525] flex items-center justify-between">
              <span className="text-[#9A958D]">SSRF / Signature</span>
              <span className="text-[#3FAF7A]">ENFORCED</span>
            </div>
          </div>
        )}
      </div>

      {/* Source Registration / Upload + Asset Selector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-5">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
              <Film className="w-4 h-4 text-[#C8A45D]" />
              <span>Register Source or Upload Media</span>
            </h2>
            <label className="flex items-center gap-2 text-xs text-[#9A958D] cursor-pointer">
              <input
                type="checkbox"
                checked={userConsent}
                onChange={(e) => setUserConsent(e.target.checked)}
                className="accent-[#C8A45D]"
              />
              <span>Confirm authorized consent</span>
            </label>
          </div>

          <form onSubmit={handleRegisterUrl} className="flex flex-col sm:flex-row gap-2">
            <input
              type="url"
              placeholder="https://youtube.com/watch?v=... or public MP4/HLS URL"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              className="flex-1 bg-[#161616] text-[#F5F1E8] text-xs px-3 py-2.5 rounded-lg border border-[#252525] focus:border-[#C8A45D] focus:outline-none placeholder-[#6F6A63]"
            />
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-semibold text-xs transition"
            >
              Register URL
            </button>
          </form>

          <form onSubmit={handleUploadFile} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-[#252525]">
            <input
              type="file"
              accept=".mp4,.m4v,.mov,video/mp4,video/quicktime"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="flex-1 text-xs text-[#9A958D] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-[#252525] file:bg-[#161616] file:text-[#F5F1E8] file:text-xs"
            />
            <button
              type="submit"
              disabled={isSubmitting || !selectedFile}
              className="px-4 py-2 rounded-lg bg-[#161616] hover:bg-[#1E1E1E] disabled:opacity-50 text-[#F5F1E8] border border-[#252525] font-semibold text-xs flex items-center justify-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5 text-[#C8A45D]" />
              <span>Upload MP4 / MOV</span>
            </button>
          </form>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-[#351416] border border-[#9E2F2F]/50 text-xs text-[#F5F1E8] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#C84A4A] shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Active Asset & Analyze Controls */}
        <div className="lg:col-span-5 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
              <Sparkles className="w-4 h-4 text-[#C8A45D]" />
              <span>Analyze Registered Asset</span>
            </h2>

            <select
              value={selectedVideoId}
              onChange={(e) => setSelectedVideoId(e.target.value)}
              className="w-full bg-[#161616] text-[#F5F1E8] text-xs px-3 py-2.5 rounded-lg border border-[#252525] focus:border-[#C8A45D] focus:outline-none"
            >
              <option value="">Select a registered video asset...</option>
              {videos.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title} ({v.sourceType})
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-3 text-xs font-mono">
              <label className="space-y-1">
                <span className="text-[10px] text-[#9A958D] block">Sampling (sec)</span>
                <input
                  type="number"
                  min={2}
                  max={60}
                  value={samplingIntervalSec}
                  onChange={(e) => setSamplingIntervalSec(Number(e.target.value))}
                  className="w-full bg-[#161616] border border-[#252525] rounded-lg px-2.5 py-1.5 text-[#F5F1E8]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-[#9A958D] block">Max Frames (1-12)</span>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={maxFrames}
                  onChange={(e) => setMaxFrames(Number(e.target.value))}
                  className="w-full bg-[#161616] border border-[#252525] rounded-lg px-2.5 py-1.5 text-[#F5F1E8]"
                />
              </label>
            </div>
          </div>

          <button
            onClick={handleRunAnalysis}
            disabled={!selectedVideoId || isSubmitting}
            className="w-full py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-40 text-[#070707] font-semibold text-xs transition"
          >
            Run Content Intelligence Pipeline
          </button>
        </div>
      </div>

      {/* Job Progress Bar */}
      {activeJob && (
        <div className="p-4 rounded-xl bg-[#111111] border border-[#252525] space-y-2 font-mono text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#F5F1E8]">
              Job <strong className="text-[#C8A45D]">{activeJob.id}</strong> • Stage:{' '}
              <span className="text-[#E1C27A]">{activeJob.stage}</span>
            </span>
            {renderStatusPill(activeJob.status)}
          </div>
          <div className="w-full h-2 rounded-full bg-[#161616] overflow-hidden">
            <div
              className="h-full bg-[#C8A45D] transition-all duration-300"
              style={{ width: `${activeJob.progressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Selected Video Overview */}
      {selectedVideo && (
        <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#252525] pb-3">
            <div>
              <span className="text-[10px] font-mono text-[#C8A45D] uppercase">1. VIDEO OVERVIEW</span>
              <h2 className="text-lg font-bold text-[#F5F1E8]">{selectedVideo.title}</h2>
            </div>
            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="px-2.5 py-1 rounded bg-[#161616] border border-[#252525] text-[#E1C27A]">
                {selectedVideo.sourceType}
              </span>
              {renderStatusPill(selectedVideo.status)}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[10px] text-[#9A958D] block">Duration</span>
              <span className="font-bold text-[#F5F1E8]">
                {selectedVideo.probedMetadata?.durationSec ??
                selectedVideo.inspection.metadata?.durationSec
                  ? `${selectedVideo.probedMetadata?.durationSec ?? selectedVideo.inspection.metadata?.durationSec}s`
                  : 'Unavailable'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[10px] text-[#9A958D] block">Resolution</span>
              <span className="font-bold text-[#F5F1E8]">
                {selectedVideo.probedMetadata?.videoStreams[0]?.resolution ||
                  selectedVideo.inspection.metadata?.resolution ||
                  'Unavailable'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[10px] text-[#9A958D] block">Video Codec</span>
              <span className="font-bold text-[#F5F1E8]">
                {selectedVideo.probedMetadata?.videoStreams[0]?.codec ||
                  selectedVideo.inspection.metadata?.codec ||
                  'Unavailable'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[10px] text-[#9A958D] block">File / Bitrate</span>
              <span className="font-bold text-[#F5F1E8]">
                {selectedVideo.probedMetadata?.bitrateKbps
                  ? `${selectedVideo.probedMetadata.bitrateKbps} kbps`
                  : selectedVideo.uploadInfo
                  ? `${Math.round(selectedVideo.uploadInfo.sizeBytes / 1024)} KB`
                  : 'Unavailable'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Analysis Results Sections */}
      {analysis && (
        <div className="space-y-6">
          {/* Capability & Limitations Disclosure */}
          <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252525] pb-3">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#C8A45D]" />
                <span>2. ENGINE CAPABILITIES & UNAVAILABLE FEATURES</span>
              </h3>
              {renderStatusPill(analysis.status)}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
              <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                <span className="text-[10px] text-[#9A958D] block">Speech Transcription</span>
                {renderStatusPill(analysis.capabilities.speechStatus)}
              </div>
              <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                <span className="text-[10px] text-[#9A958D] block">Frame OCR</span>
                {renderStatusPill(analysis.capabilities.ocrStatus)}
              </div>
              <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                <span className="text-[10px] text-[#9A958D] block">Visual Detection</span>
                {renderStatusPill(analysis.capabilities.visualDetectionStatus)}
              </div>
              <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1">
                <span className="text-[10px] text-[#9A958D] block">Synthesis Mode</span>
                {renderStatusPill(analysis.capabilities.synthesisStatus)}
              </div>
            </div>

            {analysis.limitations.length > 0 && (
              <div className="p-4 rounded-xl bg-[#181412] border border-[#C8A45D]/30 space-y-1.5 text-xs">
                <span className="text-[10px] font-mono font-bold text-[#E1C27A] uppercase block">
                  Disclosed Limitations & Unavailable Capabilities
                </span>
                <ul className="list-disc pl-4 space-y-1 text-[#9A958D]">
                  {analysis.limitations.map((lim, i) => (
                    <li key={i}>{lim}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* 3. AI-Generated Summary (Observed vs Interpretation vs Unknowns) */}
          <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252525] pb-3">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#C8A45D]" />
                <span>3. EVIDENCE-GROUNDED SUMMARY</span>
              </h3>
              <span className="text-[10px] font-mono text-[#9A958D]">
                {analysis.synthesis.modelUsed}
              </span>
            </div>

            <p className="text-xs sm:text-sm text-[#F5F1E8] leading-relaxed bg-[#161616] p-4 rounded-xl border border-[#252525]">
              {analysis.synthesis.overviewSummary}
            </p>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
                <span className="text-[10px] font-mono font-bold text-[#3FAF7A] uppercase block">
                  Observed Findings
                </span>
                {analysis.synthesis.observedFindings.length === 0 ? (
                  <p className="text-[#6F6A63]">No observed findings recorded.</p>
                ) : (
                  <div className="space-y-2">
                    {analysis.synthesis.observedFindings.map((item, idx) => (
                      <div key={idx} className="space-y-1">
                        <p className="text-[#F5F1E8]">{item.statement}</p>
                        <div className="flex flex-wrap gap-1">
                          {item.evidenceRefIds.map((id) => (
                            <button
                              key={id}
                              onClick={() => setHighlightedEvidenceId(id)}
                              className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#181412] text-[#C8A45D] border border-[#C8A45D]/30"
                            >
                              {id}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
                <span className="text-[10px] font-mono font-bold text-[#E1C27A] uppercase block">
                  Analytical Interpretations
                </span>
                {analysis.synthesis.interpretations.length === 0 ? (
                  <p className="text-[#6F6A63]">No model interpretations generated.</p>
                ) : (
                  <div className="space-y-2">
                    {analysis.synthesis.interpretations.map((item, idx) => (
                      <div key={idx} className="space-y-1">
                        <p className="text-[#F5F1E8]">{item.statement}</p>
                        <p className="text-[10px] text-[#9A958D]">
                          Confidence: {item.confidence} • {item.uncertainty}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
                <span className="text-[10px] font-mono font-bold text-[#C84A4A] uppercase block">
                  Unknowns & Gaps
                </span>
                {analysis.synthesis.unknowns.length === 0 ? (
                  <p className="text-[#6F6A63]">None reported.</p>
                ) : (
                  <ul className="list-disc pl-4 space-y-1 text-[#9A958D]">
                    {analysis.synthesis.unknowns.map((u, idx) => (
                      <li key={idx}>{u}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>

          {/* 4. Transcript + 5. Scene Timeline & Chapters */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Timestamped Transcript */}
            <div className="lg:col-span-6 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <div className="flex items-center justify-between border-b border-[#252525] pb-3">
                <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                  <Mic className="w-4 h-4 text-[#C8A45D]" />
                  <span>4. TIMESTAMPED TRANSCRIPT</span>
                </h3>
                <div className="relative w-44">
                  <input
                    type="text"
                    placeholder="Filter transcript..."
                    value={transcriptQuery}
                    onChange={(e) => setTranscriptQuery(e.target.value)}
                    className="w-full bg-[#161616] text-xs pl-7 pr-2 py-1 rounded-lg border border-[#252525] focus:border-[#C8A45D] focus:outline-none"
                  />
                  <Search className="w-3 h-3 text-[#9A958D] absolute left-2 top-2" />
                </div>
              </div>

              {filteredTranscript.length === 0 ? (
                <p className="text-xs text-[#9A958D] py-4">
                  No transcript segments available ({analysis.capabilities.speechStatus.replace(/_/g, ' ')}).
                </p>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {filteredTranscript.map((seg) => (
                    <div
                      key={seg.id}
                      className="p-3 rounded-xl bg-[#161616] border border-[#252525] text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] text-[#C8A45D]">
                        <span>
                          {formatSec(seg.startSec)} – {formatSec(seg.endSec)}
                          {seg.speaker ? ` • ${seg.speaker}` : ''}
                        </span>
                        <button
                          onClick={() => setHighlightedEvidenceId(seg.evidenceRefId)}
                          className="hover:underline"
                        >
                          {seg.evidenceRefId}
                        </button>
                      </div>
                      <p className="text-[#F5F1E8] leading-relaxed">{seg.text}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Scene Timeline & Chapters */}
            <div className="lg:col-span-6 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
                <Layers className="w-4 h-4 text-[#C8A45D]" />
                <span>5. SCENE TIMELINE & CHAPTERS</span>
              </h3>

              <div className="space-y-3 max-h-80 overflow-y-auto pr-1 text-xs">
                {analysis.chapters.length > 0 && (
                  <div className="space-y-2">
                    <span className="text-[10px] font-mono text-[#E1C27A] uppercase block">
                      Generated Chapters ({analysis.chapters.length})
                    </span>
                    {analysis.chapters.map((ch) => (
                      <div
                        key={ch.id}
                        className="p-3 rounded-xl bg-[#181412] border border-[#C8A45D]/30 space-y-1"
                      >
                        <div className="flex items-center justify-between font-mono text-[10px] text-[#C8A45D]">
                          <span className="font-bold">{ch.title}</span>
                          <span>
                            {formatSec(ch.startSec)} – {formatSec(ch.endSec)}
                          </span>
                        </div>
                        <p className="text-[#9A958D]">{ch.description}</p>
                      </div>
                    ))}
                  </div>
                )}

                {analysis.scenes.length > 0 ? (
                  <div className="space-y-2">
                    <span className="text-[10px] font-mono text-[#9A958D] uppercase block">
                      Scene Boundaries ({analysis.scenes.length})
                    </span>
                    {analysis.scenes.map((sc) => (
                      <div
                        key={sc.id}
                        className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1"
                      >
                        <div className="flex items-center justify-between font-mono text-[10px] text-[#E1C27A]">
                          <span>{sc.title}</span>
                          <span>
                            {formatSec(sc.startSec)} – {formatSec(sc.endSec)}
                          </span>
                        </div>
                        <p className="text-[#F5F1E8]">{sc.description}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[#9A958D]">No scene boundaries detected.</p>
                )}
              </div>
            </div>
          </div>

          {/* 6. Important Moments + Timestamped Summaries */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
                <CheckCircle2 className="w-4 h-4 text-[#C8A45D]" />
                <span>6. IMPORTANT MOMENTS</span>
              </h3>
              {analysis.importantMoments.length === 0 ? (
                <p className="text-xs text-[#9A958D]">No key moments detected from available evidence.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {analysis.importantMoments.map((m) => (
                    <div
                      key={m.id}
                      className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px]">
                        <span className="text-[#C8A45D] font-bold">{formatSec(m.timestampSec)}</span>
                        <span className="text-[#9A958D] uppercase">{m.category.replace(/_/g, ' ')}</span>
                      </div>
                      <div className="font-semibold text-[#F5F1E8]">{m.title}</div>
                      <p className="text-[#9A958D]">{m.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
                <Clock className="w-4 h-4 text-[#C8A45D]" />
                <span>7. TIMESTAMPED SUMMARIES</span>
              </h3>
              {analysis.timestampedSummaries.length === 0 ? (
                <p className="text-xs text-[#9A958D]">No timeline summaries available.</p>
              ) : (
                <div className="space-y-2 text-xs max-h-72 overflow-y-auto pr-1">
                  {analysis.timestampedSummaries.map((s) => (
                    <div
                      key={s.id}
                      className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1"
                    >
                      <span className="font-mono text-[10px] text-[#E1C27A] block">
                        {formatSec(s.startSec)} – {formatSec(s.endSec)}
                      </span>
                      <p className="text-[#F5F1E8]">{s.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 8. OCR Findings & Object/Activity Findings */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
                <FileText className="w-4 h-4 text-[#C8A45D]" />
                <span>8. OCR TEXT FINDINGS</span>
              </h3>
              {analysis.ocrDetections.length === 0 ? (
                <p className="text-xs text-[#9A958D]">
                  No OCR text detected ({analysis.capabilities.ocrStatus.replace(/_/g, ' ')}).
                </p>
              ) : (
                <div className="space-y-2 text-xs max-h-72 overflow-y-auto pr-1">
                  {analysis.ocrDetections.map((o) => (
                    <div
                      key={o.id}
                      className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] text-[#C8A45D]">
                        <span>
                          {formatSec(o.timestampSec)} • Frame {o.frameArtifactId}
                        </span>
                        <button
                          onClick={() => setHighlightedEvidenceId(o.evidenceRefId)}
                          className="hover:underline"
                        >
                          {o.evidenceRefId}
                        </button>
                      </div>
                      <p className="text-[#F5F1E8] font-mono">{o.text}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
                <Eye className="w-4 h-4 text-[#C8A45D]" />
                <span>9. OBJECT & ACTIVITY FINDINGS</span>
              </h3>
              {analysis.visualFindings.length === 0 ? (
                <p className="text-xs text-[#9A958D]">
                  No object/activity detections ({analysis.capabilities.visualDetectionStatus.replace(/_/g, ' ')}).
                </p>
              ) : (
                <div className="space-y-2 text-xs max-h-72 overflow-y-auto pr-1">
                  {analysis.visualFindings.map((vf) => (
                    <div
                      key={vf.id}
                      className="p-3 rounded-xl bg-[#161616] border border-[#252525] space-y-1"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px]">
                        <span className="text-[#E1C27A]">
                          {formatSec(vf.timestampSec)} • {vf.category.toUpperCase()}
                        </span>
                        <button
                          onClick={() => setHighlightedEvidenceId(vf.evidenceRefId)}
                          className="text-[#C8A45D] hover:underline"
                        >
                          {vf.evidenceRefId}
                        </button>
                      </div>
                      <div className="font-semibold text-[#F5F1E8]">{vf.label}</div>
                      <p className="text-[#9A958D]">{vf.details}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 10. Evidence References */}
          <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
            <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
              <Link2 className="w-4 h-4 text-[#C8A45D]" />
              <span>10. EVIDENCE REFERENCES ({analysis.evidenceReferences.length})</span>
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              {analysis.evidenceReferences.map((ev) => (
                <div
                  key={ev.id}
                  className={`p-3 rounded-xl border space-y-1 transition ${
                    highlightedEvidenceId === ev.id
                      ? 'bg-[#181412] border-[#C8A45D]'
                      : 'bg-[#161616] border-[#252525]'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span className="text-[#C8A45D] font-bold">{ev.id}</span>
                    <span className="text-[#9A958D]">{ev.kind}</span>
                  </div>
                  <div className="text-[#F5F1E8] font-medium">{ev.label}</div>
                  {ev.storageKey && (
                    <div className="text-[10px] font-mono text-[#9A958D] truncate">
                      Artifact: {ev.storageKey}
                    </div>
                  )}
                  {ev.excerpt && <p className="text-[11px] text-[#9A958D] line-clamp-2">{ev.excerpt}</p>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
