import crypto from 'node:crypto';
import type {
  AnalyzeJobOptions,
  ContentAnalysisRecord,
  ContentEvidenceReference,
  ContentStageStatus,
  ExtractedArtifact,
  ImportantMoment,
  MediaProcessingSummary,
  OcrDetection,
  SceneSegment,
  TimestampedSummaryItem,
  TranscriptSegment,
  VideoAssetRecord,
  VideoChapterSummary,
  VisualFinding
} from '../../../src/types/video.ts';
import {
  globalContentAnalysisStore,
  type ContentAnalysisStore
} from '../storage/contentAnalysisStore.ts';
import { globalObjectStorage, type ObjectStorageProvider } from '../storage/objectStorage.ts';
import {
  GeminiContentSynthesisProvider,
  GeminiSpeechTranscriptionProvider,
  GeminiVisualAnalysisProvider,
  type ContentSynthesisProvider,
  type FrameVisualInput,
  type SpeechTranscriptionProvider,
  type VisualAnalysisProvider
} from './providers.ts';

export interface ContentPipelineDependencies {
  storage?: ObjectStorageProvider;
  analysisStore?: ContentAnalysisStore;
  speechProvider?: SpeechTranscriptionProvider;
  visualProvider?: VisualAnalysisProvider;
  synthesisProvider?: ContentSynthesisProvider;
}

function buildTimelineScenes(params: {
  durationSec: number;
  sceneArtifacts: ExtractedArtifact[];
  keyframeArtifacts: ExtractedArtifact[];
  transcript: TranscriptSegment[];
  frameDescriptions: Map<string, string>;
  metaChapters?: Array<{ title: string; startSec: number }>;
  evidenceReferences: ContentEvidenceReference[];
}): SceneSegment[] {
  const scenes: SceneSegment[] = [];
  const totalDur = Math.max(params.durationSec, 1);

  if (params.sceneArtifacts.length > 0) {
    const boundaries = params.sceneArtifacts
      .map((a, idx) => ({
        artifact: a,
        startSec: typeof a.timestampSec === 'number' ? a.timestampSec : idx * 10
      }))
      .sort((a, b) => a.startSec - b.startSec);

    for (let i = 0; i < boundaries.length; i++) {
      const cur = boundaries[i];
      const next = boundaries[i + 1];
      const endSec = next ? Math.max(cur.startSec + 1, next.startSec) : Math.max(cur.startSec + 1, totalDur);
      const segTranscript = params.transcript.filter(
        (t) => t.startSec >= cur.startSec && t.startSec < endSec
      );
      const frameRef = params.evidenceReferences.find((e) => e.artifactId === cur.artifact.id);
      const desc =
        params.frameDescriptions.get(cur.artifact.id) ||
        (segTranscript.length > 0
          ? segTranscript.map((t) => t.text).join(' ').slice(0, 200)
          : `Scene transition observed at ${cur.startSec}s.`);

      scenes.push({
        id: `scene_${i + 1}`,
        sceneIndex: i + 1,
        startSec: cur.startSec,
        endSec,
        title: `Scene ${i + 1}`,
        description: desc,
        source: 'scene_frames',
        frameArtifactIds: [cur.artifact.id],
        transcriptSegmentIds: segTranscript.map((t) => t.id),
        evidenceRefIds: [
          ...(frameRef ? [frameRef.id] : []),
          ...segTranscript.slice(0, 3).map((t) => t.evidenceRefId)
        ]
      });
    }
    return scenes;
  }

  if (params.metaChapters && params.metaChapters.length > 0) {
    for (let i = 0; i < params.metaChapters.length; i++) {
      const cur = params.metaChapters[i];
      const next = params.metaChapters[i + 1];
      const endSec = next ? next.startSec : Math.max(cur.startSec + 1, totalDur);
      const metaRef = params.evidenceReferences.find((e) => e.kind === 'video_metadata');
      scenes.push({
        id: `scene_${i + 1}`,
        sceneIndex: i + 1,
        startSec: cur.startSec,
        endSec,
        title: cur.title,
        description: `Chapter boundary declared by source metadata (${cur.startSec}s – ${endSec}s).`,
        source: 'metadata_chapters',
        frameArtifactIds: [],
        transcriptSegmentIds: [],
        evidenceRefIds: metaRef ? [metaRef.id] : []
      });
    }
    return scenes;
  }

  if (params.keyframeArtifacts.length > 0) {
    for (let i = 0; i < params.keyframeArtifacts.length; i++) {
      const kf = params.keyframeArtifacts[i];
      const next = params.keyframeArtifacts[i + 1];
      const startSec = kf.timestampSec ?? i * 10;
      const endSec = next?.timestampSec ?? Math.max(startSec + 5, totalDur);
      const segTranscript = params.transcript.filter(
        (t) => t.startSec >= startSec && t.startSec < endSec
      );
      const kfRef = params.evidenceReferences.find((e) => e.artifactId === kf.id);
      const desc =
        params.frameDescriptions.get(kf.id) ||
        (segTranscript.length > 0
          ? segTranscript.map((t) => t.text).join(' ').slice(0, 200)
          : `Sampled interval (${startSec}s – ${endSec}s).`);

      scenes.push({
        id: `scene_${i + 1}`,
        sceneIndex: i + 1,
        startSec,
        endSec,
        title: `Interval ${i + 1}`,
        description: desc,
        source: 'keyframe_intervals',
        frameArtifactIds: [kf.id],
        transcriptSegmentIds: segTranscript.map((t) => t.id),
        evidenceRefIds: [
          ...(kfRef ? [kfRef.id] : []),
          ...segTranscript.slice(0, 3).map((t) => t.evidenceRefId)
        ]
      });
    }
    return scenes;
  }

  return scenes;
}

function buildTimestampedSummaries(
  scenes: SceneSegment[],
  transcript: TranscriptSegment[],
  evidenceReferences: ContentEvidenceReference[]
): TimestampedSummaryItem[] {
  if (scenes.length > 0) {
    return scenes.map((s, idx) => ({
      id: `sum_${idx + 1}`,
      startSec: s.startSec,
      endSec: s.endSec,
      summary: s.description,
      evidenceRefIds: s.evidenceRefIds
    }));
  }

  if (transcript.length > 0) {
    const items: TimestampedSummaryItem[] = [];
    for (let i = 0; i < transcript.length; i += 3) {
      const chunk = transcript.slice(i, i + 3);
      items.push({
        id: `sum_${items.length + 1}`,
        startSec: chunk[0].startSec,
        endSec: chunk[chunk.length - 1].endSec,
        summary: chunk.map((c) => c.text).join(' ').slice(0, 280),
        evidenceRefIds: chunk.map((c) => c.evidenceRefId)
      });
    }
    return items;
  }

  const metaRef = evidenceReferences.find((e) => e.kind === 'video_metadata');
  if (metaRef) {
    return [
      {
        id: 'sum_1',
        startSec: 0,
        endSec: 0,
        summary: metaRef.label,
        evidenceRefIds: [metaRef.id]
      }
    ];
  }
  return [];
}

export async function runContentIntelligencePipeline(params: {
  asset: VideoAssetRecord;
  jobId: string;
  mediaSummary?: MediaProcessingSummary;
  options: Required<AnalyzeJobOptions>;
  onProgress?: (pct: number, stage: string) => void;
  deps?: ContentPipelineDependencies;
}): Promise<ContentAnalysisRecord> {
  const storage = params.deps?.storage ?? globalObjectStorage;
  const analysisStore = params.deps?.analysisStore ?? globalContentAnalysisStore;
  const speechProvider = params.deps?.speechProvider ?? new GeminiSpeechTranscriptionProvider();
  const visualProvider = params.deps?.visualProvider ?? new GeminiVisualAnalysisProvider();
  const synthesisProvider = params.deps?.synthesisProvider ?? new GeminiContentSynthesisProvider();

  const evidenceReferences: ContentEvidenceReference[] = [];
  const limitations: string[] = [...(params.mediaSummary?.limitations || [])];
  const warnings: string[] = [];

  // Base evidence: metadata & FFprobe streams
  const metaRefId = 'ev_meta_1';
  evidenceReferences.push({
    id: metaRefId,
    kind: 'video_metadata',
    label: `Source metadata (${params.asset.sourceType}: ${params.asset.title})`,
    excerpt: params.asset.inspection.metadata?.description?.slice(0, 200)
  });

  if (params.asset.probedMetadata) {
    const v = params.asset.probedMetadata.videoStreams[0];
    evidenceReferences.push({
      id: 'ev_probe_1',
      kind: 'ffprobe_stream',
      label: `FFprobe container ${params.asset.probedMetadata.containerFormat || 'media'} (${v?.codec || 'unknown'} ${v?.resolution || ''})`,
      timestampSec: 0
    });
  }

  const audioArtifact = params.mediaSummary?.audioArtifact;
  if (audioArtifact) {
    evidenceReferences.push({
      id: `ev_art_${audioArtifact.id}`,
      kind: 'audio_artifact',
      label: 'Extracted mono 16kHz WAV audio track',
      artifactId: audioArtifact.id,
      storageKey: audioArtifact.storageKey
    });
  }

  const keyframes = params.mediaSummary?.keyframes || [];
  const sceneFrames = params.mediaSummary?.sceneFrames || [];

  for (const kf of keyframes) {
    evidenceReferences.push({
      id: `ev_art_${kf.id}`,
      kind: 'keyframe_artifact',
      label: `Sampled keyframe at ${kf.timestampSec ?? 0}s`,
      timestampSec: kf.timestampSec,
      artifactId: kf.id,
      storageKey: kf.storageKey
    });
  }

  for (const sf of sceneFrames) {
    evidenceReferences.push({
      id: `ev_art_${sf.id}`,
      kind: 'scene_frame_artifact',
      label: `Scene transition frame${typeof sf.timestampSec === 'number' ? ` at ${sf.timestampSec}s` : ''}`,
      timestampSec: sf.timestampSec,
      artifactId: sf.id,
      storageKey: sf.storageKey
    });
  }

  // Stage 1: Speech Intelligence
  params.onProgress?.(60, 'transcribing_speech');
  let speechStatus: ContentStageStatus = 'skipped_disabled';
  const transcript: TranscriptSegment[] = [];

  if (params.options.includeTranscription === false) {
    speechStatus = 'skipped_disabled';
  } else if (!audioArtifact) {
    speechStatus = 'skipped_no_audio';
    limitations.push(
      'Speech transcription skipped: no extracted audio artifact is available (silent video, non-downloadable stream, or FFmpeg unavailable).'
    );
  } else {
    const audioBuf = await storage.getObject(audioArtifact.storageKey);
    if (!audioBuf || audioBuf.length === 0) {
      speechStatus = 'failed';
      limitations.push('Extracted audio artifact could not be read from object storage.');
    } else {
      const speechOut = await speechProvider.transcribe({
        audioBuffer: audioBuf,
        mimeType: audioArtifact.mimeType,
        durationSec:
          params.asset.probedMetadata?.durationSec ?? params.asset.inspection.metadata?.durationSec,
        languageHint: params.options.languageHint
      });
      speechStatus = speechOut.status;
      limitations.push(...speechOut.limitations);

      for (let i = 0; i < speechOut.segments.length; i++) {
        const seg = speechOut.segments[i];
        const segId = `tr_${i + 1}`;
        const evId = `ev_tr_${i + 1}`;
        evidenceReferences.push({
          id: evId,
          kind: 'transcript_segment',
          label: `Transcript (${seg.startSec}s – ${seg.endSec}s)`,
          timestampSec: seg.startSec,
          excerpt: seg.text.slice(0, 160)
        });
        transcript.push({
          id: segId,
          startSec: seg.startSec,
          endSec: seg.endSec,
          text: seg.text,
          speaker: seg.speaker,
          language: seg.language,
          confidence: seg.confidence,
          evidenceRefId: evId
        });
      }
    }
  }

  // Stage 2: Visual Intelligence (OCR + Objects/Activities)
  params.onProgress?.(75, 'analyzing_visuals');
  const wantVisual = params.options.includeOcr !== false || params.options.includeVisualDetection !== false;
  let ocrStatus: ContentStageStatus = params.options.includeOcr === false ? 'skipped_disabled' : 'skipped_no_frames';
  let visualDetectionStatus: ContentStageStatus =
    params.options.includeVisualDetection === false ? 'skipped_disabled' : 'skipped_no_frames';

  const ocrDetections: OcrDetection[] = [];
  const visualFindings: VisualFinding[] = [];
  const frameDescriptions = new Map<string, string>();

  const candidateArtifacts = [...sceneFrames, ...keyframes].slice(0, 12);
  if (wantVisual && candidateArtifacts.length > 0) {
    const frameInputs: FrameVisualInput[] = [];
    for (const art of candidateArtifacts) {
      const buf = await storage.getObject(art.storageKey);
      if (buf && buf.length > 0) {
        frameInputs.push({
          frameArtifactId: art.id,
          timestampSec: art.timestampSec ?? 0,
          mimeType: art.mimeType,
          buffer: buf
        });
      }
    }

    if (frameInputs.length === 0) {
      ocrStatus = 'failed';
      visualDetectionStatus = 'failed';
      limitations.push('Sampled frame artifacts could not be loaded from object storage.');
    } else {
      const visOut = await visualProvider.analyzeFrames(frameInputs);
      if (params.options.includeOcr !== false) ocrStatus = visOut.status;
      if (params.options.includeVisualDetection !== false) visualDetectionStatus = visOut.status;
      limitations.push(...visOut.limitations);

      for (const fr of visOut.frames) {
        if (fr.frameSummary) {
          frameDescriptions.set(fr.frameArtifactId, fr.frameSummary);
        }

        if (params.options.includeOcr !== false) {
          for (const ocr of fr.ocrTexts) {
            const idx = ocrDetections.length + 1;
            const evId = `ev_ocr_${idx}`;
            evidenceReferences.push({
              id: evId,
              kind: 'ocr_detection',
              label: `OCR text at ${fr.timestampSec}s`,
              timestampSec: fr.timestampSec,
              artifactId: fr.frameArtifactId,
              excerpt: ocr.text.slice(0, 120)
            });
            ocrDetections.push({
              id: `ocr_${idx}`,
              timestampSec: fr.timestampSec,
              text: ocr.text,
              frameArtifactId: fr.frameArtifactId,
              confidence: ocr.confidence,
              evidenceRefId: evId
            });
          }
        }

        if (params.options.includeVisualDetection !== false) {
          for (const finding of fr.findings) {
            const idx = visualFindings.length + 1;
            const evId = `ev_vis_${idx}`;
            evidenceReferences.push({
              id: evId,
              kind: 'visual_finding',
              label: `${finding.category}: ${finding.label} at ${fr.timestampSec}s`,
              timestampSec: fr.timestampSec,
              artifactId: fr.frameArtifactId,
              excerpt: finding.details.slice(0, 120)
            });
            visualFindings.push({
              id: `vis_${idx}`,
              timestampSec: fr.timestampSec,
              category: finding.category,
              label: finding.label,
              details: finding.details,
              frameArtifactId: fr.frameArtifactId,
              confidence: finding.confidence,
              evidenceRefId: evId
            });
          }
        }
      }
    }
  } else if (wantVisual) {
    limitations.push(
      'Visual OCR and object/activity detection skipped: no sampled keyframes or scene frames are available.'
    );
  }

  // Stage 3: Scene, Chapters & Evidence-Grounded Synthesis
  params.onProgress?.(90, 'synthesizing_timeline');
  const durationSec =
    params.asset.probedMetadata?.durationSec ?? params.asset.inspection.metadata?.durationSec ?? 0;

  const scenes = buildTimelineScenes({
    durationSec,
    sceneArtifacts: sceneFrames,
    keyframeArtifacts: keyframes,
    transcript,
    frameDescriptions,
    metaChapters: params.asset.inspection.metadata?.chapters,
    evidenceReferences
  });

  const synthesisOut = await synthesisProvider.synthesize({
    asset: params.asset,
    transcript,
    ocrDetections,
    visualFindings,
    sceneArtifacts: sceneFrames,
    evidenceReferences
  });
  limitations.push(...synthesisOut.limitations);

  const chapters: VideoChapterSummary[] =
    params.options.includeChapters === false
      ? []
      : synthesisOut.result.chapters.map((ch, idx) => ({
          id: `chap_${idx + 1}`,
          chapterIndex: idx + 1,
          title: ch.title,
          startSec: ch.startSec,
          endSec: ch.endSec,
          description: ch.description,
          source:
            params.asset.inspection.metadata?.chapters &&
            params.asset.inspection.metadata.chapters.length > 0
              ? 'metadata_chapters'
              : synthesisOut.mode === 'gemini_grounded'
              ? 'ai_synthesis'
              : 'deterministic_timeline',
          evidenceRefIds: ch.evidenceRefIds
        }));

  const importantMoments: ImportantMoment[] = synthesisOut.result.importantMoments.map((m, idx) => ({
    id: `mom_${idx + 1}`,
    timestampSec: m.timestampSec,
    title: m.title,
    reason: m.reason,
    category: m.category,
    confidence: m.confidence,
    evidenceRefIds: m.evidenceRefIds
  }));

  const timestampedSummaries = buildTimestampedSummaries(
    scenes,
    transcript,
    evidenceReferences
  );

  const uniqueLimitations = Array.from(new Set(limitations));
  const anyCompletedIntelligence =
    speechStatus === 'completed' ||
    ocrStatus === 'completed' ||
    visualDetectionStatus === 'completed';

  const record: ContentAnalysisRecord = {
    id: `ca_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    videoId: params.asset.id,
    jobId: params.jobId,
    analyzedAt: new Date().toISOString(),
    status: anyCompletedIntelligence ? 'completed' : 'degraded',
    capabilities: {
      speechStatus,
      ocrStatus,
      visualDetectionStatus,
      synthesisStatus:
        synthesisOut.mode === 'gemini_grounded' ? 'completed' : 'deterministic_fallback',
      speechProvider: speechProvider.providerName,
      visualProvider: visualProvider.providerName,
      synthesisProvider: synthesisOut.modelUsed
    },
    transcript,
    ocrDetections,
    visualFindings,
    scenes,
    chapters,
    importantMoments,
    timestampedSummaries,
    synthesis: {
      mode: synthesisOut.mode,
      modelUsed: synthesisOut.modelUsed,
      overviewSummary: synthesisOut.result.overviewSummary,
      observedFindings: synthesisOut.result.observedFindings,
      interpretations: synthesisOut.result.interpretations,
      unknowns: synthesisOut.result.unknowns
    },
    evidenceReferences,
    limitations: uniqueLimitations,
    warnings
  };

  return analysisStore.save(record);
}
