"""Mô hình Dự báo Sớm Nguy cơ Không hoàn thành Khóa học Có Giải thích (`V0 -> V1 -> V2 LightGBM + TreeSHAP`).

Ba cấp độ tiến hóa kiến trúc (tối đa 3 Version, không loãng):
- `V0` (Naive Inactivity Baseline): Chỉ dựa trên số ngày không tương tác (`days_since_last_activity / 14`).
  Nhược điểm: Báo động giả trên học viên lớp mới mở chưa khai giảng (`OPENING`) và bỏ sót học viên vẫn đăng nhập
  nhưng trượt Quiz liên tiếp hoặc bỏ dở video sớm (`Active Strugglers`).
- `V1` (4-Feature Domain Heuristic): Công thức tổ hợp tuyến tính gán trọng số chuyên gia (`0.35*pace + 0.25*inact + 0.25*quiz + 0.15*video`).
- `V2` (**Proposed `LightGBM + Exact TreeSHAP`**):
  Mô hình Gradient Boosted Decision Trees có ràng buộc đơn điệu (`monotone_constraints`) huấn luyện trên bộ dữ liệu
  học thuật công khai **OULAD (Open University Learning Analytics Dataset — 32,593 lượt đăng ký, UCI ID 349)** theo
  giao thức cắt thời gian chống rò rỉ dữ liệu (`25% / 50% / 75%` thời lượng môn học).
  Tại thời điểm suy luận (`< 0.5ms` trên CPU), động cơ C++ của LightGBM tính đồng thời:
    1. Xác suất rủi ro hiệu chuẩn `dropoutRiskScore in [0, 1]`.
    2. Vector đóng góp **Exact TreeSHAP** (`pred_contrib=True`, Lundberg et al., *Nature Machine Intelligence* 2020)
       `phi_i` cho từng đặc trưng hành vi, tự động xếp hạng các nguyên nhân đẩy rủi ro tăng cao nhất (`phi_i > 0`)
       thành lời giải thích tiếng Việt cá nhân hóa `riskReasonsVi` cho Giảng viên & Quản trị viên.
"""

from __future__ import annotations

import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("LOKY_MAX_CPU_COUNT", "1")

from dataclasses import dataclass
from pathlib import Path
import threading
from typing import Any, Dict, List, Literal, Optional, Tuple
import numpy as np

RiskLevel = Literal["LOW", "MEDIUM", "HIGH"]
ModelVariant = Literal["v0", "v1", "v2"]

SERVICE_ROOT = Path(__file__).resolve().parents[2]
LGBM_MODEL_PATH = SERVICE_ROOT / "models" / "analytics" / "dropout_lgbm_v2.txt"

LGBM_FEATURE_NAMES: Tuple[str, ...] = (
    "pace_lag",
    "inactivity_norm",
    "quiz_fail_ratio",
    "score_deficit_norm",
    "engagement_dropoff",
    "course_maturity",
)

_lgbm_lock = threading.Lock()
_lgbm_booster: Any = None


def _get_lgbm_booster() -> Any:
    """Nạp lười singleton `lightgbm.Booster` từ tệp trọng số văn bản `dropout_lgbm_v2.txt` (~100 KB)."""
    global _lgbm_booster
    if _lgbm_booster is not None:
        return _lgbm_booster
    if not LGBM_MODEL_PATH.exists():
        return None
    with _lgbm_lock:
        if _lgbm_booster is not None:
            return _lgbm_booster
        try:
            import lightgbm as lgb

            raw_model_str = LGBM_MODEL_PATH.read_text(encoding="utf-8").replace("\r\n", "\n")
            _lgbm_booster = lgb.Booster(model_str=raw_model_str)
            return _lgbm_booster
        except Exception:
            return None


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


def classify_risk_level(score: float, medium_threshold: float = 0.35, high_threshold: float = 0.65) -> RiskLevel:
    if score >= high_threshold:
        return "HIGH"
    if score >= medium_threshold:
        return "MEDIUM"
    return "LOW"


def extract_normalized_oulad_aligned_features(features: EnrollmentEngagementFeatures) -> np.ndarray:
    """Ánh xạ `EnrollmentEngagementFeatures` sang đúng không gian 6 đặc trưng `[0, 1]^6` đã huấn luyện trên OULAD."""
    total_sessions = max(1, int(features.total_sessions_count))
    replay_ready = max(0, int(features.replay_ready_sessions_count))
    completed = max(0, int(features.completed_sessions_count))
    days_inactive = max(0.0, float(features.days_since_last_activity))
    days_enrolled = max(0.0, float(features.days_since_enrolled))
    failed_attempts = max(0, int(features.failed_quiz_attempts_count))
    total_attempts = max(0, int(features.total_quiz_attempts_count))
    pass_pct = max(1.0, float(features.pass_score_pct or 70.0))
    early_pause_cnt = max(0, int(features.uncompleted_sessions_with_early_pause_count))
    started_uncompleted_cnt = max(0, int(features.started_uncompleted_sessions_count))

    missing_due = max(0, replay_ready - completed) if replay_ready > 0 else 0
    grace_factor = 0.25 if (days_enrolled <= 3.0 and failed_attempts == 0) else 1.0

    # 1. pace_lag
    pace_lag = _clip01((missing_due / max(1, replay_ready)) * grace_factor) if replay_ready > 0 else 0.0

    # 2. inactivity_norm (chuẩn hóa thang 21 ngày như OULAD; khi đã hoàn thành hết buổi hiện có thì miễn phạt nghỉ chờ buổi mới)
    if replay_ready > 0 and missing_due == 0 and failed_attempts == 0 and days_inactive <= 10.0:
        inactivity_norm = _clip01((days_inactive / 21.0) * 0.20)
    else:
        inactivity_norm = _clip01((days_inactive / 21.0) * grace_factor)

    # 3. quiz_fail_ratio (có phân biệt học viên từng trượt nhưng đã làm lại đậu hết các buổi hiện có)
    still_stuck_on_quiz = (
        features.best_failed_quiz_score_pct is not None and features.best_failed_quiz_score_pct < pass_pct
    ) or (missing_due > 0 and failed_attempts > 0)

    if total_attempts > 0:
        raw_fail_ratio = _clip01(failed_attempts / max(1, total_attempts))
        quiz_fail_ratio = raw_fail_ratio if still_stuck_on_quiz else (raw_fail_ratio * 0.15)
    elif replay_ready >= 2 and completed == 0 and days_enrolled > 5.0:
        quiz_fail_ratio = 0.65
    else:
        quiz_fail_ratio = 0.0

    # 4. score_deficit_norm
    if (
        features.best_failed_quiz_score_pct is not None
        and features.best_failed_quiz_score_pct < pass_pct
    ):
        score_deficit_norm = _clip01((pass_pct - float(features.best_failed_quiz_score_pct)) / pass_pct)
    elif still_stuck_on_quiz and failed_attempts > 0:
        score_deficit_norm = 0.35
    elif replay_ready >= 2 and total_attempts == 0 and completed == 0 and days_enrolled > 5.0:
        score_deficit_norm = 0.55
    else:
        score_deficit_norm = 0.0

    # 5. engagement_dropoff
    denom_vid = max(1, replay_ready if replay_ready > 0 else max(1, started_uncompleted_cnt))
    if early_pause_cnt > 0:
        engagement_dropoff = _clip01(0.35 + 0.65 * (early_pause_cnt / denom_vid))
    elif replay_ready >= 2 and completed == 0 and started_uncompleted_cnt == 0 and days_enrolled > 5.0:
        engagement_dropoff = 0.85
    else:
        engagement_dropoff = 0.0

    # 6. course_maturity
    course_maturity = _clip01(replay_ready / float(total_sessions))

    return np.array(
        [
            pace_lag,
            inactivity_norm,
            quiz_fail_ratio,
            score_deficit_norm,
            engagement_dropoff,
            course_maturity,
        ],
        dtype=np.float32,
    )


def _format_shap_driven_reasons_vi(
    features: EnrollmentEngagementFeatures,
    x_vec: np.ndarray,
    shap_phi: np.ndarray,
) -> List[str]:
    """Xếp hạng lời giải thích tiếng Việt theo đúng thứ tự đóng góp Shapley dương (`phi_i > 0`) giảm dần."""
    replay_ready = max(0, int(features.replay_ready_sessions_count))
    completed = max(0, int(features.completed_sessions_count))
    missing_due = max(0, replay_ready - completed) if replay_ready > 0 else 0
    days_inactive = max(0.0, float(features.days_since_last_activity))
    days_enrolled = max(0.0, float(features.days_since_enrolled))
    failed_attempts = max(0, int(features.failed_quiz_attempts_count))
    total_attempts = max(0, int(features.total_quiz_attempts_count))
    early_pause_cnt = max(0, int(features.uncompleted_sessions_with_early_pause_count))
    started_uncompleted_cnt = max(0, int(features.started_uncompleted_sessions_count))

    # Gộp đóng góp Shapley của nhóm Quiz (`quiz_fail_ratio` + `score_deficit_norm`) để tránh lặp 2 dòng cùng nói về Quiz
    group_contribs: List[Tuple[float, str]] = []

    phi_pace = float(shap_phi[0])
    if phi_pace > 0.02 and replay_ready > 0 and missing_due > 0 and not (days_enrolled <= 3.0 and failed_attempts == 0):
        group_contribs.append((phi_pace, f"Trễ {missing_due}/{replay_ready} buổi đã có bài giảng"))

    phi_quiz = float(shap_phi[2] + shap_phi[3])
    if phi_quiz > 0.02 and (failed_attempts > 0 or features.struggling_quiz_label):
        if features.struggling_quiz_label:
            group_contribs.append((phi_quiz, f"Chưa đạt Quiz {features.struggling_quiz_label}"))
        elif features.best_failed_quiz_score_pct is not None:
            group_contribs.append(
                (phi_quiz, f"Trượt {failed_attempts} lượt Quiz ({int(round(features.best_failed_quiz_score_pct))}%)")
            )
        else:
            group_contribs.append((phi_quiz, f"Trượt {failed_attempts} lượt bài kiểm tra"))

    phi_inact = float(shap_phi[1])
    if phi_inact > 0.02 and days_inactive >= 5.0 and (replay_ready > 0 or total_attempts > 0):
        group_contribs.append((phi_inact, f"{int(round(days_inactive))} ngày chưa vào học"))

    phi_drop = float(shap_phi[4])
    if phi_drop > 0.02:
        if features.paused_video_label:
            group_contribs.append((phi_drop, f"Xem dở video {features.paused_video_label}"))
        elif early_pause_cnt > 0:
            group_contribs.append((phi_drop, f"Bỏ dở sớm {early_pause_cnt} video bài giảng"))
        elif replay_ready >= 2 and completed == 0 and started_uncompleted_cnt == 0 and days_enrolled > 5.0:
            group_contribs.append((phi_drop, "Chưa mở xem video bài giảng nào"))

    group_contribs.sort(key=lambda pair: pair[0], reverse=True)
    reasons = [text for _phi, text in group_contribs[:3]]

    if not reasons:
        if replay_ready <= 0:
            reasons.append("Lớp mới mở — chờ lịch học chính thức")
        elif days_enrolled <= 3.0:
            reasons.append("Học viên mới nhập học")
        elif x_vec[0] > 0.3 and missing_due > 0:
            reasons.append(f"Trễ {missing_due}/{replay_ready} buổi đã có bài giảng")
        else:
            reasons.append("Đang bám sát tiến độ lớp học")
    return reasons


def evaluate_dropout_risk(
    features: EnrollmentEngagementFeatures,
    variant: ModelVariant = "v2",
) -> Dict[str, Any]:
    """Tính điểm nguy cơ bỏ học `[0.0, 1.0]`, phân tầng `LOW | MEDIUM | HIGH` và sinh lý do tiếng Việt."""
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

    # Nhánh V2: LightGBM + Exact TreeSHAP (huấn luyện trên OULAD)
    if variant == "v2":
        # Bảo toàn bất biến nghiệp vụ Học viện: Đợt khai giảng mới mở chưa có buổi học nào diễn ra -> Rủi ro thấp
        if replay_ready <= 0 and total_attempts == 0 and started_uncompleted_cnt == 0:
            return {
                "enrollmentId": str(features.enrollment_id),
                "dropoutRiskScore": 0.03,
                "riskLevel": "LOW",
                "featureBreakdown": {
                    "paceLag": 0.0,
                    "inactivity": 0.0,
                    "quizStruggle": 0.0,
                    "videoDropoff": 0.0,
                    "synergyBoost": 0.0,
                },
                "shapContributions": {k: 0.0 for k in LGBM_FEATURE_NAMES},
                "riskReasonsVi": ["Lớp mới mở — chờ lịch học chính thức"],
                "modelVariant": "V2",
            }

        booster = _get_lgbm_booster()
        if booster is not None:
            x_vec = extract_normalized_oulad_aligned_features(features)
            x_2d = x_vec.reshape(1, -1)
            prob = float(booster.predict(x_2d)[0])
            contrib = np.asarray(booster.predict(x_2d, pred_contrib=True)[0], dtype=np.float64)
            shap_phi = contrib[:-1]
            base_log_odds = float(contrib[-1])

            # Miễn trừ ân hạn 72 giờ đầu cho học viên mới đăng ký chưa trượt bài nào
            is_grace_capped = days_enrolled <= 3.0 and failed_attempts == 0 and early_pause_cnt == 0 and prob > 0.18
            if is_grace_capped:
                prob = min(prob, 0.18)

            score_v2 = round(max(0.02, min(0.99, prob)), 4)
            lvl_v2 = classify_risk_level(score_v2, medium_threshold=0.38, high_threshold=0.65)
            # Khi điểm hiển thị đã bị trần ân hạn giữ ở mức thấp, không dùng lý do SHAP tính từ xác suất
            # chưa bị trần (có thể nêu "rủi ro cao") — tránh hiển thị mâu thuẫn LOW nhưng lý do lại HIGH.
            reasons_v2 = (
                ["Trong giai đoạn ân hạn 72 giờ đầu — chưa đủ dữ liệu để đánh giá rủi ro"]
                if is_grace_capped
                else _format_shap_driven_reasons_vi(features, x_vec, shap_phi)
            )

            return {
                "enrollmentId": str(features.enrollment_id),
                "dropoutRiskScore": score_v2,
                "riskLevel": lvl_v2,
                "featureBreakdown": {
                    "paceLag": round(float(x_vec[0]), 4),
                    "inactivity": round(float(x_vec[1]), 4),
                    "quizStruggle": round(float(max(x_vec[2], x_vec[3])), 4),
                    "videoDropoff": round(float(x_vec[4]), 4),
                    "synergyBoost": 0.0,
                },
                "shapContributions": (
                    {k: 0.0 for k in LGBM_FEATURE_NAMES}
                    if is_grace_capped
                    else {
                        name: round(float(shap_phi[idx]), 4)
                        for idx, name in enumerate(LGBM_FEATURE_NAMES)
                    }
                ),
                "shapBaseLogOdds": round(base_log_odds, 4),
                "riskReasonsVi": reasons_v2,
                "modelVariant": "V2",
            }
        # Nếu chưa có file model trên đĩa thì hạ cấp an toàn về V1

    # Nhánh V1: 4-Feature Domain Heuristic Baseline
    missing_due = max(0, replay_ready - completed) if replay_ready > 0 else 0
    if replay_ready <= 0:
        f_pace = 0.0
    else:
        f_pace = _clip01(missing_due / max(1, replay_ready))
        if days_enrolled <= 3.0 and failed_attempts == 0:
            f_pace *= 0.35

    if replay_ready <= 0 and days_enrolled <= 14.0 and total_attempts == 0 and started_uncompleted_cnt == 0:
        f_inactivity = 0.0
    else:
        f_inactivity = _clip01(days_inactive / 14.0)
        if days_enrolled <= 3.0 and failed_attempts == 0:
            f_inactivity *= 0.35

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

    denom_video = max(1, replay_ready if replay_ready > 0 else max(1, started_uncompleted_cnt))
    if early_pause_cnt > 0:
        f_video = _clip01(0.45 + 0.55 * (early_pause_cnt / denom_video))
    elif replay_ready >= 2 and completed == 0 and started_uncompleted_cnt == 0 and days_enrolled > 5.0:
        f_video = 0.60
    else:
        f_video = 0.0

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
