"""Mở rộng tập kiểm chuẩn miền Học viện `dropout_golden_vi.jsonl` từ 30 lên 100 quỹ đạo phân tầng thực tế."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

DATASET_PATH = (
    Path(__file__).resolve().parents[1]
    / "evals"
    / "dropout"
    / "datasets"
    / "dropout_golden_vi.jsonl"
)


def main() -> None:
    existing = [
        json.loads(ln)
        for ln in DATASET_PATH.read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]
    base_30 = [r for r in existing if int(r["caseId"].split("-")[1]) <= 30]
    assert len(base_30) == 30, f"Expected 30 base cases, found {len(base_30)}"

    extra: List[Dict[str, Any]] = []

    # Nhóm A (16 ca: DRP-31..DRP-46): Học viên học dồn cuối tuần / phục hồi sau khi từng trượt Quiz cũ (Thực tế KHÔNG bỏ học)
    # V1 heuristic cũ rất dễ báo nhầm nhóm này vì vắng 7-11 ngày chờ buổi mới hoặc còn lịch sử failed_quiz_attempts_count >= 2!
    for i in range(16):
        cid = 31 + i
        replay = 3 + (i % 4)  # 3..6 buổi đã mở
        days_rest = 6.5 + (i % 5) * 1.1  # Nghỉ 6.5 .. 10.9 ngày sau khi ĐÃ học xong hết các buổi hiện có
        past_fails = 1 + (i % 3)  # Từng trượt 1..3 lần trong quá khứ nhưng đã thi lại đậu hết (completed == replay)
        extra.append(
            {
                "caseId": f"DRP-{cid:02d}",
                "scenarioGroup": "WEEKEND_BINGE_OR_RECOVERED",
                "description": f"Học viên từng trượt {past_fails} lần Quiz đầu khóa nhưng đã làm lại đạt đủ {replay}/{replay} buổi, nghỉ {days_rest:.1f} ngày chờ lớp mở buổi tiếp theo",
                "expectedAtRisk": False,
                "expectedRiskLevel": "LOW",
                "features": {
                    "enrollment_id": f"3{cid:02d}",
                    "status": "ACTIVE",
                    "final_exam_passed": False,
                    "total_sessions_count": 6,
                    "replay_ready_sessions_count": replay,
                    "completed_sessions_count": replay,
                    "days_since_last_activity": round(days_rest, 1),
                    "days_since_enrolled": float(replay * 6 + 4),
                    "failed_quiz_attempts_count": past_fails,
                    "total_quiz_attempts_count": replay + past_fails,
                    "best_failed_quiz_score_pct": None,
                    "uncompleted_sessions_with_early_pause_count": 0,
                    "started_uncompleted_sessions_count": 0,
                },
            }
        )

    # Nhóm B (16 ca: DRP-47..DRP-62): Học viên kẹt học thuật ngầm (vẫn đăng nhập gần đây 0.5-3.5 ngày nhưng trượt Quiz / xem dở video)
    for i in range(16):
        cid = 47 + i
        replay = 3 + (i % 4)
        comp = max(0, (i % 2))
        fail_cnt = 2 + (i % 3)
        fail_score = float(32 + (i % 7) * 5)  # 32% .. 62% (< 70%)
        early_pauses = 1 + (i % 3)
        high_flag = (replay - comp) >= 3 and fail_score <= 50.0
        extra.append(
            {
                "caseId": f"DRP-{cid:02d}",
                "scenarioGroup": "ACTIVE_STRUGGLER",
                "description": f"Học viên online {0.5 + (i % 4) * 0.8:.1f} ngày trước nhưng kẹt ở {comp}/{replay} buổi, trượt {fail_cnt} lần Quiz ({int(fail_score)}%), bỏ dở {early_pauses} video",
                "expectedAtRisk": True,
                "expectedRiskLevel": "HIGH" if high_flag else "MEDIUM",
                "features": {
                    "enrollment_id": f"3{cid:02d}",
                    "status": "ACTIVE",
                    "final_exam_passed": False,
                    "total_sessions_count": 6,
                    "replay_ready_sessions_count": replay,
                    "completed_sessions_count": comp,
                    "days_since_last_activity": round(0.5 + (i % 4) * 0.8, 1),
                    "days_since_enrolled": float(14 + i),
                    "failed_quiz_attempts_count": fail_cnt,
                    "total_quiz_attempts_count": comp + fail_cnt,
                    "best_failed_quiz_score_pct": fail_score,
                    "uncompleted_sessions_with_early_pause_count": min(replay - comp, early_pauses),
                    "started_uncompleted_sessions_count": max(1, min(replay - comp, early_pauses)),
                    "struggling_quiz_label": f"Buổi {comp + 1} ({int(fail_score)}%)",
                },
            }
        )

    # Nhóm C (14 ca: DRP-63..DRP-76): Học viên nguội dần / bỏ dở giữa chừng (Slow-Burn Disengagement)
    for i in range(14):
        cid = 63 + i
        replay = 4 + (i % 3)  # 4..6
        comp = 1 + (i % 2)    # 1..2
        inactive = 8.0 + i * 0.9  # 8.0 .. 19.7 ngày
        high_flag = inactive >= 12.0 or (replay - comp) >= 4
        extra.append(
            {
                "caseId": f"DRP-{cid:02d}",
                "scenarioGroup": "DISENGAGED_INACTIVE",
                "description": f"Học viên chững lại sau Buổi {comp}/{replay}, vắng mặt {inactive:.1f} ngày liên tiếp",
                "expectedAtRisk": True,
                "expectedRiskLevel": "HIGH" if high_flag else "MEDIUM",
                "features": {
                    "enrollment_id": f"3{cid:02d}",
                    "status": "ACTIVE",
                    "final_exam_passed": False,
                    "total_sessions_count": 6,
                    "replay_ready_sessions_count": replay,
                    "completed_sessions_count": comp,
                    "days_since_last_activity": round(inactive, 1),
                    "days_since_enrolled": float(22 + i),
                    "failed_quiz_attempts_count": i % 2,
                    "total_quiz_attempts_count": comp + (i % 2),
                    "best_failed_quiz_score_pct": 55.0 if (i % 2 == 1) else None,
                    "uncompleted_sessions_with_early_pause_count": 1 + (i % 2),
                    "started_uncompleted_sessions_count": 1 + (i % 2),
                },
            }
        )

    # Nhóm D (10 ca: DRP-77..DRP-86): Đợt học mới mở chưa khai giảng (`NEW_OPENING_COHORT`) + Học viên mới nhập học ân hạn (`NEW_ENROLLEE_GRACE`)
    for i in range(6):
        cid = 77 + i
        wait_days = 6.0 + i * 2.5  # Đăng ký sớm 6 .. 18.5 ngày trước ngày khai giảng
        extra.append(
            {
                "caseId": f"DRP-{cid:02d}",
                "scenarioGroup": "NEW_OPENING_COHORT",
                "description": f"Học viên đóng học phí giữ chỗ sớm {wait_days:.1f} ngày cho đợt học K02 sắp khai giảng (0 buổi REPLAY_READY)",
                "expectedAtRisk": False,
                "expectedRiskLevel": "LOW",
                "features": {
                    "enrollment_id": f"3{cid:02d}",
                    "status": "ACTIVE",
                    "final_exam_passed": False,
                    "total_sessions_count": 6,
                    "replay_ready_sessions_count": 0,
                    "completed_sessions_count": 0,
                    "days_since_last_activity": round(wait_days, 1),
                    "days_since_enrolled": round(wait_days, 1),
                    "failed_quiz_attempts_count": 0,
                    "total_quiz_attempts_count": 0,
                    "best_failed_quiz_score_pct": None,
                    "uncompleted_sessions_with_early_pause_count": 0,
                    "started_uncompleted_sessions_count": 0,
                },
            }
        )
    for i in range(4):
        cid = 83 + i
        enr_days = 0.5 + i * 0.7  # Mới ghi danh 0.5 .. 2.6 ngày vào lớp đã có 2-4 bản ghi
        extra.append(
            {
                "caseId": f"DRP-{cid:02d}",
                "scenarioGroup": "NEW_ENROLLEE_GRACE",
                "description": f"Học viên mới vào lớp {enr_days:.1f} ngày trước (trong thời gian ân hạn 72h), đang xem bài đầu tiên",
                "expectedAtRisk": False,
                "expectedRiskLevel": "LOW",
                "features": {
                    "enrollment_id": f"3{cid:02d}",
                    "status": "ACTIVE",
                    "final_exam_passed": False,
                    "total_sessions_count": 6,
                    "replay_ready_sessions_count": 2 + i,
                    "completed_sessions_count": 0,
                    "days_since_last_activity": round(enr_days * 0.5, 1),
                    "days_since_enrolled": round(enr_days, 1),
                    "failed_quiz_attempts_count": 0,
                    "total_quiz_attempts_count": 0,
                    "best_failed_quiz_score_pct": None,
                    "uncompleted_sessions_with_early_pause_count": 0,
                    "started_uncompleted_sessions_count": 1,
                },
            }
        )

    # Nhóm E (14 ca: DRP-87..DRP-100): Học viên theo tiến độ bình thường / hơi chậm nhẹ 1 buổi mới đăng (Ranh giới nhiễu thực tế)
    for i in range(14):
        cid = 87 + i
        if i < 10:
            # Đang theo kịp tiến độ (chỉ thiếu tối đa 1 buổi vừa mới đăng 1-3 ngày trước)
            replay = 3 + (i % 4)
            comp = replay - (1 if i % 2 == 0 else 0)
            extra.append(
                {
                    "caseId": f"DRP-{cid:02d}",
                    "scenarioGroup": "ON_TRACK_LEARNER",
                    "description": f"Học viên hoàn thành {comp}/{replay} buổi đúng nhịp, hoạt động {1.0 + (i % 3):.1f} ngày trước",
                    "expectedAtRisk": False,
                    "expectedRiskLevel": "LOW",
                    "features": {
                        "enrollment_id": f"3{cid:02d}",
                        "status": "ACTIVE",
                        "final_exam_passed": False,
                        "total_sessions_count": 6,
                        "replay_ready_sessions_count": replay,
                        "completed_sessions_count": comp,
                        "days_since_last_activity": float(1 + (i % 3)),
                        "days_since_enrolled": float(replay * 5 + 2),
                        "failed_quiz_attempts_count": 0,
                        "total_quiz_attempts_count": comp,
                        "best_failed_quiz_score_pct": None,
                        "uncompleted_sessions_with_early_pause_count": 0,
                        "started_uncompleted_sessions_count": 1 if comp < replay else 0,
                    },
                }
            )
        else:
            # Ca ranh giới khó (Borderline Ambiguous Cases): Mới trễ 2/5 buổi, trượt nhẹ 1 lần 66% (sát ngưỡng 70%), vừa học hôm qua
            extra.append(
                {
                    "caseId": f"DRP-{cid:02d}",
                    "scenarioGroup": "BORDERLINE_QUIZ_GAP",
                    "description": "Ca ranh giới: Học viên hoàn thành 3/5 buổi, vừa thử Quiz Buổi 4 đạt 65% (sát chuẩn 70%) hôm qua và đang ôn lại",
                    "expectedAtRisk": (i % 2 == 0),
                    "expectedRiskLevel": "MEDIUM" if (i % 2 == 0) else "LOW",
                    "features": {
                        "enrollment_id": f"3{cid:02d}",
                        "status": "ACTIVE",
                        "final_exam_passed": False,
                        "total_sessions_count": 6,
                        "replay_ready_sessions_count": 5,
                        "completed_sessions_count": 3,
                        "days_since_last_activity": 0.8 + (i - 10) * 0.9,
                        "days_since_enrolled": 23.0,
                        "failed_quiz_attempts_count": 1,
                        "total_quiz_attempts_count": 4,
                        "best_failed_quiz_score_pct": 65.0,
                        "uncompleted_sessions_with_early_pause_count": 0,
                        "started_uncompleted_sessions_count": 1,
                        "struggling_quiz_label": "Buổi 4 (65%)",
                    },
                }
            )

    full_100 = base_30 + extra
    assert len(full_100) == 100, f"Expected 100 total cases, got {len(full_100)}"
    DATASET_PATH.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in full_100) + "\n",
        encoding="utf-8",
    )
    print(f"[OK] Đã ghi {len(full_100)} quỹ đạo phân tầng vào {DATASET_PATH}")


if __name__ == "__main__":
    main()
