"""Kiểm thử đơn vị toàn diện cho Phần A:
- Kiểm định thống kê `evals.common_stats` (`95% Bootstrap CI`, `McNemar`, `Paired Permutation`)
- Mô hình `LightGBM + Exact TreeSHAP` (`V2`) huấn luyện trên `OULAD` trong `src.analytics.dropout_model`
- Thước đo `TextTiling (Pk, WindowDiff)` & `MMR (ROUGE-1/2/L)` trong `evals.lecture_nlp`
- Thước đo `ArcFace 512d (EER, TAR@FAR<=1%)` & `Silero VAD` trong `evals.biometrics_vad`
"""

from __future__ import annotations

import unittest

from evals.biometrics_vad.metrics import compute_biometric_verification_metrics
from evals.common_stats import (
    bootstrap_classification_ci,
    bootstrap_mean_ci,
    mcnemar_pvalue,
    paired_permutation_pvalue,
)
from evals.dropout.runner import run_dropout_ablation
from evals.lecture_nlp.metrics import compute_pk_and_windowdiff, compute_rouge_scores
from src.analytics.dropout_model import (
    LGBM_MODEL_PATH,
    EnrollmentEngagementFeatures,
    evaluate_dropout_risk,
)


class TestPhaseAStatsDropoutV2AndEvals(unittest.TestCase):
    def test_bootstrap_ci_and_paired_tests_are_calibrated(self) -> None:
        a = [0.40, 0.42, 0.38, 0.45, 0.41, 0.39, 0.44, 0.43, 0.40, 0.42]
        b = [0.82, 0.85, 0.79, 0.88, 0.84, 0.81, 0.86, 0.83, 0.85, 0.87]
        ci_b = bootstrap_mean_ci(b, n_boot=1000, seed=42)
        self.assertGreater(ci_b["mean"], 0.80)
        self.assertLessEqual(ci_b["ci95"][0], ci_b["mean"])
        self.assertGreaterEqual(ci_b["ci95"][1], ci_b["mean"])

        p_perm = paired_permutation_pvalue(a, b)
        self.assertLess(p_perm, 0.01)

        p_mcn = mcnemar_pvalue([False] * 12 + [True] * 8, [True] * 12 + [True] * 8)
        self.assertLess(p_mcn, 0.01)

        cls_ci = bootstrap_classification_ci(
            [1, 1, 1, 1, 0, 0, 0, 0],
            [1, 1, 1, 0, 0, 0, 0, 0],
            [0.92, 0.88, 0.79, 0.41, 0.12, 0.21, 0.08, 0.19],
            n_boot=500,
        )
        self.assertGreater(cls_ci["rocAuc"]["mean"], 0.90)

    def test_dropout_v2_lightgbm_treeshap_loaded_and_respects_invariants(self) -> None:
        self.assertTrue(LGBM_MODEL_PATH.exists(), "Trained OULAD LightGBM V2 model file must exist")

        # 1. Đợt học mới mở chưa khai giảng -> 0% báo động giả trên V2
        opening_feat = EnrollmentEngagementFeatures(
            enrollment_id="open-1",
            status="ACTIVE",
            replay_ready_sessions_count=0,
            completed_sessions_count=0,
            days_since_last_activity=14.0,
            days_since_enrolled=14.0,
        )
        res_open = evaluate_dropout_risk(opening_feat, variant="v2")
        self.assertEqual(res_open["modelVariant"], "V2")
        self.assertEqual(res_open["riskLevel"], "LOW")
        self.assertLess(res_open["dropoutRiskScore"], 0.10)

        # 2. Học viên kẹt học thuật nặng -> V2 cảnh báo HIGH kèm đóng góp TreeSHAP dương
        struggler_feat = EnrollmentEngagementFeatures(
            enrollment_id="str-1",
            status="ACTIVE",
            replay_ready_sessions_count=5,
            completed_sessions_count=1,
            days_since_last_activity=6.0,
            days_since_enrolled=24.0,
            failed_quiz_attempts_count=3,
            total_quiz_attempts_count=4,
            best_failed_quiz_score_pct=40.0,
            uncompleted_sessions_with_early_pause_count=2,
            started_uncompleted_sessions_count=2,
            struggling_quiz_label="Buổi 2 (40%)",
        )
        res_str = evaluate_dropout_risk(struggler_feat, variant="v2")
        self.assertEqual(res_str["modelVariant"], "V2")
        self.assertEqual(res_str["riskLevel"], "HIGH")
        self.assertIn("shapContributions", res_str)
        self.assertGreater(res_str["shapContributions"]["pace_lag"], 0.0)
        self.assertTrue(len(res_str["riskReasonsVi"]) >= 1)

        # 3. Bộ Ablation V0 -> V1 -> V2 chạy đủ 100 ca kèm OULAD benchmark
        rep = run_dropout_ablation("all")
        self.assertEqual(rep["caseCount"], 100)
        self.assertIn("v2", rep["variants"])
        self.assertIsNotNone(rep["ouladPublicBenchmark"])
        m0 = rep["variants"]["v0"]["metrics"]
        m2 = rep["variants"]["v2"]["metrics"]
        self.assertGreater(m2["f1Score"], m0["f1Score"])
        self.assertEqual(m2["newOpeningCohortFalseAlarmRate"], 0.0)

    def test_segmentation_pk_windowdiff_and_rouge_metrics(self) -> None:
        perfect = compute_pk_and_windowdiff(20, [5, 12], [5, 12])
        self.assertEqual(perfect["pk"], 0.0)
        self.assertEqual(perfect["windowDiff"], 0.0)
        self.assertEqual(perfect["boundaryF1Tol1"], 1.0)

        bad = compute_pk_and_windowdiff(20, [5, 12], [18])
        self.assertGreater(bad["pk"], 0.25)

        rg = compute_rouge_scores(
            "Chỉ mục HNSW trên pgvector kết hợp thuật toán RRF giảm độ trễ truy vấn.",
            "Hệ thống dùng chỉ mục HNSW trên pgvector và thuật toán RRF để giảm độ trễ.",
        )
        self.assertGreater(rg["rouge1"], 0.60)
        self.assertGreater(rg["rougeL"], 0.50)

    def test_biometric_eer_and_tar_metrics(self) -> None:
        labels = [1] * 20 + [0] * 20
        scores = [0.65 + (i % 5) * 0.04 for i in range(20)] + [0.05 + (i % 5) * 0.04 for i in range(20)]
        m = compute_biometric_verification_metrics(labels, scores)
        self.assertEqual(m["rocAuc"], 1.0)
        self.assertEqual(m["eer"], 0.0)
        self.assertEqual(m["tarAtFar1Pct"], 1.0)


if __name__ == "__main__":
    unittest.main()
