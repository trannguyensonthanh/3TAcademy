"""Kiểm thử đơn vị cho Mô hình Dự báo Sớm Bỏ học (`src.analytics.dropout_model`) & Bộ đánh giá (`evals.dropout`)."""

import unittest

from src.analytics.dropout_model import EnrollmentEngagementFeatures, evaluate_dropout_risk
from evals.dropout.runner import run_dropout_ablation


class TestDropoutModelAndEval(unittest.TestCase):
    def test_completed_enrollment_is_always_low_risk(self) -> None:
        feat = EnrollmentEngagementFeatures(
            enrollment_id="1",
            status="COMPLETED",
            final_exam_passed=True,
            replay_ready_sessions_count=6,
            completed_sessions_count=6,
            days_since_last_activity=25.0,
        )
        res = evaluate_dropout_risk(feat, variant="v1")
        self.assertEqual(res["riskLevel"], "LOW")
        self.assertLessEqual(res["dropoutRiskScore"], 0.05)

    def test_new_opening_cohort_never_false_alarms(self) -> None:
        feat = EnrollmentEngagementFeatures(
            enrollment_id="2",
            status="ACTIVE",
            replay_ready_sessions_count=0,
            completed_sessions_count=0,
            days_since_last_activity=12.0,
            days_since_enrolled=12.0,
        )
        v0 = evaluate_dropout_risk(feat, variant="v0")
        v1 = evaluate_dropout_risk(feat, variant="v1")
        self.assertEqual(v0["riskLevel"], "HIGH")
        self.assertEqual(v1["riskLevel"], "LOW")
        self.assertLess(v1["dropoutRiskScore"], 0.1)

    def test_active_struggler_detected_early_with_reasons(self) -> None:
        feat = EnrollmentEngagementFeatures(
            enrollment_id="3",
            status="ACTIVE",
            replay_ready_sessions_count=4,
            completed_sessions_count=1,
            days_since_last_activity=1.0,
            days_since_enrolled=18.0,
            failed_quiz_attempts_count=3,
            total_quiz_attempts_count=4,
            best_failed_quiz_score_pct=45.0,
            uncompleted_sessions_with_early_pause_count=2,
            started_uncompleted_sessions_count=2,
            struggling_quiz_label="Buổi 2 (45%)",
        )
        v0 = evaluate_dropout_risk(feat, variant="v0")
        v1 = evaluate_dropout_risk(feat, variant="v1")
        self.assertEqual(v0["riskLevel"], "LOW")
        self.assertEqual(v1["riskLevel"], "HIGH")
        self.assertTrue(any("Buổi 2" in r for r in v1["riskReasonsVi"]))

    def test_ablation_suite_v1_outperforms_v0(self) -> None:
        report = run_dropout_ablation("all")
        m0 = report["variants"]["v0"]["metrics"]
        m1 = report["variants"]["v1"]["metrics"]
        self.assertGreater(m1["f1Score"], m0["f1Score"])
        self.assertGreater(m1["rocAuc"], m0["rocAuc"])
        self.assertEqual(m1["newOpeningCohortFalseAlarmRate"], 0.0)


if __name__ == "__main__":
    unittest.main()
