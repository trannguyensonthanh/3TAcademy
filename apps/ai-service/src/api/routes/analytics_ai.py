"""Router FastAPI cho Phân tích Hành vi Học tập & Dự báo Sớm Nguy cơ Bỏ học (`POST /api/v1/ai/analytics/dropout-risk`)."""

from __future__ import annotations

from typing import List, Optional
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from ...analytics.dropout_model import EnrollmentEngagementFeatures, evaluate_dropout_risk
from ...core.security import verify_internal_api_key

analytics_router = APIRouter(
    prefix="/api/v1/ai/analytics",
    tags=["Learning Analytics & Early-Warning AI"],
    dependencies=[Depends(verify_internal_api_key)],
)


class EnrollmentRiskItemInput(BaseModel):
    enrollmentId: str
    status: str = "ACTIVE"
    finalExamPassed: bool = False
    totalSessionsCount: int = Field(default=6, ge=1)
    replayReadySessionsCount: int = Field(default=0, ge=0)
    completedSessionsCount: int = Field(default=0, ge=0)
    daysSinceLastActivity: float = Field(default=0.0, ge=0.0)
    daysSinceEnrolled: float = Field(default=0.0, ge=0.0)
    failedQuizAttemptsCount: int = Field(default=0, ge=0)
    totalQuizAttemptsCount: int = Field(default=0, ge=0)
    bestFailedQuizScorePct: Optional[float] = None
    passScorePct: float = Field(default=70.0, ge=1.0, le=100.0)
    uncompletedSessionsWithEarlyPauseCount: int = Field(default=0, ge=0)
    startedUncompletedSessionsCount: int = Field(default=0, ge=0)
    strugglingQuizLabel: Optional[str] = None
    pausedVideoLabel: Optional[str] = None


class BatchDropoutRiskRequest(BaseModel):
    enrollments: List[EnrollmentRiskItemInput] = Field(default_factory=list, max_length=500)


@analytics_router.post("/dropout-risk")
async def score_enrollments_dropout_risk(req: BatchDropoutRiskRequest):
    """Chấm điểm nguy cơ bỏ học đa đặc trưng (`V1`) hàng loạt cho danh sách ghi danh."""
    results = []
    for item in req.enrollments:
        feat = EnrollmentEngagementFeatures(
            enrollment_id=item.enrollmentId,
            status=item.status,
            final_exam_passed=item.finalExamPassed,
            total_sessions_count=item.totalSessionsCount,
            replay_ready_sessions_count=item.replayReadySessionsCount,
            completed_sessions_count=item.completedSessionsCount,
            days_since_last_activity=item.daysSinceLastActivity,
            days_since_enrolled=item.daysSinceEnrolled,
            failed_quiz_attempts_count=item.failedQuizAttemptsCount,
            total_quiz_attempts_count=item.totalQuizAttemptsCount,
            best_failed_quiz_score_pct=item.bestFailedQuizScorePct,
            pass_score_pct=item.passScorePct,
            uncompleted_sessions_with_early_pause_count=item.uncompletedSessionsWithEarlyPauseCount,
            started_uncompleted_sessions_count=item.startedUncompletedSessionsCount,
            struggling_quiz_label=item.strugglingQuizLabel,
            paused_video_label=item.pausedVideoLabel,
        )
        results.append(evaluate_dropout_risk(feat, variant="v2"))

    active_variant = results[0].get("modelVariant", "V2") if results else "V2"
    return {
        "count": len(results),
        "model": f"LIGHTGBM_TREESHAP_EARLY_WARNING_{active_variant}",
        "predictions": results,
    }
