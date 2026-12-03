import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StorageProviderHealth } from '../../../src/types/evidence.ts';
import { ApiError } from '../security/gateway.ts';

export interface StoredObjectInfo {
  key: string;
  sizeBytes: number;
  contentType: string;
  sha256: string;
  createdAt: string;
  provider: string;
}

export interface IntegrityVerificationResult {
  key: string;
  exists: boolean;
  valid: boolean;
  expectedSha256?: string;
  actualSha256?: string;
  sizeBytes?: number;
}

export interface RetentionPruneResult {
  scanned: number;
  deletedCount: number;
  freedBytes: number;
  deletedKeys: string[];
}

export interface CloudStorageProviderConfig {
  provider: 's3' | 'gcs' | 'r2';
  bucket: string;
  endpoint?: string;
  configured: boolean;
}

export interface PutObjectParams {
  key: string;
  body: Buffer;
  contentType: string;
}

export interface PutObjectFromFileParams {
  key: string;
  filePath: string;
  contentType: string;
}

export interface ObjectStorageProvider {
  readonly providerName: string;
  putObject(params: PutObjectParams): Promise<StoredObjectInfo>;
  putObjectFromFile(params: PutObjectFromFileParams): Promise<StoredObjectInfo>;
  getObject(key: string): Promise<Buffer | null>;
  headObject(key: string): Promise<StoredObjectInfo | null>;
  exists?(key: string): Promise<boolean>;
  verifyObjectIntegrity?(key: string): Promise<IntegrityVerificationResult>;
  pruneExpiredObjects?(maxAgeMs: number, nowMs?: number): Promise<RetentionPruneResult>;
  getHealth?(): Promise<StorageProviderHealth>;
  deleteObject(key: string): Promise<boolean>;
  listObjects(prefix?: string): Promise<StoredObjectInfo[]>;
  getLocalFilePath?(key: string): Promise<string | null>;
}

export function getObjectRetentionDays(): number {
  const days = Number(process.env.OBJECT_RETENTION_DAYS);
  return Number.isFinite(days) && days > 0 ? Math.round(days) : 30;
}

export function getCloudObjectStorageConfig(): CloudStorageProviderConfig | null {
  const provider = process.env.CLOUD_STORAGE_PROVIDER?.trim().toLowerCase();
  const bucket = process.env.S3_BUCKET?.trim() || process.env.CLOUD_STORAGE_BUCKET?.trim();
  const hasCreds = Boolean(
    process.env.AWS_ACCESS_KEY_ID?.trim() || process.env.GCS_PROJECT_ID?.trim()
  );
  if (!provider || (provider !== 's3' && provider !== 'gcs' && provider !== 'r2')) {
    return null;
  }
  return {
    provider,
    bucket: bucket || '',
    endpoint: process.env.CLOUD_STORAGE_ENDPOINT?.trim(),
    configured: Boolean(bucket && hasCreds)
  };
}

export function normalizeStorageKey(rawKey: string): string {
  const cleaned = rawKey.trim().replace(/^\/+/, '');
  if (
    !cleaned ||
    cleaned.includes('..') ||
    cleaned.includes('\\') ||
    cleaned.includes('\0') ||
    !/^[A-Za-z0-9._/-]{1,240}$/.test(cleaned)
  ) {
    throw new ApiError(400, 'INVALID_STORAGE_KEY', 'Object storage key contains disallowed characters.');
  }
  return cleaned;
}

export function getDefaultObjectStorageDir(): string {
  const custom =
    process.env.ARTIFACT_STORAGE_DIR?.trim() ||
    process.env.UPLOAD_STORAGE_DIR?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.tmpdir(), 'studiopulse-storage');
}

export class LocalObjectStorageProvider implements ObjectStorageProvider {
  readonly providerName = 'local_filesystem';
  private readonly rootDirOverride?: string;

  constructor(rootDir?: string) {
    this.rootDirOverride = rootDir ? path.resolve(rootDir) : undefined;
  }

  private getRootDir(): string {
    return this.rootDirOverride ?? getDefaultObjectStorageDir();
  }

  private resolveSafePath(key: string): { root: string; filePath: string; metaPath: string } {
    const normalized = normalizeStorageKey(key);
    const root = path.resolve(this.getRootDir());
    const filePath = path.resolve(root, normalized);
    if (!filePath.startsWith(root + path.sep)) {
      throw new ApiError(500, 'STORAGE_PATH_ERROR', 'Resolved object path escaped storage root.');
    }
    return {
      root,
      filePath,
      metaPath: `${filePath}.spmeta.json`
    };
  }

  async putObject(params: PutObjectParams): Promise<StoredObjectInfo> {
    const normalizedKey = normalizeStorageKey(params.key);
    const { filePath, metaPath } = this.resolveSafePath(normalizedKey);
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    const sha256 = crypto.createHash('sha256').update(params.body).digest('hex');
    const info: StoredObjectInfo = {
      key: normalizedKey,
      sizeBytes: params.body.length,
      contentType: params.contentType,
      sha256,
      createdAt: new Date().toISOString(),
      provider: this.providerName
    };

    await fs.writeFile(filePath, params.body);
    await fs.writeFile(metaPath, JSON.stringify(info), 'utf8');
    return info;
  }

  async putObjectFromFile(params: PutObjectFromFileParams): Promise<StoredObjectInfo> {
    const buf = await fs.readFile(params.filePath);
    return this.putObject({
      key: params.key,
      body: buf,
      contentType: params.contentType
    });
  }

  async getObject(key: string): Promise<Buffer | null> {
    const { filePath } = this.resolveSafePath(key);
    try {
      return await fs.readFile(filePath);
    } catch {
      return null;
    }
  }

  async getLocalFilePath(key: string): Promise<string | null> {
    const { filePath } = this.resolveSafePath(key);
    try {
      await fs.access(filePath);
      return filePath;
    } catch {
      return null;
    }
  }

  async headObject(key: string): Promise<StoredObjectInfo | null> {
    const { filePath, metaPath } = this.resolveSafePath(key);
    try {
      const metaText = await fs.readFile(metaPath, 'utf8');
      return JSON.parse(metaText) as StoredObjectInfo;
    } catch {
      try {
        const stat = await fs.stat(filePath);
        const buf = await fs.readFile(filePath);
        return {
          key: normalizeStorageKey(key),
          sizeBytes: stat.size,
          contentType: 'application/octet-stream',
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
          createdAt: stat.birthtime.toISOString(),
          provider: this.providerName
        };
      } catch {
        return null;
      }
    }
  }

  async deleteObject(key: string): Promise<boolean> {
    const { filePath, metaPath } = this.resolveSafePath(key);
    let deleted = false;
    try {
      await fs.unlink(filePath);
      deleted = true;
    } catch {
      deleted = false;
    }
    try {
      await fs.unlink(metaPath);
    } catch {
      // ignore missing sidecar
    }
    return deleted;
  }

  async listObjects(prefix = ''): Promise<StoredObjectInfo[]> {
    const root = path.resolve(this.getRootDir());
    const cleanPrefix = prefix ? normalizeStorageKey(prefix.replace(/\/+$/, '')) : '';
    const results: StoredObjectInfo[] = [];

    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile() && !entry.name.endsWith('.spmeta.json')) {
          const relKey = path.relative(root, full).split(path.sep).join('/');
          if (!cleanPrefix || relKey.startsWith(cleanPrefix)) {
            const head = await this.headObject(relKey);
            if (head) results.push(head);
          }
        }
      }
    };

    await walk(root);
    return results.sort((a, b) => a.key.localeCompare(b.key));
  }

  async exists(key: string): Promise<boolean> {
    const { filePath } = this.resolveSafePath(key);
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async verifyObjectIntegrity(key: string): Promise<IntegrityVerificationResult> {
    const { filePath, metaPath } = this.resolveSafePath(key);
    let body: Buffer;
    try {
      body = await fs.readFile(filePath);
    } catch {
      return { key: normalizeStorageKey(key), exists: false, valid: false };
    }

    const actualSha256 = crypto.createHash('sha256').update(body).digest('hex');
    let expectedSha256: string | undefined;
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as StoredObjectInfo;
      expectedSha256 = meta.sha256;
    } catch {
      // No sidecar metadata present; cannot mismatch stored digest
    }

    return {
      key: normalizeStorageKey(key),
      exists: true,
      valid: expectedSha256 ? expectedSha256 === actualSha256 : true,
      expectedSha256,
      actualSha256,
      sizeBytes: body.length
    };
  }

  async pruneExpiredObjects(maxAgeMs: number, nowMs = Date.now()): Promise<RetentionPruneResult> {
    const all = await this.listObjects();
    const deletedKeys: string[] = [];
    let freedBytes = 0;

    for (const obj of all) {
      const createdMs = Date.parse(obj.createdAt);
      if (Number.isFinite(createdMs) && nowMs - createdMs > maxAgeMs) {
        const removed = await this.deleteObject(obj.key);
        if (removed) {
          deletedKeys.push(obj.key);
          freedBytes += obj.sizeBytes;
        }
      }
    }

    return {
      scanned: all.length,
      deletedCount: deletedKeys.length,
      freedBytes,
      deletedKeys
    };
  }

  async getHealth(): Promise<StorageProviderHealth> {
    const objects = await this.listObjects();
    const totalSizeBytes = objects.reduce((acc, o) => acc + o.sizeBytes, 0);
    const retentionDays = getObjectRetentionDays();
    const cloudCfg = getCloudObjectStorageConfig();
    const usingDefaultTmp =
      !process.env.ARTIFACT_STORAGE_DIR?.trim() && !process.env.UPLOAD_STORAGE_DIR?.trim();

    return {
      providerName: this.providerName,
      mode: cloudCfg?.configured ? 'cloud_unconfigured' : 'local_filesystem',
      durableAcrossRestarts: !usingDefaultTmp,
      available: true,
      objectCount: objects.length,
      totalSizeBytes,
      retentionDays,
      cloudConfigured: Boolean(cloudCfg?.configured),
      cloudProvider: cloudCfg?.provider,
      notes: cloudCfg?.configured
        ? `Cloud storage (${cloudCfg.provider}) variables detected, but runtime uses local filesystem provider until cloud SDK adapter is verified.`
        : usingDefaultTmp
        ? 'Local filesystem storage active in OS temp directory (development mode; configure ARTIFACT_STORAGE_DIR or cloud object storage for production durability).'
        : 'Local filesystem storage active in configured ARTIFACT_STORAGE_DIR.'
    };
  }
}

export const globalObjectStorage: ObjectStorageProvider = new LocalObjectStorageProvider();
