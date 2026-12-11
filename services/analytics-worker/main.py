"""
StudioPulse AI Scientific Analytics & DuckDB/Parquet Worker Engine.

Reads a JSON request payload from stdin:
{
  "filePath": "/path/to/dataset.(csv|xlsx|json|ndjson|parquet)",
  "sourceType": "csv|xlsx|json|ndjson|parquet",
  "analysisType": "profile|correlation|regression|clustering|mann_kendall|anomaly_detection",
  "targetColumn": "...",
  "valueColumn": "...",
  "featureColumns": ["..."],
  "clusters": 3,
  "maxFileBytes": 104857600,
  "maxMemoryMb": 1024,
  "includeSampleRows": false,
  "maxSampleRows": 2000
}
Returns structured JSON analytical results on stdout, exiting non-zero cleanly on error.
"""

from __future__ import annotations

import importlib.metadata
import json
import sys
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any


def emit_error(code: str, message: str, exit_code: int) -> int:
    print(json.dumps({"ok": False, "code": code, "error": message}))
    return exit_code


def apply_memory_limit(max_memory_mb: int) -> None:
    if max_memory_mb <= 0:
        return
    try:
        import resource  # POSIX only

        limit_bytes = int(max_memory_mb) * 1024 * 1024
        soft, hard = resource.getrlimit(resource.RLIMIT_AS)
        target_soft = limit_bytes if hard == resource.RLIM_INFINITY else min(limit_bytes, hard)
        if soft == resource.RLIM_INFINITY or soft > target_soft:
            resource.setrlimit(resource.RLIMIT_AS, (target_soft, hard))
    except (ImportError, ValueError, OSError):
        # Windows / restricted containers may not support RLIMIT_AS; row & file caps still apply.
        pass


def to_json_safe(val: Any) -> Any:
    if val is None or isinstance(val, (bool, int, str)):
        return val
    if isinstance(val, float):
        return val if (val == val and abs(val) != float("inf")) else None
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, (datetime, date)):
        return val.isoformat()
    return str(val)


def main() -> int:
    raw = sys.stdin.read(2 * 1024 * 1024).strip()
    if not raw:
        return emit_error("INVALID_REQUEST", "Empty analytics request payload.", 1)

    try:
        req: dict[str, Any] = json.loads(raw)
    except Exception as exc:
        return emit_error("INVALID_REQUEST", f"Malformed JSON payload: {exc}", 1)

    if not isinstance(req, dict):
        return emit_error("INVALID_REQUEST", "Analytics payload must be a JSON object.", 1)

    file_path = Path(str(req.get("filePath", ""))).resolve()
    source_type = str(req.get("sourceType", "csv")).lower().strip()
    analysis_type = str(req.get("analysisType", "profile")).lower().strip()

    max_file_bytes = int(req.get("maxFileBytes") or 100 * 1024 * 1024)
    max_memory_mb = int(req.get("maxMemoryMb") or 1024)
    include_sample_rows = bool(req.get("includeSampleRows", False))
    max_sample_rows = max(1, min(50_000, int(req.get("maxSampleRows") or 2000)))

    allowed_analyses = {
        "profile",
        "correlation",
        "regression",
        "clustering",
        "mann_kendall",
        "anomaly_detection",
    }
    if analysis_type not in allowed_analyses:
        return emit_error("INVALID_ANALYSIS_TYPE", f"Unsupported analysisType: {analysis_type}", 1)

    if not file_path.exists() or not file_path.is_file():
        return emit_error("FILE_NOT_FOUND", f"Dataset file not found: {file_path.name}", 1)

    actual_bytes = file_path.stat().st_size
    if actual_bytes <= 0:
        return emit_error("EMPTY_FILE", f"Dataset file is empty: {file_path.name}", 1)
    if actual_bytes > max_file_bytes:
        return emit_error(
            "FILE_TOO_LARGE",
            f"Dataset file ({actual_bytes} bytes) exceeds maxFileBytes budget ({max_file_bytes} bytes).",
            1,
        )

    apply_memory_limit(max_memory_mb)

    required_distributions = [
        ("numpy", "numpy"),
        ("duckdb", "duckdb"),
        ("polars", "polars"),
        ("scipy", "scipy"),
        ("statsmodels", "statsmodels"),
        ("scikit_learn", "scikit-learn"),
        ("pyarrow", "pyarrow"),
        ("openpyxl", "openpyxl"),
    ]
    package_versions: dict[str, str] = {}
    for key_name, dist_name in required_distributions:
        try:
            package_versions[key_name] = importlib.metadata.version(dist_name)
        except importlib.metadata.PackageNotFoundError:
            return emit_error(
                "PYTHON_PACKAGE_MISSING",
                f"Python scientific runtime package missing: {dist_name}",
                2,
            )

    try:
        import polars as pl  # type: ignore
    except ImportError as exc:
        return emit_error(
            "PYTHON_PACKAGE_MISSING",
            f"Python scientific runtime package missing: {exc}",
            2,
        )

    try:
        parquet_meta_summary: dict[str, Any] | None = None

        if source_type == "parquet":
            import duckdb  # type: ignore

            con = duckdb.connect(":memory:")
            con.execute(f"SET memory_limit='{max(128, max_memory_mb)}MB'")
            try:
                arrow_tbl = con.execute(
                    "SELECT * FROM read_parquet(?)", [str(file_path)]
                ).to_arrow_table()
                df = pl.from_arrow(arrow_tbl)
                rg_rows = con.execute(
                    """
                    SELECT COUNT(DISTINCT row_group_id) AS row_group_count,
                           COALESCE(SUM(row_group_num_rows), 0) AS total_rows,
                           MIN(compression) AS compression
                    FROM parquet_metadata(?)
                    """,
                    [str(file_path)],
                ).fetchall()
                row_group_count = int(rg_rows[0][0]) if rg_rows else 1
                declared_rows = int(rg_rows[0][1]) if rg_rows else int(df.height)
                compression = str(rg_rows[0][2]) if rg_rows and rg_rows[0][2] else "unknown"
                parquet_meta_summary = {
                    "rowGroupCount": row_group_count,
                    "decodedRows": int(df.height),
                    "declaredRows": declared_rows,
                    "compression": compression,
                    "rowGroupsDecoded": True,
                }
            finally:
                con.close()
        elif source_type == "csv":
            df = pl.read_csv(file_path, ignore_errors=False)
        elif source_type == "xlsx":
            df = pl.read_excel(file_path, engine="openpyxl")
        elif source_type == "ndjson":
            df = pl.read_ndjson(file_path)
        elif source_type == "json":
            try:
                df = pl.read_json(file_path)
            except Exception:
                df = pl.read_ndjson(file_path)
        else:
            return emit_error("UNSUPPORTED_SOURCE_TYPE", f"Unsupported sourceType {source_type}", 1)

        if not isinstance(df, pl.DataFrame):
            df = pl.DataFrame(df)

        columns_summary: list[dict[str, Any]] = []
        for col in df.columns:
            series = df[col]
            col_entry: dict[str, Any] = {
                "name": col,
                "dtype": str(df.schema[col]),
                "nullCount": int(series.null_count()),
                "uniqueCount": int(series.n_unique()),
            }
            if df.schema[col].is_numeric() and series.len() - series.null_count() > 0:
                clean = series.drop_nulls()
                mean_v = clean.mean()
                std_v = clean.std()
                min_v = clean.min()
                max_v = clean.max()
                col_entry["numericStats"] = {
                    "min": to_json_safe(min_v),
                    "max": to_json_safe(max_v),
                    "mean": to_json_safe(mean_v),
                    "std": to_json_safe(std_v),
                }
            columns_summary.append(col_entry)

        result: dict[str, Any] = {
            "ok": True,
            "engine": "python_duckdb_polars_scipy_statsmodels_sklearn",
            "packageVersions": package_versions,
            "analysisType": analysis_type,
            "rowCount": int(df.height),
            "columnCount": int(df.width),
            "columns": columns_summary,
        }
        if parquet_meta_summary is not None:
            result["parquetMetadata"] = parquet_meta_summary

        if include_sample_rows:
            sample_df = df.head(max_sample_rows)
            result["sampleRows"] = [
                {k: to_json_safe(v) for k, v in row.items()}
                for row in sample_df.iter_rows(named=True)
            ]

        numeric_cols = [c for c in df.columns if df.schema[c].is_numeric()]

        if analysis_type == "clustering" and len(numeric_cols) >= 2:
            from sklearn.cluster import KMeans  # type: ignore
            from sklearn.metrics import silhouette_score  # type: ignore
            from sklearn.preprocessing import StandardScaler  # type: ignore
            requested_cols = [
                c for c in (req.get("featureColumns") or []) if isinstance(c, str) and c in numeric_cols
            ]
            use_cols = requested_cols[:5] if len(requested_cols) >= 2 else numeric_cols[:5]
            k = max(2, min(8, int(req.get("clusters", 3))))
            sub = df.select(use_cols).drop_nulls()
            if sub.height < k * 3:
                return emit_error(
                    "INSUFFICIENT_ROWS",
                    f"Clustering with k={k} requires at least {k * 3} complete rows.",
                    1,
                )
            mat = StandardScaler().fit_transform(sub.to_numpy())
            km = KMeans(n_clusters=k, n_init=10, random_state=42).fit(mat)
            labels = km.labels_
            sil = float(silhouette_score(mat, labels)) if len(set(labels)) > 1 else 0.0
            result["clustering"] = {
                "k": k,
                "features": use_cols,
                "sampleCount": int(sub.height),
                "inertia": float(km.inertia_),
                "silhouetteScore": sil,
            }

        elif analysis_type == "correlation" and len(numeric_cols) >= 2:
            import numpy as np  # type: ignore
            from scipy import stats  # type: ignore
            pairs = []
            for i in range(len(numeric_cols)):
                for j in range(i + 1, min(len(numeric_cols), 8)):
                    c1, c2 = numeric_cols[i], numeric_cols[j]
                    sub = df.select([c1, c2]).drop_nulls()
                    if sub.height >= 3:
                        x = sub[c1].to_numpy()
                        y = sub[c2].to_numpy()
                        if np.std(x) > 0 and np.std(y) > 0:
                            r, p = stats.pearsonr(x, y)
                            rho, rho_p = stats.spearmanr(x, y)
                            if np.isfinite(r):
                                pairs.append(
                                    {
                                        "columnA": c1,
                                        "columnB": c2,
                                        "pearsonR": float(r),
                                        "pearsonPValue": float(p),
                                        "spearmanRho": float(rho),
                                        "spearmanPValue": float(rho_p),
                                    }
                                )
            result["correlationPairs"] = pairs

        elif analysis_type == "regression" and len(numeric_cols) >= 2:
            import numpy as np  # type: ignore
            import statsmodels.api as sm  # type: ignore
            target = str(req.get("targetColumn") or numeric_cols[0])
            if target not in numeric_cols:
                return emit_error("INVALID_TARGET", f"Target column {target} is not numeric.", 1)
            raw_features = req.get("featureColumns") or [c for c in numeric_cols if c != target][:4]
            features = [c for c in raw_features if isinstance(c, str) and c in numeric_cols and c != target]
            if not features:
                return emit_error("INSUFFICIENT_FEATURES", "Regression requires >= 1 numeric feature column.", 1)
            sub = df.select([target, *features]).drop_nulls()
            if sub.height < len(features) + 3:
                return emit_error("INSUFFICIENT_ROWS", "Insufficient non-null rows for OLS regression.", 1)
            y = sub[target].to_numpy()
            X = sm.add_constant(sub.select(features).to_numpy(), has_constant="add")
            model = sm.OLS(y, X).fit()
            result["regression"] = {
                "targetColumn": target,
                "featureColumns": features,
                "sampleSize": int(sub.height),
                "rSquared": float(model.rsquared),
                "adjustedRSquared": float(model.rsquared_adj),
                "fStatistic": float(model.fvalue) if np.isfinite(model.fvalue) else None,
                "fPValue": float(model.f_pvalue) if np.isfinite(model.f_pvalue) else None,
                "coefficients": [
                    {
                        "term": name,
                        "estimate": float(est),
                        "stdError": float(se),
                        "tValue": float(tv),
                        "pValue": float(pv),
                    }
                    for name, est, se, tv, pv in zip(
                        ["intercept", *features], model.params, model.bse, model.tvalues, model.pvalues
                    )
                ],
            }

        elif analysis_type == "mann_kendall" and len(numeric_cols) >= 1:
            import numpy as np  # type: ignore
            from scipy import stats  # type: ignore
            val_col = str(req.get("valueColumn") or req.get("targetColumn") or numeric_cols[0])
            if val_col not in numeric_cols:
                return emit_error("INVALID_TARGET", f"Value column {val_col} is not numeric.", 1)
            sub = df.select([val_col]).drop_nulls()
            if sub.height < 6:
                return emit_error("INSUFFICIENT_ROWS", "Mann-Kendall trend test requires >= 6 observations.", 1)
            vals = sub[val_col].to_numpy()
            tau, p_val = stats.kendalltau(np.arange(len(vals)), vals)
            result["mannKendall"] = {
                "valueColumn": val_col,
                "sampleCount": int(sub.height),
                "tau": float(tau) if np.isfinite(tau) else 0.0,
                "pValue": float(p_val) if np.isfinite(p_val) else 1.0,
                "trendDirection": (
                    "increasing"
                    if np.isfinite(tau) and p_val < 0.05 and tau > 0
                    else "decreasing"
                    if np.isfinite(tau) and p_val < 0.05 and tau < 0
                    else "no_significant_trend"
                ),
            }

        elif analysis_type == "anomaly_detection" and len(numeric_cols) >= 1:
            import numpy as np  # type: ignore
            from sklearn.ensemble import IsolationForest  # type: ignore
            from sklearn.preprocessing import StandardScaler  # type: ignore
            requested_cols = [
                c for c in (req.get("featureColumns") or []) if isinstance(c, str) and c in numeric_cols
            ]
            use_cols = requested_cols[:5] if requested_cols else numeric_cols[:3]
            sub_with_idx = df.with_row_index("_sp_row_idx").select(["_sp_row_idx", *use_cols]).drop_nulls()
            if sub_with_idx.height < 8:
                return emit_error(
                    "INSUFFICIENT_ROWS",
                    "Anomaly detection requires at least 8 non-null rows.",
                    1,
                )
            indices = sub_with_idx["_sp_row_idx"].to_list()
            mat = sub_with_idx.select(use_cols).to_numpy()
            scaled = StandardScaler().fit_transform(mat)
            iso = IsolationForest(contamination="auto", random_state=42)
            preds = iso.fit_predict(scaled)
            scores = iso.decision_function(scaled)
            anomalies = []
            for idx_pos, pred, sc in zip(indices, preds, scores):
                if int(pred) == -1:
                    anomalies.append({"rowIndex": int(idx_pos), "decisionScore": float(sc)})
            # Secondary univariate modified MAD check on primary column
            col0 = mat[:, 0]
            med = float(np.median(col0))
            mad = float(np.median(np.abs(col0 - med)))
            mad_anomalies = 0
            if mad > 0:
                z_mad = 0.6745 * (col0 - med) / mad
                mad_anomalies = int(np.sum(np.abs(z_mad) > 3.5))
            result["anomalyDetection"] = {
                "method": "isolation_forest_and_modified_z",
                "features": use_cols,
                "sampleCount": int(sub_with_idx.height),
                "anomalyCount": len(anomalies),
                "madOutlierCount": mad_anomalies,
                "anomalies": anomalies[:100],
            }

        print(json.dumps(result))
        return 0
    except MemoryError:
        return emit_error("MEMORY_LIMIT_EXCEEDED", "Python worker hit memory limit while decoding dataset.", 1)
    except Exception as exc:
        return emit_error("COMPUTATION_ERROR", str(exc), 1)


if __name__ == "__main__":
    raise SystemExit(main())
