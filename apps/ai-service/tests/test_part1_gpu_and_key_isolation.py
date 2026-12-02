"""Unit tests cho Phần 1: GPU CUDA Provider, Trọng số YOLO11/MediaPipe Tasks, Cô lập Key Gemini & TTL Cache."""

import asyncio
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
import numpy as np

from src.core.config import (
    get_gemini_domain_key_status,
    reset_domain_rr_counters,
    resolve_domain_gemini_key,
    resolve_domain_gemini_key_candidates,
    settings,
)
from src.core.llm_gateway import LLMGateway
from src.core.model_registry import (
    FACE_LANDMARKER_TASK_PATH,
    YOLO11M_ONNX_PATH,
    YOLO11S_ONNX_PATH,
    YOLOV8N_ONNX_PATH,
    get_models_registry_status,
    get_proctor_yolo_path,
    has_mediapipe_face_landmarker,
    resolve_compute_device,
    resolve_onnx_providers,
)


class Part1InfrastructureAndIsolationTests(unittest.TestCase):
    def test_domain_gemini_key_isolation_and_fallback(self) -> None:
        reset_domain_rr_counters()
        with patch.object(settings, "GEMINI_API_KEY", "AIzaSyDefaultMasterKey1234567890"), patch.object(
            settings, "GEMINI_API_KEY_RAG", "AIzaSyRagIsolatedKey123456789012"
        ), patch.object(settings, "GEMINI_API_KEY_ADVISOR", ""), patch.object(
            settings, "GEMINI_API_KEY_CAREER", ""
        ), patch.object(settings, "GEMINI_API_KEY_PROCTOR", "AIzaSyProctorIsolatedKey12345678"), patch.object(
            settings, "GEMINI_API_KEYS_POOL", ""
        ):
            self.assertEqual(resolve_domain_gemini_key("rag"), "AIzaSyRagIsolatedKey123456789012")
            self.assertEqual(resolve_domain_gemini_key("tutor"), "AIzaSyRagIsolatedKey123456789012")
            # Career không cấu hình key riêng -> tự động rơi về GEMINI_API_KEY gốc
            self.assertEqual(resolve_domain_gemini_key("career"), "AIzaSyDefaultMasterKey1234567890")
            self.assertEqual(resolve_domain_gemini_key("proctor"), "AIzaSyProctorIsolatedKey12345678")

            st = get_gemini_domain_key_status()
            self.assertTrue(st["isolatedRagKey"])
            self.assertFalse(st["isolatedCareerKey"])
            self.assertTrue(st["isolatedProctorKey"])
            self.assertTrue(st["career"])

    def test_multi_key_round_robin_cooldown_failover_and_groq_fallback(self) -> None:
        reset_domain_rr_counters()
        LLMGateway.clear_cache()

        k1 = "AIzaSyPoolKeyOne0000000000000001"
        k2 = "AIzaSyPoolKeyTwo0000000000000002"
        k3 = "AIzaSyPoolKeyThree00000000000003"
        groq_k = "gsk_TestGroqKeyValid0000000000000000000099"

        with patch.object(settings, "GEMINI_API_KEY", k1), patch.object(
            settings, "GEMINI_API_KEY_RAG", f"{k1},{k2}"
        ), patch.object(settings, "GEMINI_API_KEY_ADVISOR", k3), patch.object(
            settings, "GEMINI_API_KEY_CAREER", ""
        ), patch.object(settings, "GEMINI_API_KEY_PROCTOR", ""), patch.object(
            settings, "GEMINI_API_KEYS_POOL", f"{k1},{k2},{k3}"
        ), patch.object(settings, "GROQ_API_KEY", groq_k):
            # 1) Kiểm tra xoay vòng Round-Robin trên miền Tutor (k1 -> k2 -> k1) và mượn chéo k3 ở cuối danh sách
            cands_1 = resolve_domain_gemini_key_candidates("tutor")
            cands_2 = resolve_domain_gemini_key_candidates("tutor")
            self.assertEqual(cands_1[0], k1)
            self.assertEqual(cands_2[0], k2)
            self.assertIn(k3, cands_1)
            self.assertEqual(resolve_domain_gemini_key("advisor"), k3)

            # 2) Khi k1 trả về HTTP 429 -> tự động đánh dấu Cooldown k1 và thành công ngay trên k2
            resp_429 = MagicMock()
            resp_429.status_code = 429
            resp_429.text = "Quota exceeded for metric GenerateRequestsPerMinute"

            resp_200 = MagicMock()
            resp_200.status_code = 200
            resp_200.raise_for_status = MagicMock()
            resp_200.json.return_value = {
                "candidates": [{"content": {"parts": [{"text": "Phản hồi từ khóa dự phòng K2"}]}}]
            }

            mock_client = MagicMock()
            mock_client.post = AsyncMock(side_effect=[resp_429, resp_200])

            async def _run_key_failover() -> None:
                reset_domain_rr_counters()
                with patch("src.core.llm_gateway.get_http_client", return_value=mock_client):
                    txt = await LLMGateway.generate_text(
                        prompt="Giải thích RRF k=60",
                        domain="tutor",
                        use_cache=False,
                    )
                    self.assertEqual(txt, "Phản hồi từ khóa dự phòng K2")
                    self.assertEqual(mock_client.post.call_count, 2)
                    first_headers = mock_client.post.call_args_list[0].kwargs["headers"]
                    second_headers = mock_client.post.call_args_list[1].kwargs["headers"]
                    self.assertNotEqual(first_headers["x-goog-api-key"], second_headers["x-goog-api-key"])

            asyncio.run(_run_key_failover())

            # 3) Khi toàn bộ 4 lượt Gemini đều chạm 429 -> tự động chuyển mượt sang Groq LPU (cả Text & JSON)
            LLMGateway.clear_cache()
            groq_json_resp = MagicMock()
            groq_json_resp.status_code = 200
            groq_json_resp.raise_for_status = MagicMock()
            groq_json_resp.json.return_value = {
                "choices": [{"message": {"content": '{"overallFitScore": 84, "passedGate": true}'}}]
            }
            mock_client_groq = MagicMock()
            mock_client_groq.post = AsyncMock(
                side_effect=[resp_429, resp_429, resp_429, resp_429, groq_json_resp]
            )

            async def _run_groq_fallback() -> None:
                with patch("src.core.llm_gateway.get_http_client", return_value=mock_client_groq):
                    parsed = await LLMGateway.generate_structured_json(
                        prompt="Đối sánh CV với JD AI Engineer",
                        system_instruction="Phân tích chuyên môn",
                        domain="career",
                        use_cache=False,
                    )
                    self.assertEqual(parsed["overallFitScore"], 84)
                    self.assertTrue(parsed["passedGate"])
                    groq_call_url = mock_client_groq.post.call_args_list[-1].args[0]
                    self.assertIn("api.groq.com", groq_call_url)
                    health = LLMGateway.get_pool_health()
                    self.assertGreaterEqual(health["groqFallbackHits"], 1)

            asyncio.run(_run_groq_fallback())
            LLMGateway.clear_cache()

    def test_llm_gateway_ttl_cache_deduplicates_identical_calls_and_protects_dict_mutation(self) -> None:
        LLMGateway.clear_cache()

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.raise_for_status = MagicMock()
        mock_resp.json.return_value = {
            "candidates": [
                {
                    "content": {
                        "parts": [{"text": '{"score": 91, "items": ["FastAPI", "pgvector"]}'}]
                    }
                }
            ]
        }
        mock_client = MagicMock()
        mock_client.post = AsyncMock(return_value=mock_resp)

        async def _run() -> None:
            with patch.object(settings, "GEMINI_API_KEY_CAREER", "AIzaSyCareerTestKey1234567890123"), patch(
                "src.core.llm_gateway.get_http_client", return_value=mock_client
            ):
                res1 = await LLMGateway.generate_structured_json(
                    prompt="Đánh giá CV mẫu",
                    system_instruction="Trả JSON",
                    domain="career",
                )
                self.assertEqual(res1["score"], 91)
                # Thử thay đổi dict kết quả bên ngoài -> bản lưu trong Cache không được bị hỏng
                res1["items"].append("MUTATED")

                res2 = await LLMGateway.generate_structured_json(
                    prompt="Đánh giá CV mẫu",
                    system_instruction="Trả JSON",
                    domain="career",
                )
                self.assertEqual(res2["items"], ["FastAPI", "pgvector"])
                # HTTP post chỉ gọi đúng 1 lần duy nhất nhờ TTL Cache!
                self.assertEqual(mock_client.post.call_count, 1)

                stats = LLMGateway.get_cache_stats()
                self.assertEqual(stats["hits"], 1)
                self.assertEqual(stats["misses"], 1)

        asyncio.run(_run())
        LLMGateway.clear_cache()

    def test_proctor_yolo_auto_device_selection_and_weights_presence(self) -> None:
        self.assertTrue(YOLOV8N_ONNX_PATH.exists())
        self.assertTrue(YOLO11S_ONNX_PATH.exists())
        self.assertTrue(YOLO11M_ONNX_PATH.exists())
        self.assertTrue(FACE_LANDMARKER_TASK_PATH.exists())
        self.assertTrue(has_mediapipe_face_landmarker())

        with patch.object(settings, "PROCTOR_YOLO_MODEL", "auto"):
            cuda_path = get_proctor_yolo_path(preferred_device="cuda")
            cpu_path = get_proctor_yolo_path(preferred_device="cpu")
            # Khi ép CPU dự phòng -> chọn yolo11s.onnx thay vì yolo11m.onnx nặng 68 GFLOPs
            self.assertEqual(cpu_path.name, "yolo11s.onnx")
            if resolve_compute_device("cuda") == "cuda":
                self.assertEqual(cuda_path.name, "yolo11m.onnx")

    def test_onnxruntime_session_executes_yolo11m_cleanly(self) -> None:
        import onnxruntime as ort

        providers = resolve_onnx_providers()
        sess = ort.InferenceSession(str(YOLO11M_ONNX_PATH), providers=providers)
        if resolve_compute_device() == "cuda":
            self.assertEqual(sess.get_providers()[0], "CUDAExecutionProvider")
        dummy = np.zeros((1, 3, 640, 640), dtype=np.float32)
        out = sess.run(None, {sess.get_inputs()[0].name: dummy})
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0].shape[1], 84)

        reg = get_models_registry_status()
        self.assertTrue(reg["weights"]["mediapipe_face_landmarker_task"]["present"])
        self.assertTrue(reg["weights"]["yolo_prohibited_objects_onnx"]["variants"]["yolo11m.onnx"]["present"])


if __name__ == "__main__":
    unittest.main()
