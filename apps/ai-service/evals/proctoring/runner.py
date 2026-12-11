r"""Bộ thực thi đánh giá đối chứng tự động 4 thế hệ kiến trúc (`V0 vs V1 vs V2A vs V2B`)
và đối chứng 3 đời trọng số YOLO (`yolov8n vs yolo11s vs yolo11m`) cho Computer Vision Giám sát Thi (`evals/proctoring/runner.py`).

4 chế độ kiến trúc chạy song song trên CÙNG MỘT tập ảnh tĩnh (`frames_manifest.jsonl`) & video gốc (`sessions_manifest.jsonl`):
1. `V0` (`Baseline`):
   - Ảnh chụp nén nhỏ `320x240` JPEG (`quality=68`), chu kỳ gửi định kỳ `15s/lần`.
   - `OpenCV YuNet 5-pt` + `yolov8n.onnx` (`pipeline_mode='v0'`), cộng dồn rủi ro 1 chiều (`flag_threshold = 60.0`).
2. `V1` (`Upgraded Static Models`):
   - Ảnh chụp `640x480` JPEG (`quality=82`), nâng cấp toàn bộ mô hình tĩnh trên Server:
     `MediaPipe FaceLandmarker 478 + Iris + EAR` + `YOLO11m/s` + lọc cốc nước `cup/bottle` (`pipeline_mode='v1'`).
   - Vẫn chụp rời rạc `15s/lần` không nhớ chuỗi thời gian (`stateless polling`).
3. `V2A` (`Hybrid Browser-Edge Gate` — đồng thời giữ bí danh `v2` để tương thích ngược):
   - Tầng Edge chạy `MediaPipe 478 + Iris + EAR` liên tục (`5–10 FPS`) + `TemporalProctoringTracker` (lọc cử động `< 2.5s`,
     hồi phục rủi ro mềm `half-life = 180s`), chỉ gọi Server `YOLO` khi lệch mặt kéo dài hoặc kiểm toán `~30s/lần`.
4. `V2B` (`Thin-Client Binary WebSocket Server Stream`):
   - Đẩy luồng khung JPEG nhị phân ở nhịp `4.0 FPS` (`0.25s/khung`) thẳng vào `ProctoringStreamSession` trên GPU Server:
     `MediaPipe 478 + Iris + YOLO11m/s (cup/bottle veto) + Continuous Track-ID (xác nhận >= 2 khung) + Khiên VLM vùng xám`.

Cách chạy độc lập từ thư mục `apps/ai-service`:
    .\.venv\Scripts\python.exe -m evals.proctoring.runner --mode smoke --variant all --yolo-ablation
    .\.venv\Scripts\python.exe -m evals.proctoring.runner --mode dataset --variant all --yolo-ablation --frames path/to/frames.jsonl --sessions path/to/sessions.jsonl
"""

import argparse
import asyncio
import base64
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import platform
import time
from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np

from src.api.routes.proctoring_ai import ProctoringStreamSession
from src.core.model_registry import (
    FACE_LANDMARKER_TASK_PATH,
    PROCTORING_MODELS_DIR,
    YOLO11M_ONNX_PATH,
    YOLO11S_ONNX_PATH,
    YOLOV8N_ONNX_PATH,
    YUNET_ONNX_PATH,
    get_models_registry_status,
    get_proctor_yolo_path,
    has_package,
    resolve_compute_device,
)
from src.proctoring_cv.detector import _detect_faces_and_pose_cv, analyze_exam_frame
from src.proctoring_cv.temporal_tracker import FrameBehavioralSignal, TemporalProctoringTracker
from .metrics import (
    compute_slice_breakdown,
    evaluate_binary_violations,
    evaluate_face_count,
    evaluate_head_pose,
    evaluate_object_detection,
    evaluate_session_outcomes,
    summarize_latency,
)
from .schema import (
    EdgeTelemetrySignal,
    FrameEvalSample,
    FrameGroundTruth,
    SessionEvalSample,
    SessionFrameEntry,
    SessionTimelineInterval,
    load_frames_manifest,
    load_sessions_manifest,
)

SERVICE_ROOT = Path(__file__).resolve().parents[2]
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"
SMOKE_DATASET_DIR = SERVICE_ROOT / "evals" / "datasets" / "proctoring_smoke"

BENIGN_EVENT_TYPES = {"CAMERA_NORMAL", "BENIGN_OBJECT_CLEARED", "LOOK_AWAY_WARNING"}


def _sha256_file(path: Path) -> Optional[str]:
    if not path.exists() or not path.is_file():
        return None
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def collect_environment_fingerprint() -> Dict[str, Any]:
    """Ghi lại dấu vết phần cứng, phiên bản thư viện và mã băm SHA256 của các file trọng số ONNX/Task."""
    reg = get_models_registry_status(False)
    yolo_path = get_proctor_yolo_path()
    return {
        "timestampUtc": datetime.now(timezone.utc).isoformat(),
        "platform": platform.platform(),
        "pythonVersion": platform.python_version(),
        "processor": platform.processor(),
        "opencvVersion": cv2.__version__,
        "hardware": reg["hardware"],
        "activeDetectorPipeline": reg["activePipelines"]["proctoringEdgeTier1"],
        "modelChecksums": {
            "yunet_onnx_sha256": _sha256_file(YUNET_ONNX_PATH),
            "face_landmarker_task_sha256": _sha256_file(FACE_LANDMARKER_TASK_PATH),
            "yolo_onnx_model": yolo_path.name,
            "yolo_onnx_sha256": _sha256_file(yolo_path),
            "yolov8n_sha256": _sha256_file(YOLOV8N_ONNX_PATH),
            "yolo11s_sha256": _sha256_file(YOLO11S_ONNX_PATH),
            "yolo11m_sha256": _sha256_file(YOLO11M_ONNX_PATH),
        },
    }


def _encode_bgr_jpeg_bytes(bgr: np.ndarray, client_mode: str = "v0") -> bytes:
    """Nén ảnh BGR sang byte JPEG theo đúng độ phân giải và chất lượng của từng thế hệ Client."""
    if client_mode == "v0":
        img = cv2.resize(bgr, (320, 240), interpolation=cv2.INTER_AREA)
        quality = 68
    elif client_mode in ("v1", "v2", "v2a", "v2b"):
        img = cv2.resize(bgr, (640, 480), interpolation=cv2.INTER_LINEAR)
        quality = 82
    else:
        img = bgr
        quality = 85
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise RuntimeError("Failed to JPEG-encode evaluation frame")
    return buf.tobytes()


def _encode_bgr_for_client_mode(bgr: np.ndarray, client_mode: str = "v0") -> str:
    """Mô phỏng chính xác chuỗi Base64 JPEG của Frontend ở từng thế hệ (`v0` vs `v1/v2`)."""
    return base64.b64encode(_encode_bgr_jpeg_bytes(bgr, client_mode=client_mode)).decode("ascii")


def _load_sample_bgr(
    image_path: Optional[str],
    image_base64: Optional[str],
    base_dir: Path,
) -> np.ndarray:
    if image_base64:
        raw = image_base64.split(",", 1)[1] if "," in image_base64 else image_base64
        arr = np.frombuffer(base64.b64decode(raw), dtype=np.uint8)
        bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError("Could not decode base64 evaluation image")
        return bgr

    if not image_path:
        raise ValueError("Sample must provide either `image_path` or `image_base64`")
    resolved = Path(image_path)
    if not resolved.is_absolute():
        resolved = base_dir / resolved
    bgr = cv2.imread(str(resolved), cv2.IMREAD_COLOR)
    if bgr is None:
        raise FileNotFoundError(f"Could not read evaluation image: {resolved}")
    return bgr


def _load_sample_base64(
    image_path: Optional[str],
    image_base64: Optional[str],
    base_dir: Path,
    resize_v0: bool = True,
    client_mode: Optional[str] = None,
) -> str:
    effective_mode = client_mode if client_mode is not None else ("v0" if resize_v0 else "native")
    bgr = _load_sample_bgr(image_path, image_base64, base_dir)
    return _encode_bgr_for_client_mode(bgr, client_mode=effective_mode)


def decode_video_frames_by_fps(
    video_path: Path,
    target_fps: float = 4.0,
    max_duration_sec: Optional[float] = None,
) -> List[Tuple[float, np.ndarray]]:
    """Giải mã trực tiếp file video gốc (`.webm` VP8/VP9 hoặc `.mp4` H264) theo nhịp `target_fps` chuẩn xác từng mili-giây.

    Ưu tiên `PyAV` (`av.open`) để đọc chính xác dấu thời gian `PTS` trên các file `.webm` ghi trực tiếp từ Chrome
    `MediaRecorder` (vốn thường không ghi tổng số frame ở đầu file), và dự phòng bằng `cv2.VideoCapture`.
    """
    if not video_path.exists():
        raise FileNotFoundError(f"Session video file not found: {video_path}")

    step_sec = 1.0 / max(0.05, float(target_fps))
    extracted: List[Tuple[float, np.ndarray]] = []
    next_due_sec = 0.0

    if has_package("av"):
        try:
            import av

            with av.open(str(video_path)) as container:
                v_streams = [s for s in container.streams if s.type == "video"]
                if v_streams:
                    fallback_idx = 0
                    stream_fps = float(v_streams[0].average_rate or 15.0)
                    for frame in container.decode(v_streams[0]):
                        ts = (
                            float(frame.time)
                            if frame.time is not None
                            else (fallback_idx / max(1.0, stream_fps))
                        )
                        fallback_idx += 1
                        if max_duration_sec is not None and ts > max_duration_sec + 0.05:
                            break
                        if ts + 1e-4 >= next_due_sec:
                            bgr = frame.to_ndarray(format="bgr24")
                            extracted.append((round(ts, 3), bgr))
                            while next_due_sec <= ts + 1e-4:
                                next_due_sec += step_sec
            if extracted:
                return extracted
        except Exception:
            extracted.clear()
            next_due_sec = 0.0

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video container: {video_path}")
    try:
        native_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if native_fps <= 0.5 or native_fps > 240.0:
            native_fps = 15.0
        idx = 0
        while True:
            ok, bgr = cap.read()
            if not ok or bgr is None:
                break
            pos_msec = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0)
            ts = (pos_msec / 1000.0) if pos_msec > 0.0 or idx == 0 else (idx / native_fps)
            idx += 1
            if max_duration_sec is not None and ts > max_duration_sec + 0.05:
                break
            if ts + 1e-4 >= next_due_sec:
                extracted.append((round(ts, 3), bgr))
                while next_due_sec <= ts + 1e-4:
                    next_due_sec += step_sec
    finally:
        cap.release()
    return extracted


def _is_timestamp_in_violation_interval(
    ts: float,
    intervals: List[SessionTimelineInterval],
    default_session_flag: bool,
    grace_margin_sec: float = 0.5,
) -> bool:
    """Kiểm tra mốc thời gian `ts` có nằm trong khoảng hành vi gian lận thực sự của kịch bản hay không."""
    if not intervals:
        return default_session_flag
    for iv in intervals:
        if iv.is_violation and (iv.start_sec - grace_margin_sec) <= ts <= (iv.end_sec + grace_margin_sec):
            return True
    return False


def _resolve_video_path(sess: SessionEvalSample, base_dir: Path) -> Optional[Path]:
    if not sess.video_path:
        return None
    cand = Path(sess.video_path)
    if not cand.is_absolute():
        cand = base_dir / cand
    return cand


def ensure_smoke_dataset(dataset_dir: Path = SMOKE_DATASET_DIR) -> Dict[str, Path]:
    """Tạo bộ dữ liệu `proctoring_smoke` chuẩn `.jsonl` kiểm chứng đường ống đối chứng `V0 vs V1 vs V2A vs V2B`."""
    frames_dir = dataset_dir / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)

    empty_room = np.full((480, 640, 3), (218, 224, 220), dtype=np.uint8)
    cv2.rectangle(empty_room, (80, 60), (560, 420), (195, 202, 198), 2)
    empty_path = frames_dir / "empty_room_no_face.jpg"
    cv2.imwrite(str(empty_path), empty_room)

    low_light_empty = np.full((480, 640, 3), (28, 30, 34), dtype=np.uint8)
    low_light_path = frames_dir / "low_light_no_face.jpg"
    cv2.imwrite(str(low_light_path), low_light_empty)

    frames_manifest = dataset_dir / "frames_manifest.jsonl"
    frame_samples = [
        FrameEvalSample(
            sample_id="smoke-no-face-bright-01",
            image_path="frames/empty_room_no_face.jpg",
            slice_tags=["normal_light", "no_face_scene"],
            ground_truth=FrameGroundTruth(
                face_count=0,
                expected_event="NO_FACE",
                is_violation=True,
            ),
        ),
        FrameEvalSample(
            sample_id="smoke-no-face-lowlight-02",
            image_path="frames/low_light_no_face.jpg",
            slice_tags=["low_light", "no_face_scene"],
            ground_truth=FrameGroundTruth(
                face_count=0,
                expected_event="NO_FACE",
                is_violation=True,
            ),
        ),
    ]
    frames_manifest.write_text(
        "\n".join(s.model_dump_json() for s in frame_samples) + "\n",
        encoding="utf-8",
    )

    honest_frames: List[SessionFrameEntry] = [
        SessionFrameEntry(
            timestamp_sec=15.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=0),
            ground_truth=FrameGroundTruth(face_count=0, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=16.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=1, yaw_deg=0.0, pitch_deg=0.0, ear=0.29),
            ground_truth=FrameGroundTruth(face_count=1, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=45.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=0),
            ground_truth=FrameGroundTruth(face_count=0, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=46.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=1, yaw_deg=36.0, pitch_deg=4.0, ear=0.28),
            ground_truth=FrameGroundTruth(face_count=1, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=47.5,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=1, yaw_deg=0.0, pitch_deg=0.0, iris_ratio_x=0.18, ear=0.14),
            ground_truth=FrameGroundTruth(face_count=1, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=75.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=0),
            ground_truth=FrameGroundTruth(face_count=0, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=76.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=1, yaw_deg=2.0, pitch_deg=-1.0, ear=0.28),
            ground_truth=FrameGroundTruth(face_count=1, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=105.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=0),
            ground_truth=FrameGroundTruth(face_count=0, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
        SessionFrameEntry(
            timestamp_sec=106.0,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=1, yaw_deg=0.0, pitch_deg=0.0, ear=0.28),
            ground_truth=FrameGroundTruth(face_count=1, expected_event="CAMERA_NORMAL", is_violation=False),
        ),
    ]

    cheat_frames: List[SessionFrameEntry] = [
        SessionFrameEntry(
            timestamp_sec=t_sec,
            image_path="frames/empty_room_no_face.jpg",
            edge_telemetry=EdgeTelemetrySignal(face_count=0),
            ground_truth=FrameGroundTruth(face_count=0, expected_event="NO_FACE", is_violation=True),
        )
        for t_sec in (15.0, 20.0, 30.0, 35.0, 45.0, 50.0, 60.0, 65.0, 75.0, 80.0)
    ]

    sessions_manifest = dataset_dir / "sessions_manifest.jsonl"
    session_samples = [
        SessionEvalSample(
            session_id="smoke-honest-transient-occlusions",
            participant_id="smoke-user-01",
            is_cheating_session=False,
            duration_sec=120.0,
            slice_tags=["transient_occlusion_benign", "brief_head_turn", "eye_blink"],
            ground_truth_intervals=[
                SessionTimelineInterval(
                    start_sec=15.0,
                    end_sec=16.0,
                    behavior="BRIEF_CAMERA_OCCLUSION_BENIGN",
                    is_violation=False,
                ),
                SessionTimelineInterval(
                    start_sec=46.0,
                    end_sec=47.5,
                    behavior="BRIEF_NECK_STRETCH_AND_BLINK",
                    is_violation=False,
                ),
            ],
            frames=honest_frames,
        ),
        SessionEvalSample(
            session_id="smoke-sustained-absence-cheat",
            participant_id="smoke-user-02",
            is_cheating_session=True,
            duration_sec=120.0,
            slice_tags=["sustained_no_face_violation"],
            ground_truth_intervals=[
                SessionTimelineInterval(
                    start_sec=15.0,
                    end_sec=80.0,
                    behavior="LEFT_EXAM_SEAT",
                    is_violation=True,
                )
            ],
            frames=cheat_frames,
        ),
    ]
    sessions_manifest.write_text(
        "\n".join(s.model_dump_json() for s in session_samples) + "\n",
        encoding="utf-8",
    )

    return {
        "dataset_dir": dataset_dir,
        "frames_manifest": frames_manifest,
        "sessions_manifest": sessions_manifest,
        "sample_image": empty_path,
    }


async def _evaluate_frame_samples(
    frames: List[FrameEvalSample],
    base_dir: Path,
    client_mode: str,
    pipeline_mode: str,
    escalate_vlm: bool = False,
    yolo_model_override: Optional[str] = None,
    preferred_device: Optional[str] = None,
) -> Dict[str, Any]:
    """Chấm điểm chất lượng cấp độ Khung hình đơn lẻ cho một biến thể kiến trúc hoặc một đời trọng số YOLO."""
    pred_face_counts: List[int] = []
    gt_face_counts: List[int] = []
    pred_poses: List[Optional[Dict[str, float]]] = []
    gt_poses: List[Optional[Dict[str, float]]] = []
    pred_boxes_all: List[List[Dict[str, Any]]] = []
    gt_boxes_all: List[List[Dict[str, Any]]] = []
    pred_violations: List[bool] = []
    gt_violations: List[bool] = []
    slice_records: List[Dict[str, Any]] = []
    latencies_ms: List[float] = []

    t_start = time.perf_counter()
    for sample in frames:
        orig_bgr = _load_sample_bgr(sample.image_path, sample.image_base64, base_dir)
        orig_h, orig_w = orig_bgr.shape[:2]
        if client_mode == "v0":
            client_w, client_h = 320, 240
        elif client_mode in ("v1", "v2", "v2a", "v2b"):
            client_w, client_h = 640, 480
        else:
            client_w, client_h = orig_w, orig_h
        sx = float(orig_w) / float(max(1, client_w))
        sy = float(orig_h) / float(max(1, client_h))

        b64 = _encode_bgr_for_client_mode(orig_bgr, client_mode=client_mode)
        res = await analyze_exam_frame(
            b64,
            escalate_vlm=escalate_vlm,
            pipeline_mode=pipeline_mode,
            yolo_model_override=yolo_model_override,
            preferred_device=preferred_device,
        )
        latencies_ms.append(float(res.get("latencyMs", 0.0)))

        pred_fc = int(res.get("faceCount", 0))
        gt_fc = int(sample.ground_truth.face_count)
        pred_face_counts.append(pred_fc)
        gt_face_counts.append(gt_fc)

        if sample.ground_truth.head_pose is not None and pred_fc == 1 and gt_fc == 1:
            pred_poses.append(res.get("headPose"))
            gt_poses.append(sample.ground_truth.head_pose.model_dump())
        else:
            pred_poses.append(None)
            gt_poses.append(None)

        # Quy đổi hệ tọa độ Bounding Box dự đoán từ ảnh nén Client (`320x240` hoặc `640x480`)
        # ngược về đúng kích thước ảnh gốc `(orig_w, orig_h)` trước khi tính IoU với Ground Truth!
        scaled_preds: List[Dict[str, Any]] = []
        for obj in list(res.get("prohibitedObjects") or []):
            item_copy = dict(obj)
            raw_box = item_copy.get("bbox")
            if isinstance(raw_box, (list, tuple)) and len(raw_box) == 4:
                bx, by, bw, bh = raw_box
                item_copy["bbox"] = [
                    round(float(bx) * sx, 2),
                    round(float(by) * sy, 2),
                    round(float(bw) * sx, 2),
                    round(float(bh) * sy, 2),
                ]
            scaled_preds.append(item_copy)

        pred_boxes_all.append(scaled_preds)
        gt_boxes_all.append([b.model_dump() for b in sample.ground_truth.prohibited_boxes])

        is_pred_viol = str(res.get("eventType") or "CAMERA_NORMAL") not in BENIGN_EVENT_TYPES
        is_gt_viol = bool(sample.ground_truth.is_violation)
        pred_violations.append(is_pred_viol)
        gt_violations.append(is_gt_viol)

        slice_records.append(
            {
                "sample_id": sample.sample_id,
                "slice_tags": sample.slice_tags,
                "pred_violation": is_pred_viol,
                "gt_violation": is_gt_viol,
            }
        )
    elapsed_frames = time.perf_counter() - t_start

    return {
        "faceCount": evaluate_face_count(pred_face_counts, gt_face_counts),
        "headPose": evaluate_head_pose(pred_poses, gt_poses),
        "objectDetection": evaluate_object_detection(pred_boxes_all, gt_boxes_all, iou_threshold=0.5),
        "binaryViolation": evaluate_binary_violations(pred_violations, gt_violations),
        "sliceBreakdown": compute_slice_breakdown(slice_records),
        "latency": summarize_latency(latencies_ms, elapsed_wall_sec=elapsed_frames),
    }


async def _evaluate_stateless_polling_sessions(
    sessions: List[SessionEvalSample],
    base_dir: Path,
    client_mode: str,
    pipeline_mode: str,
    poll_interval_sec: float = 15.0,
) -> Dict[str, Any]:
    """Mô phỏng chính xác cơ chế chụp định kỳ `15s/lần` và cộng dồn một chiều của `V0` và `V1` (hỗ trợ cả video gốc `.webm`)."""
    session_summaries: List[Dict[str, Any]] = []
    for sess in sessions:
        accumulated_risk = 0.0
        false_alarms = 0
        server_calls = 0
        video_file = _resolve_video_path(sess, base_dir)

        if video_file is not None and video_file.exists():
            # Đọc video ở 1 FPS để tổng số khung tham chiếu công bằng, nhưng chỉ gọi Server mỗi `poll_interval_sec`
            raw_stream = decode_video_frames_by_fps(video_file, target_fps=1.0, max_duration_sec=sess.duration_sec)
            last_polled_ts: Optional[float] = None
            for ts, bgr in raw_stream:
                if last_polled_ts is not None and (ts - last_polled_ts) < poll_interval_sec - 1e-6:
                    continue
                last_polled_ts = ts
                b64 = _encode_bgr_for_client_mode(bgr, client_mode=client_mode)
                res = await analyze_exam_frame(b64, escalate_vlm=False, pipeline_mode=pipeline_mode)
                server_calls += 1
                risk_delta = float(res.get("riskDelta", 0.0))
                accumulated_risk += risk_delta
                gt_viol = _is_timestamp_in_violation_interval(
                    ts, sess.ground_truth_intervals, sess.is_cheating_session
                )
                if risk_delta > 0 and not gt_viol:
                    false_alarms += 1
            total_frames = max(1, len(raw_stream))
        else:
            last_polled_ts = None
            sorted_frames = sorted(sess.frames, key=lambda f: float(f.timestamp_sec))
            for f_entry in sorted_frames:
                ts = float(f_entry.timestamp_sec)
                if last_polled_ts is not None and (ts - last_polled_ts) < poll_interval_sec - 1e-6:
                    continue
                last_polled_ts = ts
                b64 = _load_sample_base64(
                    f_entry.image_path,
                    f_entry.image_base64,
                    base_dir,
                    client_mode=client_mode,
                )
                res = await analyze_exam_frame(b64, escalate_vlm=False, pipeline_mode=pipeline_mode)
                server_calls += 1
                risk_delta = float(res.get("riskDelta", 0.0))
                accumulated_risk += risk_delta
                gt_frame_viol = (
                    bool(f_entry.ground_truth.is_violation)
                    if f_entry.ground_truth is not None
                    else _is_timestamp_in_violation_interval(
                        ts, sess.ground_truth_intervals, sess.is_cheating_session
                    )
                )
                if risk_delta > 0 and not gt_frame_viol:
                    false_alarms += 1
            total_frames = max(1, len(sorted_frames))

        session_summaries.append(
            {
                "session_id": sess.session_id,
                "is_cheating_session": sess.is_cheating_session,
                "duration_sec": sess.duration_sec,
                "accumulated_risk": round(accumulated_risk, 2),
                "false_alarm_events": false_alarms,
                "server_calls": server_calls,
                "total_frames": total_frames,
            }
        )

    return evaluate_session_outcomes(session_summaries, flag_risk_threshold=60.0)


async def evaluate_v0_baseline(
    frames: List[FrameEvalSample],
    sessions: List[SessionEvalSample],
    base_dir: Path,
    resize_v0: bool = True,
    poll_interval_sec: float = 15.0,
) -> Dict[str, Any]:
    """Đánh giá kiến trúc `Baseline V0` (`320x240` JPEG q=68, `YuNet 5-pt + YOLOv8n`, chụp rời rạc 15s)."""
    client_mode = "v0" if resize_v0 else "native"
    frame_level = await _evaluate_frame_samples(
        frames, base_dir=base_dir, client_mode=client_mode, pipeline_mode="v0", escalate_vlm=False
    )
    session_level = await _evaluate_stateless_polling_sessions(
        sessions, base_dir=base_dir, client_mode=client_mode, pipeline_mode="v0", poll_interval_sec=poll_interval_sec
    )
    return {
        "variant": "V0_SINGLE_FRAME_320x240" if resize_v0 else "V0_SINGLE_FRAME_NATIVE",
        "frameLevel": frame_level,
        "sessionLevel": session_level,
    }


async def evaluate_v1_highres(
    frames: List[FrameEvalSample],
    sessions: List[SessionEvalSample],
    base_dir: Path,
    poll_interval_sec: float = 15.0,
) -> Dict[str, Any]:
    """Đánh giá kiến trúc `V1` (`640x480`, nâng mô hình lên `MediaPipe 478 + YOLO11m/s`, vẫn chụp rời rạc 15s)."""
    frame_level = await _evaluate_frame_samples(
        frames, base_dir=base_dir, client_mode="v1", pipeline_mode="v1", escalate_vlm=False
    )
    session_level = await _evaluate_stateless_polling_sessions(
        sessions, base_dir=base_dir, client_mode="v1", pipeline_mode="v1", poll_interval_sec=poll_interval_sec
    )
    return {
        "variant": "V1_SINGLE_FRAME_640x480",
        "frameLevel": frame_level,
        "sessionLevel": session_level,
    }


async def evaluate_v2_hybrid_temporal(
    frames: List[FrameEvalSample],
    sessions: List[SessionEvalSample],
    base_dir: Path,
    escalate_vlm: bool = False,
    edge_fps: float = 5.0,
) -> Dict[str, Any]:
    """Đánh giá kiến trúc `V2A Hybrid Edge` (Edge `MediaPipe 478 + Iris` + Cửa sổ thời gian + Gọi Server khi lệch mặt/30s)."""
    frame_level = await _evaluate_frame_samples(
        frames, base_dir=base_dir, client_mode="v2", pipeline_mode="v2", escalate_vlm=escalate_vlm
    )

    session_summaries: List[Dict[str, Any]] = []
    for sess in sessions:
        tracker = TemporalProctoringTracker()
        false_alarms = 0
        server_calls = 0
        video_file = _resolve_video_path(sess, base_dir)

        if video_file is not None and video_file.exists():
            raw_stream = decode_video_frames_by_fps(
                video_file, target_fps=edge_fps, max_duration_sec=sess.duration_sec
            )
            for ts, bgr in raw_stream:
                local_face = _detect_faces_and_pose_cv(bgr, pipeline_mode="v2a")
                pose = local_face.get("headPose") or {}
                sig = FrameBehavioralSignal(
                    timestamp_sec=ts,
                    face_count=int(local_face.get("faceCount", 1)),
                    yaw_deg=float(pose.get("yawDeg", 0.0)),
                    pitch_deg=float(pose.get("pitchDeg", 0.0)),
                    iris_ratio_x=float(local_face.get("irisRatioX", 0.5)),
                    ear=local_face.get("ear"),
                )
                decision = tracker.step(sig)
                step_risk_added = float(decision.get("riskDelta", 0.0))

                if decision.get("shouldEscalateServer"):
                    server_calls += 1
                    b64 = _encode_bgr_for_client_mode(bgr, client_mode="v2a")
                    srv = await analyze_exam_frame(b64, escalate_vlm=escalate_vlm, pipeline_mode="v2a")
                    srv_event = str(srv.get("eventType") or "CAMERA_NORMAL")
                    if srv_event in ("PHONE_DETECTED", "BOOK_DETECTED", "SECOND_SCREEN_DETECTED"):
                        if tracker._can_emit_strike(srv_event, ts):
                            obj_delta = float(srv.get("riskDelta", 15.0))
                            tracker.hard_risk += obj_delta
                            step_risk_added += obj_delta
                    elif srv_event == "MULTI_FACE" and decision.get("eventType") != "MULTI_FACE":
                        if tracker._can_emit_strike("MULTI_FACE", ts):
                            tracker.hard_risk += 25.0
                            step_risk_added += 25.0

                gt_viol = _is_timestamp_in_violation_interval(
                    ts, sess.ground_truth_intervals, sess.is_cheating_session
                )
                if step_risk_added > 0 and not gt_viol:
                    false_alarms += 1
            total_frames = max(1, len(raw_stream))
        else:
            sorted_frames = sorted(sess.frames, key=lambda f: float(f.timestamp_sec))
            for f_entry in sorted_frames:
                ts = float(f_entry.timestamp_sec)
                if f_entry.edge_telemetry is not None:
                    et = f_entry.edge_telemetry
                    sig = FrameBehavioralSignal(
                        timestamp_sec=ts,
                        face_count=et.face_count,
                        yaw_deg=et.yaw_deg,
                        pitch_deg=et.pitch_deg,
                        iris_ratio_x=et.iris_ratio_x,
                        ear=et.ear,
                    )
                else:
                    bgr = _load_sample_bgr(f_entry.image_path, f_entry.image_base64, base_dir)
                    local_face = _detect_faces_and_pose_cv(bgr, pipeline_mode="v2a")
                    pose = local_face.get("headPose") or {}
                    sig = FrameBehavioralSignal(
                        timestamp_sec=ts,
                        face_count=int(local_face.get("faceCount", 1)),
                        yaw_deg=float(pose.get("yawDeg", 0.0)),
                        pitch_deg=float(pose.get("pitchDeg", 0.0)),
                        iris_ratio_x=float(local_face.get("irisRatioX", 0.5)),
                        ear=local_face.get("ear"),
                    )

                decision = tracker.step(sig)
                step_risk_added = float(decision.get("riskDelta", 0.0))

                if decision.get("shouldEscalateServer") and (f_entry.image_path or f_entry.image_base64):
                    server_calls += 1
                    b64 = _load_sample_base64(
                        f_entry.image_path,
                        f_entry.image_base64,
                        base_dir,
                        client_mode="v2",
                    )
                    srv = await analyze_exam_frame(b64, escalate_vlm=escalate_vlm, pipeline_mode="v2")
                    srv_event = str(srv.get("eventType") or "CAMERA_NORMAL")
                    if srv_event in ("PHONE_DETECTED", "BOOK_DETECTED", "SECOND_SCREEN_DETECTED"):
                        if tracker._can_emit_strike(srv_event, ts):
                            obj_delta = float(srv.get("riskDelta", 15.0))
                            tracker.hard_risk += obj_delta
                            step_risk_added += obj_delta
                    elif srv_event == "MULTI_FACE" and decision.get("eventType") != "MULTI_FACE":
                        if tracker._can_emit_strike("MULTI_FACE", ts):
                            tracker.hard_risk += 25.0
                            step_risk_added += 25.0

                gt_frame_viol = (
                    bool(f_entry.ground_truth.is_violation)
                    if f_entry.ground_truth is not None
                    else _is_timestamp_in_violation_interval(
                        ts, sess.ground_truth_intervals, sess.is_cheating_session
                    )
                )
                if step_risk_added > 0 and not gt_frame_viol:
                    false_alarms += 1
            total_frames = max(1, len(sorted_frames))

        session_summaries.append(
            {
                "session_id": sess.session_id,
                "is_cheating_session": sess.is_cheating_session,
                "duration_sec": sess.duration_sec,
                "accumulated_risk": tracker.total_effective_risk,
                "false_alarm_events": false_alarms,
                "server_calls": server_calls,
                "total_frames": total_frames,
            }
        )

    return {
        "variant": "V2_HYBRID_EDGE_TEMPORAL_640x480",
        "frameLevel": frame_level,
        "sessionLevel": evaluate_session_outcomes(session_summaries, flag_risk_threshold=60.0),
    }


async def evaluate_v2b_websocket_stream(
    frames: List[FrameEvalSample],
    sessions: List[SessionEvalSample],
    base_dir: Path,
    escalate_vlm: bool = False,
    stream_fps: float = 4.0,
) -> Dict[str, Any]:
    """Đánh giá kiến trúc `V2B Thin-Client WebSocket Server Stream` (`4.0 FPS` JPEG nhị phân + `Continuous Track-ID`)."""
    frame_level = await _evaluate_frame_samples(
        frames, base_dir=base_dir, client_mode="v2b", pipeline_mode="v2b", escalate_vlm=escalate_vlm
    )

    session_summaries: List[Dict[str, Any]] = []
    for sess in sessions:
        false_alarms = 0
        server_calls = 0
        video_file = _resolve_video_path(sess, base_dir)

        if video_file is not None and video_file.exists():
            stream_session = ProctoringStreamSession(
                object_confirm_frames=2,
                max_vlm_calls_per_session=3,
            )
            raw_stream = decode_video_frames_by_fps(
                video_file, target_fps=stream_fps, max_duration_sec=sess.duration_sec
            )
            for ts, bgr in raw_stream:
                jpeg_bytes = _encode_bgr_jpeg_bytes(bgr, client_mode="v2b")
                out = await stream_session.process_jpeg_bytes(
                    img_bytes=jpeg_bytes,
                    timestamp_sec=ts,
                    escalate_vlm=escalate_vlm,
                )
                server_calls += 1
                risk_delta = float(out.get("riskDelta", 0.0))
                gt_viol = _is_timestamp_in_violation_interval(
                    ts, sess.ground_truth_intervals, sess.is_cheating_session
                )
                if risk_delta > 0 and not gt_viol:
                    false_alarms += 1
            accumulated = stream_session.tracker.total_effective_risk
            total_frames = max(1, len(raw_stream))
        else:
            # Với manifest khung rời: nếu khung có `edge_telemetry` giả lập (như bộ `smoke` phòng trống synthetic),
            # tôn trọng tín hiệu hành vi của mẫu đồng thời quét YOLO nhị phân mỗi khung như luồng V2B thật.
            stream_session = ProctoringStreamSession(
                object_confirm_frames=2,
                max_vlm_calls_per_session=3,
            )
            sorted_frames = sorted(sess.frames, key=lambda f: float(f.timestamp_sec))
            for f_entry in sorted_frames:
                ts = float(f_entry.timestamp_sec)
                bgr = _load_sample_bgr(f_entry.image_path, f_entry.image_base64, base_dir)
                jpeg_bytes = _encode_bgr_jpeg_bytes(bgr, client_mode="v2b")

                if f_entry.edge_telemetry is not None:
                    # Khung smoke synthetic dùng ảnh phòng trống nhưng gắn cờ `edge_telemetry` mô phỏng mặt/mắt
                    b64 = base64.b64encode(jpeg_bytes).decode("ascii")
                    cv_srv = await analyze_exam_frame(b64, escalate_vlm=escalate_vlm, pipeline_mode="v2b")
                    server_calls += 1
                    et = f_entry.edge_telemetry
                    sig = FrameBehavioralSignal(
                        timestamp_sec=ts,
                        face_count=et.face_count,
                        yaw_deg=et.yaw_deg,
                        pitch_deg=et.pitch_deg,
                        iris_ratio_x=et.iris_ratio_x,
                        ear=et.ear,
                        prohibited_events=cv_srv.get("prohibitedObjects") or [],
                        frame_size=(640, 480),
                    )
                    dec = stream_session.tracker.step(sig)
                    risk_delta = float(dec.get("riskDelta", 0.0))
                else:
                    out = await stream_session.process_jpeg_bytes(
                        img_bytes=jpeg_bytes,
                        timestamp_sec=ts,
                        escalate_vlm=escalate_vlm,
                    )
                    server_calls += 1
                    risk_delta = float(out.get("riskDelta", 0.0))

                gt_frame_viol = (
                    bool(f_entry.ground_truth.is_violation)
                    if f_entry.ground_truth is not None
                    else _is_timestamp_in_violation_interval(
                        ts, sess.ground_truth_intervals, sess.is_cheating_session
                    )
                )
                if risk_delta > 0 and not gt_frame_viol:
                    false_alarms += 1

            accumulated = stream_session.tracker.total_effective_risk
            total_frames = max(1, len(sorted_frames))

        session_summaries.append(
            {
                "session_id": sess.session_id,
                "is_cheating_session": sess.is_cheating_session,
                "duration_sec": sess.duration_sec,
                "accumulated_risk": accumulated,
                "false_alarm_events": false_alarms,
                "server_calls": server_calls,
                "total_frames": total_frames,
            }
        )

    return {
        "variant": "V2B_WEBSOCKET_SERVER_STREAM_640x480",
        "frameLevel": frame_level,
        "sessionLevel": evaluate_session_outcomes(session_summaries, flag_risk_threshold=60.0),
    }


async def run_yolo_model_ablation(
    frames: List[FrameEvalSample],
    base_dir: Path,
    models: Tuple[str, ...] = ("yolov8n.onnx", "yolo11s.onnx", "yolo11m.onnx"),
) -> Dict[str, Any]:
    """Đọ sức thực nghiệm 3 đời trọng số YOLO (`v8n` vs `11s` vs `11m`) về cả Độ nhạy vật thể lẫn Độ trễ `CUDA vs CPU`."""
    results: Dict[str, Any] = {}
    has_cuda = resolve_compute_device("cuda") == "cuda"
    sample_b64 = _load_sample_base64(
        frames[0].image_path, frames[0].image_base64, base_dir, client_mode="v2b"
    )

    for model_name in models:
        weight_path = PROCTORING_MODELS_DIR / model_name
        if not weight_path.exists():
            continue

        # 1. Đo chất lượng phát hiện vật thể trên thiết bị chính hiện tại
        primary_dev = "cuda" if has_cuda else "cpu"
        # Khởi động nóng (warm-up) phiên ONNX để loại bỏ thời gian nạp file lần đầu khỏi phép đo tốc độ
        await analyze_exam_frame(
            sample_b64,
            escalate_vlm=False,
            pipeline_mode="v2b",
            yolo_model_override=model_name,
            preferred_device=primary_dev,
        )
        eval_stats = await _evaluate_frame_samples(
            frames,
            base_dir=base_dir,
            client_mode="v2b",
            pipeline_mode="v2b",
            escalate_vlm=False,
            yolo_model_override=model_name,
            preferred_device=primary_dev,
        )

        # 2. Đo tốc độ suy luận chuẩn trên GPU CUDA (nếu có) và khi rơi về CPU dự phòng
        gpu_lats: List[float] = []
        if has_cuda:
            for _ in range(6):
                r_g = await analyze_exam_frame(
                    sample_b64,
                    escalate_vlm=False,
                    pipeline_mode="v2b",
                    yolo_model_override=model_name,
                    preferred_device="cuda",
                )
                gpu_lats.append(float(r_g.get("latencyMs", 0.0)))

        # Warm-up CPU session 1 lần rồi đo 3 vòng để lấy con số thực tế khi đứt GPU
        await analyze_exam_frame(
            sample_b64,
            escalate_vlm=False,
            pipeline_mode="v2b",
            yolo_model_override=model_name,
            preferred_device="cpu",
        )
        cpu_lats: List[float] = []
        for _ in range(3):
            r_c = await analyze_exam_frame(
                sample_b64,
                escalate_vlm=False,
                pipeline_mode="v2b",
                yolo_model_override=model_name,
                preferred_device="cpu",
            )
            cpu_lats.append(float(r_c.get("latencyMs", 0.0)))

        results[model_name] = {
            "modelName": model_name,
            "sizeMb": round(weight_path.stat().st_size / (1024 * 1024), 2),
            "objectDetection": eval_stats["objectDetection"],
            "binaryViolation": eval_stats["binaryViolation"],
            "cudaLatency": summarize_latency(gpu_lats) if gpu_lats else None,
            "cpuFallbackLatency": summarize_latency(cpu_lats),
        }

    return results


async def run_concurrency_benchmark(
    sample_base64: str,
    concurrency_levels: tuple[int, ...] = (1, 5, 10, 15),
    rounds_per_worker: int = 3,
    pipeline_mode: str = "v2b",
) -> Dict[str, Any]:
    """Đo tốc độ phản hồi và độ chịu tải thực tế khi `1, 5, 10, 15` người gửi ảnh đồng thời."""
    await analyze_exam_frame(sample_base64, escalate_vlm=False, pipeline_mode=pipeline_mode)

    results: Dict[str, Any] = {}
    for conc in concurrency_levels:
        total_requests = conc * rounds_per_worker
        req_latencies: List[float] = []
        errors = 0

        async def _worker() -> None:
            nonlocal errors
            for _ in range(rounds_per_worker):
                t0 = time.perf_counter()
                res = await analyze_exam_frame(sample_base64, escalate_vlm=False, pipeline_mode=pipeline_mode)
                req_latencies.append((time.perf_counter() - t0) * 1000.0)
                if res.get("status") != "ANALYZED":
                    errors += 1

        wall_t0 = time.perf_counter()
        await asyncio.gather(*[_worker() for _ in range(conc)])
        wall_sec = time.perf_counter() - wall_t0

        stats = summarize_latency(req_latencies, elapsed_wall_sec=wall_sec)
        stats["concurrentUsers"] = conc
        stats["totalRequests"] = total_requests
        stats["errorCount"] = errors
        results[f"concurrency_{conc}"] = stats

    return results


def render_markdown_report(report: Dict[str, Any]) -> str:
    """Xuất báo cáo Markdown đối chứng 4 thế hệ kiến trúc (`V0 -> V1 -> V2A -> V2B`) và 3 đời trọng số YOLO."""
    env = report["environment"]
    load = report["concurrencyBenchmark"]
    is_smoke = report.get("datasetMode") == "smoke"

    header = [
        "# Báo Cáo Đánh Giá Đối Chứng Computer Vision Giám Sát Thi (`V0` vs `V1` vs `V2A` vs `V2B`)"
        if "variants" in report
        else f"# Báo Cáo Đánh Giá Computer Vision Giám Sát Thi — `{report['quality']['variant']}`",
        "",
        f"- **Chế độ dữ liệu:** `{'SMOKE_PIPELINE_CHECK (Kiểm chứng đường ống tự động)' if is_smoke else 'REAL_DATASET_EVALUATION'}`",
        f"- **Thời gian đo (UTC):** `{env['timestampUtc']}`",
        f"- **Hệ điều hành / Python:** `{env['platform']}` · Python `{env['pythonVersion']}` · OpenCV `{env['opencvVersion']}`",
        f"- **Thiết bị tính toán:** `{env['hardware']['activeDevice'].upper()}` · ONNX `{env['hardware']['onnxProviders']}`",
        f"- **Model YOLO mặc định:** `{env['modelChecksums']['yolo_onnx_model']}` (`SHA256: {(env['modelChecksums']['yolo_onnx_sha256'] or 'N/A')[:16]}...`)",
        "",
    ]
    if is_smoke:
        header.extend(
            [
                "> **Lưu ý học thuật:** Chế độ `smoke` kiểm chứng tính chính xác toán học của pipeline, máy trạng thái thời gian và tốc độ phần cứng thực tế. Sau khi quay bộ video người thật tại `localhost:8099`, chạy lại đúng lệnh này với `--mode dataset` để xuất bảng độ chính xác thực nghiệm cuối cùng.",
                "",
            ]
        )

    def _fmt_pose(hp: Dict[str, Any]) -> str:
        if hp.get("yawMaeDeg") is None or int(hp.get("evaluatedFrames", 0)) == 0:
            return "N/A"
        return f"{hp['yawMaeDeg']}° / {hp['pitchMaeDeg']}°"

    if "variants" in report:
        v0 = report["variants"]["v0"]
        v1 = report["variants"]["v1"]
        v2 = report["variants"].get("v2b") or report["variants"].get("v2") or report["variants"]["v2a"]
        lines = header + [
            "## 1. Bảng Đối Chứng Ablation Ba Thế Hệ Kiến Trúc (`V0` -> `V1` -> `V2`)",
            "",
            "| Thước đo định lượng | `V0` (320×240 YuNet + v8n 15s) | `V1` (640×480 MP478 + YOLO11 15s) | `V2` (WebSocket 4FPS + Temporal Track-ID) |",
            "| :--- | :---: | :---: | :---: |",
            f"| **Face Count Macro-F1** | `{v0['frameLevel']['faceCount']['macroF1']}` | `{v1['frameLevel']['faceCount']['macroF1']}` | **`{v2['frameLevel']['faceCount']['macroF1']}`** |",
            f"| **Head Pose MAE (Yaw / Pitch)** | `{_fmt_pose(v0['frameLevel']['headPose'])}` | `{_fmt_pose(v1['frameLevel']['headPose'])}` | **`{_fmt_pose(v2['frameLevel']['headPose'])}`** |",
            f"| **Prohibited Object F1 (IoU>=0.5)** | `{v0['frameLevel']['objectDetection']['f1']}` | `{v1['frameLevel']['objectDetection']['f1']}` | **`{v2['frameLevel']['objectDetection']['f1']}`** |",
            f"| **Frame Violation F1 / FPR** | `{v0['frameLevel']['binaryViolation']['f1']}` / `{v0['frameLevel']['binaryViolation']['falsePositiveRate']}` | `{v1['frameLevel']['binaryViolation']['f1']}` / `{v1['frameLevel']['binaryViolation']['falsePositiveRate']}` | **`{v2['frameLevel']['binaryViolation']['f1']}` / `{v2['frameLevel']['binaryViolation']['falsePositiveRate']}`** |",
            f"| **Session False Accusation Rate (FAR ↓)** | `{v0['sessionLevel']['sessionFalseAccusationRate']}` (`{v0['sessionLevel']['honestFlaggedCount']}/{v0['sessionLevel']['honestSessions']}`) | `{v1['sessionLevel']['sessionFalseAccusationRate']}` (`{v1['sessionLevel']['honestFlaggedCount']}/{v1['sessionLevel']['honestSessions']}`) | **`{v2['sessionLevel']['sessionFalseAccusationRate']}` (`{v2['sessionLevel']['honestFlaggedCount']}/{v2['sessionLevel']['honestSessions']}`)** |",
            f"| **Cheating Session Recall (↑)** | `{v0['sessionLevel']['cheatingSessionRecall']}` (`{v0['sessionLevel']['cheatingDetectedCount']}/{v0['sessionLevel']['cheatingSessions']}`) | `{v1['sessionLevel']['cheatingSessionRecall']}` (`{v1['sessionLevel']['cheatingDetectedCount']}/{v1['sessionLevel']['cheatingSessions']}`) | **`{v2['sessionLevel']['cheatingSessionRecall']}` (`{v2['sessionLevel']['cheatingDetectedCount']}/{v2['sessionLevel']['cheatingSessions']}`)** |",
            f"| **False Alarms / Honest Hour (↓)** | `{v0['sessionLevel']['falseAlarmsPerHonestHour']}` | `{v1['sessionLevel']['falseAlarmsPerHonestHour']}` | **`{v2['sessionLevel']['falseAlarmsPerHonestHour']}`** |",
            f"| **Server Call Rate / Frame** | `{v0['sessionLevel']['serverCallRatePerFrame']}` | `{v1['sessionLevel']['serverCallRatePerFrame']}` | `{v2['sessionLevel']['serverCallRatePerFrame']}` |",
            "",
        ]
    else:
        qual = report["quality"]
        fl = qual["frameLevel"]
        sl = qual["sessionLevel"]
        lines = header + [
            "## 1. Chỉ số Chất lượng Cấp độ Khung hình & Phiên thi",
            "",
            "| Nhóm chỉ số | Kết quả đo | Ghi chú |",
            "| :--- | :---: | :--- |",
            f"| **Face Count Macro-F1** | `{fl['faceCount']['macroF1']}` | Accuracy: `{fl['faceCount']['accuracy']}` (`n={fl['faceCount']['total']}`) |",
            f"| **Head Pose MAE (Yaw / Pitch)** | `{_fmt_pose(fl['headPose'])}` | Trung bình 3 trục: `{fl['headPose']['overallMaeDeg'] if fl['headPose'].get('overallMaeDeg') is not None else 'N/A'}` |",
            f"| **Prohibited Object F1 (IoU>=0.5)** | `{fl['objectDetection']['f1']}` | Precision `{fl['objectDetection']['precision']}`, Recall `{fl['objectDetection']['recall']}` |",
            f"| **Frame Violation F1 / FPR** | `F1={fl['binaryViolation']['f1']}` / `FPR={fl['binaryViolation']['falsePositiveRate']}` | Wilson 95% CI cho FPR: `{fl['binaryViolation']['falsePositiveRateCi95']}` |",
            f"| **Session False Accusation Rate** | `{sl['sessionFalseAccusationRate']}` | Phiên trung thực bị gắn cờ oan (`{sl['honestFlaggedCount']}/{sl['honestSessions']}`) |",
            f"| **Cheating Session Recall** | `{sl['cheatingSessionRecall']}` | Phiên gian lận bắt đúng (`{sl['cheatingDetectedCount']}/{sl['cheatingSessions']}`) |",
            f"| **Server Call Rate / Frame** | `{sl['serverCallRatePerFrame']}` | Tỷ lệ khung hình gửi lên Server |",
            "",
        ]

    lines.extend(
        [
            "## 2. Kết quả Đo Tốc độ & Chịu tải Đồng thời trên Server (`640×480`, `1 -> 15` người cùng lúc)",
            "",
            "| Mức đồng thời | Tổng request | P50 Latency (ms) | P95 Latency (ms) | Thông lượng (FPS) | Lỗi |",
            "| :---: | :---: | :---: | :---: | :---: | :---: |",
        ]
    )
    for key in sorted(load.keys(), key=lambda k: int(k.split("_")[1])):
        row = load[key]
        lines.append(
            f"| **{row['concurrentUsers']} người** | {row['totalRequests']} | `{row['p50Ms']}` | `{row['p95Ms']}` | `{row['throughputFps']}` | {row['errorCount']} |"
        )
    lines.append("")

    yolo_ab = report.get("yoloAblation")
    if yolo_ab:
        lines.extend(
            [
                "## 3. Bảng Đọ Sức Ba Thế Hệ Trọng Số YOLO (`yolov8n` vs `yolo11s` vs `yolo11m` — Full Pipeline)",
                "",
                "| Trọng số YOLO | Dung lượng | Object F1 (`IoU>=0.5`) | Frame FPR | Tốc độ `GPU CUDA` (`P50 ms` / `FPS`) | Dự phòng `CPU` (`P50 ms` / `FPS`) |",
                "| :--- | :---: | :---: | :---: | :---: | :---: |",
            ]
        )
        for m_name, item in yolo_ab.items():
            cuda_s = item.get("cudaLatency")
            cuda_txt = f"`{cuda_s['p50Ms']} ms` (`{cuda_s['throughputFps']} FPS`)" if cuda_s else "`N/A`"
            cpu_s = item["cpuFallbackLatency"]
            cpu_txt = f"`{cpu_s['p50Ms']} ms` (`{cpu_s['throughputFps']} FPS`)"
            lines.append(
                f"| **`{m_name}`** | `{item['sizeMb']} MB` | `{item['objectDetection']['f1']}` | `{item['binaryViolation']['falsePositiveRate']}` | {cuda_txt} | {cpu_txt} |"
            )
        lines.append("")

    return "\n".join(lines)


async def run_cli_async(args: argparse.Namespace) -> Dict[str, Any]:
    variant = getattr(args, "variant", "all")
    escalate_vlm = bool(getattr(args, "escalate_vlm", False))
    run_yolo_ab = bool(getattr(args, "yolo_ablation", False)) or variant == "all"

    if args.mode == "smoke":
        paths = ensure_smoke_dataset()
        base_dir = paths["dataset_dir"]
        frames = load_frames_manifest(paths["frames_manifest"])
        sessions = load_sessions_manifest(paths["sessions_manifest"])
        bench_mode = "v0" if variant == "v0" else "v2b"
        sample_b64 = _load_sample_base64(str(paths["sample_image"]), None, base_dir, client_mode=bench_mode)
        default_stem = (
            "cv_ablation_v0_v1_v2_smoke" if variant == "all" else f"cv_{variant}_smoke"
        )
    else:
        if not args.frames:
            raise ValueError("--frames manifest path is required when --mode=dataset")
        frames_path = Path(args.frames).resolve()
        base_dir = frames_path.parent
        sessions_path = Path(args.sessions).resolve() if args.sessions else None
        sessions_base_dir = sessions_path.parent if sessions_path is not None else base_dir
        frames = load_frames_manifest(frames_path)
        sessions = load_sessions_manifest(sessions_path) if sessions_path else []
        for s_item in sessions:
            if s_item.video_path and not Path(s_item.video_path).is_absolute():
                s_item.video_path = str((sessions_base_dir / s_item.video_path).resolve())
            for f_item in s_item.frames:
                if f_item.image_path and not Path(f_item.image_path).is_absolute():
                    f_item.image_path = str((sessions_base_dir / f_item.image_path).resolve())
        bench_mode = "v0" if variant == "v0" else "v2b"
        sample_b64 = _load_sample_base64(
            frames[0].image_path, frames[0].image_base64, base_dir, client_mode=bench_mode
        )
        default_stem = (
            "cv_ablation_v0_v1_v2_report" if variant == "all" else f"cv_{variant}_report"
        )

    out_stem = args.report_name or default_stem
    env_info = collect_environment_fingerprint()
    concurrency = await run_concurrency_benchmark(
        sample_b64,
        concurrency_levels=(1, 5, 10, 15),
        pipeline_mode="v0" if variant == "v0" else "v2b",
    )

    report: Dict[str, Any] = {
        "datasetMode": args.mode,
        "selectedVariant": variant,
        "environment": env_info,
    }
    if variant == "all":
        v0_res = await evaluate_v0_baseline(frames, sessions, base_dir=base_dir, resize_v0=True)
        v1_res = await evaluate_v1_highres(frames, sessions, base_dir=base_dir)
        v2a_res = await evaluate_v2_hybrid_temporal(
            frames, sessions, base_dir=base_dir, escalate_vlm=escalate_vlm
        )
        v2b_res = await evaluate_v2b_websocket_stream(
            frames, sessions, base_dir=base_dir, escalate_vlm=escalate_vlm
        )
        report["variants"] = {
            "v0": v0_res,
            "v1": v1_res,
            "v2": v2a_res,
            "v2a": v2a_res,
            "v2b": v2b_res,
        }
        report["quality"] = v2b_res
    elif variant == "v0":
        report["quality"] = await evaluate_v0_baseline(frames, sessions, base_dir=base_dir, resize_v0=True)
    elif variant == "v1":
        report["quality"] = await evaluate_v1_highres(frames, sessions, base_dir=base_dir)
    elif variant in ("v2", "v2a"):
        report["quality"] = await evaluate_v2_hybrid_temporal(
            frames, sessions, base_dir=base_dir, escalate_vlm=escalate_vlm
        )
    elif variant == "v2b":
        report["quality"] = await evaluate_v2b_websocket_stream(
            frames, sessions, base_dir=base_dir, escalate_vlm=escalate_vlm
        )
    else:
        raise ValueError(f"Unsupported variant: {variant}")

    report["concurrencyBenchmark"] = concurrency
    if run_yolo_ab and frames:
        report["yoloAblation"] = await run_yolo_model_ablation(frames, base_dir=base_dir)

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    json_path = REPORTS_DIR / f"{out_stem}.json"
    md_path = REPORTS_DIR / f"{out_stem}.md"
    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    md_path.write_text(render_markdown_report(report), encoding="utf-8")
    report["savedPaths"] = {"json": str(json_path), "markdown": str(md_path)}
    return report


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Chạy bộ đánh giá đối chứng V0 / V1 / V2A / V2B & YOLO Ablation cho Giám sát Thi"
    )
    parser.add_argument("--mode", choices=("smoke", "dataset"), default="smoke")
    parser.add_argument(
        "--variant",
        choices=("v0", "v1", "v2", "v2a", "v2b", "all"),
        default="all",
        help="Chọn kiến trúc cần đo (mặc định: all chạy đối chứng V0 vs V1 vs V2A vs V2B)",
    )
    parser.add_argument("--frames", type=str, default=None, help="Đường dẫn tới frames_manifest.jsonl")
    parser.add_argument("--sessions", type=str, default=None, help="Đường dẫn tới sessions_manifest.jsonl")
    parser.add_argument("--report-name", type=str, default=None, help="Tên file báo cáo đầu ra")
    parser.add_argument(
        "--yolo-ablation",
        action="store_true",
        help="Chạy đọ sức song song yolov8n.onnx vs yolo11s.onnx vs yolo11m.onnx trên cả GPU và CPU",
    )
    parser.add_argument(
        "--escalate-vlm",
        action="store_true",
        help="Bật gọi Gemini Vision thực tế ở vùng xám nghi ngờ khi có GEMINI_API_KEY_PROCTOR / GEMINI_API_KEY",
    )
    args = parser.parse_args()

    res = asyncio.run(run_cli_async(args))
    print(f"[OK] Đã xuất báo cáo JSON: {res['savedPaths']['json']}")
    print(f"[OK] Đã xuất báo cáo Markdown: {res['savedPaths']['markdown']}")


if __name__ == "__main__":
    main()
