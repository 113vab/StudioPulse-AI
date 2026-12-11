import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resetGlobalPostgresDbForTests } from '../_core/db/postgresDb.ts';
import { dispatchApiRequest } from '../_core/http/apiRouter.ts';
import { globalLogger, redactPathsAndSecretsInString } from '../_core/observability/logger.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

function loadDotEnvDefaults(rootDir: string): void {
  const candidates = ['.env.local', '.env'];
  for (const name of candidates) {
    const filePath = path.join(rootDir, name);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined) continue;
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }
}

function sendStaticFile(
  res: http.ServerResponse,
  filePath: string,
  method: string,
  immutableAsset: boolean
): void {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Cache-Control',
    immutableAsset ? 'public, max-age=31536000, immutable' : 'no-store'
  );

  if (method === 'HEAD') {
    const stat = fs.statSync(filePath);
    res.setHeader('Content-Length', String(stat.size));
    res.end();
    return;
  }

  fs.createReadStream(filePath)
    .on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Failed to read static asset');
      } else {
        res.destroy();
      }
    })
    .pipe(res);
}

export interface ProductionServerOptions {
  port?: number;
  host?: string;
  rootDir?: string;
  apiDir?: string;
  distDir?: string;
  loadModule?: (filePath: string) => Promise<Record<string, unknown>>;
}

export interface RunningProductionServer {
  server: http.Server;
  port: number;
  host: string;
  close: () => Promise<void>;
}

export async function startProductionServer(
  options: ProductionServerOptions = {}
): Promise<RunningProductionServer> {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  loadDotEnvDefaults(rootDir);

  const apiRoot = path.resolve(options.apiDir || path.join(rootDir, 'api'));
  const distRoot = path.resolve(options.distDir || path.join(rootDir, 'dist'));
  const host = options.host || process.env.HOST?.trim() || '0.0.0.0';
  const envPort = process.env.PORT !== undefined ? Number(process.env.PORT) : 4173;
  const port = options.port !== undefined ? options.port : Number.isFinite(envPort) ? envPort : 4173;

  const loadModule =
    options.loadModule ||
    (async (filePath: string) => {
      const modUrl = pathToFileURL(filePath).href;
      return (await import(modUrl)) as Record<string, unknown>;
    });

  const server = http.createServer((req, res) => {
    void (async () => {
      const rawUrl = req.url || '/';
      let pathname = '/';
      try {
        pathname = new URL(rawUrl, 'http://localhost').pathname;
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: { code: 'INVALID_URL', message: 'Malformed request URL.' } }));
        return;
      }

      if (pathname === '/api' || pathname.startsWith('/api/')) {
        await dispatchApiRequest(req, res, {
          apiRoot,
          loadModule
        });
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' } }));
        return;
      }

      if (!fs.existsSync(distRoot)) {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: { code: 'FRONTEND_NOT_BUILT', message: 'Frontend bundle missing.' } }));
        return;
      }

      let decodedPath = pathname;
      try {
        decodedPath = decodeURIComponent(pathname);
      } catch {
        res.statusCode = 400;
        res.end('Invalid URL encoding');
        return;
      }

      const relative = decodedPath.replace(/^\/+/, '') || 'index.html';
      const candidate = path.resolve(distRoot, relative);
      const distPrefix = distRoot.endsWith(path.sep) ? distRoot : `${distRoot}${path.sep}`;
      if (candidate !== distRoot && !candidate.startsWith(distPrefix)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }

      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const isAsset = relative.startsWith('assets/') || relative.startsWith(`assets${path.sep}`);
        sendStaticFile(res, candidate, method, isAsset);
        return;
      }

      // SPA fallback only for non-file navigation routes
      const indexHtml = path.join(distRoot, 'index.html');
      if (fs.existsSync(indexHtml)) {
        sendStaticFile(res, indexHtml, method, false);
        return;
      }

      res.statusCode = 404;
      res.end('Not found');
    })().catch((err) => {
      globalLogger.error('http.production_server.unhandled', {
        details: {
          message: redactPathsAndSecretsInString(err instanceof Error ? err.message : String(err))
        }
      });
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Unexpected server error.' } }));
      }
    });
  });

  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = addr && typeof addr !== 'string' ? addr.port : port;

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    });
    await resetGlobalPostgresDbForTests();
  };

  return {
    server,
    port: actualPort,
    host,
    close
  };
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  startProductionServer()
    .then((running) => {
      globalLogger.info('http.production_server.started', {
        details: {
          host: running.host,
          port: running.port
        }
      });

      const handleSignal = (signal: string) => {
        globalLogger.info('http.production_server.shutting_down', { details: { signal } });
        void running
          .close()
          .then(() => process.exit(0))
          .catch(() => process.exit(1));
      };

      process.on('SIGINT', () => handleSignal('SIGINT'));
      process.on('SIGTERM', () => handleSignal('SIGTERM'));
    })
    .catch((err) => {
      globalLogger.error('http.production_server.boot_failed', {
        details: {
          message: redactPathsAndSecretsInString(err instanceof Error ? err.message : String(err))
        }
      });
      process.exit(1);
    });
}
