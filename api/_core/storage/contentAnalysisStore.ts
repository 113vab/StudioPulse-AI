import type { ContentAnalysisRecord } from '../../../src/types/video.ts';
import {
  globalClickHouseSink,
  type ClickHouseAnalyticalSink
} from '../db/clickhouseMigrations.ts';
import {
  getGlobalMetadataDb,
  type SqliteMetadataDatabase
} from '../db/metadataDb.ts';
import { EvidenceGraphStore } from '../evidence/evidenceGraph.ts';

export class ContentAnalysisStore {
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

  save(record: ContentAnalysisRecord): ContentAnalysisRecord {
    const db = this.getDb();
    db.runTransaction(() => {
      db.db
        .prepare(
          `INSERT OR REPLACE INTO content_analyses
            (id, video_id, job_id, status, analyzed_at, payload_json)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          record.videoId,
          record.jobId,
          record.status,
          record.analyzedAt,
          JSON.stringify(record)
        );
    });

    new EvidenceGraphStore(db, this.chSink).materializeContentAnalysis(record);

    void this.chSink.syncRow({
      table: 'sp_content_analyses',
      db,
      row: {
        id: record.id,
        video_id: record.videoId,
        job_id: record.jobId,
        status: record.status,
        analyzed_at: record.analyzedAt,
        payload_json: JSON.stringify(record)
      }
    });

    return record;
  }

  getByVideoId(videoId: string): ContentAnalysisRecord | undefined {
    const row = this.getDb()
      .db.prepare('SELECT payload_json FROM content_analyses WHERE video_id = ?')
      .get(videoId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as ContentAnalysisRecord) : undefined;
  }

  getById(id: string): ContentAnalysisRecord | undefined {
    const row = this.getDb()
      .db.prepare('SELECT payload_json FROM content_analyses WHERE id = ?')
      .get(id) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as ContentAnalysisRecord) : undefined;
  }

  list(limit = 50, offset = 0): ContentAnalysisRecord[] {
    const rows = this.getDb()
      .db.prepare(
        'SELECT payload_json FROM content_analyses ORDER BY analyzed_at DESC LIMIT ? OFFSET ?'
      )
      .all(Math.max(1, Math.min(200, limit)), Math.max(0, offset)) as Array<{
      payload_json: string;
    }>;
    return rows.map((r) => JSON.parse(r.payload_json) as ContentAnalysisRecord);
  }

  clear(): void {
    this.getDb().db.prepare('DELETE FROM content_analyses').run();
  }
}

export const globalContentAnalysisStore = new ContentAnalysisStore();
