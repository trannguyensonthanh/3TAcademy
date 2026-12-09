"""Mô hình Dự báo Sớm Nguy cơ Không hoàn thành Khóa học Có Giải thích (`V0` Naive vs `V1` Multi-Feature).

Mục tiêu học thuật (Đề cương Mục 3.1):
- Phân tích mức độ hoàn thành khóa học, điểm số kiểm tra và lịch sử xem bài giảng.
- Phát hiện sớm người học có nguy cơ bỏ học / không hoàn thành khóa học kèm lý do giải thích tiếng Việt (`riskReasonsVi`).
- Hỗ trợ đối chứng khoa học (Ablation Study):
  + `V0` (Naive Inactivity Baseline): Chỉ dựa trên số ngày không đăng nhập/tương tác (`days_since_last_activity / 14`).
    Nhược điểm: Báo động giả trên học viên lớp mới mở chưa khai giảng (`OPENING`) và bỏ sót học viên vẫn vào lớp nhưng
    trượt Quiz liên tiếp hoặc bỏ dở video sớm (Active Strugglers).
  + `V1` (4-Feature Explainable Early-Warning): Kết hợp 4 đặc trưng chuẩn hóa `[0, 1]`:
    1. `F_pace` (0.35): Độ trễ hoàn thành so với số buổi đã có bản ghi `REPLAY_READY` của đợt học (có miễn trừ ân hạn học viên mới ghi danh <= 3 ngày và khóa `0` buổi `REPLAY_READY`).
    2. `F_inactivity` (0.25): Độ trễ ngày hoạt động gần nhất (`days_since_last_activity / 14`), miễn trừ khi lớp chưa có buổi học nào diễn ra.
    3. `F_quiz` (0.25): Tỷ lệ trượt bài kiểm tra và khoảng cách điểm dưới ngưỡng đạt chuẩn (`pass_score_pct`, mặc định 70%).
    4. `F_video` (0.15): Tỷ lệ buổi học xem dở sớm (`< 40%` thời lượng) hoặc né tránh mở bài giảng dù lớp đã có nhiều buổi ghi hình.
    Cộng hưởng cảnh báo sớm (`synergy_boost`) khi học viên xuất hiện đồng thời >= 2 tín hiệu gặp khó khăn học thuật.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Optional

RiskLevel = Literal["LOW", "MEDIUM", "HIGH"]
ModelVariant = Literal["v0", "v1"]


@dataclass(frozen=True)
class EnrollmentEngagementFeatures:
    """Đặc trưng hành vi & kết quả học tập đầu vào của một lượt ghi danh (`enrollment`)."""

    enrollment_id: str
    status: str = "ACTIVE"
    final_exam_passed: bool = False
    total_sessions_count: int = 6
    replay_ready_sessions_count: int = 0
    completed_sessions_count: int = 0
    days_since_last_activity: float = 0.0
    days_since_enrolled: float = 0.0
    failed_quiz_attempts_count: int = 0
    total_quiz_attempts_count: int = 0
    best_failed_quiz_score_pct: Optional[float] = None
    pass_score_pct: float = 70.0
    uncompleted_sessions_with_early_pause_count: int = 0
    started_uncompleted_sessions_count: int = 0
    struggling_quiz_label: Optional[str] = None
    paused_video_label: Optional[str] = None


def _clip01(val: float) -> float:
    return max(0.0, min(1.0, float(val)))


def classify_risk_level(score: float) -> RiskLevel:
    if score >= 0.65:
        return "HIGH"
    if score >= 0.35:
        return "MEDIUM"
    return "LOW"


def evaluate_dropout_risk(
    features: EnrollmentEngagementFeatures,
    variant: ModelVariant = "v1",
) -> Dict[str, Any]:
    """Tính điểm nguy cơ bỏ học `[0.0, 1.0]`, phân tầng `LOW | MEDIUM | HIGH` và sinh mảng lý do tiếng Việt."""
    status_upper = (features.status or "ACTIVE").strip().upper()
    if status_upper == "COMPLETED" or features.final_exam_passed:
        return {
            "enrollmentId": str(features.enrollment_id),
            "dropoutRiskScore": 0.02,
            "riskLevel": "LOW",
            "featureBreakdown": {
                "paceLag": 0.0,
                "inactivity": 0.0,
                "quizStruggle": 0.0,
                "videoDropoff": 0.0,
                "synergyBoost": 0.0,
            },
            "riskReasonsVi": ["Đã hoàn thành khóa học"],
            "modelVariant": variant.upper(),
        }

    if variant == "v0":
        raw_v0 = _clip01(max(0.0, features.days_since_last_activity) / 14.0)
        score_v0 = round(raw_v0, 4)
        lvl_v0 = classify_risk_level(score_v0)
        reasons_v0: List[str] = []
        if features.days_since_last_activity >= 5:
            reasons_v0.append(f"{int(round(features.days_since_last_activity))} ngày chưa hoạt động")
        else:
            reasons_v0.append("Hoạt động gần đây bình thường")
        return {
            "enrollmentId": str(features.enrollment_id),
            "dropoutRiskScore": score_v0,
            "riskLevel": lvl_v0,
            "featureBreakdown": {
                "paceLag": 0.0,
                "inactivity": score_v0,
                "quizStruggle": 0.0,
                "videoDropoff": 0.0,
                "synergyBoost": 0.0,
            },
            "riskReasonsVi": reasons_v0,
            "modelVariant": "V0",
        }

    replay_ready = max(0, int(features.replay_ready_sessions_count))
    completed = max(0, int(features.completed_sessions_count))
    days_inactive = max(0.0, float(features.days_since_last_activity))
    days_enrolled = max(0.0, float(features.days_since_enrolled))
    failed_attempts = max(0, int(features.failed_quiz_attempts_count))
    total_attempts = max(0, int(features.total_quiz_attempts_count))
    pass_pct = max(1.0, float(features.pass_score_pct or 70.0))
    early_pause_cnt = max(0, int(features.uncompleted_sessions_with_early_pause_count))
    started_uncompleted_cnt = max(0, int(features.started_uncompleted_sessions_count))

    # 1. F_pace (0.35): Độ trễ tiến độ so với các buổi đã có bản ghi của đợt học
    missing_due = max(0, replay_ready - completed) if replay_ready > 0 else 0
    if replay_ready <= 0:
        f_pace = 0.0
    else:
        f_pace = _clip01(missing_due / max(1, replay_ready))
        # Ân hạn học viên vừa ghi danh <= 3 ngày và chưa trượt bài kiểm tra nào
        if days_enrolled <= 3.0 and failed_attempts == 0:
            f_pace *= 0.35

    # 2. F_inactivity (0.25): Độ trễ ngày tương tác gần nhất (miễn trừ khi lớp mới mở chưa có buổi học)
    if replay_ready <= 0 and days_enrolled <= 14.0 and total_attempts == 0 and started_uncompleted_cnt == 0:
        f_inactivity = 0.0
    else:
        f_inactivity = _clip01(days_inactive / 14.0)
        if days_enrolled <= 3.0 and failed_attempts == 0:
            f_inactivity *= 0.35

    # 3. F_quiz (0.25): Mức độ chật vật với bài kiểm tra trắc nghiệm
    if total_attempts == 0:
        if replay_ready >= 2 and completed == 0 and days_enrolled > 5.0:
            f_quiz = 0.45
        else:
            f_quiz = 0.0
    else:
        fail_ratio = _clip01(failed_attempts / max(1, total_attempts))
        deficit_ratio = 0.0
        if (
            features.best_failed_quiz_score_pct is not None
            and features.best_failed_quiz_score_pct < pass_pct
        ):
            deficit_ratio = _clip01((pass_pct - float(features.best_failed_quiz_score_pct)) / pass_pct)
        f_quiz = _clip01(0.60 * fail_ratio + 0.65 * deficit_ratio)

    # 4. F_video (0.15): Bỏ dở sớm video bài giảng (< 40% thời lượng) hoặc chưa mở bài nào
    denom_video = max(1, replay_ready if replay_ready > 0 else max(1, started_uncompleted_cnt))
    if early_pause_cnt > 0:
        f_video = _clip01(0.45 + 0.55 * (early_pause_cnt / denom_video))
    elif replay_ready >= 2 and completed == 0 and started_uncompleted_cnt == 0 and days_enrolled > 5.0:
        f_video = 0.60
    else:
        f_video = 0.0

    # Cộng hưởng cảnh báo sớm (Multi-Signal Academic Struggle Synergy)
    synergy_boost = 0.0
    if (f_pace >= 0.50 and f_quiz >= 0.60) or (f_quiz >= 0.70 and f_video >= 0.50):
        synergy_boost = 0.12
    elif f_pace >= 0.65 and f_inactivity >= 0.50 and f_video >= 0.50:
        synergy_boost = 0.08

    raw_score = _clip01(
        0.35 * f_pace
        + 0.25 * f_inactivity
        + 0.25 * f_quiz
        + 0.15 * f_video
        + synergy_boost
    )
    score = round(max(0.02, raw_score), 4)
    risk_level = classify_risk_level(score)

    # Sinh lý do giải thích ngắn gọn, tường minh bằng tiếng Việt cho Giảng viên & Admin
    reasons_vi: List[str] = []
    if replay_ready > 0 and missing_due > 0 and not (days_enrolled <= 3.0 and failed_attempts == 0):
        reasons_vi.append(f"Trễ {missing_due}/{replay_ready} buổi đã có bài giảng")

    if features.struggling_quiz_label:
        reasons_vi.append(f"Chưa đạt Quiz {features.struggling_quiz_label}")
    elif failed_attempts > 0:
        if features.best_failed_quiz_score_pct is not None:
            reasons_vi.append(
                f"Trượt {failed_attempts} lượt Quiz ({int(round(features.best_failed_quiz_score_pct))}%)"
            )
        else:
            reasons_vi.append(f"Trượt {failed_attempts} lượt bài kiểm tra")

    if days_inactive >= 5.0 and (replay_ready > 0 or total_attempts > 0):
        reasons_vi.append(f"{int(round(days_inactive))} ngày chưa vào học")

    if features.paused_video_label:
        reasons_vi.append(f"Xem dở video {features.paused_video_label}")
    elif early_pause_cnt > 0:
        reasons_vi.append(f"Bỏ dở sớm {early_pause_cnt} video bài giảng")
    elif replay_ready >= 2 and completed == 0 and started_uncompleted_cnt == 0 and days_enrolled > 5.0:
        reasons_vi.append("Chưa mở xem video bài giảng nào")

    if not reasons_vi:
        if replay_ready <= 0:
            reasons_vi.append("Lớp mới mở — chờ lịch học chính thức")
        elif days_enrolled <= 3.0:
            reasons_vi.append("Học viên mới nhập học")
        else:
            reasons_vi.append("Đang bám sát tiến độ lớp học")

    return {
        "enrollmentId": str(features.enrollment_id),
        "dropoutRiskScore": score,
        "riskLevel": risk_level,
        "featureBreakdown": {
            "paceLag": round(f_pace, 4),
            "inactivity": round(f_inactivity, 4),
            "quizStruggle": round(f_quiz, 4),
            "videoDropoff": round(f_video, 4),
            "synergyBoost": round(synergy_boost, 4),
        },
        "riskReasonsVi": reasons_vi[:3],
        "modelVariant": "V1",
    }
