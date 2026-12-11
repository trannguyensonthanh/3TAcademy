"""Trình chạy thực nghiệm đối chứng Mô hình Dự báo Sớm Bỏ học 3 Cấp (`V0 -> V1 -> V2 LightGBM + TreeSHAP`).

Kết hợp hai tầng đánh giá bổ trợ nhau (chuẩn R&D Khóa luận):
1. **Tầng Học thuật Công khai (`OULAD` — 32,593 lượt đăng ký / 73,998 mẫu cắt thời gian chống rò rỉ dữ liệu):**
   Đánh giá khả năng khái quát hóa của `V2 (LightGBM + Exact TreeSHAP)` so với `V0`, `V1`, `Logistic Regression`, `Random Forest`.
2. **Tầng Kịch bản Nghiệp vụ Học viện (`dropout_golden_vi.jsonl` — 100 quỹ đạo phân tầng):**
   Kiểm định độ chính xác, `95% Bootstrap CI`, kiểm định ý nghĩa thống kê `McNemar p-value` và bất biến `0%` báo động giả lớp `OPENING`.
"""

from __future__ import annotations

import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any, Dict, List

from evals.common_stats import format_ci95, format_pvalue, mcnemar_pvalue
from evals.dropout.metrics import compute_binary_classification_metrics
from src.analytics.dropout_model import EnrollmentEngagementFeatures, evaluate_dropout_risk

SERVICE_ROOT = Path(__file__).resolve().parents[2]
DATASET_PATH = Path(__file__).resolve().parent / "datasets" / "dropout_golden_vi.jsonl"
OULAD_REPORT_PATH = SERVICE_ROOT / "evals" / "reports" / "oulad_public_benchmark_v2.json"
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"


def load_dropout_dataset(path: Path = DATASET_PATH) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line:
            rows.append(json.loads(line))
    return rows


def run_variant_eval(cases: List[Dict[str, Any]], variant: str) -> Dict[str, Any]:
    eval_rows: List[Dict[str, Any]] = []
    for case in cases:
        feat_dict = case["features"]
        feat = EnrollmentEngagementFeatures(**feat_dict)
        pred = evaluate_dropout_risk(feat, variant=variant)  # type: ignore[arg-type]
        eval_rows.append(
            {
                "caseId": case["caseId"],
                "scenarioGroup": case["scenarioGroup"],
                "expectedAtRisk": bool(case["expectedAtRisk"]),
                "expectedRiskLevel": case["expectedRiskLevel"],
                "predictedScore": pred["dropoutRiskScore"],
                "predictedRiskLevel": pred["riskLevel"],
                "riskReasonsVi": pred["riskReasonsVi"],
                "shapContributions": pred.get("shapContributions"),
            }
        )

    raw_metrics = compute_binary_classification_metrics(eval_rows)
    correct_flags = raw_metrics.pop("correctFlags", [])
    return {
        "variant": variant.upper(),
        "metrics": raw_metrics,
        "_correctFlags": correct_flags,
        "cases": eval_rows,
    }


def render_markdown_report(report: Dict[str, Any]) -> str:
    m0 = report["variants"]["v0"]["metrics"]
    m1 = report["variants"]["v1"]["metrics"]
    m2 = report["variants"].get("v2", report["variants"]["v1"])["metrics"]
    sig = report.get("significance", {})
    oulad = report.get("ouladPublicBenchmark")

    lines = [
        "# ĐÁNH GIÁ THỰC NGHIỆM MÔ HÌNH DỰ BÁO SỚM NGUY CƠ BỎ HỌC (`V0 -> V1 -> V2 LightGBM + TreeSHAP`)",
        "",
        f"- **Thời điểm chạy (UTC):** `{report['generatedAtUtc']}`",
        f"- **Tầng Kiểm chuẩn Nghiệp vụ:** `{report['caseCount']}` quỹ đạo hành vi học viên (`dropout_golden_vi.jsonl`, kèm `95% Bootstrap CI`).",
    ]
    if oulad:
        lines.append(
            f"- **Tầng Học thuật Công khai (`OULAD`):** `{oulad['rawEnrollments']:,}` lượt ghi danh (`{oulad['validTemporalSnapshots']:,}` mẫu cắt thời gian sớm `25%/50%/75%`, Tập Test độc lập `{oulad['testSnapshots']:,}` mẫu trên `{oulad['uniqueTestStudents']:,}` sinh viên không trùng tập Train)."
        )

    lines.extend(
        [
            "",
            "## 1. Bảng Đối Chứng Trên Tập Học Thuật Công Khai `OULAD` (`Group-Split Held-Out Test`)",
            "",
        ]
    )
    if oulad and "overallTestMetrics" in oulad:
        om = oulad["overallTestMetrics"]
        lines.extend(
            [
                "| Mô hình / Phiên bản | Accuracy (↑) | Precision (↑) | Recall (↑) | F1-Score (↑) | ROC-AUC (↑) | PR-AUC (↑) | Brier Loss (↓) |",
                "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
            ]
        )
        label_map = [
            ("v0_naive_inactivity", "`V0` (Naive Inactivity Baseline)"),
            ("v1_domain_heuristic", "`V1` (4-Feature Domain Heuristic)"),
            ("logistic_regression", "Logistic Regression (Linear ML)"),
            ("random_forest", "Random Forest (Bagging ML)"),
            ("v2_lightgbm_treeshap", "**`V2` (LightGBM + Exact TreeSHAP)**"),
        ]
        for key, label in label_map:
            if key in om:
                r = om[key]
                lines.append(
                    f"| {label} | `{r['accuracy']}` | `{r['precision']}` | `{r['recall']}` | `{r['f1Score']}` | **`{r['rocAuc']}`** | `{r['prAuc']}` | `{r['brierScore']}` |"
                )

        shap_imp = oulad.get("globalTreeShapImportance", {})
        if shap_imp:
            lines.extend(
                [
                    "",
                    "- **Độ quan trọng đặc trưng toàn cục `TreeSHAP` ($\\mathbb{E}[|\\phi_i|]$ trên đơn vị Log-Odds):** "
                    + ", ".join(f"`{k}` = `{v}`" for k, v in shap_imp.items())
                    + f" *(Sai số bảo toàn tổng Shapley: `{oulad.get('nativeTreeShapMaxDiff', 0.0):.2e}`)_.",
                ]
            )

    lines.extend(
        [
            "",
            f"## 2. Bảng Ablation Ba Thế Hệ Trên Tập Kịch Bản Học Viện (`N = {report['caseCount']}`, `95% Bootstrap CI`)",
            "",
            "| Thước đo định lượng | `V0` (Naive Inactivity) | `V1` (Domain Heuristic) | `V2` (`LightGBM + TreeSHAP`) | Kiểm định `V0 vs V2` |",
            "| :--- | :---: | :---: | :---: | :---: |",
            f"| **Accuracy (↑)** | `{format_ci95(m0['accuracy'], m0['bootstrapCi95']['accuracy'])}` | `{format_ci95(m1['accuracy'], m1['bootstrapCi95']['accuracy'])}` | **`{format_ci95(m2['accuracy'], m2['bootstrapCi95']['accuracy'])}`** | `{format_pvalue(sig.get('mcnemarV0VsV2PValue', 1.0))}` |",
            f"| **F1-Score (↑)** | `{format_ci95(m0['f1Score'], m0['bootstrapCi95']['f1Score'])}` | `{format_ci95(m1['f1Score'], m1['bootstrapCi95']['f1Score'])}` | **`{format_ci95(m2['f1Score'], m2['bootstrapCi95']['f1Score'])}`** | — |",
            f"| **ROC-AUC (↑)** | `{format_ci95(m0['rocAuc'], m0['bootstrapCi95']['rocAuc'])}` | `{format_ci95(m1['rocAuc'], m1['bootstrapCi95']['rocAuc'])}` | **`{format_ci95(m2['rocAuc'], m2['bootstrapCi95']['rocAuc'])}`** | — |",
            f"| **Precision / Recall** | `{m0['precision']}` / `{m0['recall']}` | `{m1['precision']}` / `{m1['recall']}` | **`{m2['precision']}` / `{m2['recall']}`** | — |",
            f"| **High-Risk Recall (↑)** | `{m0['highRiskRecall']}` | `{m1['highRiskRecall']}` | **`{m2['highRiskRecall']}`** | — |",
            f"| **New Cohort False Alarm (↓)** | `{m0['newOpeningCohortFalseAlarmRate']}` | `{m1['newOpeningCohortFalseAlarmRate']}` | **`{m2['newOpeningCohortFalseAlarmRate']}`** | — |",
            "",
        ]
    )
    return "\n".join(lines)


def run_dropout_ablation(variant: str = "all") -> Dict[str, Any]:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    cases = load_dropout_dataset()
    variants_to_run = ["v0", "v1", "v2"] if variant == "all" else [variant.lower()]
    raw_results = {v: run_variant_eval(cases, v) for v in variants_to_run}

    significance: Dict[str, Any] = {}
    if "v0" in raw_results and "v2" in raw_results:
        significance["mcnemarV0VsV2PValue"] = mcnemar_pvalue(
            raw_results["v0"]["_correctFlags"], raw_results["v2"]["_correctFlags"]
        )
    if "v1" in raw_results and "v2" in raw_results:
        significance["mcnemarV1VsV2PValue"] = mcnemar_pvalue(
            raw_results["v1"]["_correctFlags"], raw_results["v2"]["_correctFlags"]
        )

    variant_results = {
        k: {kk: vv for kk, vv in val.items() if kk != "_correctFlags"}
        for k, val in raw_results.items()
    }

    oulad_data = (
        json.loads(OULAD_REPORT_PATH.read_text(encoding="utf-8"))
        if OULAD_REPORT_PATH.exists()
        else None
    )

    report: Dict[str, Any] = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "caseCount": len(cases),
        "significance": significance,
        "ouladPublicBenchmark": oulad_data,
        "variants": variant_results,
    }

    if "v0" in variant_results and "v1" in variant_results:
        out_json = REPORTS_DIR / "dropout_ablation_v0_v1_vi.json"
        out_md = REPORTS_DIR / "dropout_ablation_v0_v1_vi.md"
        out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        out_md.write_text(render_markdown_report(report), encoding="utf-8")
        report["savedPaths"] = {"json": str(out_json), "markdown": str(out_md)}

    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Đánh giá mô hình dự báo sớm bỏ học V0 -> V1 -> V2")
    parser.add_argument("--variant", default="all", choices=["v0", "v1", "v2", "all"])
    args = parser.parse_args()
    res = run_dropout_ablation(args.variant)
    for v_key, v_data in res["variants"].items():
        m = v_data["metrics"]
        print(
            f"[{v_key.upper()}] F1={m['f1Score']} {m['bootstrapCi95']['f1Score']} | "
            f"ROC-AUC={m['rocAuc']} {m['bootstrapCi95']['rocAuc']} | "
            f"NewCohortFAR={m['newOpeningCohortFalseAlarmRate']}"
        )


if __name__ == "__main__":
    main()
