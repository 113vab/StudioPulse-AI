import type { ColumnProfile } from './datasetIngestor.ts';

// ============================================================================
// Exact Special Functions for p-values & Confidence Intervals
// ============================================================================

function logGamma(z: number): number {
  const cof = [
    76.1800917294714,
    -86.5053203294168,
    24.01409824083091,
    -1.231739572450155,
    0.001208650973866179,
    -0.000005395239384953
  ];
  let x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j += 1) {
    y += 1;
    ser += cof[j] / y;
  }
  return -tmp + Math.log((2.506628274631 * ser) / x);
}

function betacf(a: number, b: number, x: number): number {
  const MAXIT = 200;
  const EPS = 3e-12;
  const FPMIN = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

function regularizedUpperGamma(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) {
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 1; n <= 200; n += 1) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 3e-12) {
        return Math.max(0, Math.min(1, 1 - sum * Math.exp(-x + a * Math.log(x) - logGamma(a))));
      }
    }
    return Math.max(0, Math.min(1, 1 - sum * Math.exp(-x + a * Math.log(x) - logGamma(a))));
  }
  let b = x + 1 - a;
  let c = 1 / 1e-30;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 200; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = b + an / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 3e-12) break;
  }
  return Math.max(0, Math.min(1, Math.exp(-x + a * Math.log(x) - logGamma(a)) * h));
}

export function normalCdf(z: number): number {
  // Abramowitz & Stegun 7.1.26 erf approximation
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t) *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

export function studentTTwoSidedPValue(absT: number, df: number): number {
  if (!Number.isFinite(absT) || df <= 0) return 1;
  if (absT === 0) return 1;
  const x = df / (df + absT * absT);
  return Math.max(0, Math.min(1, regularizedIncompleteBeta(x, df / 2, 0.5)));
}

export function fDistributionPValue(fStat: number, df1: number, df2: number): number {
  if (!Number.isFinite(fStat) || fStat <= 0 || df1 <= 0 || df2 <= 0) return 1;
  const x = df2 / (df2 + df1 * fStat);
  return Math.max(0, Math.min(1, regularizedIncompleteBeta(x, df2 / 2, df1 / 2)));
}

export function chiSquarePValue(chiSq: number, df: number): number {
  if (!Number.isFinite(chiSq) || chiSq <= 0 || df <= 0) return 1;
  return regularizedUpperGamma(df / 2, chiSq / 2);
}

export function studentTCritical95(df: number): number {
  // Bisection on studentTTwoSidedPValue(t, df) === 0.05
  if (df <= 0) return 1.96;
  let lo = 1.9;
  let hi = df < 2 ? 15 : 6;
  while (studentTTwoSidedPValue(hi, df) > 0.05 && hi < 100) hi *= 2;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (studentTTwoSidedPValue(mid, df) > 0.05) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// ============================================================================
// Pairwise Correlation & Covariance
// ============================================================================

export interface CorrelationEntry {
  columnA: string;
  columnB: string;
  sampleSize: number;
  pearsonR: number;
  pearsonPValue: number;
  spearmanRho: number;
  spearmanPValue: number;
  covariance: number;
  note: string;
}

function rankWithTies(values: number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) {
      j += 1;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) {
      ranks[indexed[k].i] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

function pearsonAndCov(xs: number[], ys: number[]): { r: number; cov: number; pValue: number } {
  const n = xs.length;
  if (n < 3) return { r: 0, cov: 0, pValue: 1 };
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const cov = sxy / (n - 1);
  if (sxx <= 0 || syy <= 0) return { r: 0, cov, pValue: 1 };
  const r = Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
  if (Math.abs(r) >= 0.999999999) {
    const maxT = Math.sqrt((n - 2) * 1e12);
    return { r, cov, pValue: Math.max(Number.MIN_VALUE, studentTTwoSidedPValue(maxT, n - 2)) };
  }
  const tStat = Math.abs(r) * Math.sqrt((n - 2) / (1 - r * r));
  return { r, cov, pValue: studentTTwoSidedPValue(tStat, n - 2) };
}

export function computeCorrelationMatrix(
  rows: Record<string, unknown>[],
  numericColumns: string[]
): { columns: string[]; pairs: CorrelationEntry[]; matrix: number[][] } {
  const cols = numericColumns.slice(0, 15);
  const k = cols.length;
  const matrix: number[][] = Array.from({ length: k }, (_, i) =>
    Array.from({ length: k }, (__, j) => (i === j ? 1 : 0))
  );
  const pairs: CorrelationEntry[] = [];

  for (let i = 0; i < k; i += 1) {
    for (let j = i + 1; j < k; j += 1) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const row of rows) {
        const vx = row[cols[i]];
        const vy = row[cols[j]];
        if (typeof vx === 'number' && Number.isFinite(vx) && typeof vy === 'number' && Number.isFinite(vy)) {
          xs.push(vx);
          ys.push(vy);
        }
      }
      if (xs.length < 3) continue;
      const pearson = pearsonAndCov(xs, ys);
      const spearman = pearsonAndCov(rankWithTies(xs), rankWithTies(ys));
      matrix[i][j] = Number(pearson.r.toFixed(4));
      matrix[j][i] = Number(pearson.r.toFixed(4));
      pairs.push({
        columnA: cols[i],
        columnB: cols[j],
        sampleSize: xs.length,
        pearsonR: Number(pearson.r.toFixed(4)),
        pearsonPValue: Number(pearson.pValue.toExponential(3)),
        spearmanRho: Number(spearman.r.toFixed(4)),
        spearmanPValue: Number(spearman.pValue.toExponential(3)),
        covariance: Number(pearson.cov.toFixed(4)),
        note: 'Association only; correlation does not prove causality without controlled experiment.'
      });
    }
  }

  pairs.sort((a, b) => Math.abs(b.pearsonR) - Math.abs(a.pearsonR));
  return { columns: cols, pairs, matrix };
}

// ============================================================================
// Hypothesis Tests & Confidence Intervals
// ============================================================================

export interface WelchTTestResult {
  test: 'welch_t_test';
  groupA: { label: string; n: number; mean: number; stdDev: number };
  groupB: { label: string; n: number; mean: number; stdDev: number };
  meanDifference: number;
  standardError: number;
  tStatistic: number;
  degreesOfFreedom: number;
  pValue: number;
  ci95: [number, number];
  cohensD: number;
  significantAt05: boolean;
}

export function welchTTest(
  valuesA: number[],
  valuesB: number[],
  labelA = 'Group A',
  labelB = 'Group B'
): WelchTTestResult {
  if (valuesA.length < 2 || valuesB.length < 2) {
    throw new Error('Welch t-test requires at least 2 numeric observations in each group.');
  }
  const n1 = valuesA.length;
  const n2 = valuesB.length;
  const mean1 = valuesA.reduce((a, b) => a + b, 0) / n1;
  const mean2 = valuesB.reduce((a, b) => a + b, 0) / n2;
  const var1 = valuesA.reduce((a, b) => a + (b - mean1) ** 2, 0) / (n1 - 1);
  const var2 = valuesB.reduce((a, b) => a + (b - mean2) ** 2, 0) / (n2 - 1);
  const seSq = var1 / n1 + var2 / n2;
  if (seSq <= 0) {
    throw new Error('Zero variance in both groups; Welch t-test cannot compute non-degenerate SE.');
  }
  const se = Math.sqrt(seSq);
  const diff = mean1 - mean2;
  const tStat = diff / se;
  const df =
    seSq ** 2 /
    ((var1 / n1) ** 2 / (n1 - 1) + (var2 / n2) ** 2 / (n2 - 1));
  const pValue = studentTTwoSidedPValue(Math.abs(tStat), df);
  const tCrit = studentTCritical95(df);
  const pooledStd = Math.sqrt(((n1 - 1) * var1 + (n2 - 1) * var2) / (n1 + n2 - 2));
  const cohensD = pooledStd > 0 ? diff / pooledStd : 0;

  return {
    test: 'welch_t_test',
    groupA: { label: labelA, n: n1, mean: mean1, stdDev: Math.sqrt(var1) },
    groupB: { label: labelB, n: n2, mean: mean2, stdDev: Math.sqrt(var2) },
    meanDifference: diff,
    standardError: se,
    tStatistic: tStat,
    degreesOfFreedom: df,
    pValue,
    ci95: [diff - tCrit * se, diff + tCrit * se],
    cohensD,
    significantAt05: pValue < 0.05
  };
}

export function twoProportionZTest(params: {
  successesA: number;
  totalA: number;
  successesB: number;
  totalB: number;
}) {
  const { successesA, totalA, successesB, totalB } = params;
  if (totalA <= 0 || totalB <= 0 || successesA < 0 || successesB < 0 || successesA > totalA || successesB > totalB) {
    throw new Error('Invalid counts for two-proportion Z-test.');
  }
  const p1 = successesA / totalA;
  const p2 = successesB / totalB;
  const pPooled = (successesA + successesB) / (totalA + totalB);
  const sePooled = Math.sqrt(pPooled * (1 - pPooled) * (1 / totalA + 1 / totalB));
  const seUnpooled = Math.sqrt((p1 * (1 - p1)) / totalA + (p2 * (1 - p2)) / totalB);
  const diff = p1 - p2;
  const zStat = sePooled > 0 ? diff / sePooled : 0;
  const pValue = 2 * (1 - normalCdf(Math.abs(zStat)));
  return {
    test: 'two_proportion_z_test' as const,
    rateA: p1,
    rateB: p2,
    difference: diff,
    zStatistic: zStat,
    pValue,
    ci95: [diff - 1.959964 * seUnpooled, diff + 1.959964 * seUnpooled] as [number, number],
    significantAt05: pValue < 0.05
  };
}

export function chiSquareIndependenceTest(
  rows: Record<string, unknown>[],
  colA: string,
  colB: string
) {
  const rawPairs: Array<{ a: string; b: string }> = [];
  const rawRowFreq = new Map<string, number>();
  const rawColFreq = new Map<string, number>();

  for (const r of rows) {
    const a = r[colA];
    const b = r[colB];
    if (a === null || a === undefined || b === null || b === undefined) continue;
    const ka = String(a);
    const kb = String(b);
    rawPairs.push({ a: ka, b: kb });
    rawRowFreq.set(ka, (rawRowFreq.get(ka) ?? 0) + 1);
    rawColFreq.set(kb, (rawColFreq.get(kb) ?? 0) + 1);
  }

  const total = rawPairs.length;
  const maxLevels = 25;
  const sortedRows = Array.from(rawRowFreq.entries()).sort((x, y) => y[1] - x[1]);
  const sortedCols = Array.from(rawColFreq.entries()).sort((x, y) => y[1] - x[1]);
  const rowCollapsed = sortedRows.length > maxLevels;
  const colCollapsed = sortedCols.length > maxLevels;

  const topRowSet = new Set(
    (rowCollapsed ? sortedRows.slice(0, maxLevels - 1) : sortedRows).map(([k]) => k)
  );
  const topColSet = new Set(
    (colCollapsed ? sortedCols.slice(0, maxLevels - 1) : sortedCols).map(([k]) => k)
  );

  const counts = new Map<string, Map<string, number>>();
  const rowTotals = new Map<string, number>();
  const colTotals = new Map<string, number>();

  for (const pair of rawPairs) {
    const rk = rowCollapsed && !topRowSet.has(pair.a) ? '__other__' : pair.a;
    const ck = colCollapsed && !topColSet.has(pair.b) ? '__other__' : pair.b;
    rowTotals.set(rk, (rowTotals.get(rk) ?? 0) + 1);
    colTotals.set(ck, (colTotals.get(ck) ?? 0) + 1);
    let inner = counts.get(rk);
    if (!inner) {
      inner = new Map<string, number>();
      counts.set(rk, inner);
    }
    inner.set(ck, (inner.get(ck) ?? 0) + 1);
  }

  const rKeys = Array.from(rowTotals.keys());
  const cKeys = Array.from(colTotals.keys());
  if (rKeys.length < 2 || cKeys.length < 2 || total < 4) {
    throw new Error('Chi-square test requires at least 2 distinct levels per categorical column.');
  }

  let chiSq = 0;
  let sparseCellsCount = 0;
  const totalCells = rKeys.length * cKeys.length;
  for (const rk of rKeys) {
    const rt = rowTotals.get(rk) ?? 0;
    const inner = counts.get(rk);
    for (const ck of cKeys) {
      const ct = colTotals.get(ck) ?? 0;
      const expected = (rt * ct) / total;
      if (expected < 5) sparseCellsCount += 1;
      if (expected > 0) {
        const observed = inner?.get(ck) ?? 0;
        chiSq += (observed - expected) ** 2 / expected;
      }
    }
  }

  const df = (rKeys.length - 1) * (cKeys.length - 1);
  const pValue = chiSquarePValue(chiSq, df);
  const minDim = Math.min(rKeys.length - 1, cKeys.length - 1);
  const cramersV = minDim > 0 && total > 0 ? Math.sqrt(chiSq / (total * minDim)) : 0;
  const sparseCellPct = totalCells > 0 ? Number(((sparseCellsCount / totalCells) * 100).toFixed(2)) : 0;

  const warnings: string[] = [];
  if (rowCollapsed || colCollapsed) {
    warnings.push(
      `High-cardinality categories collapsed into "__other__" (${rowCollapsed ? `${colA}: ${sortedRows.length}->${rKeys.length}` : ''}${rowCollapsed && colCollapsed ? ', ' : ''}${colCollapsed ? `${colB}: ${sortedCols.length}->${cKeys.length}` : ''}) preserving exact sample total.`
    );
  }
  if (sparseCellPct > 20) {
    warnings.push(
      `${sparseCellsCount}/${totalCells} cells (${sparseCellPct}%) have expected frequency < 5; Chi-square p-value approximation may be unreliable.`
    );
  }

  return {
    test: 'chi_square_independence' as const,
    columnA: colA,
    columnB: colB,
    sampleSize: total,
    chiSquare: chiSq,
    degreesOfFreedom: df,
    pValue,
    cramersV,
    significantAt05: pValue < 0.05,
    categoriesCollapsed: rowCollapsed || colCollapsed,
    sparseCellsCount,
    sparseCellPct,
    warnings
  };
}

export function oneWayAnova(groups: Record<string, number[]>) {
  const entries = Object.entries(groups).filter(([, vals]) => vals.length > 0);
  if (entries.length < 2) {
    throw new Error('One-way ANOVA requires at least 2 groups.');
  }
  const allVals = entries.flatMap(([, v]) => v);
  const totalN = allVals.length;
  if (totalN <= entries.length) {
    throw new Error('One-way ANOVA requires more observations than groups.');
  }
  const grandMean = allVals.reduce((a, b) => a + b, 0) / totalN;

  let ssBetween = 0;
  let ssWithin = 0;
  for (const [, vals] of entries) {
    const m = vals.reduce((a, b) => a + b, 0) / vals.length;
    ssBetween += vals.length * (m - grandMean) ** 2;
    for (const v of vals) {
      ssWithin += (v - m) ** 2;
    }
  }

  const df1 = entries.length - 1;
  const df2 = totalN - entries.length;
  const msBetween = ssBetween / df1;
  const msWithin = ssWithin / df2;
  const fStatistic = msWithin > 0 ? msBetween / msWithin : 0;
  const pValue = fDistributionPValue(fStatistic, df1, df2);
  const ssTotal = ssBetween + ssWithin;
  const etaSquared = ssTotal > 0 ? ssBetween / ssTotal : 0;

  return {
    test: 'one_way_anova' as const,
    groupCount: entries.length,
    sampleSize: totalN,
    fStatistic,
    dfBetween: df1,
    dfWithin: df2,
    pValue,
    etaSquared,
    significantAt05: pValue < 0.05
  };
}

// ============================================================================
// Ordinary Least Squares (OLS) Multiple Linear Regression
// ============================================================================

function invertSymmetricMatrix(mat: number[][]): number[][] | null {
  const n = mat.length;
  const aug = mat.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (__, j) => (i === j ? 1 : 0))
  ]);

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let best = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(aug[r][col]) > best) {
        best = Math.abs(aug[r][col]);
        pivotRow = r;
      }
    }
    if (best < 1e-11) return null;
    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }
    const pivot = aug[col][col];
    for (let j = 0; j < 2 * n; j += 1) aug[col][j] /= pivot;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = aug[r][col];
      for (let j = 0; j < 2 * n; j += 1) {
        aug[r][j] -= factor * aug[col][j];
      }
    }
  }

  return aug.map((row) => row.slice(n));
}

export interface OlsRegressionResult {
  targetColumn: string;
  featureColumns: string[];
  sampleSize: number;
  rSquared: number;
  adjustedRSquared: number;
  rmse: number;
  mae: number;
  fStatistic: number;
  fPValue: number;
  coefficients: Array<{
    term: string;
    estimate: number;
    standardError: number;
    tStatistic: number;
    pValue: number;
    ci95: [number, number];
  }>;
  warnings: string[];
}

export function fitMultipleOlsRegression(
  rows: Record<string, unknown>[],
  targetColumn: string,
  featureColumns: string[]
): OlsRegressionResult {
  if (featureColumns.length === 0) {
    throw new Error('At least one predictor column is required for OLS regression.');
  }
  const cleanX: number[][] = [];
  const cleanY: number[] = [];

  for (const r of rows) {
    const y = r[targetColumn];
    if (typeof y !== 'number' || !Number.isFinite(y)) continue;
    const xRow: number[] = [1];
    let ok = true;
    for (const f of featureColumns) {
      const xv = r[f];
      if (typeof xv !== 'number' || !Number.isFinite(xv)) {
        ok = false;
        break;
      }
      xRow.push(xv);
    }
    if (ok) {
      cleanX.push(xRow);
      cleanY.push(y);
    }
  }

  const n = cleanY.length;
  const p = featureColumns.length + 1;
  if (n <= p + 2) {
    throw new Error(
      `Insufficient complete observations (${n}) for ${featureColumns.length} predictors; need at least ${p + 3}.`
    );
  }

  const xtx = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const xty = new Array<number>(p).fill(0);
  for (let i = 0; i < n; i += 1) {
    const xr = cleanX[i];
    const y = cleanY[i];
    for (let j = 0; j < p; j += 1) {
      xty[j] += xr[j] * y;
      for (let k = j; k < p; k += 1) {
        xtx[j][k] += xr[j] * xr[k];
      }
    }
  }
  for (let j = 0; j < p; j += 1) {
    for (let k = 0; k < j; k += 1) xtx[j][k] = xtx[k][j];
  }

  const inv = invertSymmetricMatrix(xtx);
  if (!inv) {
    throw new Error('Design matrix is singular or perfectly collinear; remove redundant predictors.');
  }

  const beta = inv.map((row) => row.reduce((acc, val, idx) => acc + val * xty[idx], 0));
  const meanY = cleanY.reduce((a, b) => a + b, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  let absErrSum = 0;
  for (let i = 0; i < n; i += 1) {
    const pred = cleanX[i].reduce((acc, x, idx) => acc + x * beta[idx], 0);
    const err = cleanY[i] - pred;
    ssRes += err * err;
    absErrSum += Math.abs(err);
    ssTot += (cleanY[i] - meanY) ** 2;
  }

  const dfRes = n - p;
  const sigmaSq = dfRes > 0 ? ssRes / dfRes : 0;
  const rSquared = ssTot > 0 ? Math.max(0, 1 - ssRes / ssTot) : 0;
  const adjustedRSquared =
    ssTot > 0 && dfRes > 0 ? 1 - ((1 - rSquared) * (n - 1)) / dfRes : 0;
  const dfReg = featureColumns.length;
  const fStatistic =
    dfReg > 0 && dfRes > 0 && ssRes > 0 ? ((ssTot - ssRes) / dfReg) / (ssRes / dfRes) : 0;
  const fPValue = fDistributionPValue(fStatistic, dfReg, dfRes);
  const tCrit = studentTCritical95(dfRes);

  const terms = ['(Intercept)', ...featureColumns];
  const coefficients = terms.map((term, j) => {
    const se = Math.sqrt(Math.max(0, sigmaSq * inv[j][j]));
    const tStat = se > 0 ? beta[j] / se : 0;
    const pVal = se > 0 ? studentTTwoSidedPValue(Math.abs(tStat), dfRes) : 1;
    return {
      term,
      estimate: beta[j],
      standardError: se,
      tStatistic: tStat,
      pValue: pVal,
      ci95: [beta[j] - tCrit * se, beta[j] + tCrit * se] as [number, number]
    };
  });

  const warnings: string[] = [
    'OLS regression coefficients measure linear association under model assumptions, not causal effects.'
  ];
  if (n < 30) {
    warnings.push(`Small sample size (n=${n}); confidence intervals and generalization may be wide.`);
  }

  return {
    targetColumn,
    featureColumns,
    sampleSize: n,
    rSquared,
    adjustedRSquared,
    rmse: Math.sqrt(ssRes / n),
    mae: absErrSum / n,
    fStatistic,
    fPValue,
    coefficients,
    warnings
  };
}

// ============================================================================
// Exploratory Chart Payload Builders
// ============================================================================

export function buildExploratoryCharts(
  rows: Record<string, unknown>[],
  columns: ColumnProfile[],
  correlation: ReturnType<typeof computeCorrelationMatrix>
) {
  const numericCols = columns.filter(
    (c) => (c.inferredType === 'integer' || c.inferredType === 'float') && c.numericStats
  );
  const catCols = columns.filter((c) => c.inferredType === 'categorical' || c.inferredType === 'boolean');
  const dateCols = columns.filter((c) => c.inferredType === 'datetime');

  const histograms = numericCols.slice(0, 4).map((col) => {
    const stats = col.numericStats!;
    const vals = rows
      .map((r) => r[col.name])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const binCount = Math.max(5, Math.min(20, Math.ceil(Math.log2(Math.max(2, vals.length)) + 1)));
    const span = stats.max - stats.min || 1;
    const width = span / binCount;
    const bins = Array.from({ length: binCount }, (_, idx) => ({
      rangeStart: Number((stats.min + idx * width).toFixed(4)),
      rangeEnd: Number((stats.min + (idx + 1) * width).toFixed(4)),
      count: 0
    }));
    for (const v of vals) {
      const idx = Math.min(binCount - 1, Math.max(0, Math.floor((v - stats.min) / width)));
      bins[idx].count += 1;
    }
    return { column: col.name, bins };
  });

  const boxplots = numericCols.slice(0, 6).map((col) => {
    const s = col.numericStats!;
    const lowerFence = s.q25 - 1.5 * s.iqr;
    const upperFence = s.q75 + 1.5 * s.iqr;
    const vals = rows
      .map((r) => r[col.name])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const outliers = vals.filter((v) => v < lowerFence || v > upperFence).slice(0, 30);
    return {
      column: col.name,
      min: s.min,
      q25: s.q25,
      median: s.median,
      q75: s.q75,
      max: s.max,
      outlierCount: vals.filter((v) => v < lowerFence || v > upperFence).length,
      sampleOutliers: outliers
    };
  });

  let scatter: {
    xColumn: string;
    yColumn: string;
    pearsonR: number;
    points: Array<{ x: number; y: number }>;
  } | null = null;
  if (correlation.pairs.length > 0) {
    const topPair = correlation.pairs[0];
    const pts: Array<{ x: number; y: number }> = [];
    for (const r of rows) {
      const vx = r[topPair.columnA];
      const vy = r[topPair.columnB];
      if (typeof vx === 'number' && Number.isFinite(vx) && typeof vy === 'number' && Number.isFinite(vy)) {
        pts.push({ x: vx, y: vy });
        if (pts.length >= 400) break;
      }
    }
    scatter = {
      xColumn: topPair.columnA,
      yColumn: topPair.columnB,
      pearsonR: topPair.pearsonR,
      points: pts
    };
  }

  const missingnessMap = columns.map((c) => ({
    column: c.name,
    missingCount: c.missingCount,
    missingPct: c.missingPct
  }));

  const categoricalBars = catCols.slice(0, 3).map((c) => ({
    column: c.name,
    categories: c.topCategories ?? []
  }));

  let timeSeries: {
    timeColumn: string;
    valueColumn: string;
    points: Array<{ time: string; value: number }>;
  } | null = null;
  if (dateCols.length > 0 && numericCols.length > 0) {
    const tc = dateCols[0].name;
    const vc = numericCols[0].name;
    const pts = rows
      .filter((r) => typeof r[tc] === 'string' && typeof r[vc] === 'number')
      .map((r) => ({ time: String(r[tc]), value: Number(r[vc]) }))
      .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
      .slice(0, 300);
    if (pts.length >= 2) {
      timeSeries = { timeColumn: tc, valueColumn: vc, points: pts };
    }
  }

  return {
    histograms,
    boxplots,
    scatter,
    correlationHeatmap: {
      columns: correlation.columns,
      matrix: correlation.matrix
    },
    categoricalBars,
    missingnessMap,
    timeSeries
  };
}
