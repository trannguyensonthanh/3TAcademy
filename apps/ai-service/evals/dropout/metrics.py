"""Các thước đo đánh giá phân loại nhị phân & xếp hạng xác suất cho bài toán Dự báo Sớm Bỏ học (`evals.dropout.metrics`)."""

from __future__ import annotations

from typing import Any, Dict, Sequence, Tuple


def compute_roc_auc(labels_and_scores: Sequence[Tuple[int, float]]) -> float:
    """Tính diện tích dưới đường cong ROC (ROC-AUC) chính xác theo thống kê Mann-Whitney U (hỗ trợ đồng hạng)."""
    positives = [s for y, s in labels_and_scores if y == 1]
    negatives = [s for y, s in labels_and_scores if y == 0]
    if not positives or not negatives:
        return 0.0

    wins = 0.0
    for pos_score in positives:
        for neg_score in negatives:
            if pos_score > neg_score:
                wins += 1.0
            elif pos_score == neg_score:
                wins += 0.5

    return round(wins / (len(positives) * len(negatives)), 4)


def compute_binary_classification_metrics(
    records: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Tính Accuracy, Precision, Recall, F1-Score, ROC-AUC, High-Risk Recall và Tỷ lệ báo động giả lớp mới mở."""
    tp = fp = tn = fn = 0
    pairs = []
    high_risk_gt_total = 0
    high_risk_detected = 0
    new_cohort_total = 0
    new_cohort_false_alarms = 0

    for row in records:
        y_true = 1 if row["expectedAtRisk"] else 0
        y_pred = 1 if row["predictedRiskLevel"] in ("MEDIUM", "HIGH") else 0
        score = float(row["predictedScore"])
        pairs.append((y_true, score))

        if y_true == 1 and y_pred == 1:
            tp += 1
        elif y_true == 0 and y_pred == 1:
            fp += 1
        elif y_true == 0 and y_pred == 0:
            tn += 1
        else:
            fn += 1

        if row.get("expectedRiskLevel") == "HIGH":
            high_risk_gt_total += 1
            if row["predictedRiskLevel"] == "HIGH":
                high_risk_detected += 1

        if row.get("scenarioGroup") == "NEW_OPENING_COHORT":
            new_cohort_total += 1
            if y_pred == 1:
                new_cohort_false_alarms += 1

    total = max(1, len(records))
    accuracy = round((tp + tn) / total, 4)
    precision = round(tp / max(1, tp + fp), 4)
    recall = round(tp / max(1, tp + fn), 4)
    f1 = (
        round((2.0 * precision * recall) / (precision + recall), 4)
        if (precision + recall) > 0
        else 0.0
    )
    roc_auc = compute_roc_auc(pairs)
    high_risk_recall = round(high_risk_detected / max(1, high_risk_gt_total), 4)
    new_cohort_far = (
        round(new_cohort_false_alarms / new_cohort_total, 4) if new_cohort_total > 0 else 0.0
    )

    return {
        "totalCases": len(records),
        "confusionMatrix": {"tp": tp, "fp": fp, "tn": tn, "fn": fn},
        "accuracy": accuracy,
        "precision": precision,
        "recall": recall,
        "f1Score": f1,
        "rocAuc": roc_auc,
        "highRiskRecall": high_risk_recall,
        "newOpeningCohortFalseAlarmRate": new_cohort_far,
    }
