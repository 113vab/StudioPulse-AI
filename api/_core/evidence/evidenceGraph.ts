import type {
  EvidenceEdge,
  EvidenceGraphQueryResult,
  EvidenceNode,
  EvidenceProvenanceTier
} from '../../../src/types/evidence.ts';
import type { SessionQoEReport } from '../../../src/types/qoe.ts';
import type {
  AnalysisJobRecord,
  ContentAnalysisRecord,
  VideoAssetRecord
} from '../../../src/types/video.ts';
import {
  globalClickHouseSink,
  type ClickHouseAnalyticalSink
} from '../db/clickhouseMigrations.ts';
import {
  getGlobalMetadataDb,
  type SqliteMetadataDatabase
} from '../db/metadataDb.ts';

export class EvidenceGraphStore {
  private readonly dbOverride?: SqliteMetadataDatabase;
  private readonly chSink: ClickHouseAnalyticalSink;

  constructor(
    db?: SqliteMetadataDatabase,
    chSink: ClickHouseAnalyticalSink = globalClickHouseSink
  ) {
    this.dbOverride = db;
    this.chSink = chSink;
  }

  private getDb(): SqliteMetadataDatabase {
    return this.dbOverride ?? getGlobalMetadataDb();
  }

  upsertGraph(nodes: EvidenceNode[], edges: EvidenceEdge[]): void {
    if (nodes.length === 0 && edges.length === 0) return;
    const db = this.getDb();

    db.runTransaction(() => {
      const nodeStmt = db.db.prepare(`
        INSERT OR REPLACE INTO evidence_nodes
          (id, scope_id, evidence_type, source_ref_id, timestamp_sec, provenance, confidence, created_at, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const n of nodes) {
        nodeStmt.run(
          n.id,
          n.scopeId,
          n.evidenceType,
          n.sourceRefId,
          n.timestampSec ?? null,
          n.provenance,
          n.confidence ?? null,
          n.createdAt,
          JSON.stringify(n)
        );
      }

      const edgeStmt = db.db.prepare(`
        INSERT OR REPLACE INTO evidence_edges
          (id, scope_id, source_node_id, target_node_id, relationship_type, provenance, non_causal, created_at, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const e of edges) {
        edgeStmt.run(
          e.id,
          e.scopeId,
          e.sourceNodeId,
          e.targetNodeId,
          e.relationshipType,
          e.provenance,
          e.nonCausal ? 1 : 0,
          e.createdAt,
          JSON.stringify(e)
        );
      }
    });

    // Fire-and-forget analytical ClickHouse sync with outbox protection
    for (const n of nodes.slice(0, 50)) {
      void this.chSink.syncRow({
        table: 'sp_evidence_nodes',
        db,
        row: {
          id: n.id,
          scope_id: n.scopeId,
          evidence_type: n.evidenceType,
          source_ref_id: n.sourceRefId,
          timestamp_sec: n.timestampSec ?? null,
          provenance: n.provenance,
          confidence: n.confidence ?? null,
          created_at: n.createdAt,
          payload_json: JSON.stringify(n)
        }
      });
    }
    for (const e of edges.slice(0, 50)) {
      void this.chSink.syncRow({
        table: 'sp_evidence_edges',
        db,
        row: {
          id: e.id,
          scope_id: e.scopeId,
          source_node_id: e.sourceNodeId,
          target_node_id: e.targetNodeId,
          relationship_type: e.relationshipType,
          provenance: e.provenance,
          non_causal: e.nonCausal ? 1 : 0,
          created_at: e.createdAt
        }
      });
    }
  }

  materializeVideoAsset(asset: VideoAssetRecord): void {
    const scopeId = `video:${asset.id}`;
    const nodes: EvidenceNode[] = [
      {
        id: `node_${asset.id}`,
        scopeId,
        evidenceType: 'video_asset',
        sourceRefId: asset.id,
        label: asset.title,
        summary: `Source (${asset.sourceType}) status=${asset.status}`,
        provenance: 'OBSERVED_EVIDENCE',
        createdAt: asset.createdAt
      }
    ];
    const edges: EvidenceEdge[] = [];

    if (asset.inspection.metadata) {
      const metaId = `node_meta_${asset.id}`;
      nodes.push({
        id: metaId,
        scopeId,
        evidenceType: 'media_metadata',
        sourceRefId: asset.id,
        label: `Metadata (${asset.inspection.metadata.sourceMetadataMethod})`,
        summary: asset.inspection.metadata.resolution || asset.inspection.metadata.mimeType || asset.title,
        provenance: 'OBSERVED_EVIDENCE',
        createdAt: asset.inspection.inspectedAt
      });
      edges.push({
        id: `edge_${asset.id}_meta`,
        scopeId,
        sourceNodeId: `node_${asset.id}`,
        targetNodeId: metaId,
        relationshipType: 'HAS_METADATA',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: asset.updatedAt
      });
    }

    if (asset.probedMetadata) {
      const probeId = `node_probe_${asset.id}`;
      const v0 = asset.probedMetadata.videoStreams[0];
      nodes.push({
        id: probeId,
        scopeId,
        evidenceType: 'ffprobe_stream',
        sourceRefId: asset.id,
        label: `FFprobe (${asset.probedMetadata.containerFormat || 'container'})`,
        summary: `${v0?.codec || 'unknown'} ${v0?.resolution || ''} ${asset.probedMetadata.durationSec ?? '?'}s`,
        provenance: 'OBSERVED_EVIDENCE',
        createdAt: asset.probedMetadata.probedAt
      });
      edges.push({
        id: `edge_${asset.id}_probe`,
        scopeId,
        sourceNodeId: `node_${asset.id}`,
        targetNodeId: probeId,
        relationshipType: 'HAS_METADATA',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: asset.probedMetadata.probedAt
      });
    }

    this.upsertGraph(nodes, edges);
  }

  materializeJob(job: AnalysisJobRecord): void {
    const scopeId = `video:${job.videoId}`;
    const jobNodeId = `node_job_${job.id}`;
    const nodes: EvidenceNode[] = [
      {
        id: jobNodeId,
        scopeId,
        evidenceType: 'analysis_job',
        sourceRefId: job.id,
        label: `${job.jobType} (${job.status})`,
        summary: `Stage: ${job.stage} • ${job.progressPct}%`,
        provenance: 'OBSERVED_EVIDENCE',
        createdAt: job.createdAt
      }
    ];
    const edges: EvidenceEdge[] = [
      {
        id: `edge_${job.videoId}_${job.id}`,
        scopeId,
        sourceNodeId: `node_${job.videoId}`,
        targetNodeId: jobNodeId,
        relationshipType: 'PRODUCED_JOB',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: job.updatedAt
      }
    ];

    const artifacts = [
      ...(job.result?.audioArtifact ? [job.result.audioArtifact] : []),
      ...(job.result?.keyframes || []),
      ...(job.result?.sceneFrames || [])
    ];
    for (const art of artifacts) {
      const artNodeId = `node_art_${art.id}`;
      nodes.push({
        id: artNodeId,
        scopeId,
        evidenceType: 'extracted_artifact',
        sourceRefId: art.id,
        label: `${art.kind} (${art.storageKey})`,
        timestampSec: art.timestampSec,
        provenance: 'OBSERVED_EVIDENCE',
        createdAt: art.createdAt
      });
      edges.push({
        id: `edge_${job.id}_${art.id}`,
        scopeId,
        sourceNodeId: jobNodeId,
        targetNodeId: artNodeId,
        relationshipType: 'EXTRACTED_ARTIFACT',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: art.createdAt
      });
    }

    this.upsertGraph(nodes, edges);
  }

  materializeContentAnalysis(analysis: ContentAnalysisRecord): void {
    const scopeId = `video:${analysis.videoId}`;
    const videoNodeId = `node_${analysis.videoId}`;
    const nodes: EvidenceNode[] = [];
    const edges: EvidenceEdge[] = [];

    for (const seg of analysis.transcript) {
      const nid = `node_tr_${analysis.id}_${seg.id}`;
      nodes.push({
        id: nid,
        scopeId,
        evidenceType: 'transcript_segment',
        sourceRefId: seg.id,
        label: `Transcript (${seg.startSec}s–${seg.endSec}s)`,
        summary: seg.text,
        timestampSec: seg.startSec,
        endTimestampSec: seg.endSec,
        provenance: 'OBSERVED_EVIDENCE',
        confidence: seg.confidence,
        createdAt: analysis.analyzedAt
      });
      edges.push({
        id: `edge_tr_${analysis.id}_${seg.id}`,
        scopeId,
        sourceNodeId: videoNodeId,
        targetNodeId: nid,
        relationshipType: 'CONTAINS_TRANSCRIPT',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: analysis.analyzedAt
      });
    }

    for (const ocr of analysis.ocrDetections) {
      const nid = `node_ocr_${analysis.id}_${ocr.id}`;
      nodes.push({
        id: nid,
        scopeId,
        evidenceType: 'ocr_detection',
        sourceRefId: ocr.id,
        label: `OCR @ ${ocr.timestampSec}s`,
        summary: ocr.text,
        timestampSec: ocr.timestampSec,
        provenance: 'OBSERVED_EVIDENCE',
        confidence: ocr.confidence,
        createdAt: analysis.analyzedAt
      });
      edges.push({
        id: `edge_ocr_${analysis.id}_${ocr.id}`,
        scopeId,
        sourceNodeId: `node_art_${ocr.frameArtifactId}`,
        targetNodeId: nid,
        relationshipType: 'CONTAINS_OCR',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: analysis.analyzedAt
      });
    }

    for (const vf of analysis.visualFindings) {
      const nid = `node_vis_${analysis.id}_${vf.id}`;
      nodes.push({
        id: nid,
        scopeId,
        evidenceType: 'visual_finding',
        sourceRefId: vf.id,
        label: `${vf.category}: ${vf.label}`,
        summary: vf.details,
        timestampSec: vf.timestampSec,
        provenance: 'OBSERVED_EVIDENCE',
        confidence: vf.confidence,
        createdAt: analysis.analyzedAt
      });
      edges.push({
        id: `edge_vis_${analysis.id}_${vf.id}`,
        scopeId,
        sourceNodeId: `node_art_${vf.frameArtifactId}`,
        targetNodeId: nid,
        relationshipType: 'CONTAINS_VISUAL_FINDING',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: analysis.analyzedAt
      });
    }

    for (const sc of analysis.scenes) {
      const nid = `node_scene_${analysis.id}_${sc.id}`;
      nodes.push({
        id: nid,
        scopeId,
        evidenceType: 'scene_segment',
        sourceRefId: sc.id,
        label: sc.title,
        summary: sc.description,
        timestampSec: sc.startSec,
        endTimestampSec: sc.endSec,
        provenance: 'ANALYTICAL_INFERENCE',
        createdAt: analysis.analyzedAt
      });
      edges.push({
        id: `edge_scene_${analysis.id}_${sc.id}`,
        scopeId,
        sourceNodeId: videoNodeId,
        targetNodeId: nid,
        relationshipType: 'CONTAINS_SCENE',
        direction: 'directed',
        provenance: 'ANALYTICAL_INFERENCE',
        nonCausal: false,
        createdAt: analysis.analyzedAt
      });
    }

    for (const ch of analysis.chapters) {
      const nid = `node_chap_${analysis.id}_${ch.id}`;
      nodes.push({
        id: nid,
        scopeId,
        evidenceType: 'chapter',
        sourceRefId: ch.id,
        label: ch.title,
        summary: ch.description,
        timestampSec: ch.startSec,
        endTimestampSec: ch.endSec,
        provenance: ch.source === 'ai_synthesis' ? 'AI_INTERPRETATION' : 'ANALYTICAL_INFERENCE',
        createdAt: analysis.analyzedAt
      });
      edges.push({
        id: `edge_chap_${analysis.id}_${ch.id}`,
        scopeId,
        sourceNodeId: videoNodeId,
        targetNodeId: nid,
        relationshipType: 'CONTAINS_CHAPTER',
        direction: 'directed',
        provenance: ch.source === 'ai_synthesis' ? 'AI_INTERPRETATION' : 'ANALYTICAL_INFERENCE',
        nonCausal: false,
        createdAt: analysis.analyzedAt
      });
    }

    const synNodeId = `node_syn_${analysis.id}`;
    nodes.push({
      id: synNodeId,
      scopeId,
      evidenceType: 'content_synthesis',
      sourceRefId: analysis.id,
      label: `Synthesis (${analysis.synthesis.modelUsed})`,
      summary: analysis.synthesis.overviewSummary,
      provenance:
        analysis.synthesis.mode === 'gemini_grounded'
          ? 'AI_INTERPRETATION'
          : 'ANALYTICAL_INFERENCE',
      createdAt: analysis.analyzedAt
    });
    edges.push({
      id: `edge_syn_${analysis.id}`,
      scopeId,
      sourceNodeId: videoNodeId,
      targetNodeId: synNodeId,
      relationshipType: 'SYNTHESIZED_FROM',
      direction: 'directed',
      provenance:
        analysis.synthesis.mode === 'gemini_grounded'
          ? 'AI_INTERPRETATION'
          : 'ANALYTICAL_INFERENCE',
      nonCausal: true,
      createdAt: analysis.analyzedAt
    });

    this.upsertGraph(nodes, edges);
  }

  materializeSessionReport(report: SessionQoEReport): void {
    const scopeId = `session:${report.session.id}`;
    const sessNodeId = `node_sess_${report.session.id}`;
    const nodes: EvidenceNode[] = [
      {
        id: sessNodeId,
        scopeId,
        evidenceType: 'playback_session',
        sourceRefId: report.session.id,
        label: `${report.session.title} (${report.session.sourceType})`,
        summary: `Status=${report.session.status}, Events=${report.session.eventCount}`,
        provenance: 'OBSERVED_EVIDENCE',
        createdAt: report.session.createdAt
      }
    ];
    const edges: EvidenceEdge[] = [];

    if (report.session.videoId) {
      edges.push({
        id: `edge_vid_sess_${report.session.id}`,
        scopeId,
        sourceNodeId: `node_${report.session.videoId}`,
        targetNodeId: sessNodeId,
        relationshipType: 'CAPTURED_SESSION',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: report.session.createdAt
      });
    }

    for (const ev of report.evidenceTimeline.slice(0, 200)) {
      const evNodeId = `node_ev_${report.session.id}_${ev.eventId}`;
      nodes.push({
        id: evNodeId,
        scopeId,
        evidenceType: 'playback_event',
        sourceRefId: ev.eventId,
        label: ev.type,
        summary: ev.qualityLabel || ev.errorCode || undefined,
        timestampSec: ev.positionSec,
        provenance: 'OBSERVED_EVIDENCE',
        createdAt: ev.receivedAt
      });
      edges.push({
        id: `edge_ev_${report.session.id}_${ev.eventId}`,
        scopeId,
        sourceNodeId: sessNodeId,
        targetNodeId: evNodeId,
        relationshipType: 'OBSERVED_EVENT',
        direction: 'directed',
        provenance: 'OBSERVED_EVIDENCE',
        nonCausal: false,
        createdAt: ev.receivedAt
      });
    }

    const metricEntries = [
      ['startupDelayMs', report.metrics.startupDelayMs],
      ['bufferingEventCount', report.metrics.bufferingEventCount],
      ['totalBufferingDurationMs', report.metrics.totalBufferingDurationMs],
      ['rebufferRatio', report.metrics.rebufferRatio],
      ['playbackCompletionRatio', report.metrics.playbackCompletionRatio],
      ['qualitySwitchCount', report.metrics.qualitySwitchCount]
    ] as const;

    for (const [key, detail] of metricEntries) {
      const mId = `node_metric_${report.session.id}_${key}`;
      nodes.push({
        id: mId,
        scopeId,
        evidenceType: 'qoe_metric',
        sourceRefId: `${report.session.id}:${key}`,
        label: `${key}: ${detail.value ?? 'unavailable'} ${detail.unit}`,
        summary: detail.formula,
        provenance: 'CALCULATED_METRIC',
        createdAt: report.generatedAt
      });
      for (const evId of detail.evidenceEventIds.slice(0, 10)) {
        edges.push({
          id: `edge_m_${report.session.id}_${key}_${evId}`,
          scopeId,
          sourceNodeId: `node_ev_${report.session.id}_${evId}`,
          targetNodeId: mId,
          relationshipType: 'DERIVED_FROM_EVENT',
          direction: 'directed',
          provenance: 'CALCULATED_METRIC',
          nonCausal: false,
          createdAt: report.generatedAt
        });
      }
    }

    const stabId = `node_stab_${report.session.id}`;
    nodes.push({
      id: stabId,
      scopeId,
      evidenceType: 'stability_indicator',
      sourceRefId: `${report.session.id}:stability`,
      label: `StudioPulse Stability: ${report.metrics.studioPulseStabilityScore.value ?? 'unavailable'}/100`,
      summary: report.metrics.studioPulseStabilityScore.disclaimer,
      provenance: 'CALCULATED_METRIC',
      createdAt: report.generatedAt
    });
    edges.push({
      id: `edge_stab_${report.session.id}`,
      scopeId,
      sourceNodeId: sessNodeId,
      targetNodeId: stabId,
      relationshipType: 'DERIVED_FROM_EVENT',
      direction: 'directed',
      provenance: 'CALCULATED_METRIC',
      nonCausal: false,
      createdAt: report.generatedAt
    });

    for (const inc of report.incidents) {
      const incId = `node_inc_${report.session.id}_${inc.id}`;
      nodes.push({
        id: incId,
        scopeId,
        evidenceType: 'playback_incident',
        sourceRefId: inc.id,
        label: inc.title,
        summary: inc.description,
        timestampSec: inc.positionSec,
        provenance: 'ANALYTICAL_INFERENCE',
        createdAt: report.generatedAt
      });
      for (const evId of inc.evidenceEventIds.slice(0, 10)) {
        edges.push({
          id: `edge_inc_${report.session.id}_${inc.id}_${evId}`,
          scopeId,
          sourceNodeId: `node_ev_${report.session.id}_${evId}`,
          targetNodeId: incId,
          relationshipType: 'DETECTED_INCIDENT',
          direction: 'directed',
          provenance: 'ANALYTICAL_INFERENCE',
          nonCausal: true,
          createdAt: report.generatedAt
        });
      }
    }

    this.upsertGraph(nodes, edges);
  }

  queryGraph(params: {
    scopeId: string;
    provenance?: EvidenceProvenanceTier;
    limit?: number;
    offset?: number;
  }): EvidenceGraphQueryResult {
    const db = this.getDb();
    const limit = Math.max(1, Math.min(200, params.limit ?? 50));
    const offset = Math.max(0, params.offset ?? 0);

    const totalNodesRow = params.provenance
      ? (db.db
          .prepare('SELECT COUNT(*) as c FROM evidence_nodes WHERE scope_id = ? AND provenance = ?')
          .get(params.scopeId, params.provenance) as { c: number })
      : (db.db
          .prepare('SELECT COUNT(*) as c FROM evidence_nodes WHERE scope_id = ?')
          .get(params.scopeId) as { c: number });

    const nodeRows = params.provenance
      ? (db.db
          .prepare(
            'SELECT payload_json FROM evidence_nodes WHERE scope_id = ? AND provenance = ? ORDER BY COALESCE(timestamp_sec, 0) ASC, created_at ASC LIMIT ? OFFSET ?'
          )
          .all(params.scopeId, params.provenance, limit, offset) as Array<{ payload_json: string }>)
      : (db.db
          .prepare(
            'SELECT payload_json FROM evidence_nodes WHERE scope_id = ? ORDER BY COALESCE(timestamp_sec, 0) ASC, created_at ASC LIMIT ? OFFSET ?'
          )
          .all(params.scopeId, limit, offset) as Array<{ payload_json: string }>);

    const nodes = nodeRows.map((r) => JSON.parse(r.payload_json) as EvidenceNode);
    const totalEdgesRow = db.db
      .prepare('SELECT COUNT(*) as c FROM evidence_edges WHERE scope_id = ?')
      .get(params.scopeId) as { c: number };

    const edgeRows = db.db
      .prepare('SELECT payload_json FROM evidence_edges WHERE scope_id = ? ORDER BY created_at ASC LIMIT 400')
      .all(params.scopeId) as Array<{ payload_json: string }>;

    const nodeIds = new Set(nodes.map((n) => n.id));
    const allEdges = edgeRows.map((r) => JSON.parse(r.payload_json) as EvidenceEdge);
    const edges = allEdges.filter((e) => nodeIds.has(e.sourceNodeId) || nodeIds.has(e.targetNodeId));

    return {
      scopeId: params.scopeId,
      totalNodes: Number(totalNodesRow?.c || 0),
      totalEdges: Number(totalEdgesRow?.c || 0),
      limit,
      offset,
      nodes,
      edges
    };
  }

  traverseNeighbors(params: {
    scopeId: string;
    nodeId: string;
    depth?: number;
    limit?: number;
  }): EvidenceGraphQueryResult {
    const db = this.getDb();
    const maxDepth = Math.max(1, Math.min(3, params.depth ?? 1));
    const limit = Math.max(1, Math.min(100, params.limit ?? 50));

    const allNodes = (
      db.db
        .prepare('SELECT payload_json FROM evidence_nodes WHERE scope_id = ?')
        .all(params.scopeId) as Array<{ payload_json: string }>
    ).map((r) => JSON.parse(r.payload_json) as EvidenceNode);

    const allEdges = (
      db.db
        .prepare('SELECT payload_json FROM evidence_edges WHERE scope_id = ?')
        .all(params.scopeId) as Array<{ payload_json: string }>
    ).map((r) => JSON.parse(r.payload_json) as EvidenceEdge);

    const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
    if (!nodeMap.has(params.nodeId)) {
      return {
        scopeId: params.scopeId,
        totalNodes: 0,
        totalEdges: 0,
        limit,
        offset: 0,
        nodes: [],
        edges: []
      };
    }

    const visited = new Set<string>([params.nodeId]);
    let frontier = new Set<string>([params.nodeId]);
    const collectedEdges: EvidenceEdge[] = [];

    for (let d = 0; d < maxDepth && visited.size < limit; d++) {
      const next = new Set<string>();
      for (const edge of allEdges) {
        if (frontier.has(edge.sourceNodeId) || frontier.has(edge.targetNodeId)) {
          collectedEdges.push(edge);
          if (!visited.has(edge.sourceNodeId) && nodeMap.has(edge.sourceNodeId)) {
            visited.add(edge.sourceNodeId);
            next.add(edge.sourceNodeId);
          }
          if (!visited.has(edge.targetNodeId) && nodeMap.has(edge.targetNodeId)) {
            visited.add(edge.targetNodeId);
            next.add(edge.targetNodeId);
          }
        }
      }
      frontier = next;
      if (frontier.size === 0) break;
    }

    const nodes = Array.from(visited)
      .slice(0, limit)
      .map((id) => nodeMap.get(id)!)
      .filter(Boolean);
    const uniqueEdges = Array.from(new Map(collectedEdges.map((e) => [e.id, e])).values());

    return {
      scopeId: params.scopeId,
      totalNodes: nodes.length,
      totalEdges: uniqueEdges.length,
      limit,
      offset: 0,
      nodes,
      edges: uniqueEdges
    };
  }

  listScopes(limit = 50): Array<{ scopeId: string; nodeCount: number }> {
    const db = this.getDb();
    const rows = db.db
      .prepare(
        'SELECT scope_id, COUNT(*) as cnt FROM evidence_nodes GROUP BY scope_id ORDER BY MAX(created_at) DESC LIMIT ?'
      )
      .all(Math.max(1, Math.min(100, limit))) as Array<{ scope_id: string; cnt: number }>;

    return rows.map((r) => ({ scopeId: r.scope_id, nodeCount: Number(r.cnt) }));
  }
}

export const globalEvidenceGraphStore = new EvidenceGraphStore();
