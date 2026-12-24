import crypto from 'node:crypto';
import { globalLogger } from '../observability/logger.ts';

export type EmailKind = 'verify_email' | 'password_reset' | 'workspace_invitation';

export interface OutboxEmailRecord {
  id: string;
  kind: EmailKind;
  to: string;
  subject: string;
  rawToken: string;
  otp?: string;
  actionUrl: string;
  expiresAt: string;
  createdAt: string;
  correlationId?: string;
}

export interface EmailSendResult {
  dispatched: boolean;
  provider: 'gmail' | 'resend' | 'dev_outbox';
  messageId: string;
}

export class EmailDeliveryError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, message: string, status = 503) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.code = code;
    this.status = status;
  }
}

export interface AuthEmailProvider {
  readonly name: 'gmail' | 'resend' | 'dev_outbox' | 'unconfigured';
  isConfigured(): boolean;
  sendVerificationEmail(params: {
    to: string;
    displayName: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult>;
  sendPasswordResetEmail(params: {
    to: string;
    displayName: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult>;
  sendWorkspaceInvitationEmail(params: {
    to: string;
    workspaceName: string;
    inviterName: string;
    role: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult>;
}

const MAX_DEV_OUTBOX_ITEMS = 200;
const DEV_OUTBOX_SYMBOL = Symbol.for('studiopulse.auth.devEmailOutbox');

function getDevOutboxArray(): OutboxEmailRecord[] {
  const holder = globalThis as Record<symbol, OutboxEmailRecord[] | undefined>;
  let arr = holder[DEV_OUTBOX_SYMBOL];
  if (!arr) {
    arr = [];
    holder[DEV_OUTBOX_SYMBOL] = arr;
  }
  return arr;
}

let testProviderOverride: AuthEmailProvider | null = null;

export function getDevEmailOutbox(): OutboxEmailRecord[] {
  return [...getDevOutboxArray()];
}

export function clearDevEmailOutbox(): void {
  getDevOutboxArray().length = 0;
}

export function setAuthEmailProviderForTests(provider: AuthEmailProvider | null): void {
  testProviderOverride = provider;
}

function resolvePublicAppBaseUrl(): string {
  const configured =
    process.env.APP_PUBLIC_URL?.trim() ||
    process.env.PUBLIC_APP_URL?.trim() ||
    process.env.VITE_APP_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || (!isProductionRuntime() && parsed.protocol === 'http:')) {
        return parsed.origin;
      }
    } catch {
      // Fall back to localhost in non-production contexts only.
    }
  }
  if (isProductionRuntime()) {
    throw new EmailDeliveryError('INVALID_APP_URL', 'Configure APP_PUBLIC_URL for email links.');
  }
  return 'http://localhost:5173';
}

function buildActionUrl(path: string, rawToken: string): string {
  const base = resolvePublicAppBaseUrl();
  const url = new URL(path, base);
  url.hash = new URLSearchParams({ token: rawToken }).toString();
  return url.toString();
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildEmailContent(
  kind: EmailKind,
  displayName: string,
  actionUrl: string,
  expiresAt: string,
  inviteMeta?: { workspaceName: string; inviterName: string; role: string }
): { subject: string; text: string; html: string } {
  const safeName = displayName.trim() || 'there';
  if (kind === 'verify_email') {
    const subject = 'Verify your StudioPulse AI email address';
    const text = [
      `Hi ${safeName},`,
      '',
      'Please verify your StudioPulse AI email address by opening the link below:',
      actionUrl,
      '',
      `This single-use verification link expires at ${expiresAt}.`,
      'If you did not create this account, you can ignore this email.'
    ].join('\n');
    const html = [
      `<p>Hi ${escapeHtml(safeName)},</p>`,
      '<p>Please verify your StudioPulse AI email address using the single-use link below:</p>',
      `<p><a href="${escapeHtml(actionUrl)}">Verify Email Address</a></p>`,
      `<p>This link expires at ${escapeHtml(expiresAt)}. If you did not request this, you can safely ignore this message.</p>`
    ].join('');
    return { subject, text, html };
  }

  if (kind === 'workspace_invitation' && inviteMeta) {
    const subject = `You're invited to ${inviteMeta.workspaceName} on StudioPulse AI`;
    const text = [
      `Hi ${safeName},`,
      '',
      `${inviteMeta.inviterName} invited you to join the "${inviteMeta.workspaceName}" workspace on StudioPulse AI as ${inviteMeta.role}.`,
      'Open StudioPulse AI and accept this invitation in your Workspaces panel:',
      actionUrl,
      '',
      `This single-use invitation expires at ${expiresAt}.`
    ].join('\n');
    const html = [
      `<p>Hi ${escapeHtml(safeName)},</p>`,
      `<p><strong>${escapeHtml(inviteMeta.inviterName)}</strong> invited you to join <strong>${escapeHtml(inviteMeta.workspaceName)}</strong> as <strong>${escapeHtml(inviteMeta.role)}</strong>.</p>`,
      `<p><a href="${escapeHtml(actionUrl)}">Review Invitation</a></p>`,
      `<p>This single-use invitation expires at ${escapeHtml(expiresAt)}.</p>`
    ].join('');
    return { subject, text, html };
  }

  const subject = 'Reset your StudioPulse AI password';
  const text = [
    `Hi ${safeName},`,
    '',
    'A password reset was requested for your StudioPulse AI account.',
    'Use the single-use link below to choose a new password:',
    actionUrl,
    '',
    `This link expires at ${expiresAt}. If you did not request a reset, ignore this email.`
  ].join('\n');
  const html = [
    `<p>Hi ${escapeHtml(safeName)},</p>`,
    '<p>A password reset was requested for your StudioPulse AI account. Use the single-use link below to set a new password:</p>',
    `<p><a href="${escapeHtml(actionUrl)}">Reset Password</a></p>`,
    `<p>This link expires at ${escapeHtml(expiresAt)}. If you did not request a reset, you can safely ignore this email.</p>`
  ].join('');
  return { subject, text, html };
}

class DevOutboxEmailProvider implements AuthEmailProvider {
  readonly name = 'dev_outbox' as const;

  isConfigured(): boolean {
    return true;
  }

  private record(
    kind: EmailKind,
    params: {
      to: string;
      displayName: string;
      rawToken: string;
      otp?: string;
      expiresAt: string;
      correlationId?: string;
      inviteMeta?: { workspaceName: string; inviterName: string; role: string };
    }
  ): EmailSendResult {
    const path =
      kind === 'verify_email'
        ? '/verify-email'
        : kind === 'workspace_invitation'
          ? '/accept-invitation'
          : '/reset-password';
    const actionUrl = buildActionUrl(path, params.rawToken);
    const { subject } = buildEmailContent(
      kind,
      params.displayName,
      actionUrl,
      params.expiresAt,
      params.inviteMeta
    );
    const id = `outbox_${crypto.randomUUID()}`;
    const devOutbox = getDevOutboxArray();
    devOutbox.push({
      id,
      kind,
      to: params.to,
      subject,
      otp: params.otp,
      rawToken: params.rawToken,
      actionUrl,
      expiresAt: params.expiresAt,
      createdAt: new Date().toISOString(),
      correlationId: params.correlationId
    });
    if (devOutbox.length > MAX_DEV_OUTBOX_ITEMS) {
      devOutbox.splice(0, devOutbox.length - MAX_DEV_OUTBOX_ITEMS);
    }
    globalLogger.info('auth.email.dev_outbox_recorded', {
      correlationId: params.correlationId,
      details: { provider: this.name, kind, messageId: id }
    });
    return {
      dispatched: true,
      provider: this.name,
      messageId: id
    };
  }

  async sendVerificationEmail(params: {
    to: string;
    displayName: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult> {
    return this.record('verify_email', params);
  }

  async sendPasswordResetEmail(params: {
    to: string;
    displayName: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult> {
    return this.record('password_reset', params);
  }

  async sendWorkspaceInvitationEmail(params: {
    to: string;
    workspaceName: string;
    inviterName: string;
    role: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult> {
    return this.record('workspace_invitation', {
      to: params.to,
      displayName: params.to,
      rawToken: params.rawToken,
      expiresAt: params.expiresAt,
      correlationId: params.correlationId,
      inviteMeta: {
        workspaceName: params.workspaceName,
        inviterName: params.inviterName,
        role: params.role
      }
    });
  }
}

type Message = { to: string; subject: string; text: string; html: string };
abstract class TransactionalEmailProvider implements AuthEmailProvider {
  abstract readonly name: 'resend' | 'gmail';
  abstract isConfigured(): boolean;
  protected abstract deliver(mail: Message, kind: EmailKind, correlationId?: string): Promise<EmailSendResult>;

  private async dispatch(
    kind: EmailKind,
    params: {
      to: string;
      displayName: string;
      rawToken: string;
      otp?: string;
      expiresAt: string;
      correlationId?: string;
      inviteMeta?: { workspaceName: string; inviterName: string; role: string };
    }
  ): Promise<EmailSendResult> {
    const path =
      kind === 'verify_email'
        ? '/verify-email'
        : kind === 'workspace_invitation'
          ? '/accept-invitation'
          : '/reset-password';
    const actionUrl = buildActionUrl(path, params.rawToken);
    const { subject, text, html } = buildEmailContent(
      kind,
      params.displayName,
      actionUrl,
      params.expiresAt,
      params.inviteMeta
    );

    const code = params.otp && /^\d{6}$/.test(params.otp) ? params.otp : null;
    const codeText = code ? `Your StudioPulse code: ${code}\nValid for 10 minutes. Never share this code.\n\n` : '';
    const codeHtml = code ? `<p>Your StudioPulse code</p><p style="font-size:32px;letter-spacing:6px;font-weight:bold">${code}</p><p>Valid for 10 minutes. Never share this code.</p>` : '';
    return this.deliver({ to: params.to, subject, text: codeText + text, html: codeHtml + html }, kind, params.correlationId);
  }

  async sendVerificationEmail(params: {
    to: string;
    displayName: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult> {
    return this.dispatch('verify_email', params);
  }

  async sendPasswordResetEmail(params: {
    to: string;
    displayName: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult> {
    return this.dispatch('password_reset', params);
  }

  async sendWorkspaceInvitationEmail(params: {
    to: string;
    workspaceName: string;
    inviterName: string;
    role: string;
    rawToken: string;
    otp?: string;
    expiresAt: string;
    correlationId?: string;
  }): Promise<EmailSendResult> {
    return this.dispatch('workspace_invitation', {
      to: params.to,
      displayName: params.to,
      rawToken: params.rawToken,
      expiresAt: params.expiresAt,
      correlationId: params.correlationId,
      inviteMeta: {
        workspaceName: params.workspaceName,
        inviterName: params.inviterName,
        role: params.role
      }
    });
  }
}

export class ResendEmailProvider extends TransactionalEmailProvider {
  readonly name = 'resend' as const;
  private readonly apiKey: string;
  private readonly fromEmail: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { apiKey: string; fromEmail: string; fetchImpl?: typeof fetch }) {
    super();
    this.apiKey = options.apiKey;
    this.fromEmail = options.fromEmail;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.fromEmail);
  }

  protected async deliver(mail: Message, kind: EmailKind, correlationId?: string): Promise<EmailSendResult> {
    const response = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: this.fromEmail,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html
      })
    });

    if (!response.ok) {
      globalLogger.error('auth.email.resend_failed', {
        correlationId,
        status: response.status,
        errorCode: 'EMAIL_DELIVERY_FAILED',
        details: { kind }
      });
      throw new EmailDeliveryError(
        'EMAIL_DELIVERY_FAILED',
        'Transactional email delivery failed.',
        503
      );
    }

    const body = (await response.json().catch(() => ({}))) as { id?: string };
    const messageId = typeof body.id === 'string' && body.id ? body.id : `resend_${crypto.randomUUID()}`;
    globalLogger.info('auth.email.resend_dispatched', {
      correlationId,
      details: { provider: this.name, kind, messageId }
    });
    return {
      dispatched: true,
      provider: this.name,
      messageId
    };
  }

}
export class GmailEmailProvider extends TransactionalEmailProvider {
  readonly name = 'gmail' as const;
  private readonly user: string;
  private readonly pass: string;

  constructor(user: string, password: string) {
    super();
    this.user = user.trim();
    this.pass = password.replace(/\s/g, '');
  }

  isConfigured() {
    return /^[a-z0-9._+-]+@gmail\.com$/i.test(this.user) && /^[a-z0-9]{16}$/i.test(this.pass);
  }

  protected async deliver(mail: Message, kind: EmailKind, correlationId?: string): Promise<EmailSendResult> {
    try {
      if (!this.isConfigured() || /[\s,;<>]/.test(mail.to)) throw new Error('Invalid mail settings');
      const { createTransport } = await import('nodemailer');
      const smtp = createTransport({
        host: 'smtp.gmail.com', port: 465, secure: true,
        auth: { user: this.user, pass: this.pass },
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
        disableFileAccess: true, disableUrlAccess: true
      });
      const info = await smtp.sendMail({
        ...mail, from: { name: 'StudioPulse AI', address: this.user },
        to: [{ name: '', address: mail.to }]
      });
      if (info.accepted.length !== 1) throw new Error('Recipient rejected');
      return { dispatched: true, provider: this.name, messageId: info.messageId };
    } catch (error) {
      const authFailed = (error as { code?: string })?.code === 'EAUTH';
      globalLogger.error('auth.email.gmail_failed', {
        correlationId, errorCode: authFailed ? 'GMAIL_AUTH_FAILED' : 'EMAIL_DELIVERY_FAILED', details: { kind }
      });
      throw new EmailDeliveryError('EMAIL_DELIVERY_FAILED', 'Transactional email delivery failed.');
    }
  }
}

class UnconfiguredEmailProvider implements AuthEmailProvider {
  readonly name = 'unconfigured' as const;

  isConfigured(): boolean {
    return false;
  }

  private fail(): never {
    throw new EmailDeliveryError(
      'EMAIL_PROVIDER_NOT_CONFIGURED',
      'Email delivery is not configured. Check the selected email provider.',
      503
    );
  }

  async sendVerificationEmail(): Promise<EmailSendResult> {
    return this.fail();
  }

  async sendPasswordResetEmail(): Promise<EmailSendResult> {
    return this.fail();
  }

  async sendWorkspaceInvitationEmail(): Promise<EmailSendResult> {
    return this.fail();
  }
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV?.trim().toLowerCase() === 'production';
}

function getResendConfig(): { apiKey: string; fromEmail: string } | null {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail = process.env.EMAIL_FROM?.trim() || process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || apiKey === 'your_resend_api_key' || apiKey.length < 10) {
    return null;
  }
  if (!fromEmail || !fromEmail.includes('@')) {
    return null;
  }
  return { apiKey, fromEmail };
}

export function resolveAuthEmailProvider(): AuthEmailProvider {
  if (testProviderOverride) {
    return testProviderOverride;
  }

  // Never send real outbound Resend emails during automated tests unless test explicitly overrides provider.
  if (process.env.NODE_ENV?.trim().toLowerCase() === 'test') {
    return new DevOutboxEmailProvider();
  }

  if (process.env.EMAIL_PROVIDER?.trim().toLowerCase() === 'gmail') {
    const gmail = new GmailEmailProvider(process.env.GMAIL_USER ?? '', process.env.GMAIL_APP_PASSWORD ?? '');
    if (!gmail.isConfigured()) return new UnconfiguredEmailProvider();
    if (isProductionRuntime()) resolvePublicAppBaseUrl();
    return gmail;
  }
  const resendConfig = getResendConfig();
  if (isProductionRuntime()) {
    if (resendConfig) {
      resolvePublicAppBaseUrl();
      return new ResendEmailProvider(resendConfig);
    }
    return new UnconfiguredEmailProvider();
  }

  // Local development defaults to safe in-memory outbox (or explicit EMAIL_PROVIDER=resend if configured).
  if (process.env.EMAIL_PROVIDER?.trim().toLowerCase() === 'resend') {
    return resendConfig ? new ResendEmailProvider(resendConfig) : new UnconfiguredEmailProvider();
  }
  return new DevOutboxEmailProvider();
}
