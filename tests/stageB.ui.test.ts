import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  ApiClientError,
  authApi,
  getInMemoryCsrfToken,
  onSessionExpired,
  projectsApi,
  setInMemoryCsrfToken
} from '../src/lib/apiClient.ts';

describe('Stage B — Authentication & Workspace SaaS Frontend', () => {
  it('[Local Real-Service SSR] compiles via Vite and renders AuthPortalView, WorkspacePlatformPage & App safely', async () => {
    const vite = await createServer({
      server: { port: 0, host: '127.0.0.1' },
      appType: 'custom',
      logLevel: 'silent'
    });

    try {
      const [platformMod, authViewMod, wsViewMod, appMod] = await Promise.all([
        vite.ssrLoadModule('/src/context/PlatformContext.tsx'),
        vite.ssrLoadModule('/src/components/pages/AuthPortalView.tsx'),
        vite.ssrLoadModule('/src/components/pages/WorkspacePlatformPage.tsx'),
        vite.ssrLoadModule('/src/App.tsx')
      ]);

      const { PlatformProvider } = platformMod as { PlatformProvider: React.FC<{ children: React.ReactNode }> };
      const { AuthPortalView } = authViewMod as { AuthPortalView: React.FC<{ initialMode?: string }> };
      const { WorkspacePlatformPage } = wsViewMod as { WorkspacePlatformPage: React.FC };
      const AppComponent = (appMod as { default: React.FC }).default;

      const landingHtml = renderToStaticMarkup(
        React.createElement(
          PlatformProvider,
          null,
          React.createElement(AuthPortalView, { initialMode: 'login', onExploreDemo: () => {} })
        )
      );
      assert.ok(landingHtml.includes('Sign in to StudioPulse'));
      assert.ok(landingHtml.includes('P.1203 Benchmark Preview'));

      const registerHtml = renderToStaticMarkup(
        React.createElement(
          PlatformProvider,
          null,
          React.createElement(AuthPortalView, { initialMode: 'register' })
        )
      );
      assert.ok(registerHtml.includes('Create StudioPulse Account'));

      const resetHtml = renderToStaticMarkup(
        React.createElement(
          PlatformProvider,
          null,
          React.createElement(AuthPortalView, { initialMode: 'reset-password' })
        )
      );
      assert.ok(resetHtml.includes('Complete Password Reset'));

      const wsGuardHtml = renderToStaticMarkup(
        React.createElement(PlatformProvider, null, React.createElement(WorkspacePlatformPage))
      );
      assert.ok(wsGuardHtml.includes('Authentication Required'));

      const appHtml = renderToStaticMarkup(React.createElement(AppComponent));
      assert.ok(appHtml.includes('Workspaces &amp; Auth'));
      assert.ok(appHtml.includes('Sign In'));
    } finally {
      await vite.close();
    }
  });

  it('[Unit] apiClient stores CSRF only in memory, sends credentials:include, and handles 401 session expiration cleanly', async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let expiredFired = false;

    setInMemoryCsrfToken(null);
    onSessionExpired(() => {
      expiredFired = true;
    });

    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const urlStr = String(url);
      calls.push({ url: urlStr, init });
      if (urlStr === '/api/auth/login') {
        return new Response(
          JSON.stringify({
            authenticated: true,
            user: {
              userId: 'u-1',
              email: 'a@example.com',
              displayName: 'Alice',
              emailVerified: true,
              accountStatus: 'active'
            },
            session: {
              sessionId: 's-1',
              expiresAt: new Date().toISOString(),
              absoluteExpiresAt: new Date().toISOString()
            },
            csrfToken: 'csrf-secret-memory-only'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr === '/api/projects') {
        return new Response(
          JSON.stringify({
            error: { code: 'SESSION_EXPIRED', message: 'Expired', requestId: 'req-401' }
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    try {
      await authApi.login({ email: 'a@example.com', password: 'StrongPassword!123' });
      assert.equal(getInMemoryCsrfToken(), 'csrf-secret-memory-only');

      await assert.rejects(
        () => projectsApi.create({ ownershipScope: 'personal', name: 'Secret' }),
        (err: unknown) => err instanceof ApiClientError && err.status === 401
      );

      assert.equal(calls.length, 2);
      const projectCallInit = calls[1].init;
      assert.ok(projectCallInit);
      assert.equal(projectCallInit.credentials, 'include');
      const projectHeaders = (projectCallInit.headers ?? {}) as Record<string, string>;
      assert.equal(projectHeaders['X-CSRF-Token'], 'csrf-secret-memory-only');
      assert.equal(getInMemoryCsrfToken(), null);
      assert.equal(expiredFired, true);
    } finally {
      onSessionExpired(null);
      setInMemoryCsrfToken(null);
      globalThis.fetch = originalFetch;
    }
  });
});
