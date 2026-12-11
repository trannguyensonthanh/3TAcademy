"""Bộ hàm toán học tính toán các chỉ số đánh giá (Evaluation Metrics) chuẩn cho Computer Vision Giám sát Thi.

Bao gồm đầy đủ 5 nhóm thước đo không phụ thuộc phần cứng:
1. Vật thể cấm (`YOLO`): IoU hộp bao, Precision, Recall, F1 theo từng loại vi phạm và tổng hợp.
2. Đếm khuôn mặt (`0`, `1`, `2+`): Accuracy, Macro-F1 và Ma trận nhầm lẫn 3x3 (Confusion Matrix).
3. Tư thế đầu 3D (`SolvePnP`): Sai số tuyệt đối trung bình `MAE` (độ) cho `Yaw`, `Pitch`, `Roll`.
4. Phân loại vi phạm cấp khung hình & Phân rã theo điều kiện môi trường (`Slice-based Breakdown`).
5. Cấp độ Phiên thi & Độ trễ: Tỷ lệ gắn cờ oan (`Session FAR` kèm khoảng tin cậy Wilson 95%),
   Độ nhạy bắt phiên gian lận (`Session Recall`), Số báo động giả mỗi giờ thi, và `Latency P50/P95/P99`.
"""

import math
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
import numpy as np


def wilson_ci_95(successes: int, total: int, z: float = 1.96) -> Tuple[float, float]:
    """Tính khoảng tin cậy Wilson 95% cho tỷ lệ nhị thức (chính xác ngay cả khi cỡ mẫu nhỏ hoặc k=0)."""
    if total <= 0:
        return (0.0, 0.0)
    p = successes / total
    z2 = z * z
    denom = 1.0 + z2 / total
    center = (p + z2 / (2.0 * total)) / denom
    half_width = (z / denom) * math.sqrt((p * (1.0 - p) / total) + (z2 / (4.0 * total * total)))
    return (round(max(0.0, center - half_width), 4), round(min(1.0, center + half_width), 4))


def compute_bbox_iou(box_a: Sequence[float], box_b: Sequence[float]) -> float:
    """Tính Intersection over Union (IoU) giữa hai hộp `[x, y, w, h]`."""
    ax1, ay1, aw, ah = [float(v) for v in box_a]
    bx1, by1, bw, bh = [float(v) for v in box_b]
    if aw <= 0 or ah <= 0 or bw <= 0 or bh <= 0:
        return 0.0

    ax2, ay2 = ax1 + aw, ay1 + ah
    bx2, by2 = bx1 + bw, by1 + bh

    inter_x1 = max(ax1, bx1)
    inter_y1 = max(ay1, by1)
    inter_x2 = min(ax2, bx2)
    inter_y2 = min(ay2, by2)

    inter_w = max(0.0, inter_x2 - inter_x1)
    inter_h = max(0.0, inter_y2 - inter_y1)
    inter_area = inter_w * inter_h
    if inter_area <= 0.0:
        return 0.0

    union_area = (aw * ah) + (bw * bh) - inter_area
    return float(inter_area / union_area) if union_area > 0.0 else 0.0


def _prf1(tp: int, fp: int, fn: int) -> Dict[str, Any]:
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = (2.0 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
    }


def evaluate_object_detection(
    pred_lists: Sequence[Sequence[Dict[str, Any]]],
    gt_lists: Sequence[Sequence[Dict[str, Any]]],
    iou_threshold: float = 0.5,
) -> Dict[str, Any]:
    """Đánh giá phát hiện vật thể cấm qua nhiều khung hình theo ngưỡng `IoU >= iou_threshold`.

    Mỗi phần tử trong `pred_lists[i]` có `{"eventType", "confidence", "bbox": [x,y,w,h]}`.
    Mỗi phần tử trong `gt_lists[i]` có `{"event_type", "bbox": [x,y,w,h]}`.
    """
    total_tp, total_fp, total_fn = 0, 0, 0
    matched_ious: List[float] = []
    per_type_counts: Dict[str, List[int]] = {}  # event_type -> [tp, fp, fn]

    def _ensure_type(et: str) -> List[int]:
        if et not in per_type_counts:
            per_type_counts[et] = [0, 0, 0]
        return per_type_counts[et]

    for preds, gts in zip(pred_lists, gt_lists):
        sorted_preds = sorted(
            preds, key=lambda item: float(item.get("confidence", 0.0)), reverse=True
        )
        matched_gt_indices: set[int] = set()

        for p in sorted_preds:
            p_type = str(p.get("eventType") or p.get("event_type") or "")
            p_box = p.get("bbox") or [0, 0, 0, 0]
            best_iou = 0.0
            best_gt_idx = -1

            for g_idx, g in enumerate(gts):
                if g_idx in matched_gt_indices:
                    continue
                g_type = str(g.get("event_type") or g.get("eventType") or "")
                if g_type != p_type:
                    continue
                iou = compute_bbox_iou(p_box, g.get("bbox") or [0, 0, 0, 0])
                if iou > best_iou:
                    best_iou = iou
                    best_gt_idx = g_idx

            counts = _ensure_type(p_type)
            if best_gt_idx >= 0 and best_iou >= iou_threshold:
                matched_gt_indices.add(best_gt_idx)
                total_tp += 1
                counts[0] += 1
                matched_ious.append(best_iou)
            else:
                total_fp += 1
                counts[1] += 1

        for g_idx, g in enumerate(gts):
            if g_idx not in matched_gt_indices:
                g_type = str(g.get("event_type") or g.get("eventType") or "")
                total_fn += 1
                _ensure_type(g_type)[2] += 1

    overall = _prf1(total_tp, total_fp, total_fn)
    overall["iouThreshold"] = iou_threshold
    overall["meanMatchedIoU"] = round(float(np.mean(matched_ious)), 4) if matched_ious else 0.0
    overall["perEventType"] = {
        et: _prf1(vals[0], vals[1], vals[2]) for et, vals in sorted(per_type_counts.items())
    }
    return overall


def evaluate_face_count(
    pred_counts: Sequence[int], gt_counts: Sequence[int]
) -> Dict[str, Any]:
    """Đánh giá phân loại số lượng khuôn mặt quy về 3 lớp chuẩn: `0` (mất mặt), `1` (hợp lệ), `2+` (nhiều người)."""
    if not gt_counts:
        return {"total": 0, "accuracy": 0.0, "macroF1": 0.0, "perClass": {}, "confusionMatrix": []}

    def _bucket(c: int) -> int:
        if c <= 0:
            return 0
        if c == 1:
            return 1
        return 2

    labels = ["0_face", "1_face", "2plus_faces"]
    matrix = [[0, 0, 0] for _ in range(3)]  # rows = GT, cols = Pred
    for p_raw, g_raw in zip(pred_counts, gt_counts):
        matrix[_bucket(int(g_raw))][_bucket(int(p_raw))] += 1

    total = len(gt_counts)
    correct = sum(matrix[i][i] for i in range(3))
    per_class: Dict[str, Any] = {}
    f1_values: List[float] = []

    for cls_idx, cls_name in enumerate(labels):
        tp = matrix[cls_idx][cls_idx]
        fp = sum(matrix[r][cls_idx] for r in range(3) if r != cls_idx)
        fn = sum(matrix[cls_idx][c] for c in range(3) if c != cls_idx)
        support = sum(matrix[cls_idx])
        stats = _prf1(tp, fp, fn)
        stats["support"] = support
        per_class[cls_name] = stats
        if support > 0:
            f1_values.append(stats["f1"])

    return {
        "total": total,
        "accuracy": round(correct / total, 4),
        "macroF1": round(float(np.mean(f1_values)), 4) if f1_values else 0.0,
        "perClass": per_class,
        "confusionMatrixLabels": labels,
        "confusionMatrix": matrix,
    }


def evaluate_head_pose(
    pred_poses: Sequence[Optional[Dict[str, float]]],
    gt_poses: Sequence[Optional[Dict[str, float]]],
) -> Dict[str, Any]:
    """Tính sai số tuyệt đối trung bình (MAE, đơn vị độ) cho `Yaw`, `Pitch`, `Roll`."""
    yaw_errs: List[float] = []
    pitch_errs: List[float] = []
    roll_errs: List[float] = []

    for pred, gt in zip(pred_poses, gt_poses):
        if pred is None or gt is None:
            continue
        yaw_errs.append(abs(float(pred.get("yawDeg", 0.0)) - float(gt.get("yaw_deg", gt.get("yawDeg", 0.0)))))
        pitch_errs.append(abs(float(pred.get("pitchDeg", 0.0)) - float(gt.get("pitch_deg", gt.get("pitchDeg", 0.0)))))
        roll_errs.append(abs(float(pred.get("rollDeg", 0.0)) - float(gt.get("roll_deg", gt.get("rollDeg", 0.0)))))

    count = len(yaw_errs)
    if count == 0:
        return {
            "evaluatedFrames": 0,
            "yawMaeDeg": None,
            "pitchMaeDeg": None,
            "rollMaeDeg": None,
            "overallMaeDeg": None,
        }

    y_mae = float(np.mean(yaw_errs))
    p_mae = float(np.mean(pitch_errs))
    r_mae = float(np.mean(roll_errs))
    return {
        "evaluatedFrames": count,
        "yawMaeDeg": round(y_mae, 2),
        "pitchMaeDeg": round(p_mae, 2),
        "rollMaeDeg": round(r_mae, 2),
        "overallMaeDeg": round((y_mae + p_mae + r_mae) / 3.0, 2),
    }


def evaluate_binary_violations(
    pred_flags: Sequence[bool], gt_flags: Sequence[bool]
) -> Dict[str, Any]:
    """Tính chỉ số phát hiện vi phạm nhị phân kèm Tỷ lệ Báo động giả (`FPR`) và khoảng tin cậy Wilson 95%."""
    tp = fp = tn = fn = 0
    for p, g in zip(pred_flags, gt_flags):
        if g and p:
            tp += 1
        elif (not g) and p:
            fp += 1
        elif (not g) and (not p):
            tn += 1
        else:
            fn += 1

    base = _prf1(tp, fp, fn)
    benign_total = fp + tn
    fpr = fp / benign_total if benign_total > 0 else 0.0
    base.update(
        {
            "tn": tn,
            "benignTotal": benign_total,
            "falsePositiveRate": round(fpr, 4),
            "falsePositiveRateCi95": list(wilson_ci_95(fp, benign_total)),
        }
    )
    return base


def _effective_session_threshold(sess: Dict[str, Any], default_flag_threshold: float) -> float:
    """Tự động điều chỉnh ngưỡng phát hiện cho clip kịch bản ngắn (`<= 90s` chỉ diễn 1 tình huống đơn lẻ = `15.0` điểm)
    so với ca thi đầy đủ 45 phút (`> 90s` tích lũy đủ `60.0` điểm mới gắn cờ bài thi).
    """
    dur = float(sess.get("duration_sec", 1800.0) or 1800.0)
    if dur <= 90.0:
        return min(default_flag_threshold, 15.0)
    return default_flag_threshold


def evaluate_session_outcomes(
    sessions_summary: Sequence[Dict[str, Any]],
    flag_risk_threshold: float = 60.0,
) -> Dict[str, Any]:
    """Đánh giá cấp độ Phiên thi (tương thích cả ca thi dài 45 phút lẫn clip kịch bản thực nghiệm ngắn 30 giây)."""
    honest = [s for s in sessions_summary if not s.get("is_cheating_session")]
    cheating = [s for s in sessions_summary if s.get("is_cheating_session")]

    honest_flagged = sum(
        1
        for s in honest
        if float(s.get("accumulated_risk", 0.0)) >= _effective_session_threshold(s, flag_risk_threshold)
    )
    cheat_caught = sum(
        1
        for s in cheating
        if float(s.get("accumulated_risk", 0.0)) >= _effective_session_threshold(s, flag_risk_threshold)
    )

    honest_hours = sum(float(s.get("duration_sec", 0.0)) for s in honest) / 3600.0
    total_false_alarms = sum(int(s.get("false_alarm_events", 0)) for s in honest)
    total_server_calls = sum(int(s.get("server_calls", 0)) for s in sessions_summary)
    total_frames = sum(int(s.get("total_frames", 0)) for s in sessions_summary)

    far = honest_flagged / len(honest) if honest else 0.0
    cheat_recall = cheat_caught / len(cheating) if cheating else 0.0

    return {
        "flagRiskThreshold": flag_risk_threshold,
        "honestSessions": len(honest),
        "honestFlaggedCount": honest_flagged,
        "sessionFalseAccusationRate": round(far, 4),
        "sessionFarCi95": list(wilson_ci_95(honest_flagged, len(honest))),
        "cheatingSessions": len(cheating),
        "cheatingDetectedCount": cheat_caught,
        "cheatingSessionRecall": round(cheat_recall, 4),
        "cheatingRecallCi95": list(wilson_ci_95(cheat_caught, len(cheating))),
        "falseAlarmsPerHonestHour": round(total_false_alarms / honest_hours, 2) if honest_hours > 0 else 0.0,
        "serverCallRatePerFrame": round(total_server_calls / total_frames, 4) if total_frames > 0 else 0.0,
    }


def summarize_latency(latencies_ms: Iterable[float], elapsed_wall_sec: float = 0.0) -> Dict[str, float]:
    """Thống kê phân vị độ trễ `P50 / P95 / P99` (ms) và thông lượng xử lý (`FPS`)."""
    arr = np.array([float(x) for x in latencies_ms], dtype=np.float64)
    if arr.size == 0:
        return {"count": 0, "meanMs": 0.0, "p50Ms": 0.0, "p95Ms": 0.0, "p99Ms": 0.0, "throughputFps": 0.0}
    fps = float(arr.size / elapsed_wall_sec) if elapsed_wall_sec > 0 else (1000.0 / max(1e-6, float(np.mean(arr))))
    return {
        "count": int(arr.size),
        "meanMs": round(float(np.mean(arr)), 2),
        "p50Ms": round(float(np.percentile(arr, 50)), 2),
        "p95Ms": round(float(np.percentile(arr, 95)), 2),
        "p99Ms": round(float(np.percentile(arr, 99)), 2),
        "throughputFps": round(fps, 2),
    }


def compute_slice_breakdown(
    records: Sequence[Dict[str, Any]],
) -> Dict[str, Dict[str, Any]]:
    """Phân tách kết quả phát hiện vi phạm theo từng thẻ điều kiện môi trường (`slice_tags`)."""
    grouped: Dict[str, Tuple[List[bool], List[bool]]] = {}
    for rec in records:
        tags = rec.get("slice_tags") or []
        pred_v = bool(rec.get("pred_violation"))
        gt_v = bool(rec.get("gt_violation"))
        for tag in tags:
            if tag not in grouped:
                grouped[tag] = ([], [])
            grouped[tag][0].append(pred_v)
            grouped[tag][1].append(gt_v)

    return {
        tag: evaluate_binary_violations(preds, gts)
        for tag, (preds, gts) in sorted(grouped.items())
    }
