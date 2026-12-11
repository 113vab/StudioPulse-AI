import React, { useCallback, useEffect, useState } from 'react';
import { ApiClientError, datasetsApi, type DatasetSummary } from '../../lib/apiClient';
import { usePlatform } from '../../context/PlatformContext';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  Play,
  RefreshCw,
  Upload
} from 'lucide-react';

interface ColumnDetail {
  name: string;
  inferredType: string;
  missingCount: number;
  missingPct: number;
  uniqueCount: number;
  numericStats?: {
    min: number;
    max: number;
    mean: number;
    median: number;
    stdDev: number;
  };
}

export const DatasetStudioPage: React.FC = () => {
  const { user, activeProject, activeWorkspace } = usePlatform();
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string | null>(null);
  const [datasetDetail, setDatasetDetail] = useState<Record<string, unknown> | null>(null);
  const [analysisType, setAnalysisType] = useState<
    'comprehensive' | 'correlation' | 'ols_regression' | 'welch_t_test' | 'anova' | 'time_series' | 'clustering' | 'predictive_model'
  >('comprehensive');

  const [uploadName, setUploadName] = useState('');
  const [uploadSourceType, setUploadSourceType] = useState<'csv' | 'xlsx' | 'json' | 'parquet'>('csv');
  const [uploadBase64, setUploadBase64] = useState('');
  const [uploadText, setUploadText] = useState('');
  const [uploadFilename, setUploadFilename] = useState('');

  const [targetCol, setTargetCol] = useState('');
  const [groupCol, setGroupCol] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    if (!user || !activeProject) {
      setDatasets([]);
      return;
    }
    try {
      const res = await datasetsApi.list(activeProject.id);
      const list = res.datasets ?? [];
      setDatasets(list);
      if (list.length > 0 && !selectedDatasetId) {
        setSelectedDatasetId(list[0].id);
      }
    } catch {
      setDatasets([]);
    }
  }, [activeProject, selectedDatasetId, user]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!user || !selectedDatasetId) {
      setDatasetDetail(null);
      return;
    }
    let active = true;
    void (async () => {
      try {
        const res = await datasetsApi.get(selectedDatasetId);
        if (active) setDatasetDetail(res.dataset);
      } catch {
        if (active) setDatasetDetail(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [selectedDatasetId, user]);

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadFilename(file.name);
    if (!uploadName) {
      setUploadName(file.name.replace(/\.[^.]+$/, ''));
    }
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.xlsx')) setUploadSourceType('xlsx');
    else if (lower.endsWith('.json') || lower.endsWith('.ndjson')) setUploadSourceType('json');
    else if (lower.endsWith('.parquet')) setUploadSourceType('parquet');
    else setUploadSourceType('csv');

    const buf = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < buf.length; i += 1) {
      binary += String.fromCharCode(buf[i]);
    }
    setUploadBase64(btoa(binary));
    setUploadText('');
  };

  if (!user || !activeProject) {
    return (
      <div className="p-8 surface-card text-center space-y-3">
        <Database className="w-8 h-8 text-[#C8A45D] mx-auto" />
        <h2 className="text-lg font-display font-bold text-[#F5F1E8]">
          Select an Authenticated Project for Data Intelligence
        </h2>
        <p className="text-xs text-[#A7A29A] max-w-md mx-auto">
          Sign in and choose a personal or shared workspace project in Workspaces &amp; Auth to
          upload CSV, XLSX, JSON, or Parquet datasets and execute statistical or ML analyses.
        </p>
      </div>
    );
  }

  const versions = (datasetDetail?.versions as Array<Record<string, unknown>> | undefined) ?? [];
  const latestVersion = versions[0];
  const columns = (latestVersion?.schema as ColumnDetail[] | undefined) ?? [];
  const runs = (datasetDetail?.recentAnalysisRuns as Array<Record<string, unknown>> | undefined) ?? [];
  const latestRun = runs[0];

  return (
    <div className="space-y-6 pb-16 font-sans text-[#F5F1E8]">
      <section className="p-6 rounded-2xl border border-[#292929] bg-[#0C0C0C] relative overflow-hidden">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#C8A45D] via-[#3FAF7A] to-[#8D6B32]" />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="text-[10px] font-mono font-bold tracking-widest text-[#C8A45D] uppercase">
              UNIVERSAL DATA INTELLIGENCE • {activeWorkspace?.name} / {activeProject.name}
            </span>
            <h1 className="text-3xl font-display font-bold text-[#F5F1E8] mt-1">
              Dataset Upload, Profiling &amp; Analytics
            </h1>
          </div>
          <button
            type="button"
            onClick={() => void loadList()}
            className="px-3 py-2 rounded-lg bg-[#161616] border border-[#292929] text-xs flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#C8A45D]" />
            <span>Refresh</span>
          </button>
        </div>
      </section>

      {errorMsg && (
        <div role="alert" className="p-3.5 rounded-xl bg-[#351416] border border-[#C84A4A] text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#C84A4A]" />
          <span>{errorMsg}</span>
        </div>
      )}
      {statusMsg && (
        <div className="p-3.5 rounded-xl bg-[#11261C] border border-[#3FAF7A]/60 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#3FAF7A]" />
          <span>{statusMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Upload & Select */}
        <div className="lg:col-span-5 space-y-5">
          <div className="surface-card p-5 space-y-4">
            <h2 className="text-sm font-bold flex items-center gap-2 border-b border-[#292929] pb-3">
              <Upload className="w-4 h-4 text-[#C8A45D]" />
              <span>Ingest Dataset (CSV, XLSX, JSON, Parquet)</span>
            </h2>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <input
                type="text"
                value={uploadName}
                onChange={(e) => setUploadName(e.target.value)}
                placeholder="Dataset name"
                className="bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
              />
              <select
                value={uploadSourceType}
                onChange={(e) => setUploadSourceType(e.target.value as 'csv' | 'xlsx' | 'json' | 'parquet')}
                className="bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2 text-[#F5F1E8]"
              >
                <option value="csv">CSV</option>
                <option value="xlsx">Excel (.xlsx)</option>
                <option value="json">JSON / NDJSON</option>
                <option value="parquet">Parquet</option>
              </select>
            </div>

            <input
              type="file"
              accept=".csv,.tsv,.xlsx,.json,.ndjson,.parquet"
              onChange={(e) => void handleFilePicked(e)}
              className="w-full text-xs text-[#A7A29A] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-[#161616] file:text-[#E1C27A]"
            />

            <textarea
              rows={4}
              value={uploadText}
              onChange={(e) => {
                setUploadText(e.target.value);
                setUploadBase64('');
              }}
              placeholder="Or paste raw CSV / JSON content directly for profiling..."
              className="w-full bg-[#0D0D0D] border border-[#292929] rounded-lg p-3 text-xs font-mono text-[#F5F1E8]"
            />

            <button
              type="button"
              disabled={busy || uploadName.trim().length < 2 || (!uploadBase64 && !uploadText.trim())}
              onClick={async () => {
                setErrorMsg(null);
                setStatusMsg(null);
                setBusy(true);
                try {
                  const res = await datasetsApi.upload({
                    projectId: activeProject.id,
                    name: uploadName.trim(),
                    sourceType: uploadSourceType,
                    filename: uploadFilename || undefined,
                    contentBase64: uploadBase64 || undefined,
                    contentText: uploadText || undefined
                  });
                  const created = res.dataset as { id: string; rowCount: number; columnCount: number };
                  setSelectedDatasetId(created.id);
                  setUploadName('');
                  setUploadText('');
                  setUploadBase64('');
                  await loadList();
                  setStatusMsg(
                    `Dataset ingested & validated (${created.rowCount} rows × ${created.columnCount} columns).`
                  );
                } catch (err) {
                  setErrorMsg(err instanceof ApiClientError ? err.message : 'Dataset upload failed.');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full py-2.5 rounded-lg bg-[#C8A45D] hover:bg-[#E1C27A] disabled:opacity-50 text-[#070707] font-bold text-xs"
            >
              {busy ? 'Ingesting & Profiling...' : 'Upload & Profile Dataset'}
            </button>
          </div>

          <div className="surface-card p-5 space-y-3">
            <h2 className="text-sm font-bold flex items-center gap-2 border-b border-[#292929] pb-3">
              <FileSpreadsheet className="w-4 h-4 text-[#C8A45D]" />
              <span>Project Datasets ({datasets.length})</span>
            </h2>
            {datasets.map((ds) => (
              <button
                key={ds.id}
                type="button"
                onClick={() => setSelectedDatasetId(ds.id)}
                className={`w-full text-left p-3 rounded-xl border transition text-xs ${
                  ds.id === selectedDatasetId
                    ? 'bg-[#181412] border-[#C8A45D]'
                    : 'bg-[#0D0D0D] border-[#292929] hover:border-[#444]'
                }`}
              >
                <div className="font-bold text-[#F5F1E8]">{ds.name}</div>
                <div className="text-[11px] font-mono text-[#A7A29A] mt-0.5">
                  {ds.sourceType.toUpperCase()} • {ds.rowCount ?? 0} rows × {ds.columnCount ?? 0} cols
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Profiling & Analytical Workbench */}
        <div className="lg:col-span-7 space-y-5">
          {datasetDetail ? (
            <>
              <div className="surface-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#292929] pb-3">
                  <h2 className="text-sm font-bold flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-[#C8A45D]" />
                    <span>Run Analytical Engine</span>
                  </h2>
                  <select
                    value={analysisType}
                    onChange={(e) =>
                      setAnalysisType(e.target.value as typeof analysisType)
                    }
                    className="bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-1.5 text-xs font-mono"
                  >
                    <option value="comprehensive">Comprehensive EDA + ML Suite</option>
                    <option value="correlation">Pearson &amp; Spearman Correlation</option>
                    <option value="ols_regression">Multiple Linear Regression (OLS)</option>
                    <option value="welch_t_test">Welch Two-Sample t-Test</option>
                    <option value="anova">One-Way ANOVA</option>
                    <option value="time_series">Time-Series Trend &amp; Forecast</option>
                    <option value="clustering">K-Means++ Clustering (Silhouette)</option>
                    <option value="predictive_model">Predictive Holdout Model</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <select
                    value={targetCol}
                    onChange={(e) => setTargetCol(e.target.value)}
                    className="bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2"
                  >
                    <option value="">Target / Value Column (Auto)</option>
                    {columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name} ({c.inferredType})
                      </option>
                    ))}
                  </select>

                  <select
                    value={groupCol}
                    onChange={(e) => setGroupCol(e.target.value)}
                    className="bg-[#0D0D0D] border border-[#292929] rounded-lg px-3 py-2"
                  >
                    <option value="">Grouping / Time Column (Auto)</option>
                    {columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name} ({c.inferredType})
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setErrorMsg(null);
                    setStatusMsg(null);
                    setBusy(true);
                    try {
                      await datasetsApi.analyze(String(datasetDetail.id), {
                        analysisType,
                        targetColumn: targetCol || undefined,
                        valueColumn: targetCol || undefined,
                        groupColumn: groupCol || undefined,
                        timeColumn: groupCol || undefined
                      });
                      const refreshed = await datasetsApi.get(String(datasetDetail.id));
                      setDatasetDetail(refreshed.dataset);
                      setStatusMsg(`Completed ${analysisType} analytical run.`);
                    } catch (err) {
                      setErrorMsg(err instanceof ApiClientError ? err.message : 'Analysis failed.');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="px-4 py-2 rounded-lg bg-[#3FAF7A] hover:bg-[#49c48a] disabled:opacity-50 text-[#070707] font-bold text-xs flex items-center gap-2"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{busy ? 'Computing...' : 'Execute Real Analysis'}</span>
                </button>
              </div>

              <div className="surface-card p-5 space-y-3">
                <h2 className="text-sm font-bold border-b border-[#292929] pb-3">
                  Schema &amp; Descriptive Statistics ({columns.length} columns)
                </h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono border-collapse">
                    <thead>
                      <tr className="border-b border-[#292929] text-[#A7A29A]">
                        <th className="py-2 pr-3">Column</th>
                        <th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Missing</th>
                        <th className="py-2 pr-3">Unique</th>
                        <th className="py-2">Summary (Mean / Median / StdDev)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {columns.map((c) => (
                        <tr key={c.name} className="border-b border-[#1A1A1A]">
                          <td className="py-2 pr-3 font-semibold text-[#F5F1E8]">{c.name}</td>
                          <td className="py-2 pr-3 text-[#E1C27A]">{c.inferredType}</td>
                          <td className="py-2 pr-3">{c.missingCount} ({c.missingPct}%)</td>
                          <td className="py-2 pr-3">{c.uniqueCount}</td>
                          <td className="py-2 text-[#A7A29A]">
                            {c.numericStats
                              ? `μ=${c.numericStats.mean.toFixed(2)} | med=${c.numericStats.median.toFixed(2)} | σ=${c.numericStats.stdDev.toFixed(2)}`
                              : 'Categorical / Temporal'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {latestRun && (
                <div className="surface-card p-5 space-y-3">
                  <div className="flex items-center justify-between border-b border-[#292929] pb-3">
                    <h2 className="text-sm font-bold flex items-center gap-2">
                      <Activity className="w-4 h-4 text-[#3FAF7A]" />
                      <span>Latest Run Output ({String(latestRun.runType)})</span>
                    </h2>
                    <span className="text-[10px] font-mono text-[#3FAF7A]">
                      {String(latestRun.engine)}
                    </span>
                  </div>
                  <pre className="p-3 rounded-lg bg-[#0D0D0D] border border-[#292929] text-[11px] font-mono overflow-x-auto max-h-96 text-[#F5F1E8]">
                    {JSON.stringify(latestRun.results, null, 2)}
                  </pre>
                </div>
              )}
            </>
          ) : (
            <div className="surface-card p-8 text-center text-xs text-[#A7A29A]">
              Upload or select a dataset on the left to inspect its schema and execute statistical &amp; predictive computations.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
