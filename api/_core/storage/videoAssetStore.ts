import crypto from 'node:crypto';
import type {
  UploadValidationInfo,
  VideoAssetRecord,
  VideoInspectionResult
} from '../../../src/types/video.ts';
import {
  globalClickHouseSink,
  type ClickHouseAnalyticalSink
} from '../db/clickhouseMigrations.ts';
import {
  getGlobalMetadataDb,
  type SqliteMetadataDatabase
} from '../db/metadataDb.ts';
import { EvidenceGraphStore } from '../evidence/evidenceGraph.ts';

export class VideoAssetStore {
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

  private persist(record: VideoAssetRecord): VideoAssetRecord {
    const db = this.getDb();
    db.runTransaction(() => {
      db.db
        .prepare(
          `INSERT OR REPLACE INTO video_assets
            (id, source_type, external_id, source_url, title, status, user_consent, created_at, updated_at, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          record.sourceType,
          record.externalId ?? null,
          record.sourceUrl ?? null,
          record.title,
          record.status,
          record.userConsent ? 1 : 0,
          record.createdAt,
          record.updatedAt,
          JSON.stringify(record)
        );
    });

    new EvidenceGraphStore(db, this.chSink).materializeVideoAsset(record);

    void this.chSink.syncRow({
      table: 'sp_video_assets',
      db,
      row: {
        id: record.id,
        source_type: record.sourceType,
        external_id: record.externalId ?? null,
        source_url: record.sourceUrl ?? null,
        title: record.title,
        status: record.status,
        user_consent: record.userConsent ? 1 : 0,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        payload_json: JSON.stringify(record)
      }
    });

    return record;
  }

  createFromInspection(params: {
    inspection: VideoInspectionResult;
    title?: string;
    userConsent: boolean;
  }): VideoAssetRecord {
    const now = new Date().toISOString();
    const id = `vid_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const resolvedTitle =
      params.inspection.metadata?.title ||
      params.title?.trim() ||
      params.inspection.externalId ||
      params.inspection.normalizedUrl ||
      'External Video Source';

    const record: VideoAssetRecord = {
      id,
      sourceType: params.inspection.sourceType,
      externalId: params.inspection.externalId,
      sourceUrl: params.inspection.normalizedUrl,
      title: resolvedTitle.slice(0, 200),
      createdAt: now,
      updatedAt: now,
      userConsent: params.userConsent,
      status: params.inspection.accessible ? 'inspected' : 'restricted',
      inspection: params.inspection
    };

    return this.persist(record);
  }

  createFromUpload(params: {
    uploadInfo: UploadValidationInfo;
    inspection: VideoInspectionResult;
    userConsent: boolean;
  }): VideoAssetRecord {
    const now = new Date().toISOString();
    const id = `vid_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const record: VideoAssetRecord = {
      id,
      sourceType: 'local_upload',
      title: params.uploadInfo.sanitizedFilename,
      createdAt: now,
      updatedAt: now,
      userConsent: params.userConsent,
      status: 'upload_validated',
      inspection: params.inspection,
      uploadInfo: params.uploadInfo
    };

    return this.persist(record);
  }

  update(record: VideoAssetRecord): VideoAssetRecord {
    return this.persist(record);
  }

  getById(id: string): VideoAssetRecord | undefined {
    const row = this.getDb()
      .db.prepare('SELECT payload_json FROM video_assets WHERE id = ?')
      .get(id) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as VideoAssetRecord) : undefined;
  }

  list(limit = 50, offset = 0): VideoAssetRecord[] {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const safeOffset = Math.max(0, offset);
    const rows = this.getDb()
      .db.prepare('SELECT payload_json FROM video_assets ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(safeLimit, safeOffset) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as VideoAssetRecord);
  }

  count(): number {
    const row = this.getDb()
      .db.prepare('SELECT COUNT(*) as c FROM video_assets')
      .get() as { c: number };
    return Number(row?.c || 0);
  }

  clear(): void {
    this.getDb().db.prepare('DELETE FROM video_assets').run();
  }
}

export const globalVideoAssetStore = new VideoAssetStore();
