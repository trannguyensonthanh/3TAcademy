"""End-to-end integration tests cho Phần 4: `Local Raw Data Studio` (`tools.data_collector.app`).

Kiểm chứng khép kín toàn bộ vòng đời:
1. Tải giao diện Studio HTML & danh mục Presets (`12` frame presets, `8` session scripts, `20` câu ASR Tiếng Việt + IT).
2. Lưu hồ sơ người tham gia `P01` (`reference_face.jpg`), ảnh tĩnh kèm `bbox` (`frames_manifest.jsonl`),
   video phiên thi gốc `.webm` (`sessions_manifest.jsonl`) và âm thanh chuẩn hóa `16kHz Mono PCM WAV` (`asr_manifest.jsonl`).
3. Nạp trực tiếp các file manifest vừa sinh bằng chính `load_frames_manifest`, `load_sessions_manifest`, `load_asr_manifest`
   để đảm bảo khớp 100% lược đồ chấm điểm, và kiểm chứng API xóa mẫu nhầm (`DELETE /api/item/...`).
"""

import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
import wave
import av
import cv2
from fastapi.testclient import TestClient
import numpy as np

from evals.asr.metrics import compute_wer
from evals.asr.schema import load_asr_manifest
from evals.proctoring.metrics import evaluate_session_outcomes
from evals.proctoring.schema import load_frames_manifest, load_sessions_manifest
from src.live_copilot.asr_whisper import extract_dynamic_technical_glossary
from tools.data_collector.app import create_collector_app


def _make_jpeg_data_uri() -> str:
    img = np.full((480, 640, 3), (205, 212, 208), dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    assert ok
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def _make_webm_bytes() -> bytes:
    bio = io.BytesIO()
    with av.open(bio, mode="w", format="webm") as container:
        stream = container.add_stream("libvpx", rate=10)
        stream.width = 320
        stream.height = 240
        stream.pix_fmt = "yuv420p"
        for _ in range(15):
            frame = av.VideoFrame.from_ndarray(
                np.full((240, 320, 3), 180, dtype=np.uint8), format="bgr24"
            )
            for pkt in stream.encode(frame):
                container.mux(pkt)
        for pkt in stream.encode():
            container.mux(pkt)
    return bio.getvalue()


def _make_48khz_stereo_wav_bytes() -> bytes:
    """Tạo file WAV 48kHz Stereo để kiểm chứng Server tự chuẩn hóa về đúng 16kHz 16-bit Mono PCM WAV."""
    bio = io.BytesIO()
    sr = 48000
    t = np.linspace(0.0, 0.5, int(sr * 0.5), endpoint=False)
    tone = (0.3 * np.sin(2.0 * np.pi * 440.0 * t) * 32767.0).astype(np.int16)
    stereo = np.column_stack([tone, tone]).reshape(-1)
    with wave.open(bio, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(stereo.tobytes())
    return bio.getvalue()


class Part4LocalDataStudioTests(unittest.TestCase):
    def test_studio_capture_manifests_wav_conversion_and_schema_compatibility(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            ds_dir = Path(td) / "local_v1"
            studio_app = create_collector_app(dataset_dir=ds_dir)
            client = TestClient(studio_app)

            # 1. Giao diện HTML & Presets
            ui_res = client.get("/studio")
            self.assertEqual(ui_res.status_code, 200)
            self.assertIn("3T Local Raw Data Studio", ui_res.text)

            presets = client.get("/api/presets").json()
            self.assertEqual(len(presets["framePresets"]), 12)
            self.assertEqual(len(presets["sessionScripts"]), 8)
            self.assertEqual(len(presets["asrSentences"]), 20)

            # 2. Đăng ký P01 + reference_face.jpg
            p_res = client.post(
                "/api/participants",
                json={
                    "participant_id": "P01",
                    "gender": "male",
                    "wears_glasses": True,
                    "lighting_note": "Đèn bàn trắng",
                    "image_base64": _make_jpeg_data_uri(),
                },
            )
            self.assertEqual(p_res.status_code, 200)
            self.assertTrue((ds_dir / "participants" / "P01" / "reference_face.jpg").exists())

            # 3. Lưu ảnh tĩnh kèm hộp bao BBox
            f_res = client.post(
                "/api/frames",
                json={
                    "sample_id": "P01_F05_001",
                    "participant_id": "P01",
                    "image_base64": _make_jpeg_data_uri(),
                    "face_count": 1,
                    "expected_event": "PHONE_DETECTED",
                    "is_violation": True,
                    "slice_tags": ["normal_light", "phone_clear"],
                    "prohibited_boxes": [
                        {
                            "label": "cell phone",
                            "event_type": "PHONE_DETECTED",
                            "bbox": [210, 260, 90, 150],
                        }
                    ],
                },
            )
            self.assertEqual(f_res.status_code, 200)
            loaded_frames = load_frames_manifest(ds_dir / "frames_manifest.jsonl")
            self.assertEqual(len(loaded_frames), 1)
            self.assertEqual(loaded_frames[0].ground_truth.prohibited_boxes[0].bbox, [210, 260, 90, 150])

            # 4. Lưu video phiên thi .webm kèm khoảng thời gian chuẩn
            s_res = client.post(
                "/api/sessions",
                data={
                    "session_id": "P01_S03_01",
                    "participant_id": "P01",
                    "scenario_type": "CORE_OBJECT",
                    "is_cheating_session": "true",
                    "duration_sec": "15",
                    "slice_tags_json": json.dumps(["quick_phone_flash"]),
                    "intervals_json": json.dumps(
                        [
                            {
                                "start_sec": 4.0,
                                "end_sec": 7.5,
                                "behavior": "QUICK_PHONE_PEEK",
                                "is_violation": True,
                            }
                        ]
                    ),
                },
                files={"video": ("P01_S03_01.webm", _make_webm_bytes(), "video/webm")},
            )
            self.assertEqual(s_res.status_code, 200)
            loaded_sessions = load_sessions_manifest(ds_dir / "sessions_manifest.jsonl")
            self.assertEqual(len(loaded_sessions), 1)
            self.assertEqual(loaded_sessions[0].video_path, "sessions/P01_S03_01.webm")

            # 5. Lưu câu thu âm 48kHz Stereo -> Server tự chuẩn hóa về đúng 16kHz Mono 16-bit PCM WAV
            a_res = client.post(
                "/api/asr",
                data={
                    "sample_id": "P01_vi-asr-01",
                    "participant_id": "P01",
                    "language": "vi",
                    "reference_text": presets["asrSentences"][0]["text"],
                    "technical_terms_json": json.dumps(["pgvector", "HNSW"]),
                    "slice_tags_json": json.dumps(["rag_ai"]),
                },
                files={"audio": ("clip.wav", _make_48khz_stereo_wav_bytes(), "audio/wav")},
            )
            self.assertEqual(a_res.status_code, 200)
            saved_wav = ds_dir / "asr" / "P01_vi-asr-01.wav"
            with wave.open(str(saved_wav), "rb") as wf_check:
                self.assertEqual(wf_check.getnchannels(), 1)
                self.assertEqual(wf_check.getsampwidth(), 2)
                self.assertEqual(wf_check.getframerate(), 16000)

            loaded_asr = load_asr_manifest(ds_dir / "asr_manifest.jsonl")
            self.assertEqual(len(loaded_asr), 1)
            self.assertEqual(loaded_asr[0].technical_terms, ["pgvector", "HNSW"])

            # 6. Xóa thử mẫu nhầm
            del_res = client.delete("/api/item/frames/P01_F05_001")
            self.assertTrue(del_res.json()["deleted"])
            self.assertEqual(len(load_frames_manifest(ds_dir / "frames_manifest.jsonl")), 0)

            # 7. Kiểm chứng tự động sửa nhãn nếu người dùng quên đổi dropdown (is_violation=False nhưng có vẽ bbox)
            auto_fix_res = client.post(
                "/api/frames",
                json={
                    "sample_id": "P01_AUTO_FIX_002",
                    "participant_id": "P01",
                    "image_base64": _make_jpeg_data_uri(),
                    "face_count": 1,
                    "expected_event": "CAMERA_NORMAL",
                    "is_violation": False,
                    "prohibited_boxes": [
                        {
                            "label": "cell phone",
                            "event_type": "PHONE_DETECTED",
                            "bbox": [385, 324, 134, 128],
                        }
                    ],
                },
            )
            self.assertEqual(auto_fix_res.status_code, 200)
            reloaded = load_frames_manifest(ds_dir / "frames_manifest.jsonl")
            self.assertTrue(reloaded[0].ground_truth.is_violation)
            self.assertEqual(reloaded[0].ground_truth.expected_event, "PHONE_DETECTED")

    def test_dynamic_session_glossary_number_normalization_and_short_clip_threshold(self) -> None:
        slide_chunks = [
            "Buổi học triển khai `Kubernetes Ingress` kết hợp `Helm Charts`, `Cross-Encoder` và `SELECT FOR UPDATE` trong PostgreSQL."
        ]
        dyn_prompt = extract_dynamic_technical_glossary(
            slide_chunks, title_context="Kiến trúc Cloud Native & Backend"
        )
        self.assertLessEqual(len(dyn_prompt), 580)
        self.assertIn("Kubernetes Ingress", dyn_prompt)
        self.assertIn("Cross-Encoder", dyn_prompt)
        self.assertIn("SELECT FOR UPDATE", dyn_prompt)

        # Chuẩn hóa chữ số tiếng Việt ('20' <-> 'hai mươi', '2' <-> 'hai') không phạt oan WER
        w_res = compute_wer(
            "Ở tầng hai mô hình Cross-Encoder chấm điểm hai mươi đoạn văn bản",
            "ở tầng 2 mô hình cross encoder chấm điểm 20 đoạn văn bản",
        )
        self.assertEqual(w_res["wer"], 0.0)

        # Ngưỡng phiên ngắn <= 90s ghi nhận đúng vi phạm +30 điểm (như S03 30s) thay vì đòi 60 điểm của ca thi 45 phút
        short_stats = evaluate_session_outcomes(
            [
                {"is_cheating_session": False, "duration_sec": 30.0, "accumulated_risk": 0.0, "false_alarm_events": 0, "server_calls": 120, "total_frames": 120},
                {"is_cheating_session": True, "duration_sec": 30.0, "accumulated_risk": 30.0, "false_alarm_events": 0, "server_calls": 120, "total_frames": 120},
            ]
        )
        self.assertEqual(short_stats["sessionFalseAccusationRate"], 0.0)
        self.assertEqual(short_stats["cheatingSessionRecall"], 1.0)


if __name__ == "__main__":
    unittest.main()
