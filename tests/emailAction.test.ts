import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEmailAction } from '../src/lib/emailAction.ts';
import { ResendEmailProvider, resolveAuthEmailProvider } from '../api/_core/email/emailProvider.ts';

const rawToken = 'A'.repeat(43);
const input = { rawToken, displayName: 'Tester', to: 'test@example.com', expiresAt: '2030-01-01T00:00:00Z' };

test('verification, reset and invite messages contain working app links', async () => {
  const bodies: string[] = [];
  const sender = new ResendEmailProvider({
    apiKey: 'test-only', fromEmail: 'sender@example.com',
    fetchImpl: async (_url, options) => {
      bodies.push(JSON.parse(String(options?.body)).text);
      return Response.json({ id: 'fixture' });
    }
  });
  await sender.sendVerificationEmail(input);
  await sender.sendPasswordResetEmail(input);
  await sender.sendWorkspaceInvitationEmail({ ...input, workspaceName: 'Team', inviterName: 'Owner', role: 'VIEWER' });
  for (const [i, mode] of ['verify-email', 'reset-password', 'accept-invitation'].entries()) {
    const url = new URL(bodies[i].split('\n').find(line => line.startsWith('http'))!);
    assert.equal(url.search, '');
    assert.deepEqual(parseEmailAction(url), { mode, token: rawToken });
  }
});

test('old email links still work and unrelated routes are ignored', () => {
  assert.equal(parseEmailAction(new URL('https://example.com/verify-email?token=' + rawToken))?.token, rawToken);
  assert.equal(parseEmailAction(new URL('https://example.com/reset-password#token=bad')), null);
  assert.equal(parseEmailAction(new URL('https://example.com/other#token=' + rawToken)), null);
});

test('explicit Resend configuration never silently falls back to a local outbox', () => {
  const before = process.env;
  try {
    process.env = { ...before, NODE_ENV: 'development', EMAIL_PROVIDER: 'resend', RESEND_API_KEY: '' };
    assert.equal(resolveAuthEmailProvider().isConfigured(), false);
  } finally { process.env = before; }
});
