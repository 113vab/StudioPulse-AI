import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  globalLogger,
  redactPathsAndSecretsInString,
  resolveCorrelationId
} from '../observability/logger.ts';

export interface ResolvedRoute {
  filePath: string;
  params: Record<string, string>;
}

export class PayloadTooLargeError extends Error {
  readonly status = 413;
  readonly code = 'PAYLOAD_TOO_LARGE';

  constructor(maxBytes: number) {
    super(`Request body exceeded ${maxBytes} bytes limit.`);
    this.name = 'PayloadTooLargeError';
  }
}

export function matchApiFile(apiRoot: string, pathname: string): ResolvedRoute | null {
  const cleanPath = pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
  const segments = cleanPath ? cleanPath.split('/') : [];
  if (segments.length === 0) return null;

  // Reject private underscored helper paths and dot-segments
  if (segments.some((seg) => !seg || seg.startsWith('_') || seg === '.' || seg === '..')) {
    return null;
  }

  // Exact file match first: e.g. /api/analytics -> api/analytics.ts
  const directFile = path.join(apiRoot, ...segments) + '.ts';
  if (fs.existsSync(directFile) && fs.statSync(directFile).isFile()) {
    return { filePath: directFile, params: {} };
  }

  // Index file match: e.g. /api/videos -> api/videos/index.ts
  const indexFile = path.join(apiRoot, ...segments, 'index.ts');
  if (fs.existsSync(indexFile) && fs.statSync(indexFile).isFile()) {
    return { filePath: indexFile, params: {} };
  }

  // Dynamic segment matching: e.g. api/videos/[id].ts or api/videos/[id]/analyze.ts
  const walk = (dir: string, index: number, params: Record<string, string>): ResolvedRoute | null => {
    if (!fs.existsSync(dir)) return null;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const segment = segments[index];
    const isLast = index === segments.length - 1;

    let decodedSegment = segment;
    try {
      decodedSegment = decodeURIComponent(segment);
    } catch {
      return null;
    }

    if (isLast) {
      const exactTs = entries.find((e) => e.isFile() && e.name === `${segment}.ts`);
      if (exactTs) {
        return { filePath: path.join(dir, exactTs.name), params };
      }
      const paramTs = entries.find((e) => e.isFile() && /^\[[^/\]]+\]\.ts$/.test(e.name));
      if (paramTs) {
        const paramName = paramTs.name.slice(1, -4);
        return {
          filePath: path.join(dir, paramTs.name),
          params: { ...params, [paramName]: decodedSegment }
        };
      }
      const exactDir = entries.find((e) => e.isDirectory() && e.name === segment);
      if (exactDir) {
        const dirIndex = path.join(dir, exactDir.name, 'index.ts');
        if (fs.existsSync(dirIndex)) {
          return { filePath: dirIndex, params };
        }
      }
      return null;
    }

    const exactDir = entries.find((e) => e.isDirectory() && e.name === segment);
    if (exactDir) {
      const found = walk(path.join(dir, exactDir.name), index + 1, params);
      if (found) return found;
    }

    const paramDir = entries.find((e) => e.isDirectory() && /^\[[^/\]]+\]$/.test(e.name));
    if (paramDir) {
      const paramName = paramDir.name.slice(1, -1);
      const found = walk(path.join(dir, paramDir.name), index + 1, {
        ...params,
        [paramName]: decodedSegment
      });
      if (found) return found;
    }

    return null;
  };

  return walk(apiRoot, 0, {});
}

export async function readRequestBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        req.pause();
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

export function createResponseAdapter(res: ServerResponse) {
  let statusCode = 200;
  const adapter = {
    status(code: number) {
      statusCode = code;
      res.statusCode = code;
      return adapter;
    },
    setHeader(name: string, value: string | string[]) {
      res.setHeader(name, value);
      return adapter;
    },
    getHeader(name: string) {
      return res.getHeader(name);
    },
    json(data: unknown) {
      if (!res.headersSent) {
        res.statusCode = statusCode;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(JSON.stringify(data));
      return adapter;
    },
    send(data: unknown) {
      if (!res.headersSent) {
        res.statusCode = statusCode;
      }
      if (Buffer.isBuffer(data) || typeof data === 'string') {
        res.end(data);
      } else {
        if (!res.headersSent && !res.getHeader('Content-Type')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
        }
        res.end(JSON.stringify(data));
      }
      return adapter;
    }
  };
  return adapter;
}

export interface DispatchApiOptions {
  apiRoot: string;
  loadModule: (filePath: string) => Promise<Record<string, unknown>>;
}

export async function dispatchApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: DispatchApiOptions
): Promise<void> {
  const rawUrl = req.url || '/';
  const requestId = resolveCorrelationId(req.headers['x-request-id']);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Correlation-Id', requestId);

  const parsedUrl = new URL(rawUrl, 'http://localhost');
  const resolved = matchApiFile(options.apiRoot, parsedUrl.pathname);
  if (!resolved) {
    globalLogger.warn('http.route.not_found', {
      requestId,
      correlationId: requestId,
      method: (req.method || 'GET').toUpperCase(),
      path: parsedUrl.pathname,
      status: 404,
      errorCode: 'NOT_FOUND'
    });
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        error: { code: 'NOT_FOUND', message: `No API handler for ${parsedUrl.pathname}`, requestId }
      })
    );
    return;
  }

  try {
    const query: Record<string, string | string[]> = { ...resolved.params };
    for (const [k, v] of parsedUrl.searchParams.entries()) {
      const existing = query[k];
      if (existing === undefined) {
        query[k] = v;
      } else if (Array.isArray(existing)) {
        existing.push(v);
      } else {
        query[k] = [existing, v];
      }
    }

    const method = (req.method || 'GET').toUpperCase();
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    let body: unknown = undefined;

    if (method !== 'GET' && method !== 'HEAD') {
      const maxBytes =
        contentType.startsWith('multipart/form-data') || contentType.startsWith('application/octet-stream')
          ? 120 * 1024 * 1024
          : parsedUrl.pathname.startsWith('/api/datasets') || parsedUrl.pathname.startsWith('/api/project-videos')
            ? 25 * 1024 * 1024
            : 2 * 1024 * 1024;
      const rawBuffer = await readRequestBuffer(req, maxBytes);
      if (rawBuffer.length > 0) {
        if (contentType.includes('application/json')) {
          body = rawBuffer.toString('utf8');
        } else {
          body = rawBuffer;
        }
      }
    }

    const reqAdapter = Object.assign(req, {
      query,
      body
    });
    const resAdapter = createResponseAdapter(res);

    const mod = await options.loadModule(resolved.filePath);
    const handler = mod.default;
    if (typeof handler !== 'function') {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: { code: 'INVALID_HANDLER', message: 'API route missing default export handler.', requestId }
        })
      );
      return;
    }

    await (handler as (reqArg: unknown, resArg: unknown) => Promise<unknown> | unknown)(reqAdapter, resAdapter);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      if (!res.headersSent) {
        res.statusCode = 413;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(
        JSON.stringify({
          error: { code: 'PAYLOAD_TOO_LARGE', message: err.message, requestId }
        })
      );
      return;
    }

    const safeMsg = redactPathsAndSecretsInString(
      err instanceof Error ? err.message : 'API execution error'
    );
    globalLogger.error('http.api_router.error', {
      requestId,
      correlationId: requestId,
      method: (req.method || 'GET').toUpperCase(),
      path: parsedUrl.pathname,
      status: 500,
      errorCode: 'INTERNAL_API_ERROR',
      details: { message: safeMsg }
    });
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify({ error: { code: 'INTERNAL_API_ERROR', message: safeMsg, requestId } }));
  }
}
