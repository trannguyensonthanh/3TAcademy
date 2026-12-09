"""Kiểm thử Hệ thống Khuyến nghị Khóa học Cá nhân hóa Lai 4 Thành phần & Bộ Đánh giá `V0 -> V1 -> V2`."""

import unittest

from evals.recommendation.runner import (
    build_canonical_catalog_candidates,
    run_recommendation_ablation,
)
from src.recommendation.engine import (
    InteractionEventInput,
    LearnerProfileInput,
    rank_courses_for_learner,
)


class CourseRecommendationEngineAndEvalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.catalog = build_canonical_catalog_candidates()

    def test_beginner_career_switcher_is_routed_to_foundation_without_prerequisite_violation(self) -> None:
        learner = LearnerProfileInput(
            fullName="Sinh viên Trái ngành",
            careerGoal="Em học Kinh tế trái ngành chưa biết lập trình, muốn trở thành Kỹ sư AI xây dựng Chatbot RAG",
            bio="Mới bắt đầu từ con số 0",
        )
        ranked = rank_courses_for_learner(learner, self.catalog, top_k=4, mode="v2")
        self.assertEqual(ranked[0]["slug"], "lap-trinh-python-sql-thuc-chien-cho-ky-su-du-lieu-ai")
        self.assertEqual(ranked[0]["recommendationStage"], "FOUNDATION_START")
        self.assertTrue(ranked[0]["prerequisiteStatus"]["satisfied"])

    def test_python_experienced_engineer_is_advanced_to_ai_rag_course(self) -> None:
        learner = LearnerProfileInput(
            fullName="Nguyễn Văn An",
            careerGoal="Trở thành AI Engineer chuyên sâu Hybrid RAG, pgvector HNSW và LLM Agents",
            bio="Đã nắm vững Python 3 và PostgreSQL",
            cvSkills=["Python", "PostgreSQL", "FastAPI"],
            completedCourseIds=[4],
        )
        ranked = rank_courses_for_learner(learner, self.catalog, top_k=3, mode="v2")
        self.assertEqual(ranked[0]["slug"], "ky-su-ai-thuc-chien-rag-agents-llmops")
        self.assertNotIn("lap-trinh-python-sql-thuc-chien-cho-ky-su-du-lieu-ai", [r["slug"] for r in ranked])

    def test_cold_start_learner_adapts_immediately_to_search_and_view_interactions(self) -> None:
        learner = LearnerProfileInput(
            fullName="Người dùng mới",
            careerGoal="",
            bio="Biết Python và SQL",
            cvSkills=["Python", "SQL"],
            interactions=[
                InteractionEventInput(
                    interactionType="SEARCH_QUERY",
                    queryText="Apache Kafka Spark streaming lakehouse",
                    weight=1.4,
                    ageHours=1.0,
                )
            ],
        )
        ranked = rank_courses_for_learner(learner, self.catalog, top_k=3, mode="v2")
        self.assertEqual(ranked[0]["slug"], "ky-su-du-lieu-hien-dai-streaming-kafka-pyspark-lakehouse")

    def test_recommendation_ablation_v2_outperforms_v0_and_v1_with_zero_prereq_violation(self) -> None:
        report = run_recommendation_ablation()
        v0 = report["variants"]["v0"]["metrics"]
        v1 = report["variants"]["v1"]["metrics"]
        v2 = report["variants"]["v2"]["metrics"]

        self.assertGreater(v2["hitRateAt1"], v0["hitRateAt1"])
        self.assertGreater(v2["hitRateAt1"], v1["hitRateAt1"])
        self.assertGreater(v2["ndcgAt3"], v1["ndcgAt3"])
        self.assertEqual(v2["prerequisiteViolationRate"], 0.0)


if __name__ == "__main__":
    unittest.main()
