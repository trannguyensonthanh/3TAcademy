"""Trình chạy thực nghiệm đối chứng Mô hình Dự báo Sớm Bỏ học (`V0` Naive Inactivity vs `V1` Multi-Feature Early Warning)."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any, Dict, List

from src.analytics.dropout_model import EnrollmentEngagementFeatures, evaluate_dropout_risk
from evals.dropout.metrics import compute_binary_classification_metrics

SERVICE_ROOT = Path(__file__).resolve().parents[2]
DATASET_PATH = Path(__file__).resolve().parent / "datasets" / "dropout_golden_vi.jsonl"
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
            }
        )

    metrics = compute_binary_classification_metrics(eval_rows)
    return {
        "variant": variant.upper(),
        "metrics": metrics,
        "cases": eval_rows,
    }


def render_markdown_report(report: Dict[str, Any]) -> str:
    m0 = report["variants"]["v0"]["metrics"]
    m1 = report["variants"]["v1"]["metrics"]
    lines = [
        "# ĐÁNH GIÁ THỰC NGHIỆM MÔ HÌNH DỰ BÁO SỚM NGUY CƠ BỎ HỌC (`V0 -> V1`)",
        "",
        f"- **Thời điểm chạy (UTC):** `{report['generatedAtUtc']}`",
        f"- **Cỡ mẫu kiểm chuẩn:** `{report['caseCount']}` quỹ đạo hành vi học tập thực tế (`dropout_golden_vi.jsonl`).",
        "",
        "| Thước đo định lượng | `V0` (Naive Inactivity Baseline) | `V1` (4-Feature Early-Warning + Explainable) | Mức cải thiện |",
        "| :--- | :---: | :---: | :---: |",
        f"| **Accuracy (↑)** | `{m0['accuracy']}` | **`{m1['accuracy']}`** | `{m1['accuracy'] - m0['accuracy']:+.4f}` |",
        f"| **Precision (↑)** | `{m0['precision']}` | **`{m1['precision']}`** | `{m1['precision'] - m0['precision']:+.4f}` |",
        f"| **Recall (↑)** | `{m0['recall']}` | **`{m1['recall']}`** | `{m1['recall'] - m0['recall']:+.4f}` |",
        f"| **F1-Score (↑)** | `{m0['f1Score']}` | **`{m1['f1Score']}`** | `{m1['f1Score'] - m0['f1Score']:+.4f}` |",
        f"| **ROC-AUC (↑)** | `{m0['rocAuc']}` | **`{m1['rocAuc']}`** | `{m1['rocAuc'] - m0['rocAuc']:+.4f}` |",
        f"| **High-Risk Recall (↑)** | `{m0['highRiskRecall']}` | **`{m1['highRiskRecall']}`** | `{m1['highRiskRecall'] - m0['highRiskRecall']:+.4f}` |",
        f"| **New Cohort False Alarm Rate (↓)** | `{m0['newOpeningCohortFalseAlarmRate']}` | **`{m1['newOpeningCohortFalseAlarmRate']}`** | `{m1['newOpeningCohortFalseAlarmRate'] - m0['newOpeningCohortFalseAlarmRate']:+.4f}` |",
        "",
    ]
    return "\n".join(lines)


def run_dropout_ablation(variant: str = "all") -> Dict[str, Any]:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    cases = load_dropout_dataset()
    variants_to_run = ["v0", "v1"] if variant == "all" else [variant.lower()]
    variant_results = {v: run_variant_eval(cases, v) for v in variants_to_run}

    report = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "caseCount": len(cases),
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
    parser = argparse.ArgumentParser(description="Đánh giá mô hình dự báo sớm bỏ học V0 vs V1")
    parser.add_argument("--variant", default="all", choices=["v0", "v1", "all"])
    args = parser.parse_args()
    res = run_dropout_ablation(args.variant)
    for v_key, v_data in res["variants"].items():
        m = v_data["metrics"]
        print(
            f"[{v_key.upper()}] F1={m['f1Score']} | ROC-AUC={m['rocAuc']} | "
            f"Recall={m['recall']} | NewCohortFAR={m['newOpeningCohortFalseAlarmRate']}"
        )


if __name__ == "__main__":
    main()
