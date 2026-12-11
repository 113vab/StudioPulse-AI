import { fitMultipleOlsRegression, studentTTwoSidedPValue } from './statisticsEngine.ts';

// ============================================================================
// Time-Series Trend, Forecasting (Holt Linear) & Anomaly Detection
// ============================================================================

export interface AnomalyPoint {
  index: number;
  label: string;
  value: number;
  method: 'modified_z_score' | 'iqr_fence' | 'z_score';
  score: number;
  severity: 'moderate' | 'extreme';
}

export interface TimeSeriesAnalysisResult {
  timeColumn: string | null;
  valueColumn: string;
  sampleCount: number;
  trendDirection: 'increasing' | 'decreasing' | 'flat';
  linearSlopePerStep: number;
  mannKendallTau: number;
  mannKendallPValue: number;
  seasonalPeriodDetected: number | null;
  forecastHorizon: number;
  forecast: Array<{
    step: number;
    label: string;
    predicted: number;
    lower95: number;
    upper95: number;
  }>;
  anomalies: AnomalyPoint[];
  warnings: string[];
}

function medianOf(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function detectNumericAnomalies(
  values: number[],
  labels?: string[]
): AnomalyPoint[] {
  if (values.length < 5) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const med = medianOf(sorted);
  const absDevs = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = medianOf(absDevs);
  const q1 = sorted[Math.floor((sorted.length - 1) * 0.25)];
  const q3 = sorted[Math.floor((sorted.length - 1) * 0.75)];
  const iqr = q3 - q1;

  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const std = Math.sqrt(
    values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, values.length - 1)
  );

  const out: AnomalyPoint[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    const lbl = labels?.[i] ?? `row_${i + 1}`;
    if (mad > 0) {
      const modZ = (0.6745 * (v - med)) / mad;
      if (Math.abs(modZ) >= 3.5) {
        out.push({
          index: i,
          label: lbl,
          value: v,
          method: 'modified_z_score',
          score: Number(modZ.toFixed(3)),
          severity: Math.abs(modZ) >= 5.0 ? 'extreme' : 'moderate'
        });
        continue;
      }
    }
    if (iqr > 0 && (v < q1 - 1.5 * iqr || v > q3 + 1.5 * iqr)) {
      const iqrDist = Math.abs(v - med) / iqr;
      out.push({
        index: i,
        label: lbl,
        value: v,
        method: 'iqr_fence',
        score: Number(iqrDist.toFixed(3)),
        severity: v < q1 - 3 * iqr || v > q3 + 3 * iqr ? 'extreme' : 'moderate'
      });
    } else if (std > 0 && Math.abs((v - mean) / std) >= 3.0) {
      const z = (v - mean) / std;
      out.push({
        index: i,
        label: lbl,
        value: v,
        method: 'z_score',
        score: Number(z.toFixed(3)),
        severity: Math.abs(z) >= 4.0 ? 'extreme' : 'moderate'
      });
    }
  }
  return out;
}

export function analyzeTimeSeriesAndForecast(
  rows: Record<string, unknown>[],
  valueColumn: string,
  timeColumn?: string | null,
  horizon = 5
): TimeSeriesAnalysisResult {
  const series = rows
    .map((r, idx) => {
      const val = r[valueColumn];
      if (typeof val !== 'number' || !Number.isFinite(val)) return null;
      const tRaw = timeColumn ? r[timeColumn] : null;
      const tMs = typeof tRaw === 'string' ? Date.parse(tRaw) : idx;
      return {
        order: Number.isFinite(tMs) ? tMs : idx,
        label: typeof tRaw === 'string' ? tRaw : `t_${idx + 1}`,
        value: val
      };
    })
    .filter((item): item is { order: number; label: string; value: number } => item !== null)
    .sort((a, b) => a.order - b.order);

  const n = series.length;
  if (n < 6) {
    throw new Error(
      `Time-series analysis & forecasting requires at least 6 numeric points (received ${n}).`
    );
  }

  const ys = series.map((s) => s.value);
  const xs = series.map((_, i) => i);
  const meanX = (n - 1) / 2;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) ** 2;
  }
  const slope = den > 0 ? num / den : 0;

  // Mann-Kendall non-parametric trend test
  let sScore = 0;
  for (let i = 0; i < n - 1; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (ys[j] > ys[i]) sScore += 1;
      else if (ys[j] < ys[i]) sScore -= 1;
    }
  }
  const pairs = (n * (n - 1)) / 2;
  const tau = pairs > 0 ? sScore / pairs : 0;
  const varS = (n * (n - 1) * (2 * n + 5)) / 18;
  const zMk =
    varS > 0 ? (sScore > 0 ? (sScore - 1) / Math.sqrt(varS) : sScore < 0 ? (sScore + 1) / Math.sqrt(varS) : 0) : 0;
  const mkPVal = studentTTwoSidedPValue(Math.abs(zMk), 10_000);

  // Check lag autocorrelation for simple periodicity
  let seasonalPeriodDetected: number | null = null;
  if (n >= 14) {
    const varY = ys.reduce((acc, y) => acc + (y - meanY) ** 2, 0);
    if (varY > 0) {
      let bestLag = -1;
      let bestAcf = 0.45;
      for (let lag = 2; lag <= Math.floor(n / 3); lag += 1) {
        let covLag = 0;
        for (let i = 0; i < n - lag; i += 1) {
          covLag += (ys[i] - meanY) * (ys[i + lag] - meanY);
        }
        const acf = covLag / varY;
        if (acf > bestAcf) {
          bestAcf = acf;
          bestLag = lag;
        }
      }
      if (bestLag > 0) seasonalPeriodDetected = bestLag;
    }
  }

  // Holt's linear exponential smoothing
  const alpha = 0.4;
  const beta = 0.2;
  let level = ys[0];
  let trend = ys[1] - ys[0];
  const oneStepErrors: number[] = [];
  for (let i = 1; i < n; i += 1) {
    const prevLevel = level;
    const prevTrend = trend;
    const pred = prevLevel + prevTrend;
    oneStepErrors.push(ys[i] - pred);
    level = alpha * ys[i] + (1 - alpha) * pred;
    trend = beta * (level - prevLevel) + (1 - beta) * prevTrend;
  }

  const rmse = Math.sqrt(
    oneStepErrors.reduce((acc, e) => acc + e * e, 0) / Math.max(1, oneStepErrors.length)
  );
  const clampedHorizon = Math.max(1, Math.min(24, horizon));
  const forecast = Array.from({ length: clampedHorizon }, (_, idx) => {
    const h = idx + 1;
    const pred = level + h * trend;
    const interval = 1.96 * rmse * Math.sqrt(h);
    return {
      step: h,
      label: `t+${h}`,
      predicted: Number(pred.toFixed(4)),
      lower95: Number((pred - interval).toFixed(4)),
      upper95: Number((pred + interval).toFixed(4))
    };
  });

  const anomalies = detectNumericAnomalies(
    ys,
    series.map((s) => s.label)
  );

  const warnings: string[] = [
    'Forecast intervals assume stationary noise around a damped/linear smoothed level; structural shocks invalidate bounds.'
  ];
  if (n < 20) {
    warnings.push(`Short series (n=${n}); seasonal decomposition and long-horizon forecasts carry wide uncertainty.`);
  }

  return {
    timeColumn: timeColumn ?? null,
    valueColumn,
    sampleCount: n,
    trendDirection: mkPVal < 0.1 ? (slope > 0 ? 'increasing' : slope < 0 ? 'decreasing' : 'flat') : 'flat',
    linearSlopePerStep: Number(slope.toFixed(6)),
    mannKendallTau: Number(tau.toFixed(4)),
    mannKendallPValue: Number(mkPVal.toExponential(3)),
    seasonalPeriodDetected,
    forecastHorizon: clampedHorizon,
    forecast,
    anomalies,
    warnings
  };
}

// ============================================================================
// Unsupervised Clustering (Standardized K-Means with Silhouette Evaluation)
// ============================================================================

export interface ClusteringResult {
  featureColumns: string[];
  sampleSize: number;
  k: number;
  inertia: number;
  silhouetteScore: number;
  clusters: Array<{
    clusterId: number;
    size: number;
    pct: number;
    centroidOriginalScale: Record<string, number>;
  }>;
  assignments: Array<{ rowIndex: number; clusterId: number }>;
  warnings: string[];
}

export function runKMeansClustering(
  rows: Record<string, unknown>[],
  featureColumns: string[],
  requestedK?: number
): ClusteringResult {
  if (featureColumns.length === 0) {
    throw new Error('At least 1 numeric feature column is required for clustering.');
  }

  const validRows: Array<{ rowIndex: number; vec: number[] }> = [];
  for (let i = 0; i < rows.length; i += 1) {
    const vec: number[] = [];
    let ok = true;
    for (const col of featureColumns) {
      const v = rows[i][col];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      vec.push(v);
    }
    if (ok) validRows.push({ rowIndex: i, vec });
  }

  const n = validRows.length;
  const d = featureColumns.length;
  const k = Math.max(2, Math.min(8, requestedK ?? Math.min(4, Math.max(2, Math.floor(Math.sqrt(n / 2))))));
  if (n < k * 3) {
    throw new Error(
      `Minimum sample size guard: clustering with k=${k} requires at least ${k * 3} complete numeric rows (received ${n}).`
    );
  }

  // Z-score normalize features so scale differences do not distort Euclidean distance
  const means = new Array<number>(d).fill(0);
  const stds = new Array<number>(d).fill(1);
  for (let j = 0; j < d; j += 1) {
    const colVals = validRows.map((r) => r.vec[j]);
    means[j] = colVals.reduce((a, b) => a + b, 0) / n;
    const variance = colVals.reduce((acc, v) => acc + (v - means[j]) ** 2, 0) / Math.max(1, n - 1);
    stds[j] = variance > 0 ? Math.sqrt(variance) : 1;
  }
  const scaled = validRows.map((r) => r.vec.map((v, j) => (v - means[j]) / stds[j]));

  // Deterministic K-Means++ initialization
  const centroids: number[][] = [scaled[0].slice()];
  for (let c = 1; c < k; c += 1) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < n; i += 1) {
      let minD = Infinity;
      for (const cen of centroids) {
        const dist = scaled[i].reduce((acc, v, j) => acc + (v - cen[j]) ** 2, 0);
        if (dist < minD) minD = dist;
      }
      if (minD > bestDist) {
        bestDist = minD;
        bestIdx = i;
      }
    }
    centroids.push(scaled[bestIdx].slice());
  }

  const labels = new Array<number>(n).fill(0);
  for (let iter = 0; iter < 50; iter += 1) {
    let changed = false;
    for (let i = 0; i < n; i += 1) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c += 1) {
        const dist = scaled[i].reduce((acc, v, j) => acc + (v - centroids[c][j]) ** 2, 0);
        if (dist < bestD) {
          bestD = dist;
          bestC = c;
        }
      }
      if (labels[i] !== bestC) {
        labels[i] = bestC;
        changed = true;
      }
    }
    if (!changed && iter > 0) break;

    const counts = new Array<number>(k).fill(0);
    const sums = Array.from({ length: k }, () => new Array<number>(d).fill(0));
    for (let i = 0; i < n; i += 1) {
      const c = labels[i];
      counts[c] += 1;
      for (let j = 0; j < d; j += 1) sums[c][j] += scaled[i][j];
    }
    for (let c = 0; c < k; c += 1) {
      if (counts[c] > 0) {
        for (let j = 0; j < d; j += 1) centroids[c][j] = sums[c][j] / counts[c];
      }
    }
  }

  // Inertia & Silhouette Score (capped to <=350 points for bounded O(n^2) cost)
  let inertia = 0;
  for (let i = 0; i < n; i += 1) {
    const c = labels[i];
    inertia += scaled[i].reduce((acc, v, j) => acc + (v - centroids[c][j]) ** 2, 0);
  }

  const silSampleSize = Math.min(n, 350);
  let silSum = 0;
  for (let i = 0; i < silSampleSize; i += 1) {
    const ci = labels[i];
    let aSum = 0;
    let aCount = 0;
    const bSums = new Array<number>(k).fill(0);
    const bCounts = new Array<number>(k).fill(0);
    for (let m = 0; m < silSampleSize; m += 1) {
      if (m === i) continue;
      const dist = Math.sqrt(scaled[i].reduce((acc, v, j) => acc + (v - scaled[m][j]) ** 2, 0));
      if (labels[m] === ci) {
        aSum += dist;
        aCount += 1;
      } else {
        bSums[labels[m]] += dist;
        bCounts[labels[m]] += 1;
      }
    }
    const a = aCount > 0 ? aSum / aCount : 0;
    let b = Infinity;
    for (let c = 0; c < k; c += 1) {
      if (c !== ci && bCounts[c] > 0) {
        b = Math.min(b, bSums[c] / bCounts[c]);
      }
    }
    const sil = !Number.isFinite(b) || (a === 0 && b === 0) ? 0 : (b - a) / Math.max(a, b);
    silSum += sil;
  }
  const silhouetteScore = Number((silSum / silSampleSize).toFixed(4));

  const clusters = Array.from({ length: k }, (_, c) => {
    const members = validRows.filter((__, idx) => labels[idx] === c);
    const centroidOriginalScale: Record<string, number> = {};
    for (let j = 0; j < d; j += 1) {
      centroidOriginalScale[featureColumns[j]] = Number(
        (
          members.reduce((acc, r) => acc + r.vec[j], 0) / Math.max(1, members.length)
        ).toFixed(4)
      );
    }
    return {
      clusterId: c,
      size: members.length,
      pct: Number(((members.length / n) * 100).toFixed(2)),
      centroidOriginalScale
    };
  });

  const warnings: string[] = [
    'K-Means clusters are geometry-based groupings on Z-standardized numeric features.'
  ];
  if (silhouetteScore < 0.25) {
    warnings.push(
      `Weak cluster separation detected (silhouette=${silhouetteScore}); structure may be weak or non-spherical.`
    );
  }

  return {
    featureColumns,
    sampleSize: n,
    k,
    inertia: Number(inertia.toFixed(4)),
    silhouetteScore,
    clusters,
    assignments: validRows.map((r, i) => ({ rowIndex: r.rowIndex, clusterId: labels[i] })),
    warnings
  };
}

// ============================================================================
// Supervised Predictive Modeling (Train/Test Holdout Validation)
// ============================================================================

export interface PredictiveModelResult {
  taskType: 'regression' | 'binary_classification';
  targetColumn: string;
  featureColumns: string[];
  splitStrategy: 'chronological_holdout' | 'stratified_seeded_shuffle' | 'seeded_shuffle';
  totalRows: number;
  trainRows: number;
  testRows: number;
  metrics: Record<string, number | null>;
  featureImportances: Array<{ feature: string; standardizedWeight: number }>;
  warnings: string[];
}

function seededShuffle<T>(items: T[], seed = 20260401): T[] {
  const out = [...items];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i -= 1) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function trainAndEvaluatePredictiveModel(
  rows: Record<string, unknown>[],
  targetColumn: string,
  featureColumns: string[],
  taskType: 'regression' | 'binary_classification',
  options: { timeColumn?: string | null; seed?: number } = {}
): PredictiveModelResult {
  if (featureColumns.length === 0) {
    throw new Error('Predictive model requires at least one numeric predictor column.');
  }

  const samples: Array<{ x: number[]; y: number; timeMs: number | null }> = [];
  for (const r of rows) {
    const rawY = r[targetColumn];
    let yVal: number | null = null;
    if (taskType === 'regression') {
      if (typeof rawY === 'number' && Number.isFinite(rawY)) yVal = rawY;
    } else {
      if (typeof rawY === 'boolean') yVal = rawY ? 1 : 0;
      else if (rawY === 0 || rawY === 1) yVal = rawY;
      else if (typeof rawY === 'string') {
        const s = rawY.trim().toLowerCase();
        if (['1', 'true', 'yes', 'positive', 'churn', 'failed'].includes(s)) yVal = 1;
        else if (['0', 'false', 'no', 'negative', 'retained', 'ok'].includes(s)) yVal = 0;
      }
    }
    if (yVal === null) continue;

    const x: number[] = [];
    let ok = true;
    for (const f of featureColumns) {
      const xv = r[f];
      if (typeof xv !== 'number' || !Number.isFinite(xv)) {
        ok = false;
        break;
      }
      x.push(xv);
    }
    if (ok) {
      let timeMs: number | null = null;
      if (options.timeColumn) {
        const rawTime = r[options.timeColumn];
        if (typeof rawTime === 'number' && Number.isFinite(rawTime)) timeMs = rawTime;
        else if (typeof rawTime === 'string') {
          const parsed = Date.parse(rawTime);
          if (Number.isFinite(parsed)) timeMs = parsed;
        }
      }
      samples.push({ x, y: yVal, timeMs });
    }
  }

  const minSamples = Math.max(20, featureColumns.length * 6);
  if (samples.length < minSamples) {
    throw new Error(
      `Minimum sample size guard: predictive validation requires at least ${minSamples} clean rows (received ${samples.length}).`
    );
  }

  let splitStrategy: PredictiveModelResult['splitStrategy'];
  let trainSet: typeof samples = [];
  let testSet: typeof samples = [];
  const timedSamples = samples.filter((s) => s.timeMs !== null);
  const seed = options.seed ?? 20260401;

  if (options.timeColumn && timedSamples.length >= Math.floor(samples.length * 0.8)) {
    splitStrategy = 'chronological_holdout';
    const sorted = [...samples].sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0));
    const cut = Math.max(1, Math.min(sorted.length - 1, Math.floor(sorted.length * 0.75)));
    trainSet = sorted.slice(0, cut);
    testSet = sorted.slice(cut);
  } else if (taskType === 'binary_classification') {
    splitStrategy = 'stratified_seeded_shuffle';
    const pos = seededShuffle(samples.filter((s) => s.y === 1), seed);
    const neg = seededShuffle(samples.filter((s) => s.y === 0), seed + 1);
    const posTestCount = pos.length >= 4 ? Math.max(1, Math.floor(pos.length * 0.25)) : Math.min(1, Math.max(0, pos.length - 1));
    const negTestCount = neg.length >= 4 ? Math.max(1, Math.floor(neg.length * 0.25)) : Math.min(1, Math.max(0, neg.length - 1));
    testSet = [...pos.slice(0, posTestCount), ...neg.slice(0, negTestCount)];
    trainSet = [...pos.slice(posTestCount), ...neg.slice(negTestCount)];
  } else {
    splitStrategy = 'seeded_shuffle';
    const shuffled = seededShuffle(samples, seed);
    const cut = Math.max(1, Math.min(shuffled.length - 1, Math.floor(shuffled.length * 0.75)));
    trainSet = shuffled.slice(0, cut);
    testSet = shuffled.slice(cut);
  }

  const d = featureColumns.length;
  const xMeans = new Array<number>(d).fill(0);
  const xStds = new Array<number>(d).fill(1);
  for (let j = 0; j < d; j += 1) {
    const col = trainSet.map((s) => s.x[j]);
    xMeans[j] = col.reduce((a, b) => a + b, 0) / trainSet.length;
    const v = col.reduce((acc, val) => acc + (val - xMeans[j]) ** 2, 0) / Math.max(1, trainSet.length - 1);
    xStds[j] = v > 0 ? Math.sqrt(v) : 1;
  }

  if (taskType === 'regression') {
    const trainRowObjs = trainSet.map((s) => {
      const obj: Record<string, unknown> = { [targetColumn]: s.y };
      featureColumns.forEach((f, j) => {
        obj[f] = (s.x[j] - xMeans[j]) / xStds[j];
      });
      return obj;
    });
    const ols = fitMultipleOlsRegression(trainRowObjs, targetColumn, featureColumns);
    const preds = testSet.map((s) => {
      let yHat = ols.coefficients[0].estimate;
      for (let j = 0; j < d; j += 1) {
        yHat += ols.coefficients[j + 1].estimate * ((s.x[j] - xMeans[j]) / xStds[j]);
      }
      return yHat;
    });
    const yTest = testSet.map((s) => s.y);
    const meanY = yTest.reduce((a, b) => a + b, 0) / yTest.length;
    let ssRes = 0;
    let ssTot = 0;
    let absSum = 0;
    for (let i = 0; i < yTest.length; i += 1) {
      ssRes += (yTest[i] - preds[i]) ** 2;
      ssTot += (yTest[i] - meanY) ** 2;
      absSum += Math.abs(yTest[i] - preds[i]);
    }
    const testR2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;

    return {
      taskType,
      targetColumn,
      featureColumns,
      splitStrategy,
      totalRows: samples.length,
      trainRows: trainSet.length,
      testRows: testSet.length,
      metrics: {
        trainR2: Number(ols.rSquared.toFixed(4)),
        testR2: Number(testR2.toFixed(4)),
        testRmse: Number(Math.sqrt(ssRes / yTest.length).toFixed(4)),
        testMae: Number((absSum / yTest.length).toFixed(4))
      },
      featureImportances: ols.coefficients.slice(1).map((c) => ({
        feature: c.term,
        standardizedWeight: Number(c.estimate.toFixed(4))
      })),
      warnings: [
        ...ols.warnings,
        `Evaluation split strategy: ${splitStrategy}.`,
        ...(testR2 < 0.1 ? ['Out-of-sample R^2 is low; predictors show weak predictive signal.'] : [])
      ]
    };
  }

  // Verify both classes are represented in training data before fitting logistic regression
  const trainPositives = trainSet.filter((s) => s.y === 1).length;
  const trainNegatives = trainSet.length - trainPositives;
  if (trainPositives === 0 || trainNegatives === 0) {
    throw new Error(
      `Binary classification requires both positive (1) and negative (0) classes in training split (pos=${trainPositives}, neg=${trainNegatives}).`
    );
  }

  // L2-regularized Logistic Regression via gradient descent on standardized training features
  const weights = new Array<number>(d).fill(0);
  let bias = 0;
  const lr = 0.2;
  const l2 = 0.01;
  const xTrainScaled = trainSet.map((s) => s.x.map((v, j) => (v - xMeans[j]) / xStds[j]));

  for (let epoch = 0; epoch < 300; epoch += 1) {
    let gradB = 0;
    const gradW = new Array<number>(d).fill(0);
    for (let i = 0; i < trainSet.length; i += 1) {
      let z = bias;
      for (let j = 0; j < d; j += 1) z += weights[j] * xTrainScaled[i][j];
      const p = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const err = p - trainSet[i].y;
      gradB += err;
      for (let j = 0; j < d; j += 1) gradW[j] += err * xTrainScaled[i][j];
    }
    bias -= (lr * gradB) / trainSet.length;
    for (let j = 0; j < d; j += 1) {
      weights[j] -= lr * (gradW[j] / trainSet.length + l2 * weights[j]);
    }
  }

  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let logLoss = 0;
  for (const s of testSet) {
    let z = bias;
    for (let j = 0; j < d; j += 1) z += weights[j] * ((s.x[j] - xMeans[j]) / xStds[j]);
    const p = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    const eps = 1e-12;
    logLoss -= s.y * Math.log(Math.max(eps, p)) + (1 - s.y) * Math.log(Math.max(eps, 1 - p));
    const pred = p >= 0.5 ? 1 : 0;
    if (pred === 1 && s.y === 1) tp += 1;
    else if (pred === 1 && s.y === 0) fp += 1;
    else if (pred === 0 && s.y === 0) tn += 1;
    else fn += 1;
  }

  const classWarnings: string[] = [
    `Evaluation split strategy: ${splitStrategy}.`,
    'Classification evaluated on 25% holdout test split; standardized log-odds weights indicate predictive contribution, not causation.'
  ];
  const testPositives = tp + fn;
  const testNegatives = tn + fp;
  if (testPositives === 0 || testNegatives === 0) {
    classWarnings.push(
      `Test split lacks both classes (pos=${testPositives}, neg=${testNegatives}); class-dependent metrics set to null.`
    );
  }
  const accuracy = testSet.length > 0 ? Number(((tp + tn) / testSet.length).toFixed(4)) : null;
  const precision = tp + fp > 0 ? Number((tp / (tp + fp)).toFixed(4)) : null;
  const recall = testPositives > 0 ? Number((tp / testPositives).toFixed(4)) : null;
  const f1 =
    precision !== null && recall !== null && precision + recall > 0
      ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4))
      : null;

  return {
    taskType,
    targetColumn,
    featureColumns,
    splitStrategy,
    totalRows: samples.length,
    trainRows: trainSet.length,
    testRows: testSet.length,
    metrics: {
      testAccuracy: accuracy,
      testPrecision: precision,
      testRecall: recall,
      testF1: f1,
      testLogLoss: testSet.length > 0 ? Number((logLoss / testSet.length).toFixed(4)) : null
    },
    featureImportances: featureColumns.map((f, j) => ({
      feature: f,
      standardizedWeight: Number(weights[j].toFixed(4))
    })),
    warnings: classWarnings
  };
}
