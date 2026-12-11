"""Hạ tầng Kiểm định Thống kê Dùng Chung cho Thực nghiệm Khoa học (`evals/common_stats.py`).

Cung cấp các công cụ đo lường độ bất định (Statistical Uncertainty) và kiểm định giả thuyết có cặp
(Paired Hypothesis Testing) dùng chung cho toàn bộ các phân hệ AI trong Chương 4 Khóa luận:
1. `bootstrap_mean_ci`: Khoảng tin cậy 95% phi tham số (Percentile Bootstrap 95% CI, B=2000) cho trung bình mẫu.
2. `bootstrap_classification_ci`: Khoảng tin cậy 95% Bootstrap phân tầng cho F1-Score, ROC-AUC, Accuracy, Precision, Recall.
3. `paired_permutation_pvalue`: Kiểm định hoán vị dấu có cặp (Two-sided Paired Sign-Flip Permutation Test, R=5000) cho biến liên tục.
4. `mcnemar_pvalue`: Kiểm định chính xác nhị thức McNemar hai phía (Exact Binomial McNemar Test) cho biến nhị phân Đúng/Sai.
5. `wilson_ci_95`: Khoảng tin cậy Wilson 95% cho tỷ lệ nhị thức (ổn định ngay cả tại p=0.0 hoặc p=1.0).
"""

from __future__ import annotations

import math
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
import numpy as np


def wilson_ci_95(successes: int, total: int, z: float = 1.96) -> Tuple[float, float]:
    """Khoảng tin cậy Wilson 95% cho tỷ lệ nhị thức `k / n`."""
    if total <= 0:
        return (0.0, 0.0)
    p = float(successes) / float(total)
    z2 = z * z
    denom = 1.0 + z2 / total
    center = (p + z2 / (2.0 * total)) / denom
    half_width = (z / denom) * math.sqrt((p * (1.0 - p) / total) + (z2 / (4.0 * total * total)))
    return (round(max(0.0, center - half_width), 4), round(min(1.0, center + half_width), 4))


def bootstrap_mean_ci(
    values: Sequence[float],
    n_boot: int = 2000,
    alpha: float = 0.05,
    seed: int = 42,
) -> Dict[str, Any]:
    """Tính trung bình mẫu, sai số chuẩn và Khoảng tin cậy 95% Bootstrap `[low, high]`."""
    arr = np.asarray([float(v) for v in values], dtype=np.float64)
    n = len(arr)
    if n == 0:
        return {"mean": 0.0, "ci95": [0.0, 0.0], "stdErr": 0.0, "n": 0}
    mean_val = float(np.mean(arr))
    if n == 1:
        r = round(mean_val, 4)
        return {"mean": r, "ci95": [r, r], "stdErr": 0.0, "n": 1}

    rng = np.random.default_rng(seed)
    idx = rng.integers(0, n, size=(n_boot, n))
    boot_means = np.mean(arr[idx], axis=1)
    low = float(np.percentile(boot_means, 100.0 * (alpha / 2.0)))
    high = float(np.percentile(boot_means, 100.0 * (1.0 - alpha / 2.0)))
    std_err = float(np.std(boot_means, ddof=1))
    return {
        "mean": round(mean_val, 4),
        "ci95": [round(low, 4), round(high, 4)],
        "stdErr": round(std_err, 4),
        "n": n,
    }


def _fast_mann_whitney_auc(y_true: np.ndarray, y_score: np.ndarray) -> float:
    """Tính nhanh ROC-AUC theo Mann-Whitney U có xử lý đồng hạng."""
    pos = y_score[y_true == 1]
    neg = y_score[y_true == 0]
    if len(pos) == 0 or len(neg) == 0:
        return float("nan")
    diff = pos[:, None] - neg[None, :]
    wins = float(np.sum(diff > 0) + 0.5 * np.sum(diff == 0))
    return wins / float(len(pos) * len(neg))


def bootstrap_classification_ci(
    y_true: Sequence[int],
    y_pred: Sequence[int],
    y_score: Optional[Sequence[float]] = None,
    n_boot: int = 2000,
    alpha: float = 0.05,
    seed: int = 42,
) -> Dict[str, Dict[str, Any]]:
    """Bootstrap 95% CI đồng thời cho Accuracy, Precision, Recall, F1-Score và ROC-AUC."""
    yt = np.asarray([1 if int(v) else 0 for v in y_true], dtype=np.int32)
    yp = np.asarray([1 if int(v) else 0 for v in y_pred], dtype=np.int32)
    ys = (
        np.asarray([float(v) for v in y_score], dtype=np.float64)
        if y_score is not None
        else yp.astype(np.float64)
    )
    n = len(yt)
    if n == 0:
        empty = {"mean": 0.0, "ci95": [0.0, 0.0]}
        return {k: empty for k in ("accuracy", "precision", "recall", "f1Score", "rocAuc")}

    def _compute_tuple(t_arr: np.ndarray, p_arr: np.ndarray, s_arr: np.ndarray) -> Tuple[float, float, float, float, float]:
        tp = float(np.sum((t_arr == 1) & (p_arr == 1)))
        fp = float(np.sum((t_arr == 0) & (p_arr == 1)))
        tn = float(np.sum((t_arr == 0) & (p_arr == 0)))
        fn = float(np.sum((t_arr == 1) & (p_arr == 0)))
        acc = (tp + tn) / max(1.0, float(len(t_arr)))
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2.0 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        auc = _fast_mann_whitney_auc(t_arr, s_arr)
        return acc, prec, rec, f1, auc

    point_acc, point_prec, point_rec, point_f1, point_auc = _compute_tuple(yt, yp, ys)
    rng = np.random.default_rng(seed)

    accs: List[float] = []
    precs: List[float] = []
    recs: List[float] = []
    f1s: List[float] = []
    aucs: List[float] = []

    for _ in range(n_boot):
        b_idx = rng.integers(0, n, size=n)
        b_acc, b_prec, b_rec, b_f1, b_auc = _compute_tuple(yt[b_idx], yp[b_idx], ys[b_idx])
        accs.append(b_acc)
        precs.append(b_prec)
        recs.append(b_rec)
        f1s.append(b_f1)
        if not math.isnan(b_auc):
            aucs.append(b_auc)

    def _pack(pt: float, samples: Sequence[float]) -> Dict[str, Any]:
        if math.isnan(pt) or not samples:
            return {"mean": 0.0, "ci95": [0.0, 0.0]}
        lo = float(np.percentile(samples, 100.0 * (alpha / 2.0)))
        hi = float(np.percentile(samples, 100.0 * (1.0 - alpha / 2.0)))
        return {"mean": round(pt, 4), "ci95": [round(lo, 4), round(hi, 4)]}

    return {
        "accuracy": _pack(point_acc, accs),
        "precision": _pack(point_prec, precs),
        "recall": _pack(point_rec, recs),
        "f1Score": _pack(point_f1, f1s),
        "rocAuc": _pack(point_auc if not math.isnan(point_auc) else 0.0, aucs),
    }


def paired_permutation_pvalue(
    scores_a: Sequence[float],
    scores_b: Sequence[float],
    n_perm: int = 5000,
    seed: int = 42,
) -> float:
    """Kiểm định hoán vị dấu có cặp hai phía (Two-Sided Paired Sign-Flip Permutation Test).

    Kiểm tra giả thuyết không H0: E[scores_b - scores_a] = 0 trên cùng tập mẫu kiểm thử.
    """
    a = np.asarray([float(v) for v in scores_a], dtype=np.float64)
    b = np.asarray([float(v) for v in scores_b], dtype=np.float64)
    if len(a) != len(b) or len(a) == 0:
        return 1.0
    diffs = b - a
    obs = abs(float(np.mean(diffs)))
    if obs <= 1e-12:
        return 1.0

    n = len(diffs)
    # Với cỡ mẫu nhỏ n <= 14, duyệt vét cạn chính xác 2^n tổ hợp dấu
    if n <= 14:
        total = 1 << n
        extreme = 0
        for mask in range(total):
            signs = np.array([1.0 if (mask >> i) & 1 else -1.0 for i in range(n)], dtype=np.float64)
            if abs(float(np.mean(diffs * signs))) >= obs - 1e-12:
                extreme += 1
        return round(float(extreme) / float(total), 6)

    rng = np.random.default_rng(seed)
    signs = rng.choice([-1.0, 1.0], size=(n_perm, n))
    perm_means = np.abs(np.mean(signs * diffs[None, :], axis=1))
    extreme_count = int(np.sum(perm_means >= obs - 1e-12))
    p_val = (extreme_count + 1.0) / (n_perm + 1.0)
    return round(min(1.0, float(p_val)), 6)


def mcnemar_pvalue(correct_a: Sequence[bool], correct_b: Sequence[bool]) -> float:
    """Kiểm định chính xác nhị thức McNemar hai phía cho dự đoán nhị phân Đúng/Sai trên cùng tập mẫu."""
    if len(correct_a) != len(correct_b) or len(correct_a) == 0:
        return 1.0
    b01 = 0  # A sai, B đúng
    b10 = 0  # A đúng, B sai
    for ca, cb in zip(correct_a, correct_b):
        ba, bb = bool(ca), bool(cb)
        if not ba and bb:
            b01 += 1
        elif ba and not bb:
            b10 += 1

    n_discordant = b01 + b10
    if n_discordant == 0:
        return 1.0

    k = min(b01, b10)
    # Tổng xác suất đuôi nhị thức B(n_discordant, 0.5) hai phía dùng log-gamma chống tràn số
    log_half_n = -n_discordant * math.log(2.0)
    tail_prob = 0.0
    log_n_fact = math.lgamma(n_discordant + 1)
    for i in range(0, k + 1):
        log_comb = log_n_fact - math.lgamma(i + 1) - math.lgamma(n_discordant - i + 1)
        tail_prob += math.exp(log_comb + log_half_n)
    return round(min(1.0, 2.0 * tail_prob), 6)


def format_ci95(mean_val: float, ci95: Sequence[float], decimals: int = 4) -> str:
    """Định dạng chuỗi chuẩn học thuật `0.8920 [0.8510, 0.9280]`."""
    fmt = f"{{:.{decimals}f}}"
    return f"{fmt.format(mean_val)} [{fmt.format(ci95[0])}, {fmt.format(ci95[1])}]"


def format_pvalue(p_val: float) -> str:
    """Định dạng mức ý nghĩa thống kê chuẩn bài báo (`p < 0.001`, `p = 0.012`)."""
    if p_val < 0.001:
        return "p < 0.001 (***)"
    if p_val < 0.01:
        return f"p = {p_val:.4f} (**)"
    if p_val < 0.05:
        return f"p = {p_val:.4f} (*)"
    return f"p = {p_val:.4f} (ns)"
