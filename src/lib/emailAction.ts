export function parseEmailAction(url: URL) {
  const mode = url.pathname.slice(1);
  if (mode !== 'verify-email' && mode !== 'reset-password' && mode !== 'accept-invitation') return null;
  const token = new URLSearchParams(url.hash.slice(1)).get('token') ?? url.searchParams.get('token');
  if (!token || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) return null;
  return { mode, token } as const;
}
