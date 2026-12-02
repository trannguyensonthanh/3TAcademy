"""Kiểm thử toàn diện cho Phần 2 Career AI: PDF 2 cột + SHA-256 Cache + Multimodal Scan Fallback + Rubric Công bằng & `evals.career`."""

import asyncio
import base64
import unittest
from unittest.mock import AsyncMock, patch

from evals.career.runner import (
    build_synthetic_two_column_cv_pdf,
    run_career_ablation_eval,
)
from src.api.routes.career_ai import (
    EvaluateInterviewTurnRequest,
    ParseCvRequest,
    ScreenCvRequest,
    evaluate_interview_turn,
    parse_cv_endpoint,
    round1_cv_defense,
)


class CareerPipelineAndEvalTests(unittest.TestCase):
    def test_two_column_pdf_zero_fabrication_and_sha256_cache(self) -> None:
        pdf_bytes = build_synthetic_two_column_cv_pdf()
        pdf_b64 = base64.b64encode(pdf_bytes).decode("ascii")

        # Giả lập LLM cố tình bịa thêm Kubernetes & Rust vốn KHÔNG có trong PDF gốc
        mock_llm_cv = {
            "fullName": "TRAN MINH QUAN",
            "headline": "AI & Backend Engineer",
            "skills": ["Python", "FastAPI", "pgvector", "Kubernetes", "Rust"],
            "projects": [
                {
                    "id": "p1",
                    "name": "Enterprise Hybrid RAG Copilot",
                    "role": "Developer",
                    "period": "2025 - 2026",
                    "techStack": "Python, pgvector",
                    "highlights": ["Reduced P95 latency to 140ms"],
                }
            ],
        }

        async def _run() -> None:
            mock_fn = AsyncMock(return_value=mock_llm_cv)
            with patch("src.core.llm_gateway.LLMGateway.generate_structured_json", new=mock_fn):
                first = await parse_cv_endpoint(ParseCvRequest(pdfBase64=pdf_b64))
                self.assertFalse(first["cacheHit"])
                self.assertEqual(first["layoutMeta"]["mode"], "PYMUPDF_2COL_BLOCKS")
                self.assertIn("Python", first["skills"])
                self.assertIn("pgvector", first["skills"])
                # Zero-Fabrication bắt buộc lọc sạch Kubernetes & Rust!
                self.assertNotIn("Kubernetes", first["skills"])
                self.assertNotIn("Rust", first["skills"])
                self.assertEqual(mock_fn.await_count, 1)

                # Lần tải thứ 2 cùng file PDF phải trúng SHA-256 Cache (0 request LLM mới!)
                second = await parse_cv_endpoint(ParseCvRequest(pdfBase64=pdf_b64))
                self.assertTrue(second["cacheHit"])
                self.assertEqual(mock_fn.await_count, 1)

        asyncio.run(_run())

    def test_scanned_blank_pdf_escalates_to_multimodal_vision_tier2(self) -> None:
        try:
            import pymupdf as pdf_engine  # type: ignore[import-not-found]
        except ImportError:
            import fitz as pdf_engine  # type: ignore[import-not-found]

        doc = pdf_engine.open()
        doc.new_page(width=595, height=842)  # Trang PDF rỗng không có lớp chữ (< 80 ký tự)
        scanned_b64 = base64.b64encode(doc.tobytes()).decode("ascii")
        doc.close()

        mock_mm_res = {
            "fullName": "Lê Thu Trang",
            "headline": "Data Engineer",
            "extractedRawText": "Lê Thu Trang - Data Engineer. Kỹ năng: Python, PySpark, SQL, Airflow.",
            "skills": ["Python", "PySpark", "SQL", "TerraformHallucinated"],
            "projects": [],
        }

        async def _run() -> None:
            with patch(
                "src.core.llm_gateway.LLMGateway.generate_multimodal_json",
                new=AsyncMock(return_value=mock_mm_res),
            ):
                res = await parse_cv_endpoint(ParseCvRequest(pdfBase64=scanned_b64))
                self.assertEqual(res["analysisEngine"], "GEMINI_MULTIMODAL_PDF_VISION")
                self.assertIn("PySpark", res["skills"])
                self.assertNotIn("TerraformHallucinated", res["skills"])

        asyncio.run(_run())

    def test_empty_cv_gate_and_adaptive_turn2_followup(self) -> None:
        async def _run() -> None:
            empty_screen = await round1_cv_defense(
                ScreenCvRequest(
                    cv_parsed_data={"skills": [], "projects": [], "workExperience": []},
                    target_level="FRESHER",
                    target_role="Backend Engineer",
                    jd_raw_text="Yêu cầu Python, FastAPI, PostgreSQL, Redis.",
                )
            )
            self.assertFalse(empty_screen["passedGate"])
            self.assertFalse(empty_screen["hasMinimumCvContent"])
            self.assertEqual(empty_screen["matchScore"], 0)

            with patch(
                "src.core.llm_gateway.LLMGateway.generate_structured_json",
                new=AsyncMock(side_effect=RuntimeError("Offline")),
            ):
                t1_eval = await evaluate_interview_turn(
                    EvaluateInterviewTurnRequest(
                        question="Trong dự án chính bạn giải quyết điểm nghẽn nào?",
                        transcriptAnswer="Em dùng Redis Cache lưu kết quả tìm kiếm kèm TTL 5 phút để giảm tải cho PostgreSQL ạ.",
                        durationSeconds=16.0,
                        turnIndex=0,
                        plannedQuestions=[
                            {"turnIndex": 0, "questionText": "Q1"},
                            {"turnIndex": 1, "questionText": "Fallback Q2"},
                        ],
                    )
                )
                self.assertIn("Cache Stampede", t1_eval["nextQuestionText"])

        asyncio.run(_run())

    def test_full_career_v0_vs_v1_ablation_suite(self) -> None:
        report = asyncio.run(run_career_ablation_eval(test_live_tts=False))

        self.assertTrue(report["cvPdfParsing"]["twoColumnDetected"])
        self.assertEqual(report["cvPdfParsing"]["sixBlockExtractionRecall"], 1.0)
        self.assertEqual(report["cvPdfParsing"]["v1"]["hallucinatedSkillLeakRate"], 0.0)
        self.assertEqual(report["cvPdfParsing"]["v1"]["skillRecall"], 1.0)

        self.assertEqual(report["interviewRubric"]["v1"]["pairwiseWinRate"], 1.0)
        self.assertEqual(report["interviewRubric"]["v1"]["bullshitCapComplianceRate"], 1.0)
        self.assertEqual(report["interviewRubric"]["honestyClassificationAccuracy"], 1.0)
        self.assertGreater(
            report["interviewRubric"]["v1"]["meanScoreMargin"],
            report["interviewRubric"]["v0"]["meanScoreMargin"] + 30.0,
        )
        self.assertEqual(report["voiceAndPersona"]["techPronunciationNormalizationAccuracy"], 1.0)
        self.assertTrue(report["voiceAndPersona"]["antiFlatteryStripPass"])

    def test_jd_structured_meta_3_tier_mobile_vs_ai_gate_and_clarification_action(self) -> None:
        from src.career.interview_engine import extract_jd_structured_meta

        fpt_mobile_jd = (
            "FPT SOFTWARE · BẢN MÔ TẢ CÔNG VIỆC (JOB DESCRIPTION)\n"
            "Fresher Mobile Developer (Android / iOS)\n"
            "Công ty TNHH Phần mềm FPT (FPT Software)\n"
            "Cấp bậc: Fresher (0 – 1 năm kinh nghiệm)\n"
            "3.1. Yêu cầu nền tảng chung: OOP, Git, RESTful API, JSON.\n"
            "3.2. Yêu cầu chuyên môn — Nhánh Android (chọn 1 trong 2 nhánh): Kotlin, Android SDK, Jetpack Compose.\n"
            "3.3. Yêu cầu chuyên môn — Nhánh iOS (chọn 1 trong 2 nhánh): Swift, UIKit, SwiftUI.\n"
            "3.4. Điểm cộng ưu tiên (Không bắt buộc): Flutter, Firebase."
        )
        meta_fpt = extract_jd_structured_meta(fpt_mobile_jd, "JD_FPT_Mobile.pdf")
        self.assertEqual(meta_fpt["companyName"], "FPT Software")
        self.assertIn("Fresher Mobile Developer", meta_fpt["roleTitle"])
        self.assertEqual(meta_fpt["detectedLevel"], "FRESHER")
        self.assertEqual(meta_fpt["interviewerPersona"]["domainFamily"], "MOBILE")

        template_ai_jd = (
            "BẢN MÔ TẢ CÔNG VIỆC (JOB DESCRIPTION)\n"
            "AI Engineer (Kỹ sư Trí tuệ nhân tạo)\n"
            "[Tên công ty / Đơn vị tuyển dụng] — Bộ phận Nghiên cứu & Phát triển AI\n"
            "3.1. Kiến thức nền tảng: Python, PyTorch, Computer Vision, FastAPI, Docker, SQL.\n"
            "3.2. Điểm cộng ưu tiên (Không bắt buộc): MLOps, Kubeflow, LoRA."
        )
        meta_ai = extract_jd_structured_meta(template_ai_jd, "Mo_ta_AI_Engineer.pdf")
        self.assertEqual(meta_ai["companyName"], "Doanh nghiệp tuyển dụng")
        self.assertIn("AI Engineer", meta_ai["roleTitle"])

        ai_candidate_cv = {
            "skills": ["Python", "PyTorch", "OpenCV", "FastAPI", "Docker", "SQL", "Git"],
            "projects": [
                {
                    "name": "LPRNet_ResTran License Plate Recognition",
                    "techStack": "Python, PyTorch, OpenCV, FastAPI",
                    "highlights": ["Achieved 94.2% F1 score at 28ms latency"],
                }
            ],
            "education": [{"school": "ĐH CNTT", "degree": "Khoa học Máy tính"}],
        }

        async def _run() -> None:
            with patch(
                "src.core.llm_gateway.LLMGateway.generate_structured_json",
                new=AsyncMock(side_effect=RuntimeError("Offline deterministic test")),
            ):
                mobile_res = await round1_cv_defense(
                    ScreenCvRequest(
                        cv_parsed_data=ai_candidate_cv,
                        target_level="FRESHER",
                        target_role="Fresher Mobile Developer",
                        jd_raw_text=fpt_mobile_jd,
                    )
                )
                self.assertFalse(mobile_res["passedGate"])
                self.assertEqual(mobile_res["gateStatus"], "DOMAIN_MISMATCH_BLOCKED")
                self.assertLessEqual(mobile_res["matchScore"], 34)
                self.assertEqual(mobile_res["detectedCompanyName"], "FPT Software")

                ai_res = await round1_cv_defense(
                    ScreenCvRequest(
                        cv_parsed_data=ai_candidate_cv,
                        target_level="FRESHER",
                        target_role="AI Engineer",
                        jd_raw_text=template_ai_jd,
                    )
                )
                self.assertTrue(ai_res["passedGate"])
                self.assertEqual(ai_res["gateStatus"], "PASS")
                self.assertGreaterEqual(ai_res["matchScore"], 68)

                clarify_res = await evaluate_interview_turn(
                    EvaluateInterviewTurnRequest(
                        question="Em xử lý bất đồng bộ trong FastAPI như thế nào?",
                        transcriptAnswer="Dạ anh giải thích rõ hơn ý câu hỏi giúp em ạ",
                        turnAction="ASK_CLARIFICATION",
                        turnIndex=1,
                    )
                )
                self.assertEqual(clarify_res["nextAction"], "CLARIFY_SAME_TURN")

        asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
