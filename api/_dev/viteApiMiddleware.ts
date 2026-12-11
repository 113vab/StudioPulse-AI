import path from 'node:path';
import { loadEnv, type Plugin, type ViteDevServer } from 'vite';
import { dispatchApiRequest } from '../_core/http/apiRouter.ts';

export function studioPulseLocalApiPlugin(): Plugin {
  return {
    name: 'studiopulse-local-api',
    apply: 'serve',
    config() {
      // Let API route security middleware govern CORS and OPTIONS preflight for /api/*
      return {
        server: {
          cors: false
        }
      };
    },
    configureServer(server: ViteDevServer) {
      const rootDir = server.config.root || process.cwd();
      const envVars = loadEnv(server.config.mode, rootDir, '');
      for (const [k, v] of Object.entries(envVars)) {
        if (process.env[k] === undefined) {
          process.env[k] = v;
        }
      }

      const apiRoot = path.resolve(rootDir, 'api');

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url || '/';
        if (!rawUrl.startsWith('/api/')) {
          return next();
        }
        void dispatchApiRequest(req, res, {
          apiRoot,
          loadModule: (filePath) => server.ssrLoadModule(filePath)
        });
      });
    }
  };
}
