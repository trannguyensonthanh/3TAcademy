"""Module Hệ thống Khuyến nghị Khóa học Cá nhân hóa Đa Tín hiệu (`src/recommendation`)."""

from .engine import (
    CourseCandidate,
    CourseSkillSpec,
    InteractionEventInput,
    LearnerProfileInput,
    RecommendationMode,
    rank_courses_for_learner,
)

__all__ = [
    "CourseCandidate",
    "CourseSkillSpec",
    "InteractionEventInput",
    "LearnerProfileInput",
    "RecommendationMode",
    "rank_courses_for_learner",
]
