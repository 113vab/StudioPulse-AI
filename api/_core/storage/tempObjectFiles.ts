import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getMaxIngestBytes } from '../media/mediaProcessor.ts';
import type { ObjectStorageProvider } from './objectStorage.ts';

export interface MaterializedTempObject {
  tempDir: string;
  filePath: string;
  sizeBytes: number;
  sha256: string;
  cleanup: () => Promise<void>;
}

/**
 * Downloads an object from the active storage provider into a bounded,
 * isolated temporary file and guarantees cleanup when released.
 */
export async function materializeStorageObjectToTemp(
  storage: ObjectStorageProvider,
  storageKey: string,
  options: { maxBytes?: number; extensionHint?: string } = {}
): Promise<MaterializedTempObject | null> {
  const maxBytes = Math.max(1024, options.maxBytes ?? getMaxIngestBytes());
  const head = await storage.headObject(storageKey);
  if (head && head.sizeBytes > maxBytes) {
    throw new Error(
      `Object size (${head.sizeBytes} bytes) exceeds temporary download safety limit (${maxBytes} bytes).`
    );
  }

  const body = await storage.getObject(storageKey);
  if (!body) return null;
  if (body.length > maxBytes) {
    throw new Error(
      `Downloaded object size (${body.length} bytes) exceeds safety limit (${maxBytes} bytes).`
    );
  }

  const extSource = options.extensionHint || path.extname(storageKey) || '.bin';
  const safeExt = /\.[a-zA-Z0-9]{1,8}$/.test(extSource) ? extSource : '.bin';
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'studiopulse-obj-'));
  const filePath = path.join(tempDir, `payload${safeExt}`);
  const cleanup = async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    await fs.writeFile(filePath, body);
    const sha256 = crypto.createHash('sha256').update(body).digest('hex');
    return {
      tempDir,
      filePath,
      sizeBytes: body.length,
      sha256,
      cleanup
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
