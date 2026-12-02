"""Unit tests cho Faster-Whisper ASR (`V0 vs V1`), `evals.asr` metrics và `career_ai.py` (Gemini Structured JSON + Fallback)."""

import asyncio
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
import wave
import numpy as np

from evals.asr.metrics import (
    compute_cer,
    compute_technical_term_recall,
    compute_wer,
)
from evals.asr.runner import ensure_asr_smoke_dataset, evaluate_asr_variant
from evals.asr.schema import load_asr_manifest
from src.api.routes.career_ai import (
    EvaluateInterviewTurnRequest,
    ParseCvRequest,
    ScreenCvRequest,
    evaluate_interview_turn,
    parse_cv_endpoint,
    round1_cv_defense,
)
from src.live_copilot.asr_whisper import (
    analyze_acoustic_vad,
    build_webvtt_from_segments,
    format_vtt_timestamp,
    parse_webvtt_file,
)


class AsrAndCareerAiTests(unittest.TestCase):
    def test_wer_cer_and_technical_term_recall_exact_math(self) -> None:
        ref = "Stage 1 hybrid search combines pgvector HNSW with FastAPI"
        hyp_bad = "Stage 1 hybrid search combines vector H NSW with Fast API"
        hyp_good = "Stage 1 hybrid search combines pgvector HNSW with FastAPI."

        wer_bad = compute_wer(ref, hyp_bad)
        wer_good = compute_wer(ref, hyp_good)
        self.assertEqual(wer_good["wer"], 0.0)
        self.assertGreater(wer_bad["wer"], 0.30)

        cer_good = compute_cer(ref, hyp_good)
        self.assertEqual(cer_good["cer"], 0.0)

        terms = ["pgvector", "HNSW", "FastAPI"]
        rec_bad = compute_technical_term_recall(hyp_bad, terms)
        rec_good = compute_technical_term_recall(hyp_good, terms)
        self.assertEqual(rec_bad["recall"], 0.0)
        self.assertEqual(rec_good["recall"], 1.0)

    def test_acoustic_vad_and_webvtt_roundtrip(self) -> None:
        self.assertEqual(format_vtt_timestamp(65.42), "00:01:05.420")
        segs = [{"startSec": 1.5, "endSec": 4.25, "text": "Kiến trúc Hybrid RAG pgvector"}]
        vtt_str = build_webvtt_from_segments(segs)

        with tempfile.TemporaryDirectory() as td:
            vtt_path = Path(td) / "sub.vtt"
            vtt_path.write_text(vtt_str, encoding="utf-8")
            parsed = parse_webvtt_file(vtt_path)
            self.assertEqual(len(parsed), 1)
            self.assertAlmostEqual(parsed[0]["startSec"], 1.5)
            self.assertEqual(parsed[0]["text"], "Kiến trúc Hybrid RAG pgvector")

            # Tạo file WAV 3 giây (1s lặng + 1s sóng sin tiếng nói 440Hz + 1s lặng) kiểm chứng Acoustic VAD
            sr = 16000
            silence = np.zeros(sr, dtype=np.float32)
            t = np.linspace(0.0, 1.0, sr, endpoint=False)
            tone = (0.4 * np.sin(2.0 * np.pi * 440.0 * t)).astype(np.float32)
            full_wave = np.concatenate([silence, tone, silence])
            pcm_i16 = (full_wave * 32767.0).astype(np.int16)

            wav_path = Path(td) / "vad_test.wav"
            with wave.open(str(wav_path), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(pcm_i16.tobytes())

            vad = analyze_acoustic_vad(wav_path)
            self.assertAlmostEqual(vad["durationSec"], 3.0, delta=0.05)
            self.assertEqual(vad["voicedIntervalsCount"], 1)
            self.assertAlmostEqual(vad["voicedIntervals"][0][0], 1.0, delta=0.1)
            self.assertAlmostEqual(vad["voicedIntervals"][0][1], 2.0, delta=0.1)

    def test_career_ai_gemini_structured_json_and_offline_fallback(self) -> None:
        sample_cv_text = (
            "Nguyễn Minh Quân - AI & Backend Engineer\n"
            "SĐT: 0912345678 | https://github.com/minhquan-ai | https://linkedin.com/in/minhquan\n"
            "Kỹ năng: Python, FastAPI, PostgreSQL, pgvector, LangGraph, Docker\n"
            "Dự án\n"
            "Hệ thống Hybrid RAG Doanh nghiệp\n"
            "- Tối ưu HNSW và Cross-Encoder giảm P95 xuống 180ms.\n"
        )

        async def _run() -> None:
            # 1. Nhánh Offline Deterministic + Neural 1024d Fallback (khi không có LLM key)
            with patch(
                "src.core.llm_gateway.LLMGateway.generate_structured_json",
                new=AsyncMock(side_effect=RuntimeError("Offline")),
            ):
                parsed_det = await parse_cv_endpoint(ParseCvRequest(rawText=sample_cv_text))
                self.assertEqual(parsed_det["analysisEngine"], "DETERMINISTIC_SECTION_PARSER")
                self.assertEqual(parsed_det["phone"], "0912345678")
                self.assertEqual(parsed_det["githubUrl"], "https://github.com/minhquan-ai")
                self.assertGreaterEqual(len(parsed_det["projects"]), 1)

                screen_det = await round1_cv_defense(
                    ScreenCvRequest(
                        cv_parsed_data=parsed_det,
                        target_level="JUNIOR",
                        target_role="AI Engineer",
                        jd_raw_text="Yêu cầu Python, FastAPI, pgvector, LangGraph và Apache Kafka.",
                    )
                )
                self.assertEqual(screen_det["analysisEngine"], "QUANTITATIVE_NEURAL_IDF")
                self.assertGreaterEqual(screen_det["matchScore"], 55)
                self.assertTrue(any("KAFKA" in s.upper() or "DATA_PIPELINE" in s for s in screen_det["missingSkills"]))

            # 2. Nhánh Gemini Structured JSON
            mock_cv_json = {
                "headline": "Junior AI & RAG Engineer",
                "careerObjective": "Xây dựng hệ thống AI Production chịu tải cao",
                "skills": ["LangGraph", "ONNX Runtime"],
                "projects": [
                    {
                        "id": "p1",
                        "name": "Enterprise Hybrid RAG",
                        "role": "AI Engineer",
                        "period": "2026",
                        "techStack": "FastAPI, pgvector",
                        "highlights": ["Đạt MRR@5 = 1.0"],
                    }
                ],
                "phone": "0912345678",
                "githubUrl": "https://github.com/minhquan-ai",
                "linkedinUrl": "https://linkedin.com/in/minhquan",
            }
            with patch(
                "src.core.llm_gateway.LLMGateway.generate_structured_json",
                new=AsyncMock(return_value=mock_cv_json),
            ):
                parsed_llm = await parse_cv_endpoint(ParseCvRequest(rawText=sample_cv_text))
                self.assertEqual(parsed_llm["analysisEngine"], "GEMINI_STRUCTURED_JSON")
                self.assertEqual(parsed_llm["headline"], "Junior AI & RAG Engineer")
                self.assertIn("ONNX Runtime", parsed_llm["skills"])

            mock_turn_json = {
                "technicalScore": 90.0,
                "starStructureScore": 86.0,
                "feedbackVi": "Giải thích rất chuẩn cơ chế SELECT FOR UPDATE và dẫn chứng độ trễ P95 rõ ràng.",
            }
            with patch(
                "src.core.llm_gateway.LLMGateway.generate_structured_json",
                new=AsyncMock(return_value=mock_turn_json),
            ):
                turn_res = await evaluate_interview_turn(
                    EvaluateInterviewTurnRequest(
                        question="Làm sao chống xử lý trùng webhook thanh toán?",
                        transcriptAnswer="Em triển khai khóa duy nhất gateway_txn_id kết hợp SELECT FOR UPDATE trong PostgreSQL giúp giảm lỗi trùng về 0% ở mức tải 200 RPS.",
                        durationSeconds=12.0,
                        expectedKeywords=["gateway_txn_id", "SELECT FOR UPDATE"],
                    )
                )
                self.assertEqual(turn_res["analysisEngine"], "GEMINI_STRUCTURED_RUBRIC")
                self.assertEqual(turn_res["technicalScore"], 90.0)
                self.assertGreater(turn_res["overallScore"], 82.0)

        asyncio.run(_run())

    def test_faster_whisper_v0_vs_v1_real_audio_ablation(self) -> None:
        manifest_path = ensure_asr_smoke_dataset()
        samples = load_asr_manifest(manifest_path)
        self.assertEqual(len(samples), 5)

        async def _run() -> None:
            # Kiểm chứng nhanh trên 2 clip chứa nhiều từ viết tắt kỹ thuật (pgvector, HNSW, FastAPI, PySpark, ThreadPoolExecutor)
            subset = [samples[0], samples[3]]
            v0 = await evaluate_asr_variant(subset, base_dir=manifest_path.parent, variant="v0")
            v1 = await evaluate_asr_variant(subset, base_dir=manifest_path.parent, variant="v1")

            self.assertTrue(v1["engineUsed"].startswith("FASTER_WHISPER_"))
            self.assertLess(v1["realTimeFactorRtf"], 1.0)
            self.assertLessEqual(v1["corpusWer"], v0["corpusWer"])
            self.assertGreater(v1["technicalTermRecall"], v0["technicalTermRecall"])

        asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
