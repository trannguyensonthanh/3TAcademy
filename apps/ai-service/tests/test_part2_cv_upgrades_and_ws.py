"""Unit & WebSocket integration tests cho Phần 2:
- Server MediaPipe 478 + Iris + EAR (`detector.py`)
- Đối chiếu lớp lành tính COCO (`41: cup`, `39: bottle`) triệt tiêu báo giả điện thoại (`0 ms`)
- Theo dõi quỹ đạo liên tục `Continuous Track-ID` + Chống đánh tráo vật thể dưới gầm bàn (`Trojan Object Swap`)
- Khiên bảo vệ Quota Gemini VLM (cấm `NO_FACE`/`MULTI_FACE`/`LOOK_AWAY`, miễn gọi khi `conf >= 0.78`, khóa trần 3 lần/ca)
- Kênh WebSocket nhị phân thời gian thực `WS /api/v1/ai/proctoring/ws-stream` (`V2B`).
"""

import asyncio
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
import cv2
from fastapi.testclient import TestClient
import numpy as np

from src.core.config import settings
from src.main import app
from src.proctoring_cv.detector import (
    apply_coco_benign_drinkware_veto,
    compute_ear_from_landmarks,
    compute_iris_ratio_x_from_landmarks,
    should_escalate_to_vlm_arbitrator,
    _detect_faces_and_pose_cv,
    _verify_with_gemini_vision,
)
from src.proctoring_cv.temporal_tracker import FrameBehavioralSignal, TemporalProctoringTracker


def _make_fake_478_landmarks(ear_open: bool = True, iris_shift: float = 0.0) -> list[SimpleNamespace]:
    pts = [SimpleNamespace(x=0.5, y=0.5, z=0.0) for _ in range(478)]
    # Mắt trái: góc ngoài 33 (0.35, 0.40), góc trong 133 (0.45, 0.40) -> rộng 0.10
    pts[33] = SimpleNamespace(x=0.35, y=0.40, z=0.0)
    pts[133] = SimpleNamespace(x=0.45, y=0.40, z=0.0)
    v_half = 0.015 if ear_open else 0.005  # mở: EAR = 0.30; nhắm: EAR = 0.10 (< 0.19)
    pts[160] = SimpleNamespace(x=0.38, y=0.40 - v_half, z=0.0)
    pts[144] = SimpleNamespace(x=0.38, y=0.40 + v_half, z=0.0)
    pts[158] = SimpleNamespace(x=0.42, y=0.40 - v_half, z=0.0)
    pts[153] = SimpleNamespace(x=0.42, y=0.40 + v_half, z=0.0)

    # Mắt phải: góc trong 362 (0.55, 0.40), góc ngoài 263 (0.65, 0.40) -> rộng 0.10
    pts[362] = SimpleNamespace(x=0.55, y=0.40, z=0.0)
    pts[263] = SimpleNamespace(x=0.65, y=0.40, z=0.0)
    pts[385] = SimpleNamespace(x=0.58, y=0.40 - v_half, z=0.0)
    pts[380] = SimpleNamespace(x=0.58, y=0.40 + v_half, z=0.0)
    pts[387] = SimpleNamespace(x=0.62, y=0.40 - v_half, z=0.0)
    pts[373] = SimpleNamespace(x=0.62, y=0.40 + v_half, z=0.0)

    # Tâm mống mắt 468 (trái) và 473 (phải)
    pts[468] = SimpleNamespace(x=0.40 + iris_shift, y=0.40, z=0.0)
    pts[473] = SimpleNamespace(x=0.60 + iris_shift, y=0.40, z=0.0)
    return pts


class Part2ProctoringUpgradesAndWebSocketTests(unittest.TestCase):
    def test_server_mediapipe_478_ear_and_iris_math_and_detector_routing(self) -> None:
        lm_open_center = _make_fake_478_landmarks(ear_open=True, iris_shift=0.0)
        self.assertAlmostEqual(compute_ear_from_landmarks(lm_open_center), 0.30, delta=0.01)
        self.assertAlmostEqual(compute_iris_ratio_x_from_landmarks(lm_open_center), 0.50, delta=0.01)

        lm_blink_side = _make_fake_478_landmarks(ear_open=False, iris_shift=0.035)
        self.assertLess(compute_ear_from_landmarks(lm_blink_side), 0.19)
        self.assertGreater(compute_iris_ratio_x_from_landmarks(lm_blink_side), 0.80)

        blank_bgr = np.zeros((480, 640, 3), dtype=np.uint8)
        res_v0 = _detect_faces_and_pose_cv(blank_bgr, pipeline_mode="v0")
        res_v1 = _detect_faces_and_pose_cv(blank_bgr, pipeline_mode="v1")
        # V0 giữ đúng baseline YuNet; V1/V2 kích hoạt MediaPipe Tasks 478 Landmarker
        self.assertEqual(res_v0["detector"], "OPENCV_YUNET_ONNX_SOLVEPNP")
        self.assertEqual(res_v1["detector"], "MEDIAPIPE_TASKS_478_IRIS_SOLVEPNP")

    def test_coco_benign_cup_and_bottle_veto_suppresses_false_phone_alert(self) -> None:
        # Kịch bản 1: Cùng 1 vật thể gần miệng có điểm phone=0.44 nhưng điểm cup=0.36 -> bị dập ngay tại tầng YOLO
        raw_near_mouth = [
            {
                "classId": 67,
                "label": "cell phone",
                "eventType": "PHONE_DETECTED",
                "confidence": 0.44,
                "riskDelta": 30.0,
                "bbox": [280, 260, 70, 95],
                "benignDrinkScore": 0.36,
                "benignDrinkLabel": "cup",
            }
        ]
        prohibited, benign = apply_coco_benign_drinkware_veto(
            raw_near_mouth, [], mouth_center_px=(315.0, 285.0), img_diag_px=800.0
        )
        self.assertEqual(len(prohibited), 0)
        self.assertEqual(len(benign), 1)
        self.assertTrue(benign[0]["vetoedFalsePhone"])

        # Kịch bản 2: Điện thoại thật (benignDrinkScore=0.01, không trùng cốc) -> giữ nguyên bắt lỗi 100%
        raw_real_phone = [
            {
                "classId": 67,
                "label": "cell phone",
                "eventType": "PHONE_DETECTED",
                "confidence": 0.72,
                "riskDelta": 30.0,
                "bbox": [420, 320, 80, 130],
                "benignDrinkScore": 0.01,
                "benignDrinkLabel": "cup",
            }
        ]
        prohibited_real, _ = apply_coco_benign_drinkware_veto(
            raw_real_phone, [], mouth_center_px=(315.0, 250.0), img_diag_px=800.0
        )
        self.assertEqual(len(prohibited_real), 1)
        self.assertEqual(prohibited_real[0]["eventType"], "PHONE_DETECTED")

    def test_continuous_track_id_blocks_trojan_object_swap_under_desk(self) -> None:
        tracker = TemporalProctoringTracker(
            object_confirm_frames=2,
            object_max_gap_sec=1.2,
            max_vlm_calls_per_session=3,
            vlm_cooldown_sec=45.0,
        )

        # Bước 1: Khung đơn lẻ t=0.0s bị nhiễu bóng giống điện thoại -> Chưa đủ 2 khung nên KHÔNG phạt (0 risk)
        s1 = tracker.step(
            FrameBehavioralSignal(
                timestamp_sec=0.0,
                prohibited_events=[{"eventType": "PHONE_DETECTED", "confidence": 0.52, "bbox": [200, 300, 70, 100]}],
            ),
            defer_hard_strike=True,
        )
        self.assertEqual(s1["eventType"], "CAMERA_NORMAL")
        self.assertEqual(tracker.total_effective_risk, 0.0)

        # Bước 2: Khung kế tiếp t=0.25s vẫn ở quỹ đạo đó -> Đạt 2 khung (confirmedTrackId = 1)
        s2 = tracker.step(
            FrameBehavioralSignal(
                timestamp_sec=0.25,
                prohibited_events=[{"eventType": "PHONE_DETECTED", "confidence": 0.54, "bbox": [208, 292, 70, 100]}],
            ),
            defer_hard_strike=True,
        )
        tid_1 = s2.get("confirmedTrackId")
        self.assertEqual(tid_1, 1)

        # VLM xác nhận track #1 là hộp kính/cốc nước lành tính -> đánh dấu miễn trừ cho track #1
        self.assertTrue(tracker.can_invoke_vlm(0.25, 0.54))
        tracker.record_vlm_call(0.25, tid_1, violation_confirmed=False)

        # Bước 3: Thí sinh cầm vật đó di chuyển liên tục từ bàn lên gần miệng (t=0.5s, 0.75s) -> Giữ nguyên track #1, miễn phạt & 0 gọi thêm VLM!
        s3 = tracker.step(
            FrameBehavioralSignal(
                timestamp_sec=0.50,
                prohibited_events=[{"eventType": "PHONE_DETECTED", "confidence": 0.55, "bbox": [240, 230, 70, 100]}],
            ),
            defer_hard_strike=True,
        )
        self.assertEqual(s3["eventType"], "BENIGN_OBJECT_CLEARED")
        self.assertEqual(tracker.vlm_calls_used, 1)

        # Bước 4 (TẤN CÔNG ĐÁNH TRÁO TROJAN): Thí sinh hạ tay khuất khỏi khung hình xuống dưới gầm bàn 2.0s (> 1.2s),
        # tráo hộp kính đen lấy điện thoại ốp đen rồi đặt lại ĐÚNG TỌA ĐỘ CŨ [200, 300, 70, 100] ở t=3.0s & t=3.25s!
        tracker.step(FrameBehavioralSignal(timestamp_sec=2.0, prohibited_events=[]), defer_hard_strike=True)
        tracker.step(
            FrameBehavioralSignal(
                timestamp_sec=3.0,
                prohibited_events=[{"eventType": "PHONE_DETECTED", "confidence": 0.85, "bbox": [200, 300, 70, 100]}],
            ),
            defer_hard_strike=True,
        )
        s_swap = tracker.step(
            FrameBehavioralSignal(
                timestamp_sec=3.25,
                prohibited_events=[{"eventType": "PHONE_DETECTED", "confidence": 0.86, "bbox": [202, 300, 70, 100]}],
            ),
            defer_hard_strike=True,
        )
        # Quỹ đạo cũ #1 đã bị xóa sạch -> Cấp track mới #2 và BẮT DÍNH điện thoại đánh tráo!
        self.assertEqual(s_swap["eventType"], "PHONE_DETECTED")
        self.assertEqual(s_swap.get("confirmedTrackId"), 2)

    def test_vlm_gray_zone_gate_and_model_fallback_chain(self) -> None:
        # Cấm gọi VLM cho NO_FACE, MULTI_FACE, LOOK_AWAY và cho điện thoại đã quá rõ (conf >= 0.78 ở V2)
        self.assertFalse(should_escalate_to_vlm_arbitrator("NO_FACE", 0.88, "v2", True))
        self.assertFalse(should_escalate_to_vlm_arbitrator("MULTI_FACE", 0.92, "v2", True))
        self.assertFalse(should_escalate_to_vlm_arbitrator("LOOK_AWAY", 0.70, "v2", True))
        self.assertFalse(should_escalate_to_vlm_arbitrator("PHONE_DETECTED", 0.85, "v2b", True))
        # Chỉ gọi VLM ở vùng xám nghi ngờ (0.38 <= conf < 0.78)
        self.assertTrue(should_escalate_to_vlm_arbitrator("PHONE_DETECTED", 0.52, "v2b", True))

        # Kiểm chứng tự trượt từ model chính bị HTTP 429 sang model kế tiếp (gemini-2.5-flash-lite)
        resp_429 = MagicMock()
        resp_429.status_code = 429

        resp_200 = MagicMock()
        resp_200.status_code = 200
        resp_200.raise_for_status = MagicMock()
        resp_200.json.return_value = {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "text": '{"violationConfirmed": false, "detectedItem": "benign_object", "noteVi": "Cốc sứ uống nước"}'
                            }
                        ]
                    }
                }
            ]
        }
        mock_client = MagicMock()
        mock_client.post = AsyncMock(side_effect=[resp_429, resp_200])

        async def _run() -> None:
            from src.core.llm_gateway import LLMGateway

            LLMGateway.clear_cooldowns()
            with patch.object(
                settings, "GEMINI_API_KEY_PROCTOR", "AIzaSyProctorKeyTest1234567890"
            ), patch.object(settings, "GEMINI_API_KEYS_POOL", ""), patch.object(
                settings, "GEMINI_API_KEY", ""
            ), patch.object(settings, "GEMINI_API_KEY_RAG", ""), patch.object(
                settings, "GEMINI_API_KEY_ADVISOR", ""
            ), patch.object(
                settings, "GEMINI_API_KEY_CAREER", ""
            ), patch("src.proctoring_cv.detector.get_http_client", return_value=mock_client):
                out = await _verify_with_gemini_vision(b"fake-jpeg", ["PHONE_DETECTED"])
                self.assertIsNotNone(out)
                assert out is not None
                self.assertFalse(out["violationConfirmed"])
                self.assertEqual(out["model"], "gemini-3.1-flash-lite")
                self.assertEqual(mock_client.post.call_count, 2)
            LLMGateway.clear_cooldowns()

        asyncio.run(_run())

    def test_v2b_binary_websocket_stream_auth_and_realtime_execution(self) -> None:
        client = TestClient(app)
        # 1. Sai khóa nội bộ -> từ chối kết nối ngay với mã 4401
        with self.assertRaises(Exception):
            with client.websocket_connect("/api/v1/ai/proctoring/ws-stream?internal_key=wrong_key"):
                pass

        # 2. Đúng khóa nội bộ -> nhận trực tiếp gói nhị phân JPEG và phản hồi kết quả thời gian thực
        frame = np.full((480, 640, 3), 210, dtype=np.uint8)
        ok, enc = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
        self.assertTrue(ok)
        jpeg_bytes = enc.tobytes()

        with client.websocket_connect(
            f"/api/v1/ai/proctoring/ws-stream?internal_key={settings.INTERNAL_API_KEY}&escalate_vlm=false"
        ) as ws:
            ws.send_bytes(jpeg_bytes)
            msg1 = ws.receive_json()
            self.assertEqual(msg1["status"], "STREAM_ANALYZED")
            self.assertEqual(msg1["pipelineMode"], "v2b")
            self.assertEqual(msg1["frameIndex"], 1)
            self.assertEqual(msg1["faceCount"], 0)
            # Ở t ~ 0s, mất mặt mới thoáng qua < 3.0s -> TemporalTracker chưa phạt oan (riskDelta = 0)
            self.assertEqual(msg1["riskDelta"], 0.0)
            self.assertIn("recommendedClientFps", msg1)


if __name__ == "__main__":
    unittest.main()
