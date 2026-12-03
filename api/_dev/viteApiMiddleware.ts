import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv, type Plugin, type ViteDevServer } from 'vite';

interface ResolvedRoute {
  filePath: string;
  params: Record<string, string>;
}

function matchApiFile(apiRoot: string, pathname: string): ResolvedRoute | null {
  const cleanPath = pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
  const segments = cleanPath ? cleanPath.split('/') : [];
  if (segments.length === 0) return null;

  // Reject private underscored helper paths
  if (segments.some((seg) => seg.startsWith('_'))) {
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

    if (isLast) {
      const exactTs = entries.find((e) => e.isFile() && e.name === `${segment}.ts`);
      if (exactTs) {
        return { filePath: path.join(dir, exactTs.name), params };
      }
      const paramTs = entries.find(
        (e) => e.isFile() && /^\[[^/\]]+\]\.ts$/.test(e.name)
      );
      if (paramTs) {
        const paramName = paramTs.name.slice(1, -4);
        return {
          filePath: path.join(dir, paramTs.name),
          params: { ...params, [paramName]: decodeURIComponent(segment) }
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

    const paramDir = entries.find(
      (e) => e.isDirectory() && /^\[[^/\]]+\]$/.test(e.name)
    );
    if (paramDir) {
      const paramName = paramDir.name.slice(1, -1);
      const found = walk(path.join(dir, paramDir.name), index + 1, {
        ...params,
        [paramName]: decodeURIComponent(segment)
      });
      if (found) return found;
    }

    return null;
  };

  return walk(apiRoot, 0, {});
}

async function readRequestBuffer(req: IncomingMessage, maxBytes = 10 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Request body exceeded ${maxBytes} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function createResponseAdapter(res: ServerResponse) {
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
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(data));
      }
      return adapter;
    }
  };
  return adapter;
}

export function studioPulseLocalApiPlugin(): Plugin {
  return {
    name: 'studiopulse-local-api',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      const rootDir = server.config.root || process.cwd();
      const envVars = loadEnv(server.config.mode, rootDir, '');
      for (const [k, v] of Object.entries(envVars)) {
        if (process.env[k] === undefined) {
          process.env[k] = v;
        }
      }

      const apiRoot = path.resolve(rootDir, 'api');

      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || '/';
        if (!rawUrl.startsWith('/api/')) {
          return next();
        }

        const parsedUrl = new URL(rawUrl, 'http://localhost');
        const resolved = matchApiFile(apiRoot, parsedUrl.pathname);
        if (!resolved) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: `No API handler for ${parsedUrl.pathname}` } }));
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
            const maxBytes = contentType.startsWith('multipart/form-data') || contentType.startsWith('application/octet-stream')
              ? 120 * 1024 * 1024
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

          const mod = await server.ssrLoadModule(resolved.filePath);
          const handler = mod.default;
          if (typeof handler !== 'function') {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: { code: 'INVALID_HANDLER', message: 'API route missing default export handler.' } }));
            return;
          }

          await handler(reqAdapter, resAdapter);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Local API execution error';
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
          }
          res.end(JSON.stringify({ error: { code: 'LOCAL_API_ERROR', message: msg } }));
        }
      });
    }
  };
}
