"""Unit tests cho Phần 3: Giải mã trực tiếp video `.webm/.mp4` ở 4 kiến trúc (`V0/V1/V2A/V2B`) và `--yolo-ablation`."""

import asyncio
from pathlib import Path
import tempfile
import unittest
import av
import numpy as np

from evals.proctoring.runner import (
    decode_video_frames_by_fps,
    ensure_smoke_dataset,
    evaluate_v2b_websocket_stream,
    run_yolo_model_ablation,
)
from evals.proctoring.schema import (
    load_frames_manifest,
    SessionEvalSample,
    SessionTimelineInterval,
)


def _write_test_webm_video(dest: Path, duration_sec: float = 5.0, fps: int = 10) -> None:
    """Tạo một file video `.webm` chuẩn VP8 (giống hệt đầu ra `MediaRecorder` của Chrome trên `localhost:8099`)."""
    with av.open(str(dest), mode="w", format="webm") as container:
        stream = container.add_stream("libvpx", rate=fps)
        stream.width = 320
        stream.height = 240
        stream.pix_fmt = "yuv420p"
        total_frames = int(round(duration_sec * fps))
        for idx in range(total_frames):
            img = np.full((240, 320, 3), (200, 210, 205), dtype=np.uint8)
            vframe = av.VideoFrame.from_ndarray(img, format="bgr24")
            for pkt in stream.encode(vframe):
                container.mux(pkt)
        for pkt in stream.encode():
            container.mux(pkt)


class Part3VideoEvalAndYoloAblationTests(unittest.TestCase):
    def test_decode_webm_video_and_evaluate_v2b_stream_directly_without_frame_list(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            webm_path = td_path / "sample_session.webm"
            _write_test_webm_video(webm_path, duration_sec=4.5, fps=10)

            extracted = decode_video_frames_by_fps(webm_path, target_fps=4.0)
            # 4.5s @ 4 FPS -> trích xuất ~18 khung hình có dấu thời gian tăng đơn điệu chuẩn xác
            self.assertGreaterEqual(len(extracted), 16)
            self.assertLessEqual(len(extracted), 20)
            self.assertAlmostEqual(extracted[0][0], 0.0, delta=0.05)
            self.assertGreater(extracted[-1][0], 3.8)

            smoke_paths = ensure_smoke_dataset(dataset_dir=td_path)
            frames = load_frames_manifest(smoke_paths["frames_manifest"])
            video_session = SessionEvalSample(
                session_id="webm-direct-absence-test",
                participant_id="P01",
                video_path="sample_session.webm",
                is_cheating_session=True,
                duration_sec=4.5,
                ground_truth_intervals=[
                    SessionTimelineInterval(
                        start_sec=0.0,
                        end_sec=4.5,
                        behavior="LEFT_SEAT_NO_FACE",
                        is_violation=True,
                    )
                ],
            )

            async def _run() -> None:
                res_v2b = await evaluate_v2b_websocket_stream(
                    frames, [video_session], base_dir=td_path, stream_fps=4.0
                )
                self.assertEqual(res_v2b["variant"], "V2B_WEBSOCKET_SERVER_STREAM_640x480")
                self.assertEqual(res_v2b["sessionLevel"]["cheatingSessions"], 1)
                self.assertGreaterEqual(res_v2b["sessionLevel"]["serverCallRatePerFrame"], 0.99)

                yolo_ab = await run_yolo_model_ablation(frames[:1], base_dir=smoke_paths["dataset_dir"])
                self.assertIn("yolov8n.onnx", yolo_ab)
                self.assertIn("yolo11s.onnx", yolo_ab)
                self.assertIn("yolo11m.onnx", yolo_ab)
                self.assertGreater(yolo_ab["yolo11m.onnx"]["cpuFallbackLatency"]["p50Ms"], 0.0)

            asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
