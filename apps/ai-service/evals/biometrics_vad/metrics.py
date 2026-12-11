"""Thước đo Sinh trắc học Khuôn mặt (`EER`, `TAR@FAR=1%`, `ROC-AUC`, Hiệu chuẩn ngưỡng) & Phát hiện Tiếng nói (`VAD`)."""

from __future__ import annotations

from typing import Any, Dict, List, Sequence
import numpy as np

from evals.common_stats import bootstrap_classification_ci, bootstrap_mean_ci


def compute_biometric_verification_metrics(
    labels: Sequence[int],
    cosine_scores: Sequence[float],
    calibration_thresholds: Sequence[float] = (0.30, 0.36, 0.38, 0.45),
) -> Dict[str, Any]:
    """Tính `ROC-AUC`, `EER (Equal Error Rate)`, `TAR @ FAR <= 1%` và bảng hiệu chuẩn theo ngưỡng Cosine."""
    y = np.asarray([1 if int(v) else 0 for v in labels], dtype=np.int32)
    s = np.asarray([float(v) for v in cosine_scores], dtype=np.float64)

    pos_scores = s[y == 1]
    neg_scores = s[y == 0]
    if len(pos_scores) == 0 or len(neg_scores) == 0:
        return {
            "totalPairs": len(y),
            "rocAuc": 0.0,
            "eer": 0.0,
            "eerThreshold": 0.38,
            "tarAtFar1Pct": 0.0,
            "thresholdTable": [],
        }

    # Quét lưới mịn 2000 ngưỡng để tìm chính xác điểm cắt EER (nơi FAR == FRR) và TAR @ FAR <= 1%
    grid = np.linspace(-0.20, 0.95, 2301)
    best_eer = 1.0
    best_eer_thr = 0.38
    best_diff = 999.0
    tar_at_far_1pct = 0.0
    tar_at_far_5pct = 0.0

    for thr in grid:
        far = float(np.mean(neg_scores >= thr))
        frr = float(np.mean(pos_scores < thr))
        tar = 1.0 - frr
        diff = abs(far - frr)
        if diff < best_diff:
            best_diff = diff
            best_eer = 0.5 * (far + frr)
            best_eer_thr = float(thr)
        if far <= 0.01 and tar > tar_at_far_1pct:
            tar_at_far_1pct = tar
        if far <= 0.05 and tar > tar_at_far_5pct:
            tar_at_far_5pct = tar

    # Bảng hiệu chuẩn tại các ngưỡng vận hành thực tế (0.36 cho luồng thi 20s, 0.38 cho Check-in đầu giờ)
    threshold_rows: List[Dict[str, Any]] = []
    for thr in calibration_thresholds:
        yp = (s >= thr).astype(np.int32)
        far = float(np.mean(neg_scores >= thr))
        frr = float(np.mean(pos_scores < thr))
        tp = int(np.sum((y == 1) & (yp == 1)))
        fp = int(np.sum((y == 0) & (yp == 1)))
        tn = int(np.sum((y == 0) & (yp == 0)))
        fn = int(np.sum((y == 1) & (yp == 0)))
        acc = (tp + tn) / max(1, len(y))
        prec = tp / max(1, tp + fp)
        rec = tp / max(1, tp + fn)
        f1 = (2.0 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        threshold_rows.append(
            {
                "threshold": round(float(thr), 2),
                "far": round(far, 4),
                "frr": round(frr, 4),
                "tar": round(1.0 - frr, 4),
                "accuracy": round(acc, 4),
                "f1Score": round(f1, 4),
            }
        )

    # Bootstrap 95% CI tại ngưỡng Production mặc định (0.38)
    prod_pred = (s >= 0.38).astype(np.int32)
    boot = bootstrap_classification_ci(y.tolist(), prod_pred.tolist(), s.tolist(), n_boot=2000, seed=42)

    return {
        "totalPairs": int(len(y)),
        "genuinePairs": int(len(pos_scores)),
        "impostorPairs": int(len(neg_scores)),
        "genuineMeanCosine": bootstrap_mean_ci(pos_scores.tolist()),
        "impostorMeanCosine": bootstrap_mean_ci(neg_scores.tolist()),
        "rocAuc": boot["rocAuc"]["mean"],
        "rocAucCi95": boot["rocAuc"]["ci95"],
        "eer": round(best_eer, 4),
        "eerThreshold": round(best_eer_thr, 4),
        "tarAtFar1Pct": round(tar_at_far_1pct, 4),
        "tarAtFar5Pct": round(tar_at_far_5pct, 4),
        "productionThreshold038": {
            "accuracy": boot["accuracy"]["mean"],
            "accuracyCi95": boot["accuracy"]["ci95"],
            "f1Score": boot["f1Score"]["mean"],
            "f1ScoreCi95": boot["f1Score"]["ci95"],
        },
        "thresholdTable": threshold_rows,
    }
