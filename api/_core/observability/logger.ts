import crypto from 'node:crypto';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  event: string;
  requestId?: string;
  correlationId?: string;
  jobId?: string;
  videoId?: string;
  sessionId?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  errorCode?: string;
  details?: Record<string, unknown>;
}

export interface ObservabilityMetricsSnapshot {
  startedAt: string;
  totalRequests: number;
  errorRequests: number;
  rateLimitedRequests: number;
  statusBuckets: {
    '2xx': number;
    '3xx': number;
    '4xx': number;
    '5xx': number;
  };
  avgHttpLatencyMs: number;
  jobsStarted: number;
  jobsCompleted: number;
  jobsDegraded: number;
  jobsFailed: number;
  jobRetries: number;
  avgJobDurationMs: number;
  recentLogs: StructuredLogEntry[];
}

const REQUEST_ID_REGEX = /^[A-Za-z0-9_.:-]{8,128}$/;

const SENSITIVE_KEY_PATTERN =
  /(?:^|[_-])(otp|challenge|authorization|x-?session-?token|x-?studiopulse-?token|x-?admin-?token|x-?csrf-?token|password|passwd|passphrase|secret|token|apikey|api_?key|access_?token|refresh_?token|private_?key|cookie|set-?cookie|sessiontoken|session_?token|csrf|csrf_?token|csrf_?secret|verification_?token|verify_?token|reset_?token|recovery_?token|invite_?token|invitation_?token|raw_?token|token_?hash|password_?hash|scrypt_?hash|salt|hash|signature|signedurl|signed_?url|client_?secret|storagepath|localpath|filepath|database_?url|connection_?string|pg_?password|clickhouse_?password|credentials?|raw_?body|request_?body|req_?body)(?:$|[_-])|(?:password|passwd|passphrase|secret|csrf|cookie|tokenvalue|token_?hash|hashvalue|saltvalue)|(?:password|passwd|token|secret|hash|salt|csrf|cookie)$/i;

const SENSITIVE_QUERY_PARAMS = new Set([
  'token',
  'sig',
  'signature',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'x-goog-signature',
  'x-goog-credential',
  'key',
  'apikey',
  'api_key',
  'access_token',
  'auth',
  'secret',
  'password',
  'session',
  'sessiontoken',
  'csrf',
  'csrf_token',
  'reset_token',
  'recovery_token',
  'verification_token',
  'verify_token',
  'invite_token',
  'invitation_token'
]);

const URL_KEY_PATTERN = /(url|uri|endpoint|location|href)$/i;

export function resolveCorrelationId(candidate?: string | string[] | null): string {
  const raw = Array.isArray(candidate) ? candidate[0] : candidate;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (REQUEST_ID_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return crypto.randomUUID();
}

function isSensitiveParamName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    SENSITIVE_QUERY_PARAMS.has(lower) ||
    lower.includes('token') ||
    lower.includes('secret') ||
    lower.includes('password') ||
    lower.includes('passwd') ||
    lower.includes('csrf') ||
    lower.includes('cookie') ||
    lower.includes('sig')
  );
}

function redactUrlFragment(hash: string): string {
  if (!hash || hash === '#') return hash;
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  const leadingQuestion = body.startsWith('?');
  const paramBody = leadingQuestion ? body.slice(1) : body;

  if (paramBody.includes('=')) {
    const params = new URLSearchParams(paramBody);
    let mutated = false;
    for (const [k] of params.entries()) {
      if (isSensitiveParamName(k)) {
        params.set(k, '[REDACTED]');
        mutated = true;
      }
    }
    if (mutated) {
      return `#${leadingQuestion ? '?' : ''}${params.toString().replace(/%5BREDACTED%5D/g, '[REDACTED]')}`;
    }
  }

  return hash.replace(
    /([?&#,&]|^)(token|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|key|apikey|api_key|access_token|auth|secret|password|session|sessiontoken|csrf|csrf_token|reset_token|recovery_token|verification_token|verify_token|invite_token|invitation_token)=([^&#\s"'`,;)]+)/gi,
    '$1$2=[REDACTED]'
  );
}

export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = parsed.username ? '[REDACTED]' : '';
      parsed.password = parsed.password ? '[REDACTED]' : '';
    }
    for (const [k] of parsed.searchParams.entries()) {
      if (isSensitiveParamName(k)) {
        parsed.searchParams.set(k, '[REDACTED]');
      }
    }
    if (parsed.hash) {
      parsed.hash = redactUrlFragment(parsed.hash);
    }
    return parsed.toString().replace(/%5BREDACTED%5D/g, '[REDACTED]');
  } catch {
    return rawUrl;
  }
}

export function redactPathsAndSecretsInString(input: string): string {
  let out = input;
  // Redact inline URLs carrying query strings, fragments, or userinfo (HTTP(S) and Postgres connection URIs)
  out = out.replace(/(?:https?|postgres(?:ql)?):\/\/[^\s"'<>]+/gi, (match) =>
    redactSensitiveUrl(match)
  );
  // Redact inline query/fragment key-value secrets even when attached to local relative URLs
  out = out.replace(
    /([?&#,\s]|^)(token|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|key|apikey|api_key|access_token|auth|secret|password|session|sessiontoken|csrf|csrf_token|reset_token|recovery_token|verification_token|verify_token|invite_token|invitation_token)=([^&#\s"'`,;)]+)/gi,
    '$1$2=[REDACTED]'
  );
  // Redact PHC-encoded password hashes (scrypt/argon2/bcrypt)
  out = out.replace(/\$(?:sp-scrypt|scrypt|argon2id?|argon2d|2[aby]?)\$[^\s"'`,;)]+/gi, '[REDACTED_HASH]');
  // Redact inline Cookie / Set-Cookie / CSRF headers
  out = out.replace(
    /\b(cookie|set-cookie|x-csrf-token|x-session-token|authorization)\s*[:=]\s*([^\r\n;]+(?:;\s*[^\r\n]+)?)/gi,
    '$1: [REDACTED]'
  );
  // Redact JSON stringified sensitive fields in arbitrary error/diagnostic strings
  out = out.replace(
    /"([a-zA-Z0-9_-]*(?:password|passwd|secret|token|hash|salt|cookie|csrf|authorization|credential)[a-zA-Z0-9_-]*)"\s*:\s*"[^"]*"/gi,
    '"$1":"[REDACTED]"'
  );
  // Redact Bearer tokens
  out = out.replace(/Bearer\s+[A-Za-z0-9_.:/+=-]{6,}/gi, 'Bearer [REDACTED]');
  // Redact common Google/AWS/Generic key prefixes
  out = out.replace(/\b(?:AIza[0-9A-Za-z_-]{16,}|AKIA[0-9A-Z]{16}|sk-[0-9A-Za-z_-]{16,}|ghp_[0-9A-Za-z]{16,})\b/g, '[REDACTED_SECRET]');
  // Redact Windows drive paths (e.g., C:\Users\... or D:/temp/...)
  out = out.replace(/\b[A-Za-z]:\\(?:[^\s"'`<>|*?]+\\)*[^\s"'`<>|*?]+/g, '[LOCAL_PATH]');
  out = out.replace(/\b[A-Za-z]:\/(?:[^\s"'`<>|*?]+\/)*[^\s"'`<>|*?]+/g, '[LOCAL_PATH]');
  // Redact Unix sensitive/temp local filesystem paths while preserving clean API routes like /api/videos/...
  out = out.replace(/(^|[\s"'(=])(\/(?:tmp|var|home|Users|private|etc|mnt|opt|root)\/[^\s"'`,;)]+)/g, '$1[LOCAL_PATH]');
  return out;
}

export function redactValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactPathsAndSecretsInString(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return '[BUFFER]';
  }
  if (value instanceof ArrayBuffer) {
    return '[BUFFER]';
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactPathsAndSecretsInString(value.message)
    };
  }
  if (depth >= 10) return '[TRUNCATED]';
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactValue(item, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (typeof v === 'string' && URL_KEY_PATTERN.test(k)) {
      out[k] = redactPathsAndSecretsInString(redactSensitiveUrl(v));
      continue;
    }
    out[k] = redactValue(v, seen, depth + 1);
  }
  return out;
}

interface InternalMetricsState {
  startedAt: string;
  totalRequests: number;
  errorRequests: number;
  rateLimitedRequests: number;
  statusBuckets: {
    '2xx': number;
    '3xx': number;
    '4xx': number;
    '5xx': number;
  };
  httpLatencySumMs: number;
  jobsStarted: number;
  jobsCompleted: number;
  jobsDegraded: number;
  jobsFailed: number;
  jobRetries: number;
  jobLatencySumMs: number;
  jobFinishedCount: number;
  recentLogs: StructuredLogEntry[];
}

export type LogSink = (entry: StructuredLogEntry, line: string) => void;

const OBSERVABILITY_SYMBOL = Symbol.for('studiopulse.observability.v1');

interface GlobalObservabilityContainer {
  metrics: InternalMetricsState;
  customSink: LogSink | null;
}

function getContainer(): GlobalObservabilityContainer {
  const g = globalThis as Record<symbol, GlobalObservabilityContainer | undefined>;
  let container = g[OBSERVABILITY_SYMBOL];
  if (!container) {
    container = {
      metrics: {
        startedAt: new Date().toISOString(),
        totalRequests: 0,
        errorRequests: 0,
        rateLimitedRequests: 0,
        statusBuckets: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
        httpLatencySumMs: 0,
        jobsStarted: 0,
        jobsCompleted: 0,
        jobsDegraded: 0,
        jobsFailed: 0,
        jobRetries: 0,
        jobLatencySumMs: 0,
        jobFinishedCount: 0,
        recentLogs: []
      },
      customSink: null
    };
    g[OBSERVABILITY_SYMBOL] = container;
  }
  return container;
}

function isQuietTestRuntime(): boolean {
  if (process.env.STUDIOPULSE_LOG_LEVEL === 'silent') return true;
  if (process.env.NODE_ENV === 'test') return true;
  if (process.env.NODE_TEST_CONTEXT) return true;
  return process.execArgv.some((arg) => arg === '--test' || arg.startsWith('--test'));
}

export function setStructuredLogSink(sink: LogSink | null): void {
  getContainer().customSink = sink;
}

export function resetObservabilityForTests(): void {
  const container = getContainer();
  container.metrics = {
    startedAt: new Date().toISOString(),
    totalRequests: 0,
    errorRequests: 0,
    rateLimitedRequests: 0,
    statusBuckets: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
    httpLatencySumMs: 0,
    jobsStarted: 0,
    jobsCompleted: 0,
    jobsDegraded: 0,
    jobsFailed: 0,
    jobRetries: 0,
    jobLatencySumMs: 0,
    jobFinishedCount: 0,
    recentLogs: []
  };
  container.customSink = null;
}

export const globalObservability = {
  recordHttpRequest(params: { status: number; durationMs: number }): void {
    const m = getContainer().metrics;
    m.totalRequests += 1;
    m.httpLatencySumMs += Math.max(0, params.durationMs);
    if (params.status === 429) {
      m.rateLimitedRequests += 1;
    }
    if (params.status >= 400) {
      m.errorRequests += 1;
    }
    if (params.status >= 500) m.statusBuckets['5xx'] += 1;
    else if (params.status >= 400) m.statusBuckets['4xx'] += 1;
    else if (params.status >= 300) m.statusBuckets['3xx'] += 1;
    else m.statusBuckets['2xx'] += 1;
  },

  recordJobStarted(): void {
    getContainer().metrics.jobsStarted += 1;
  },

  recordJobFinished(params: { status: 'completed' | 'degraded' | 'failed'; durationMs: number }): void {
    const m = getContainer().metrics;
    if (params.status === 'completed') m.jobsCompleted += 1;
    else if (params.status === 'degraded') m.jobsDegraded += 1;
    else m.jobsFailed += 1;
    m.jobLatencySumMs += Math.max(0, params.durationMs);
    m.jobFinishedCount += 1;
  },

  recordJobRetry(): void {
    getContainer().metrics.jobRetries += 1;
  },

  getSnapshot(): ObservabilityMetricsSnapshot {
    const m = getContainer().metrics;
    return {
      startedAt: m.startedAt,
      totalRequests: m.totalRequests,
      errorRequests: m.errorRequests,
      rateLimitedRequests: m.rateLimitedRequests,
      statusBuckets: { ...m.statusBuckets },
      avgHttpLatencyMs:
        m.totalRequests > 0 ? Number((m.httpLatencySumMs / m.totalRequests).toFixed(2)) : 0,
      jobsStarted: m.jobsStarted,
      jobsCompleted: m.jobsCompleted,
      jobsDegraded: m.jobsDegraded,
      jobsFailed: m.jobsFailed,
      jobRetries: m.jobRetries,
      avgJobDurationMs:
        m.jobFinishedCount > 0 ? Number((m.jobLatencySumMs / m.jobFinishedCount).toFixed(2)) : 0,
      recentLogs: [...m.recentLogs]
    };
  }
};

export const globalLogger = {
  log(
    level: LogLevel,
    event: string,
    fields: Omit<StructuredLogEntry, 'timestamp' | 'level' | 'event'> = {}
  ): StructuredLogEntry {
    const redactedDetails =
      fields.details !== undefined
        ? (redactValue(fields.details) as Record<string, unknown>)
        : undefined;

    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      event,
      ...(fields.requestId ? { requestId: fields.requestId } : {}),
      ...(fields.correlationId ? { correlationId: fields.correlationId } : {}),
      ...(fields.jobId ? { jobId: fields.jobId } : {}),
      ...(fields.videoId ? { videoId: fields.videoId } : {}),
      ...(fields.sessionId ? { sessionId: fields.sessionId } : {}),
      ...(fields.method ? { method: fields.method } : {}),
      ...(fields.path ? { path: redactPathsAndSecretsInString(fields.path) } : {}),
      ...(fields.status !== undefined ? { status: fields.status } : {}),
      ...(fields.durationMs !== undefined ? { durationMs: Number(fields.durationMs.toFixed(2)) } : {}),
      ...(fields.errorCode ? { errorCode: fields.errorCode } : {}),
      ...(redactedDetails ? { details: redactedDetails } : {})
    };

    const container = getContainer();
    container.metrics.recentLogs.unshift(entry);
    if (container.metrics.recentLogs.length > 50) {
      container.metrics.recentLogs.length = 50;
    }

    const line = JSON.stringify(entry);
    if (container.customSink) {
      container.customSink(entry, line);
    } else if (!isQuietTestRuntime()) {
      if (level === 'error' || level === 'warn') {
        console.error(line);
      } else {
        console.log(line);
      }
    }

    return entry;
  },

  info(event: string, fields?: Omit<StructuredLogEntry, 'timestamp' | 'level' | 'event'>) {
    return this.log('info', event, fields);
  },

  warn(event: string, fields?: Omit<StructuredLogEntry, 'timestamp' | 'level' | 'event'>) {
    return this.log('warn', event, fields);
  },

  error(event: string, fields?: Omit<StructuredLogEntry, 'timestamp' | 'level' | 'event'>) {
    return this.log('error', event, fields);
  }
};
