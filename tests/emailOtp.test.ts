import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { deriveEmailToken, issueEmailCode } from '../api/_core/auth/emailOtp.ts';
import { resolveAuthEmailProvider, GmailEmailProvider, setAuthEmailProviderForTests, ResendEmailProvider, getDevEmailOutbox } from '../api/_core/email/emailProvider.ts';
import { startThreeRolePostgresCluster } from './helpers/pgCluster.ts';
import { startProductionServer } from '../api/_server/productionServer.ts';

test('OTP is bound to its request and purpose; includes leading zeros', () => {
  const prior = process.env.AUTH_RATE_LIMIT_PEPPER;
  try {
    process.env.AUTH_RATE_LIMIT_PEPPER = randomBytes(32).toString('hex');
    const a = issueEmailCode('verify_email');
    assert.match(a.otp, /^\d{6}$/);
    assert.equal(deriveEmailToken('verify_email', a.challenge, a.otp), a.rawToken);
    assert.notEqual(deriveEmailToken('password_reset', a.challenge, a.otp), a.rawToken);
    assert.notEqual(deriveEmailToken('verify_email', issueEmailCode('verify_email').challenge, a.otp), a.rawToken);
    assert.ok(deriveEmailToken('verify_email', a.challenge, '000001'));
    assert.equal(deriveEmailToken('verify_email', a.challenge, '12345'), null);
  } finally {
    if (prior === undefined) delete process.env.AUTH_RATE_LIMIT_PEPPER;
    else process.env.AUTH_RATE_LIMIT_PEPPER = prior;
  }
});

test('Resend payload includes the OTP in both email formats', async () => {
  const provider = new ResendEmailProvider({
    apiKey: 'stub', fromEmail: 'test@example.invalid',
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      assert.match(body.text, /012345/);
      assert.match(body.html, /012345/);
      assert.ok(!body.subject.includes('012345'));
      return Response.json({ id: 'test' });
    }
  });
  const params = { to: 'user@example.invalid', displayName: 'Example', expiresAt: new Date().toISOString(), rawToken: 'a'.repeat(43), otp: '012345' };
  await provider.sendVerificationEmail(params);
  await provider.sendPasswordResetEmail(params);
});

test('HTTP signup, verification, one-time use, reset and login on isolated Postgres', async t => {
  const cluster = await startThreeRolePostgresCluster();
  t.after(() => cluster.stop());
  const prior = process.env;
  process.env = { ...prior, NODE_ENV: 'test', PG_SSL: 'disable', DATABASE_URL: cluster.appUrl,
    CSRF_SECRET: randomBytes(32).toString('hex'), AUTH_RATE_LIMIT_PEPPER: randomBytes(32).toString('hex'),
    ALLOW_UNVERIFIED_PERSONAL_LOGIN: 'false' };
  t.after(() => { process.env = prior; });
  const server = await startProductionServer({ host: '127.0.0.1', port: 0 });
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.port;
  process.env.CORS_ALLOWED_ORIGINS = origin;
  const post = (path: string, body: object) => fetch(origin + '/api/auth/' + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const email = 'tester@example.invalid';
  const credentials = { email, password: randomBytes(25).toString('hex') };
  const failed = new ResendEmailProvider({
    apiKey: 'stub', fromEmail: 'test@example.invalid', fetchImpl: async () => new Response(null, { status: 403 })
  });
  setAuthEmailProviderForTests(failed);
  try {
    const rejected = await post('register', { ...credentials, email: 'retry@example.invalid', displayName: 'Retry' });
    assert.equal(rejected.status, 503);
  } finally { setAuthEmailProviderForTests(null); }
  const retry = await post('verify-email/request', { email: 'retry@example.invalid' });
  assert.equal(retry.status, 202);
  const recovered = await retry.json() as { challenge: string };
  const fresh = getDevEmailOutbox().at(-1)!;
  assert.equal(fresh.to, 'retry@example.invalid');
  assert.equal((await post('verify-email/confirm', { challenge: recovered.challenge, otp: fresh.otp })).status, 200);
  const signup = await post('register', { ...credentials, displayName: 'Tester' });
  assert.equal(signup.status, 202);
  const { challenge } = await signup.json() as { challenge: string };
  const mail = getDevEmailOutbox().at(-1)!;
  assert.ok(mail.otp);
  const early = await post('login', credentials);
  assert.equal(early.status, 403);
  assert.equal(early.headers.get('set-cookie'), null);
  const verify = 'verify-email/confirm';
  assert.equal((await post(verify, { challenge, otp: mail.otp === '000000' ? '000001' : '000000' })).status, 400);
  assert.equal((await post(verify, { challenge, otp: mail.otp })).status, 200);
  assert.equal((await post(verify, { token: mail.rawToken })).status, 400);
  const login = await post('login', credentials);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const reset = await post('password-reset/request', { email });
  const ticket = await reset.json() as { challenge: string };
  const resetMail = getDevEmailOutbox().at(-1)!;
  const newPassword = randomBytes(25).toString('hex');
  assert.equal((await post('password-reset/confirm', { challenge: ticket.challenge, otp: resetMail.otp, newPassword })).status, 200);
  assert.equal((await fetch(origin + '/api/auth/me', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await post('login', credentials)).status, 401);
  assert.equal((await post('login', { email, password: newPassword })).status, 200);
});

test('Gmail requires an app password, overrides Resend and stays off during tests', () => {
  const prior = process.env;
  try {
    process.env = { ...prior, NODE_ENV: 'development', EMAIL_PROVIDER: 'gmail',
      GMAIL_USER: 'example@gmail.com', GMAIL_APP_PASSWORD: '', RESEND_API_KEY: 'test-resend-key', RESEND_FROM_EMAIL: 'test@example.invalid' };
    assert.equal(resolveAuthEmailProvider().isConfigured(), false);
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
    assert.ok(resolveAuthEmailProvider() instanceof GmailEmailProvider);
    process.env.NODE_ENV = 'test';
    assert.equal(resolveAuthEmailProvider().name, 'dev_outbox');
  } finally { process.env = prior; }
});
