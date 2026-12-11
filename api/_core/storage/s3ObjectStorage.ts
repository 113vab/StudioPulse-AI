import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  globalObjectStorage,
  normalizeStorageKey,
  type IntegrityVerificationResult,
  type ObjectStorageProvider,
  type PutObjectFromFileParams,
  type PutObjectParams,
  type StoredObjectInfo
} from './objectStorage.ts';

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function formatAmzDates(now = new Date()): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8)
  };
}

function deriveSigningKey(secretKey: string, dateStamp: string, region: string, service = 's3'): Buffer {
  const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function resolveS3StorageConfig(): S3StorageConfig | null {
  const bucket = process.env.S3_BUCKET?.trim() || process.env.CLOUD_STORAGE_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY?.trim() || process.env.AWS_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }
  const region = process.env.S3_REGION?.trim() || process.env.AWS_REGION?.trim() || 'us-east-1';
  const endpoint =
    process.env.S3_ENDPOINT?.trim() || `https://s3.${region}.amazonaws.com`;
  const forcePathStyle =
    process.env.S3_FORCE_PATH_STYLE === 'true' ||
    Boolean(process.env.S3_ENDPOINT?.trim());
  return {
    bucket,
    region,
    endpoint: endpoint.replace(/\/+$/, ''),
    accessKeyId,
    secretAccessKey,
    forcePathStyle
  };
}

/**
 * Pure AWS Signature Version 4 S3-compatible object storage provider (private buckets by default).
 */
export class S3CompatibleObjectStorageProvider implements ObjectStorageProvider {
  readonly providerName = 's3_compatible';
  private readonly cfg: S3StorageConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: S3StorageConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.cfg = cfg;
    this.fetchImpl = fetchImpl;
  }

  private buildObjectUrlParts(safeKey: string): { host: string; canonicalUri: string; baseUrl: string } {
    const encodedKey = safeKey
      .split('/')
      .map((seg) => encodeRfc3986(seg))
      .join('/');
    const parsed = new URL(this.cfg.endpoint);
    if (this.cfg.forcePathStyle) {
      const canonicalUri = `/${encodeRfc3986(this.cfg.bucket)}/${encodedKey}`;
      return {
        host: parsed.host,
        canonicalUri,
        baseUrl: `${parsed.protocol}//${parsed.host}${canonicalUri}`
      };
    }
    const host = `${this.cfg.bucket}.${parsed.host}`;
    const canonicalUri = `/${encodedKey}`;
    return {
      host,
      canonicalUri,
      baseUrl: `${parsed.protocol}//${host}${canonicalUri}`
    };
  }

  /**
   * Issues an AWS SigV4 presigned GET or PUT URL bounded to 60..900s.
   */
  createPresignedUrl(params: {
    method: 'GET' | 'PUT';
    key: string;
    expiresInSec?: number;
    contentType?: string;
    now?: Date;
  }): { url: string; method: 'GET' | 'PUT'; key: string; expiresAt: string } {
    const safeKey = normalizeStorageKey(params.key);
    const expires = Math.max(60, Math.min(900, Math.floor(params.expiresInSec ?? 300)));
    const now = params.now ?? new Date();
    const { amzDate, dateStamp } = formatAmzDates(now);
    const { host, canonicalUri, baseUrl } = this.buildObjectUrlParts(safeKey);

    const credentialScope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const queryEntries: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${this.cfg.accessKeyId}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expires)],
      ['X-Amz-SignedHeaders', 'host']
    ];
    queryEntries.sort((a, b) => a[0].localeCompare(b[0]));
    const canonicalQuery = queryEntries
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const canonicalHeaders = `host:${host}\n`;
    const canonicalRequest = [
      params.method,
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      'host',
      'UNSIGNED-PAYLOAD'
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest)
    ].join('\n');

    const signingKey = deriveSigningKey(this.cfg.secretAccessKey, dateStamp, this.cfg.region);
    const signature = crypto
      .createHmac('sha256', signingKey)
      .update(stringToSign, 'utf8')
      .digest('hex');

    return {
      url: `${baseUrl}?${canonicalQuery}&X-Amz-Signature=${signature}`,
      method: params.method,
      key: safeKey,
      expiresAt: new Date(now.getTime() + expires * 1000).toISOString()
    };
  }

  private buildBucketUrlParts(query: string): { host: string; canonicalUri: string; baseUrl: string; fullUrl: string } {
    const parsed = new URL(this.cfg.endpoint);
    if (this.cfg.forcePathStyle) {
      const canonicalUri = `/${encodeRfc3986(this.cfg.bucket)}`;
      const baseUrl = `${parsed.protocol}//${parsed.host}${canonicalUri}`;
      return {
        host: parsed.host,
        canonicalUri,
        baseUrl,
        fullUrl: query ? `${baseUrl}?${query}` : baseUrl
      };
    }
    const host = `${this.cfg.bucket}.${parsed.host}`;
    const canonicalUri = `/`;
    const baseUrl = `${parsed.protocol}//${host}/`;
    return {
      host,
      canonicalUri,
      baseUrl,
      fullUrl: query ? `${baseUrl}?${query}` : baseUrl
    };
  }

  private signHeaders(params: {
    method: string;
    safeKey: string | null;
    payloadSha256: string;
    contentType?: string;
    query?: string;
    extraHeaders?: Record<string, string>;
  }): { url: string; headers: Record<string, string> } {
    const { amzDate, dateStamp } = formatAmzDates(new Date());
    const target =
      params.safeKey === null
        ? this.buildBucketUrlParts(params.query ?? '')
        : {
            ...this.buildObjectUrlParts(params.safeKey),
            fullUrl: ''
          };
    if (params.safeKey !== null) {
      target.fullUrl = params.query ? `${target.baseUrl}?${params.query}` : target.baseUrl;
    }

    const headers: Record<string, string> = {
      host: target.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': params.payloadSha256
    };
    if (params.contentType) {
      headers['content-type'] = params.contentType;
    }
    if (params.extraHeaders) {
      for (const [k, v] of Object.entries(params.extraHeaders)) {
        headers[k.toLowerCase()] = v;
      }
    }

    const sortedKeys = Object.keys(headers).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [
      params.method,
      target.canonicalUri,
      params.query ?? '',
      canonicalHeaders,
      signedHeaders,
      params.payloadSha256
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest)
    ].join('\n');
    const signingKey = deriveSigningKey(this.cfg.secretAccessKey, dateStamp, this.cfg.region);
    const signature = crypto
      .createHmac('sha256', signingKey)
      .update(stringToSign, 'utf8')
      .digest('hex');

    headers.authorization =
      `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    return { url: target.fullUrl, headers };
  }

  async putObject(params: PutObjectParams): Promise<StoredObjectInfo> {
    const safeKey = normalizeStorageKey(params.key);
    const digest = sha256Hex(params.body);
    const sseMode = process.env.S3_SERVER_SIDE_ENCRYPTION?.trim();
    const extraHeaders =
      sseMode && sseMode.toLowerCase() === 'none'
        ? undefined
        : { 'x-amz-server-side-encryption': sseMode || 'AES256' };
    const signed = this.signHeaders({
      method: 'PUT',
      safeKey,
      payloadSha256: digest,
      contentType: params.contentType,
      extraHeaders
    });
    const res = await this.fetchImpl(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(params.body)
    });
    if (!res.ok) {
      throw new Error(`S3 putObject failed (${res.status}) for key ${safeKey}`);
    }
    return {
      key: safeKey,
      sizeBytes: params.body.length,
      contentType: params.contentType,
      sha256: digest,
      createdAt: new Date().toISOString(),
      provider: this.providerName
    };
  }

  async putObjectFromFile(params: PutObjectFromFileParams): Promise<StoredObjectInfo> {
    const body = await fs.readFile(params.filePath);
    return this.putObject({
      key: params.key,
      body,
      contentType: params.contentType
    });
  }

  async getObject(key: string): Promise<Buffer | null> {
    const safeKey = normalizeStorageKey(key);
    const emptyHash = sha256Hex('');
    const signed = this.signHeaders({
      method: 'GET',
      safeKey,
      payloadSha256: emptyHash
    });
    const res = await this.fetchImpl(signed.url, {
      method: 'GET',
      headers: signed.headers
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 getObject failed (${res.status}) for key ${safeKey}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async headObject(key: string): Promise<StoredObjectInfo | null> {
    const safeKey = normalizeStorageKey(key);
    const emptyHash = sha256Hex('');
    const signed = this.signHeaders({
      method: 'HEAD',
      safeKey,
      payloadSha256: emptyHash
    });
    const res = await this.fetchImpl(signed.url, {
      method: 'HEAD',
      headers: signed.headers
    });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    return {
      key: safeKey,
      sizeBytes: Number(res.headers.get('content-length') ?? 0),
      contentType: res.headers.get('content-type') || 'application/octet-stream',
      sha256: (res.headers.get('etag') || '').replace(/"/g, ''),
      createdAt: res.headers.get('last-modified') || new Date().toISOString(),
      provider: this.providerName
    };
  }

  async exists(key: string): Promise<boolean> {
    return (await this.headObject(key)) !== null;
  }

  async verifyObjectIntegrity(key: string): Promise<IntegrityVerificationResult> {
    const buf = await this.getObject(key);
    if (!buf) {
      return { key, valid: false, exists: false };
    }
    const actualSha256 = sha256Hex(buf);
    return {
      key,
      valid: true,
      exists: true,
      sizeBytes: buf.length,
      expectedSha256: actualSha256,
      actualSha256
    };
  }

  async deleteObject(key: string): Promise<boolean> {
    const safeKey = normalizeStorageKey(key);
    const emptyHash = sha256Hex('');
    const signed = this.signHeaders({
      method: 'DELETE',
      safeKey,
      payloadSha256: emptyHash
    });
    const res = await this.fetchImpl(signed.url, {
      method: 'DELETE',
      headers: signed.headers
    });
    return res.status === 204 || res.status === 200;
  }

  async listObjects(prefix = ''): Promise<StoredObjectInfo[]> {
    const cleanPrefix = prefix.trim().replace(/^\/+/, '');
    const items: StoredObjectInfo[] = [];
    let continuationToken: string | null = null;
    const emptyHash = sha256Hex('');

    for (let page = 0; page < 10; page += 1) {
      const queryParams: Array<[string, string]> = [['list-type', '2'], ['max-keys', '1000']];
      if (cleanPrefix) queryParams.push(['prefix', cleanPrefix]);
      if (continuationToken) queryParams.push(['continuation-token', continuationToken]);
      queryParams.sort((a, b) => a[0].localeCompare(b[0]));
      const query = queryParams
        .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
        .join('&');

      const signed = this.signHeaders({
        method: 'GET',
        safeKey: null,
        payloadSha256: emptyHash,
        query
      });
      const res = await this.fetchImpl(signed.url, {
        method: 'GET',
        headers: signed.headers
      });
      if (!res.ok) {
        throw new Error(`S3 listObjects failed (${res.status}) for prefix "${cleanPrefix}"`);
      }
      const xml = await res.text();
      const contentsRegex = /<Contents>([\s\S]*?)<\/Contents>/g;
      let m: RegExpExecArray | null;
      while ((m = contentsRegex.exec(xml)) !== null) {
        const block = m[1];
        const key = block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1]?.trim();
        if (!key) continue;
        const sizeBytes = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0);
        const createdAt = block.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1]?.trim() || new Date().toISOString();
        const sha256 = (block.match(/<ETag>([\s\S]*?)<\/ETag>/)?.[1] ?? '').replace(/&quot;|"/g, '').trim();
        items.push({
          key,
          sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
          contentType: 'application/octet-stream',
          sha256,
          createdAt,
          provider: this.providerName
        });
      }

      const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
      const nextTok = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1]?.trim();
      if (!truncated || !nextTok) break;
      continuationToken = nextTok;
    }

    return items;
  }
}

export function resolveActiveObjectStorageProvider(): ObjectStorageProvider {
  const s3Cfg = resolveS3StorageConfig();
  if (s3Cfg) {
    return new S3CompatibleObjectStorageProvider(s3Cfg);
  }
  return globalObjectStorage;
}
