import React, { useEffect, useRef, useState } from 'react';
import { createPlaybackAdapter } from '../../lib/playback/adapters';
import { getTelemetryCapabilities } from '../../lib/playback/capabilities';
import type {
  ClientPlaybackEventInput,
  MetricCalculationDetail,
  PlaybackSessionRecord,
  SessionQoEReport
} from '../../types/qoe';
import type { VideoAssetRecord, VideoSourceType } from '../../types/video';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Film,
  Info,
  Play,
  Radio,
  RefreshCw,
  ShieldCheck,
  Square
} from 'lucide-react';

function formatMs(ms: number | null): string {
  if (ms === null) return 'Unavailable';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export const StreamingMonitorPage: React.FC = () => {
  const [videos, setVideos] = useState<VideoAssetRecord[]>([]);
  const [sourceType, setSourceType] = useState<VideoSourceType>('local_upload');
  const [selectedVideoId, setSelectedVideoId] = useState<string>('');
  const [mediaUrl, setMediaUrl] = useState<string>('');
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState<string>('');
  const [userConsent, setUserConsent] = useState<boolean>(false);

  const [session, setSession] = useState<PlaybackSessionRecord | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<ClientPlaybackEventInput[]>([]);
  const [report, setReport] = useState<SessionQoEReport | null>(null);
  const [highlightedEventIds, setHighlightedEventIds] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingEventsRef = useRef<ClientPlaybackEventInput[]>([]);
  const sessionIdRef = useRef<string | null>(null);
  const sessionTokenRef = useRef<string | null>(null);

  useEffect(() => {
    sessionIdRef.current = session?.id ?? null;
    sessionTokenRef.current = sessionToken;
  }, [session, sessionToken]);

  useEffect(() => {
    let active = true;
    const loadVideos = async () => {
      try {
        const res = await fetch('/api/videos');
        if (!res.ok || !active) return;
        const data = (await res.json()) as { videos: VideoAssetRecord[] };
        if (active) setVideos(data.videos || []);
      } catch {
        // Offline / preview fallback
      }
    };
    void loadVideos();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (localObjectUrl) {
        URL.revokeObjectURL(localObjectUrl);
      }
    };
  }, [localObjectUrl]);

  const flushEvents = async (sid?: string, tok?: string) => {
    const targetId = sid ?? sessionIdRef.current;
    const targetToken = tok ?? sessionTokenRef.current;
    if (!targetId || !targetToken || pendingEventsRef.current.length === 0) return;

    const batch = pendingEventsRef.current.splice(0, 50);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(targetId)}/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': targetToken
        },
        body: JSON.stringify({ events: batch })
      });
      if (res.ok) {
        const data = (await res.json()) as { session: PlaybackSessionRecord };
        setSession(data.session);
      }
    } catch {
      // Re-queue on transient failure
      pendingEventsRef.current.unshift(...batch);
    }
  };

  const fetchReport = async (sid?: string, tok?: string) => {
    const targetId = sid ?? sessionIdRef.current;
    const targetToken = tok ?? sessionTokenRef.current;
    if (!targetId || !targetToken) return;
    await flushEvents(targetId, targetToken);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(targetId)}/report`, {
        headers: { 'X-Session-Token': targetToken }
      });
      if (!res.ok) return;
      const data = (await res.json()) as { report: SessionQoEReport };
      setReport(data.report);
      setSession(data.report.session);
    } catch {
      // Ignore transient error
    }
  };

  // Attach PlaybackTelemetryAdapter to HTML5 / StudioPulse Local Player when active
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!session || session.status !== 'active' || !videoEl) return;
    if (
      session.sourceType !== 'local_upload' &&
      session.sourceType !== 'html5' &&
      session.sourceType !== 'cloud_storage'
    ) {
      return;
    }

    const adapter = createPlaybackAdapter(session.sourceType);
    const detach = adapter.attach(videoEl, (event) => {
      pendingEventsRef.current.push(event);
      setLiveEvents((prev) => [...prev.slice(-99), event]);
    });

    const interval = setInterval(() => {
      void flushEvents();
    }, 3000);

    return () => {
      detach();
      clearInterval(interval);
    };
  }, [session]);

  const handleSelectLocalFile = (file: File | null) => {
    if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    if (!file) {
      setLocalObjectUrl(null);
      setLocalFileName('');
      return;
    }
    setLocalObjectUrl(URL.createObjectURL(file));
    setLocalFileName(file.name);
    setSourceType('local_upload');
  };

  const handleStartSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!userConsent) {
      setErrorMsg('Confirm user consent before starting playback telemetry monitoring.');
      return;
    }

    setIsBusy(true);
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: selectedVideoId || undefined,
          sourceType,
          sourceUrl: mediaUrl.trim() || undefined,
          title: localFileName || mediaUrl.trim() || undefined,
          userConsent: true
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data?.error?.message || 'Unable to start playback session.');
        return;
      }

      pendingEventsRef.current = [];
      setLiveEvents([]);
      setReport(null);
      setSession(data.session as PlaybackSessionRecord);
      setSessionToken(data.sessionToken as string);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error starting session.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleEndSession = async () => {
    if (!session || !sessionToken) return;
    setIsBusy(true);
    try {
      await flushEvents(session.id, sessionToken);
      const res = await fetch(`/api/sessions/${encodeURIComponent(session.id)}/end`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': sessionToken
        },
        body: JSON.stringify({ status: 'ended' })
      });
      if (res.ok) {
        const data = (await res.json()) as { session: PlaybackSessionRecord };
        setSession(data.session);
      }
      await fetchReport(session.id, sessionToken);
    } finally {
      setIsBusy(false);
    }
  };

  const activeCapabilities = session?.telemetryCapabilities ?? getTelemetryCapabilities(sourceType);

  const renderMetricCard = (label: string, detail: MetricCalculationDetail, formatter?: (v: number | null) => string) => {
    const formatted =
      detail.value === null
        ? 'Unavailable'
        : formatter
        ? formatter(detail.value)
        : `${detail.value} ${detail.unit}`;

    return (
      <div
        onClick={() => setHighlightedEventIds(detail.evidenceEventIds)}
        className="p-4 rounded-xl bg-[#161616] border border-[#252525] hover:border-[#C8A45D]/50 transition cursor-pointer space-y-1.5"
      >
        <div className="flex items-center justify-between text-[10px] font-mono">
          <span className="text-[#9A958D] uppercase">{label}</span>
          <span
            className={
              detail.status === 'measured'
                ? 'text-[#3FAF7A]'
                : detail.status === 'not_applicable'
                ? 'text-[#E1C27A]'
                : 'text-[#C84A4A]'
            }
          >
            {detail.status.toUpperCase()}
          </span>
        </div>
        <div className="text-xl font-mono font-extrabold text-[#F5F1E8]">{formatted}</div>
        <div className="text-[10px] font-mono text-[#6F6A63] truncate" title={detail.formula}>
          {detail.formula}
        </div>
        {detail.missingReason && (
          <p className="text-[10px] text-[#9A958D] leading-snug">{detail.missingReason}</p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-8 animate-in fade-in duration-200 pb-16 select-none font-sans text-[#F5F1E8]">
      {/* Hero */}
      <div className="p-6 sm:p-8 rounded-2xl border border-[#252525] bg-[#0C0C0C] relative overflow-hidden space-y-4 shadow-2xl">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#8D6B32] to-[#9E2F2F]"></div>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase block">
              STREAMING QOE INTELLIGENCE ENGINE • PHASE 5
            </span>
            <h1 className="text-3xl sm:text-4xl font-display font-extrabold text-[#F5F1E8] tracking-tight">
              STREAMING MONITOR
            </h1>
            <p className="text-xs sm:text-sm text-[#9A958D] max-w-2xl">
              Source-aware playback instrumentation, buffering incident detection, and evidence-linked session QoE reports.
            </p>
          </div>
          <div className="px-3 py-2 rounded-xl bg-[#111111] border border-[#252525] text-[11px] font-mono text-[#E1C27A] flex items-center gap-2 self-start md:self-auto">
            <ShieldCheck className="w-4 h-4 text-[#C8A45D]" />
            <span>Separate from Official ITU-T P.1203 MOS</span>
          </div>
        </div>
      </div>

      {/* Session Setup & Player */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={handleStartSession}
          className="lg:col-span-5 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4"
        >
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#C8A45D]" />
              <span>Configure Monitored Session</span>
            </h2>
            {session && (
              <span
                className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border uppercase ${
                  session.status === 'active'
                    ? 'bg-[#0F1E16] text-[#3FAF7A] border-[#3FAF7A]/40'
                    : 'bg-[#181412] text-[#E1C27A] border-[#C8A45D]/40'
                }`}
              >
                {session.status}
              </span>
            )}
          </div>

          <div className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="text-[10px] font-mono text-[#9A958D] uppercase">
                Registered Asset (Optional)
              </span>
              <select
                value={selectedVideoId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedVideoId(id);
                  const found = videos.find((v) => v.id === id);
                  if (found) {
                    setSourceType(found.sourceType);
                    if (found.sourceUrl) setMediaUrl(found.sourceUrl);
                  }
                }}
                className="w-full bg-[#161616] text-[#F5F1E8] px-3 py-2 rounded-lg border border-[#252525]"
              >
                <option value="">Standalone Playback Session</option>
                {videos.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title} ({v.sourceType})
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[10px] font-mono text-[#9A958D] uppercase">
                Source Connector / Player Adapter
              </span>
              <select
                value={sourceType}
                onChange={(e) => setSourceType(e.target.value as VideoSourceType)}
                className="w-full bg-[#161616] text-[#F5F1E8] px-3 py-2 rounded-lg border border-[#252525]"
              >
                <option value="local_upload">StudioPulse Local Player (MP4 / MOV)</option>
                <option value="html5">HTML5 Video Player URL</option>
                <option value="cloud_storage">Authorized Cloud Storage (HTML5)</option>
                <option value="youtube">YouTube IFrame Player API</option>
                <option value="vimeo">Vimeo Player SDK</option>
                <option value="twitch">Twitch Embed Player API</option>
              </select>
            </label>

            {sourceType === 'local_upload' ? (
              <label className="block space-y-1">
                <span className="text-[10px] font-mono text-[#9A958D] uppercase">
                  Select Local MP4 / MOV for Player
                </span>
                <input
                  type="file"
                  accept=".mp4,.m4v,.mov,video/mp4,video/quicktime"
                  onChange={(e) => handleSelectLocalFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-[#9A958D] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-[#252525] file:bg-[#161616] file:text-[#F5F1E8]"
                />
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="text-[10px] font-mono text-[#9A958D] uppercase">
                  Stream / Embed URL
                </span>
                <input
                  type="url"
                  placeholder="https://..."
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  className="w-full bg-[#161616] text-[#F5F1E8] px-3 py-2 rounded-lg border border-[#252525]"
                />
              </label>
            )}

            <label className="flex items-center gap-2 text-xs text-[#9A958D] pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={userConsent}
                onChange={(e) => setUserConsent(e.target.checked)}
                className="accent-[#C8A45D]"
              />
              <span>Authorize session telemetry collection</span>
            </label>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-[#351416] border border-[#9E2F2F]/50 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#C84A4A] shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="submit"
              disabled={isBusy}
              className="flex-1 py-2.5 px-4 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-semibold text-xs flex items-center justify-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Start Session</span>
            </button>
            {session && (
              <>
                <button
                  type="button"
                  onClick={() => void fetchReport()}
                  disabled={isBusy}
                  className="py-2.5 px-3 rounded-lg bg-[#161616] hover:bg-[#1F1F1F] border border-[#252525] text-xs font-mono flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#C8A45D]" />
                  <span>Report</span>
                </button>
                {session.status === 'active' && (
                  <button
                    type="button"
                    onClick={() => void handleEndSession()}
                    disabled={isBusy}
                    className="py-2.5 px-3 rounded-lg bg-[#351416] hover:bg-[#4A1A1D] border border-[#9E2F2F]/50 text-[#C84A4A] text-xs font-mono flex items-center gap-1.5"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>End</span>
                  </button>
                )}
              </>
            )}
          </div>
        </form>

        {/* Player Surface & Live Status */}
        <div className="lg:col-span-7 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4 flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-[#252525] pb-3">
            <h2 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
              <Film className="w-4 h-4 text-[#C8A45D]" />
              <span>Live Playback Surface</span>
            </h2>
            <span className="text-[11px] font-mono text-[#9A958D]">
              Mechanism: <strong className="text-[#E1C27A]">{activeCapabilities.mechanism}</strong>
            </span>
          </div>

          {sourceType === 'local_upload' || sourceType === 'html5' || sourceType === 'cloud_storage' ? (
            <div className="rounded-xl bg-[#070707] border border-[#252525] overflow-hidden aspect-video flex items-center justify-center">
              {localObjectUrl || mediaUrl ? (
                <video
                  ref={videoRef}
                  src={localObjectUrl || mediaUrl}
                  controls
                  crossOrigin="anonymous"
                  className="w-full h-full object-contain"
                />
              ) : (
                <p className="text-xs text-[#6F6A63] px-6 text-center">
                  Select a local MP4/MOV file or enter a direct HTML5 video URL and start a session to capture real player telemetry.
                </p>
              )}
            </div>
          ) : (
            <div className="rounded-xl bg-[#0C0C0C] border border-[#252525] p-6 space-y-2 text-xs">
              <div className="font-mono text-[#E1C27A] uppercase text-[10px]">
                External Platform SDK Adapter ({activeCapabilities.mechanism})
              </div>
              <p className="text-[#9A958D] leading-relaxed">
                External embed playback for <strong>{sourceType}</strong> uses the official{' '}
                <code className="text-[#F5F1E8]">{activeCapabilities.mechanism}</code> adapter without scraping or bypassing platform controls.
              </p>
            </div>
          )}

          <div className="grid grid-cols-3 gap-3 text-xs font-mono">
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[10px] text-[#9A958D] block">Session ID</span>
              <span className="text-[#F5F1E8] truncate block">{session?.id || 'Not started'}</span>
            </div>
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[10px] text-[#9A958D] block">Captured Events</span>
              <span className="text-[#C8A45D] font-bold">
                {session?.eventCount ?? liveEvents.length}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-[#161616] border border-[#252525]">
              <span className="text-[10px] text-[#9A958D] block">Deduplicated</span>
              <span className="text-[#9A958D]">{session?.deduplicatedEventCount ?? 0}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Telemetry Availability Disclosure */}
      <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
        <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
          <Info className="w-4 h-4 text-[#C8A45D]" />
          <span>TELEMETRY AVAILABILITY DISCLOSURE ({activeCapabilities.sourceType.toUpperCase()})</span>
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
            <span className="text-[10px] font-mono font-bold text-[#3FAF7A] uppercase block">
              Supported Metrics
            </span>
            <div className="flex flex-wrap gap-1.5">
              {activeCapabilities.supportedMetrics.map((m) => (
                <span
                  key={m}
                  className="px-2 py-0.5 rounded bg-[#0F1E16] text-[#3FAF7A] border border-[#3FAF7A]/30 font-mono text-[10px]"
                >
                  {m}
                </span>
              ))}
            </div>
          </div>
          <div className="p-4 rounded-xl bg-[#161616] border border-[#252525] space-y-2">
            <span className="text-[10px] font-mono font-bold text-[#C84A4A] uppercase block">
              Unavailable / Not Exposed
            </span>
            <div className="flex flex-wrap gap-1.5">
              {activeCapabilities.unavailableMetrics.map((m) => (
                <span
                  key={m}
                  className="px-2 py-0.5 rounded bg-[#351416] text-[#C84A4A] border border-[#9E2F2F]/30 font-mono text-[10px]"
                >
                  {m}
                </span>
              ))}
            </div>
          </div>
        </div>
        <ul className="list-disc pl-5 text-xs text-[#9A958D] space-y-1">
          {activeCapabilities.limitations.map((lim, idx) => (
            <li key={idx}>{lim}</li>
          ))}
        </ul>
      </div>

      {/* Evidence-Linked Session Report */}
      {report && (
        <div className="space-y-6">
          {/* P.1203 Separation Banner & Stability Score */}
          <div className="p-6 rounded-2xl bg-[#181412] border border-[#C8A45D]/40 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <span className="text-[10px] font-mono font-bold text-[#C8A45D] uppercase">
                  STUDIOPULSE SESSION-DERIVED QOE (NOT ITU-T P.1203 MOS)
                </span>
                <h3 className="text-lg font-bold text-[#F5F1E8]">
                  {report.metrics.studioPulseStabilityScore.scoreLabel}
                </h3>
                <p className="text-xs text-[#9A958D]">
                  {report.metrics.studioPulseStabilityScore.disclaimer}
                </p>
              </div>
              <div className="text-right font-mono">
                <div className="text-3xl font-extrabold text-[#E1C27A]">
                  {report.metrics.studioPulseStabilityScore.value !== null
                    ? `${report.metrics.studioPulseStabilityScore.value} / 100`
                    : 'Unavailable'}
                </div>
                <span className="text-[10px] text-[#9A958D]">
                  {report.metrics.studioPulseStabilityScore.provenanceTier}
                </span>
              </div>
            </div>
          </div>

          {/* Calculated QoE Metrics Grid */}
          <div className="p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
            <div className="flex items-center justify-between border-b border-[#252525] pb-3">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#C8A45D]" />
                <span>SESSION QOE METRICS (CLICK TO HIGHLIGHT EVIDENCE)</span>
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {renderMetricCard('Startup Delay', report.metrics.startupDelayMs, formatMs)}
              {renderMetricCard('Buffering Events', report.metrics.bufferingEventCount)}
              {renderMetricCard('Buffering Duration', report.metrics.totalBufferingDurationMs, formatMs)}
              {renderMetricCard('Rebuffer Ratio', report.metrics.rebufferRatio, (v) =>
                v === null ? 'Unavailable' : `${(v * 100).toFixed(2)}%`
              )}
              {renderMetricCard('Avg Buffer Dur', report.metrics.averageBufferingDurationMs, formatMs)}
              {renderMetricCard('Interruptions', report.metrics.playbackInterruptionCount)}
              {renderMetricCard('Completion Ratio', report.metrics.playbackCompletionRatio, (v) =>
                v === null ? 'Unavailable' : `${(v * 100).toFixed(1)}%`
              )}
              {renderMetricCard('Quality Switches', report.metrics.qualitySwitchCount)}
              {renderMetricCard('Dropped Frames', report.metrics.droppedFramesCount)}
              {renderMetricCard('Watched Duration', report.metrics.watchedDurationMs, formatMs)}
            </div>
          </div>

          {/* Incidents & Timeline */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
                <AlertOctagon className="w-4 h-4 text-[#C84A4A]" />
                <span>PLAYBACK INCIDENTS ({report.incidents.length})</span>
              </h3>
              {report.incidents.length === 0 ? (
                <div className="p-4 rounded-xl bg-[#0F1E16] border border-[#3FAF7A]/30 text-xs text-[#3FAF7A] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>No playback degradation incidents detected in this session.</span>
                </div>
              ) : (
                <div className="space-y-2.5 text-xs">
                  {report.incidents.map((inc) => (
                    <div
                      key={inc.id}
                      onClick={() => setHighlightedEventIds(inc.evidenceEventIds)}
                      className="p-3.5 rounded-xl bg-[#161616] border border-[#252525] hover:border-[#C8A45D]/50 cursor-pointer space-y-1"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px]">
                        <span className="text-[#C84A4A] font-bold">{inc.code}</span>
                        <span className="text-[#9A958D]">{inc.severity}</span>
                      </div>
                      <div className="font-semibold text-[#F5F1E8]">{inc.title}</div>
                      <p className="text-[#9A958D]">{inc.description}</p>
                    </div>
                  ))}
                </div>
              )}

              <div className="p-3 rounded-xl bg-[#161616] border border-[#252525] text-[11px] text-[#9A958D]">
                {report.investigationContext.nonCausalNotice}
              </div>
            </div>

            <div className="lg:col-span-7 p-6 rounded-2xl bg-[#111111] border border-[#252525] space-y-4">
              <h3 className="text-sm font-bold text-[#F5F1E8] flex items-center gap-2 border-b border-[#252525] pb-3">
                <Clock className="w-4 h-4 text-[#C8A45D]" />
                <span>SESSION EVIDENCE TIMELINE ({report.evidenceTimeline.length})</span>
              </h3>
              <div className="space-y-2 max-h-96 overflow-y-auto pr-1 text-xs font-mono">
                {report.evidenceTimeline.map((ev) => {
                  const isHighlighted = highlightedEventIds.includes(ev.eventId);
                  return (
                    <div
                      key={ev.eventId}
                      className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                        isHighlighted
                          ? 'bg-[#181412] border-[#C8A45D]'
                          : 'bg-[#161616] border-[#252525]'
                      }`}
                    >
                      <div className="space-y-0.5">
                        <span className="font-bold text-[#E1C27A]">{ev.type}</span>
                        <span className="text-[10px] text-[#6F6A63] block">
                          {ev.eventId} • {new Date(ev.clientTimestampMs).toISOString()}
                        </span>
                      </div>
                      <div className="text-right text-[11px] text-[#9A958D]">
                        {typeof ev.positionSec === 'number' && <span>pos {ev.positionSec}s </span>}
                        {ev.qualityLabel && <span className="text-[#C8A45D]">[{ev.qualityLabel}] </span>}
                        {ev.errorCode && <span className="text-[#C84A4A]">{ev.errorCode}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
