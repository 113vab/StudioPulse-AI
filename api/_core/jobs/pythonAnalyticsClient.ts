import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface PythonAnalyticsRequest {
  filePath: string;
  sourceType: 'csv' | 'xlsx' | 'json' | 'ndjson' | 'parquet';
  analysisType:
    | 'profile'
    | 'correlation'
    | 'regression'
    | 'clustering'
    | 'mann_kendall'
    | 'anomaly_detection';
  targetColumn?: string;
  valueColumn?: string;
  featureColumns?: string[];
  clusters?: number;
  maxFileBytes?: number;
  maxMemoryMb?: number;
  includeSampleRows?: boolean;
  maxSampleRows?: number;
}

export type PythonAnalyticsResponse =
  | {
      ok: true;
      engine: string;
      packageVersions?: Record<string, string>;
      analysisType: string;
      rowCount: number;
      columnCount: number;
      columns: Array<{
        name: string;
        dtype: string;
        nullCount: number;
        uniqueCount?: number;
        numericStats?: { min: number | null; max: number | null; mean: number | null; std: number | null };
      }>;
      parquetMetadata?: {
        rowGroupCount: number;
        decodedRows: number;
        declaredRows: number;
        compression: string;
        rowGroupsDecoded: boolean;
      };
      sampleRows?: Array<Record<string, unknown>>;
      clustering?: Record<string, unknown>;
      correlationPairs?: Array<Record<string, unknown>>;
      regression?: Record<string, unknown>;
      mannKendall?: Record<string, unknown>;
      anomalyDetection?: Record<string, unknown>;
    }
  | {
      ok: false;
      code: string;
      error: string;
    };

function resolvePythonBinaries(): string[] {
  const configured = process.env.PYTHON_ANALYTICS_BIN?.trim();
  if (configured) return [configured];

  const candidates: string[] = [];
  const localVenvBin =
    process.platform === 'win32'
      ? path.resolve(process.cwd(), 'services', 'analytics-worker', '.venv', 'Scripts', 'python.exe')
      : path.resolve(process.cwd(), 'services', 'analytics-worker', '.venv', 'bin', 'python');
  if (fs.existsSync(localVenvBin)) {
    candidates.push(localVenvBin);
  }
  candidates.push(...(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']));
  return candidates;
}

export async function runPythonAnalyticsWorker(
  request: PythonAnalyticsRequest,
  options: { timeoutMs?: number; maxOutputBytes?: number; scriptPath?: string } = {}
): Promise<PythonAnalyticsResponse> {
  const scriptPath = path.resolve(
    options.scriptPath || path.join(process.cwd(), 'services', 'analytics-worker', 'main.py')
  );
  if (!fs.existsSync(scriptPath)) {
    return {
      ok: false,
      code: 'PYTHON_WORKER_SCRIPT_MISSING',
      error: `Analytics worker script not found at ${scriptPath}.`
    };
  }

  const timeoutMs = Math.max(1000, Math.min(120_000, options.timeoutMs ?? 45_000));
  const maxOutputBytes = Math.max(64 * 1024, Math.min(20 * 1024 * 1024, options.maxOutputBytes ?? 10 * 1024 * 1024));
  const payload = JSON.stringify(request);

  const binaries = resolvePythonBinaries();
  let lastNotFoundErr: string | null = null;

  for (const bin of binaries) {
    const attempt = await new Promise<{ spawnNotFound?: boolean; response: PythonAnalyticsResponse }>((resolve) => {
      const child = spawn(bin, [scriptPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      let timedOut = false;
      let outputExceeded = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      const finish = (outcome: { spawnNotFound?: boolean; response: PythonAnalyticsResponse }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxOutputBytes) {
          outputExceeded = true;
          child.kill('SIGKILL');
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes <= 64 * 1024) {
          stderrChunks.push(chunk);
        }
      });

      child.on('error', (err) => {
        const errCode = (err as { code?: string }).code;
        if (errCode === 'ENOENT') {
          finish({
            spawnNotFound: true,
            response: {
              ok: false,
              code: 'PYTHON_BINARY_NOT_FOUND',
              error: `Python executable "${bin}" was not found.`
            }
          });
          return;
        }
        finish({
          response: {
            ok: false,
            code: 'PYTHON_SPAWN_ERROR',
            error: err.message
          }
        });
      });

      child.on('close', (code) => {
        if (timedOut) {
          finish({
            response: {
              ok: false,
              code: 'PYTHON_WORKER_TIMEOUT',
              error: `Python analytics worker exceeded ${timeoutMs}ms timeout.`
            }
          });
          return;
        }
        if (outputExceeded) {
          finish({
            response: {
              ok: false,
              code: 'PYTHON_OUTPUT_LIMIT',
              error: `Python analytics worker exceeded ${maxOutputBytes} byte output budget.`
            }
          });
          return;
        }
        const outText = Buffer.concat(stdoutChunks).toString('utf8').trim();
        const errText = Buffer.concat(stderrChunks).toString('utf8').trim();
        if (outText) {
          try {
            const parsed = JSON.parse(outText) as Record<string, unknown>;
            if (parsed.ok === true) {
              finish({ response: parsed as PythonAnalyticsResponse });
              return;
            }
            finish({
              response: {
                ok: false,
                code: typeof parsed.code === 'string' ? parsed.code : 'PYTHON_WORKER_FAILED',
                error: typeof parsed.error === 'string' ? parsed.error : `Worker exited with status ${code ?? -1}`
              }
            });
            return;
          } catch {
            // fall through to raw error formatting
          }
        }
        finish({
          response: {
            ok: false,
            code: 'PYTHON_WORKER_FAILED',
            error: errText || outText || `Python worker exited cleanly/abnormally (${code ?? -1}) without JSON.`
          }
        });
      });

      child.stdin.end(payload, 'utf8');
    });

    if (attempt.spawnNotFound) {
      if ('error' in attempt.response) {
        lastNotFoundErr = attempt.response.error;
      }
      continue;
    }
    return attempt.response;
  }

  return {
    ok: false,
    code: 'PYTHON_BINARY_NOT_FOUND',
    error: lastNotFoundErr || 'No usable Python runtime binary found.'
  };
}
