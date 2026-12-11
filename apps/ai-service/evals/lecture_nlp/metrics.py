"""Các thước đo chuẩn NLP cho Phân đoạn Chủ đề (`Pk`, `WindowDiff`, `Boundary F1`) và Tóm tắt (`ROUGE-1/2/L`).

Tài liệu tham khảo học thuật:
- Beeferman, Berger & Lafferty (1999), *Statistical Models for Text Segmentation*, Machine Learning (`Pk`).
- Pevzner & Hearst (2002), *A Critique and Improvement of an Evaluation Metric for Text Segmentation*, Computational Linguistics (`WindowDiff`).
- Lin (2004), *ROUGE: A Package for Automatic Evaluation of Summaries*, ACL Workshop (`ROUGE-1`, `ROUGE-2`, `ROUGE-L`).
"""

from __future__ import annotations

from collections import Counter
import re
from typing import Dict, List, Sequence, Set


def boundaries_to_topic_ids(n_segments: int, boundary_indices: Sequence[int]) -> List[int]:
    """Chuyển danh sách chỉ mục bắt đầu chương `[b_1, b_2, ...]` (`0 < b_i < n`) thành mảng mã chủ đề độ dài `n`."""
    clean_b = sorted({int(b) for b in boundary_indices if 0 < int(b) < n_segments})
    topic_ids: List[int] = []
    cur_topic = 0
    b_set = set(clean_b)
    for i in range(n_segments):
        if i in b_set:
            cur_topic += 1
        topic_ids.append(cur_topic)
    return topic_ids


def compute_pk_and_windowdiff(
    n_segments: int,
    true_boundaries: Sequence[int],
    pred_boundaries: Sequence[int],
) -> Dict[str, float]:
    """Tính đồng thời `Pk` (↓), `WindowDiff` (↓) và `Boundary F1 (±1)` (↑)."""
    if n_segments < 4:
        return {"pk": 0.0, "windowDiff": 0.0, "boundaryF1Tol1": 1.0}

    ref_topics = boundaries_to_topic_ids(n_segments, true_boundaries)
    hyp_topics = boundaries_to_topic_ids(n_segments, pred_boundaries)

    n_true_chapters = ref_topics[-1] + 1
    k = max(1, int(round(n_segments / (2.0 * max(1, n_true_chapters)))))
    if k >= n_segments:
        k = max(1, n_segments - 1)

    n_windows = n_segments - k
    pk_errors = 0
    wd_errors = 0

    for i in range(n_windows):
        ref_diff = ref_topics[i] != ref_topics[i + k]
        hyp_diff = hyp_topics[i] != hyp_topics[i + k]
        if ref_diff != hyp_diff:
            pk_errors += 1

        ref_b_cnt = ref_topics[i + k] - ref_topics[i]
        hyp_b_cnt = hyp_topics[i + k] - hyp_topics[i]
        if ref_b_cnt != hyp_b_cnt:
            wd_errors += 1

    pk = pk_errors / max(1, n_windows)
    wd = wd_errors / max(1, n_windows)

    # Boundary F1 với dung sai ±1 câu thoại liền kề
    gt_set: Set[int] = {int(b) for b in true_boundaries if 0 < int(b) < n_segments}
    pr_list: List[int] = sorted({int(b) for b in pred_boundaries if 0 < int(b) < n_segments})

    if not gt_set and not pr_list:
        b_f1 = 1.0
    elif not gt_set or not pr_list:
        b_f1 = 0.0
    else:
        matched_gt: Set[int] = set()
        tp = 0
        for p_idx in pr_list:
            candidates = [g for g in gt_set if abs(g - p_idx) <= 2 and g not in matched_gt]
            if candidates:
                best_g = min(candidates, key=lambda g: abs(g - p_idx))
                matched_gt.add(best_g)
                tp += 1
        prec = tp / len(pr_list)
        rec = tp / len(gt_set)
        b_f1 = (2.0 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0

    return {
        "pk": round(pk, 4),
        "windowDiff": round(wd, 4),
        "boundaryF1Tol1": round(b_f1, 4),
    }


def _tokenize_rouge_vi(text: str) -> List[str]:
    """Tách từ chuẩn hóa chữ thường giữ nguyên dấu tiếng Việt & thuật ngữ kỹ thuật phục vụ đo ROUGE."""
    cleaned = re.sub(r"\[[0-9]{2}:[0-9]{2}\]", " ", (text or "").lower())
    return re.findall(r"[a-zà-ỹ0-9_+-]+", cleaned)


def _f1_from_counts(overlap: int, pred_len: int, ref_len: int) -> float:
    if overlap <= 0 or pred_len <= 0 or ref_len <= 0:
        return 0.0
    p = overlap / float(pred_len)
    r = overlap / float(ref_len)
    return (2.0 * p * r) / (p + r)


def _lcs_length(a: Sequence[str], b: Sequence[str]) -> int:
    """Độ dài dãy con chung dài nhất (LCS) tối ưu bộ nhớ O(min(M, N))."""
    if not a or not b:
        return 0
    if len(a) < len(b):
        short, long_seq = a, b
    else:
        short, long_seq = b, a
    prev = [0] * (len(short) + 1)
    for tok_l in long_seq:
        curr = [0]
        for j, tok_s in enumerate(short):
            if tok_l == tok_s:
                curr.append(prev[j] + 1)
            else:
                curr.append(curr[-1] if curr[-1] >= prev[j + 1] else prev[j + 1])
        prev = curr
    return prev[-1]


def compute_rouge_scores(prediction: str, reference: str) -> Dict[str, float]:
    """Tính `ROUGE-1 F1`, `ROUGE-2 F1` và `ROUGE-L F1` cho văn bản tiếng Việt pha thuật ngữ Anh."""
    pred_toks = _tokenize_rouge_vi(prediction)
    ref_toks = _tokenize_rouge_vi(reference)
    if not pred_toks or not ref_toks:
        return {"rouge1": 0.0, "rouge2": 0.0, "rougeL": 0.0}

    pred_c1 = Counter(pred_toks)
    ref_c1 = Counter(ref_toks)
    ov1 = sum((pred_c1 & ref_c1).values())
    r1 = _f1_from_counts(ov1, len(pred_toks), len(ref_toks))

    pred_bg = list(zip(pred_toks, pred_toks[1:]))
    ref_bg = list(zip(ref_toks, ref_toks[1:]))
    if pred_bg and ref_bg:
        ov2 = sum((Counter(pred_bg) & Counter(ref_bg)).values())
        r2 = _f1_from_counts(ov2, len(pred_bg), len(ref_bg))
    else:
        r2 = 0.0

    lcs = _lcs_length(pred_toks, ref_toks)
    rl = _f1_from_counts(lcs, len(pred_toks), len(ref_toks))

    return {
        "rouge1": round(r1, 4),
        "rouge2": round(r2, 4),
        "rougeL": round(rl, 4),
    }
