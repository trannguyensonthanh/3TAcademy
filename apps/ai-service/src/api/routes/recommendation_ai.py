"""Router nội bộ cho Hệ thống Khuyến nghị Khóa học Cá nhân hóa (`POST /api/v1/ai/recommendations/courses`)."""

from typing import List
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from ...core.security import verify_internal_api_key
from ...rag.embedder import get_active_embedding_model_name
from ...recommendation.engine import (
    CourseCandidate,
    LearnerProfileInput,
    RecommendationMode,
    rank_courses_for_learner,
)

recommendation_router = APIRouter(
    prefix="/api/v1/ai/recommendations",
    tags=["Course Recommendation AI"],
    dependencies=[Depends(verify_internal_api_key)],
)


class CourseRecommendationRequest(BaseModel):
    learner: LearnerProfileInput
    courses: List[CourseCandidate] = Field(default_factory=list)
    topK: int = Field(default=4, ge=1, le=12)
    mode: RecommendationMode = "v2"
    excludeEnrolled: bool = True


@recommendation_router.post("/courses")
async def recommend_courses_endpoint(req: CourseRecommendationRequest):
    ranked = rank_courses_for_learner(
        learner=req.learner,
        courses=req.courses,
        top_k=req.topK,
        mode=req.mode,
        exclude_enrolled=req.excludeEnrolled,
    )
    return {
        "mode": req.mode,
        "embeddingModel": get_active_embedding_model_name(),
        "recommendations": ranked,
    }
