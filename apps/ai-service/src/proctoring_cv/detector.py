"""
Two-Tier Edge-Cloud Exam Proctoring CV Engine (`detector.py`)
-------------------------------------------------------------
Supports strict architectural separation across generations (`V0`, `V1`, `V2 / V2A`, `V2B`):
  - `V0` (`Baseline`):
      OpenCV YuNet 5-point (`320x240`) + `yolov8n.onnx` (`cell phone` only, no drinkware veto).
  - `V1` (`Upgraded Static Server Models`):
      MediaPipe Tasks `FaceLandmarker` (478 3D landmarks + Iris `468/473` + Eye Aspect Ratio `EAR`)
      + `YOLO11m/s` (`cell phone`, `book`, `laptop` + intra-model COCO `41: cup` / `39: bottle` benign veto)
      + Gemini Structured JSON VLM escalation.
  - `V2` / `V2A` / `V2B` (`Temporal & Streaming Guarded`):
      Adds VLM Gray-Zone Uncertainty Gate (`0.38 <= conf < 0.78` only; `NO_FACE`/`MULTI_FACE`/`LOOK_AWAY`
      and high-certainty `conf >= 0.78` bypass VLM to preserve quota & latency) + `BENIGN_OBJECT_CLEARED`
      false-positive cancellation + zero-copy raw JPEG `bytes` pipeline for Binary WebSockets (`V2B`).
"""

import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
import numpy as np

from ..core.config import (
    mask_api_key,
)
from ..core.llm_gateway import (
    build_gemini_attempt_plan,
    get_http_client,
    mark_key_model_cooldown,
)
from ..core.logging import logger
from ..core.model_registry import (
    FACE_LANDMARKER_TASK_PATH,
    YOLOV8N_ONNX_PATH,
    YUNET_ONNX_PATH,
    get_proctor_yolo_path,
    has_package,
    resolve_onnx_providers,
)

# Hệ tọa độ nhân trắc học 6 điểm mốc khuôn mặt chuẩn trong khung tọa độ Camera OpenCV:
#   +X: sang phải ảnh (u tăng), +Y: hướng xuống dưới ảnh (v tăng), +Z: hướng sâu vào cảnh xa camera.
# Thứ tự 6 điểm: [Đầu mũi, Cằm, Khóe mắt ngoài bên trái ảnh, Khóe mắt ngoài bên phải ảnh, Mép miệng trái ảnh, Mép miệng phải ảnh].
MODEL_3D_FACE_OUTER_EYE_POINTS = np.array(
    [
        (0.0, 0.0, 0.0),          # [0] Nose tip
        (0.0, 330.0, 65.0),       # [1] Chin (+Y down)
        (-225.0, -170.0, 135.0),  # [2] Image-left outer eye corner (-X, -Y up)
        (225.0, -170.0, 135.0),   # [3] Image-right outer eye corner (+X, -Y up)
        (-150.0, 150.0, 125.0),  # [4] Image-left mouth corner (-X, +Y down)
        (150.0, 150.0, 125.0),   # [5] Image-right mouth corner (+X, +Y down)
    ],
    dtype=np.float64,
)

# Khi dùng bộ phát hiện 5-keypoint như YuNet hoặc Haar Eye (trả về TÂM MẮT thay vì khóe mắt ngoài),
# khoảng cách ngang giữa 2 tâm đồng tử hẹp hơn (~±165mm thay vì ±225mm).
MODEL_3D_FACE_PUPIL_CENTER_POINTS = np.array(
    [
        (0.0, 0.0, 0.0),          # [0] Nose tip
        (0.0, 330.0, 65.0),       # [1] Chin
        (-165.0, -170.0, 120.0),  # [2] Image-left pupil/eye center
        (165.0, -170.0, 120.0),   # [3] Image-right pupil/eye center
        (-150.0, 150.0, 125.0),  # [4] Image-left mouth corner
        (150.0, 150.0, 125.0),   # [5] Image-right mouth corner
    ],
    dtype=np.float64,
)

# Ánh xạ ID lớp vật thể cấm chuẩn bộ dữ liệu COCO-80 sang (tên nhãn, mã sự kiện gian lận, điểm cộng rủi ro).
COCO_PROHIBITED_CLASSES: Dict[int, Tuple[str, str, float]] = {
    67: ("cell phone", "PHONE_DETECTED", 30.0),
    73: ("book", "BOOK_DETECTED", 15.0),
    63: ("laptop", "SECOND_SCREEN_DETECTED", 15.0),
}

# Ánh xạ ID lớp mô hình YOLO11 Fine-tuned chuyên biệt Phòng thi 4 lớp (`0: person`, `1: cell_phone`, `2: cheat_sheet`, `3: earphone`).
PROCTOR_CUSTOM_PROHIBITED_CLASSES: Dict[int, Tuple[str, str, float]] = {
    1: ("cell_phone", "PHONE_DETECTED", 30.0),
    2: ("cheat_sheet", "BOOK_DETECTED", 20.0),
    3: ("earphone", "EARPHONE_DETECTED", 25.0),
}

# Các lớp vật dụng uống nước / chuột / điều khiển / đồ cá nhân trong COCO-80 hay bị nhầm với điện thoại khi cầm trên tay.
COCO_BENIGN_DRINKWARE_CLASSES: Dict[int, str] = {
    41: "cup",
    39: "bottle",
    64: "mouse",
    65: "remote",
    66: "keyboard",
    76: "scissors",
    78: "hair drier",
    79: "toothbrush",
}

VLM_ELIGIBLE_OBJECT_EVENTS = frozenset(
    {"PHONE_DETECTED", "BOOK_DETECTED", "EARPHONE_DETECTED", "SECOND_SCREEN_DETECTED"}
)
VLM_HIGH_CONF_BYPASS_THRESHOLD = 0.78

# Singleton cache phiên suy luận ONNX / YuNet / Haar / MediaPipe kèm khóa luồng an toàn
# và ThreadPoolExecutor tách công việc tính toán CV khỏi asyncio event loop của FastAPI.
_cv_executor = ThreadPoolExecutor(
    max_workers=max(2, min(8, (os.cpu_count() or 4))),
    thread_name_prefix="proctor-cv",
)
_detector_lock = threading.Lock()
_yolo_sessions_by_key: Dict[str, Any] = {}
_yunet_detector: Any = None
_haar_face_cascade: Any = None
_haar_eye_cascade: Any = None
_mp_face_mesh: Any = None
_mp_tasks_landmarker: Any = None
_mp_tasks_init_attempted: bool = False


def _dist2d_xy(pt_a: Tuple[float, float], pt_b: Tuple[float, float]) -> float:
    return math.hypot(pt_a[0] - pt_b[0], pt_a[1] - pt_b[1])


def _bbox_iou_xywh(box_a: List[int], box_b: List[int]) -> float:
    ax1, ay1, aw, ah = box_a
    bx1, by1, bw, bh = box_b
    ax2, ay2 = ax1 + aw, ay1 + ah
    bx2, by2 = bx1 + bw, by1 + bh
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0, ix2 - ix1), max(0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    union = aw * ah + bw * bh - inter
    return float(inter) / float(max(1, union))


def compute_ear_from_landmarks(landmarks: Any) -> float:
    """Tính chỉ số mở mắt `EAR` (Eye Aspect Ratio) từ lưới 468/478 điểm MediaPipe (`< 0.19` = đang chớp/nhắm mắt)."""
    if len(landmarks) < 388:
        return 0.28

    def _pt(idx: int) -> Tuple[float, float]:
        lm = landmarks[idx]
        return (float(lm.x), float(lm.y))

    l_horiz = _dist2d_xy(_pt(33), _pt(133))
    l_vert = _dist2d_xy(_pt(160), _pt(144)) + _dist2d_xy(_pt(158), _pt(153))
    ear_l = l_vert / (2.0 * l_horiz) if l_horiz > 1e-6 else 0.28

    r_horiz = _dist2d_xy(_pt(362), _pt(263))
    r_vert = _dist2d_xy(_pt(385), _pt(380)) + _dist2d_xy(_pt(387), _pt(373))
    ear_r = r_vert / (2.0 * r_horiz) if r_horiz > 1e-6 else 0.28

    return round((ear_l + ear_r) * 0.5, 3)


def compute_iris_ratio_x_from_landmarks(landmarks: Any) -> float:
    """Tính vị trí ngang tương đối của tâm mống mắt `Iris` (`468`, `473`) trong khe mắt `[0.0, 1.0]` (`0.5` = nhìn thẳng)."""
    if len(landmarks) < 474:
        return 0.5

    def _pt(idx: int) -> Tuple[float, float]:
        lm = landmarks[idx]
        return (float(lm.x), float(lm.y))

    def _proj_ratio(
        c_left: Tuple[float, float],
        c_right: Tuple[float, float],
        iris_c: Tuple[float, float],
    ) -> float:
        vx = c_right[0] - c_left[0]
        vy = c_right[1] - c_left[1]
        len_sq = vx * vx + vy * vy
        if len_sq < 1e-8:
            return 0.5
        t = ((iris_c[0] - c_left[0]) * vx + (iris_c[1] - c_left[1]) * vy) / len_sq
        return max(0.0, min(1.0, t))

    ratio_l = _proj_ratio(_pt(33), _pt(133), _pt(468))
    ratio_r = _proj_ratio(_pt(362), _pt(263), _pt(473))
    return round((ratio_l + ratio_r) * 0.5, 3)


def _get_yolo_session(
    yolo_model_override: Optional[str] = None,
    preferred_device: Optional[str] = None,
) -> Tuple[Any, str]:
    """Khởi tạo lười & cache theo `(model_path, device)` phiên suy luận `onnxruntime.InferenceSession`."""
    yolo_path = get_proctor_yolo_path(
        model_override=yolo_model_override,
        preferred_device=preferred_device,
    )
    providers = resolve_onnx_providers(preferred_device)
    prov_tag = providers[0] if providers else "CPUExecutionProvider"
    cache_key = f"{yolo_path.resolve()}|{prov_tag}"

    cached = _yolo_sessions_by_key.get(cache_key)
    if cached is not None:
        return cached, yolo_path.name
    if not (has_package("onnxruntime") and yolo_path.exists()):
        return None, yolo_path.name

    with _detector_lock:
        cached = _yolo_sessions_by_key.get(cache_key)
        if cached is not None:
            return cached, yolo_path.name
        try:
            import onnxruntime as ort

            sess = ort.InferenceSession(str(yolo_path), providers=providers)
            _yolo_sessions_by_key[cache_key] = sess
            return sess, yolo_path.name
        except Exception as exc:
            logger.warning("YOLO ONNX load skipped", model=yolo_path.name, error=str(exc))
            return None, yolo_path.name


def _get_yunet_detector(img_w: int, img_h: int) -> Any:
    """Khởi tạo 1 lần duy nhất `cv2.FaceDetectorYN` trong RAM và cập nhật `setInputSize((w, h))`."""
    global _yunet_detector
    if not (YUNET_ONNX_PATH.exists() and has_package("cv2")):
        return None
    import cv2

    if not hasattr(cv2, "FaceDetectorYN"):
        return None
    if _yunet_detector is None:
        _yunet_detector = cv2.FaceDetectorYN.create(
            str(YUNET_ONNX_PATH), "", (img_w, img_h), 0.60, 0.3, 10
        )
    else:
        _yunet_detector.setInputSize((img_w, img_h))
    return _yunet_detector


def _get_mediapipe_tasks_landmarker() -> Any:
    """Khởi tạo lười `mp.tasks.vision.FaceLandmarker` (478 điểm 3D + Iris) tương thích Python 3.12."""
    global _mp_tasks_landmarker, _mp_tasks_init_attempted
    if _mp_tasks_landmarker is not None:
        return _mp_tasks_landmarker
    if _mp_tasks_init_attempted:
        return None
    if not (has_package("mediapipe") and FACE_LANDMARKER_TASK_PATH.exists()):
        return None
    with _detector_lock:
        if _mp_tasks_landmarker is not None:
            return _mp_tasks_landmarker
        _mp_tasks_init_attempted = True
        try:
            import mediapipe as mp

            if hasattr(mp, "tasks") and hasattr(mp.tasks, "vision"):
                opts = mp.tasks.vision.FaceLandmarkerOptions(
                    base_options=mp.tasks.BaseOptions(
                        model_asset_path=str(FACE_LANDMARKER_TASK_PATH)
                    ),
                    running_mode=mp.tasks.vision.RunningMode.IMAGE,
                    num_faces=4,
                    min_face_detection_confidence=0.5,
                    min_face_presence_confidence=0.5,
                )
                _mp_tasks_landmarker = mp.tasks.vision.FaceLandmarker.create_from_options(opts)
                return _mp_tasks_landmarker
        except Exception as exc:
            logger.warning("MediaPipe Tasks FaceLandmarker init failed", error=str(exc))
    return None


def _get_mediapipe_mesh() -> Any:
    """Khởi tạo lười `mp.solutions.face_mesh` cũ nếu môi trường có hỗ trợ."""
    global _mp_face_mesh
    if _mp_face_mesh is not None:
        return _mp_face_mesh
    if not has_package("mediapipe"):
        return None
    try:
        import mediapipe as mp

        if hasattr(mp, "solutions") and hasattr(mp.solutions, "face_mesh"):
            _mp_face_mesh = mp.solutions.face_mesh.FaceMesh(
                static_image_mode=True,
                max_num_faces=4,
                refine_landmarks=True,
                min_detection_confidence=0.5,
            )
            return _mp_face_mesh
    except Exception as exc:
        logger.warning("MediaPipe FaceMesh unavailable, falling back to OpenCV", error=str(exc))
    return None


def decode_image_bytes(img_bytes: bytes) -> Optional[np.ndarray]:
    """Giải mã trực tiếp byte JPEG/PNG nhị phân thành mảng ảnh BGR OpenCV (dùng cho cả REST và Binary WebSocket)."""
    if not img_bytes or not has_package("cv2"):
        return None
    import cv2

    arr = np.frombuffer(img_bytes, dtype=np.uint8)
    if arr.size == 0:
        return None
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)


def decode_base64_image(image_base64: str) -> Tuple[Optional[np.ndarray], bytes]:
    """Giải mã chuỗi Data URI / base64 webcam thành mảng ảnh BGR OpenCV (`np.ndarray`) và byte thô."""
    raw_str = (image_base64 or "").strip()
    if not raw_str:
        return None, b""
    if "," in raw_str and raw_str.lower().startswith("data:image"):
        raw_str = raw_str.split(",", 1)[1]
    try:
        img_bytes = base64.b64decode(raw_str, validate=False)
    except Exception:
        return None, b""
    if not img_bytes:
        return None, b""
    return decode_image_bytes(img_bytes), img_bytes


def _order_left_right_pair(
    pt_a: Tuple[float, float], pt_b: Tuple[float, float]
) -> Tuple[Tuple[float, float], Tuple[float, float]]:
    """Đảm bảo điểm bên trái ảnh (`x` nhỏ hơn) luôn đứng trước, khớp tuyệt đối với trục `-X` / `+X` của mẫu 3D."""
    return (pt_a, pt_b) if pt_a[0] <= pt_b[0] else (pt_b, pt_a)


def solve_head_pose_pnp(
    image_2d_points: np.ndarray,
    img_w: int,
    img_h: int,
    use_pupil_centers: bool = False,
) -> Dict[str, float]:
    """Ước lượng góc quay đầu 3D (`yawDeg`, `pitchDeg`, `rollDeg`) bằng `cv2.solvePnP` (EPnP + Levenberg-Marquardt)."""
    import cv2

    pts_3d = (
        MODEL_3D_FACE_PUPIL_CENTER_POINTS
        if use_pupil_centers
        else MODEL_3D_FACE_OUTER_EYE_POINTS
    )
    pts_2d = np.asarray(image_2d_points, dtype=np.float64).reshape(6, 2).copy()
    if pts_2d[2, 0] > pts_2d[3, 0]:
        pts_2d[[2, 3]] = pts_2d[[3, 2]]
    if pts_2d[4, 0] > pts_2d[5, 0]:
        pts_2d[[4, 5]] = pts_2d[[5, 4]]

    focal_length = float(img_w)
    center = (img_w / 2.0, img_h / 2.0)
    camera_matrix = np.array(
        [
            [focal_length, 0.0, center[0]],
            [0.0, focal_length, center[1]],
            [0.0, 0.0, 1.0],
        ],
        dtype=np.float64,
    )
    dist_coeffs = np.zeros((4, 1), dtype=np.float64)

    ok, rvec, tvec = cv2.solvePnP(
        pts_3d,
        pts_2d,
        camera_matrix,
        dist_coeffs,
        flags=cv2.SOLVEPNP_EPNP,
    )
    if not ok:
        return {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0}

    ok, rvec, tvec = cv2.solvePnP(
        pts_3d,
        pts_2d,
        camera_matrix,
        dist_coeffs,
        rvec=rvec,
        tvec=tvec,
        useExtrinsicGuess=True,
        flags=cv2.SOLVEPNP_ITERATIVE,
    )
    if not ok:
        return {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0}

    rmat, _ = cv2.Rodrigues(rvec)
    yaw = math.degrees(math.asin(max(-1.0, min(1.0, float(-rmat[2, 0])))))
    pitch = math.degrees(math.atan2(float(rmat[2, 1]), float(rmat[2, 2])))
    roll = math.degrees(math.atan2(float(rmat[1, 0]), float(rmat[0, 0])))

    return {
        "yawDeg": round(yaw, 2),
        "pitchDeg": round(pitch, 2),
        "rollDeg": round(roll, 2),
    }


def _extract_478_landmark_telemetry(lm: Any, w: int, h: int) -> Dict[str, Any]:
    """Trích xuất đầy đủ Pose 3D (`solvePnP`), `EAR`, `irisRatioX` và tọa độ tâm miệng từ 478 điểm mốc."""
    pts_2d = np.array(
        [
            (lm[1].x * w, lm[1].y * h),
            (lm[152].x * w, lm[152].y * h),
            (lm[33].x * w, lm[33].y * h),
            (lm[263].x * w, lm[263].y * h),
            (lm[61].x * w, lm[61].y * h),
            (lm[291].x * w, lm[291].y * h),
        ],
        dtype=np.float64,
    )
    pose = solve_head_pose_pnp(pts_2d, w, h, use_pupil_centers=False)
    ear = compute_ear_from_landmarks(lm)
    iris_x = compute_iris_ratio_x_from_landmarks(lm)
    mouth_cx = ((float(lm[61].x) + float(lm[291].x)) * 0.5) * w
    mouth_cy = ((float(lm[61].y) + float(lm[291].y)) * 0.5) * h
    return {
        "headPose": pose,
        "ear": ear,
        "irisRatioX": iris_x,
        "mouthCenterPx": (round(mouth_cx, 1), round(mouth_cy, 1)),
    }


def _detect_faces_and_pose_cv(bgr: np.ndarray, pipeline_mode: str = "v2") -> Dict[str, Any]:
    """Phát hiện mặt, tư thế 3D, độ mở mắt `EAR` & mống mắt `Iris` (`V0` dùng YuNet 5-pt; `V1/V2` ưu tiên MediaPipe 478)."""
    global _haar_face_cascade, _haar_eye_cascade
    import cv2

    h, w = bgr.shape[:2]
    mode = (pipeline_mode or "v2").strip().lower()

    # Ở V1 / V2 / V2A / V2B: Ưu tiên MediaPipe Tasks FaceLandmarker (478 điểm 3D + Iris + EAR)
    if mode != "v0":
        mp_tasks = _get_mediapipe_tasks_landmarker()
        if mp_tasks is not None:
            try:
                import mediapipe as mp

                rgb = np.ascontiguousarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
                mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                with _detector_lock:
                    res = mp_tasks.detect(mp_img)
                face_lms = getattr(res, "face_landmarks", None) or []
                face_count = len(face_lms)
                if face_count == 1:
                    tel = _extract_478_landmark_telemetry(face_lms[0], w, h)
                    return {
                        "detector": "MEDIAPIPE_TASKS_478_IRIS_SOLVEPNP",
                        "faceCount": 1,
                        **tel,
                    }
                return {
                    "detector": "MEDIAPIPE_TASKS_478_IRIS_SOLVEPNP",
                    "faceCount": face_count,
                    "headPose": {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0},
                    "ear": 0.28,
                    "irisRatioX": 0.5,
                    "mouthCenterPx": None,
                }
            except Exception as exc:
                logger.warning("MediaPipe Tasks detect fallback to OpenCV", error=str(exc))

        mp_mesh = _get_mediapipe_mesh()
        if mp_mesh is not None:
            with _detector_lock:
                rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
                res = mp_mesh.process(rgb)
            multi_lms = getattr(res, "multi_face_landmarks", None) or []
            face_count = len(multi_lms)
            if face_count == 1:
                tel = _extract_478_landmark_telemetry(multi_lms[0].landmark, w, h)
                return {
                    "detector": "MEDIAPIPE_FACEMESH_SOLVEPNP",
                    "faceCount": 1,
                    **tel,
                }
            return {
                "detector": "MEDIAPIPE_FACEMESH_SOLVEPNP",
                "faceCount": face_count,
                "headPose": {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0},
                "ear": 0.28,
                "irisRatioX": 0.5,
                "mouthCenterPx": None,
            }

    # Mốc Baseline V0 (hoặc dự phòng khi thiếu MediaPipe): OpenCV YuNet ONNX 5-Keypoint Detector
    if YUNET_ONNX_PATH.exists() and hasattr(cv2, "FaceDetectorYN"):
        try:
            with _detector_lock:
                yunet = _get_yunet_detector(w, h)
                _, faces = yunet.detect(bgr) if yunet is not None else (0, None)
            face_rows = faces if faces is not None else []
            face_count = len(face_rows)
            pose = {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0}
            mouth_center = None
            if face_count == 1:
                f = face_rows[0]
                bx, by, bw, bh = float(f[0]), float(f[1]), float(f[2]), float(f[3])
                eye_l, eye_r = _order_left_right_pair(
                    (float(f[4]), float(f[5])), (float(f[6]), float(f[7]))
                )
                nose_pt = (float(f[8]), float(f[9]))
                mouth_l, mouth_r = _order_left_right_pair(
                    (float(f[10]), float(f[11])), (float(f[12]), float(f[13]))
                )
                mouth_center = ((mouth_l[0] + mouth_r[0]) * 0.5, (mouth_l[1] + mouth_r[1]) * 0.5)
                chin_pt = (mouth_center[0], by + bh * 0.98)
                pts_2d = np.array(
                    [nose_pt, chin_pt, eye_l, eye_r, mouth_l, mouth_r], dtype=np.float64
                )
                pose = solve_head_pose_pnp(pts_2d, w, h, use_pupil_centers=True)
            return {
                "detector": "OPENCV_YUNET_ONNX_SOLVEPNP",
                "faceCount": face_count,
                "headPose": pose,
                "ear": None,
                "irisRatioX": 0.5,
                "mouthCenterPx": mouth_center,
            }
        except Exception as exc:
            logger.warning("YuNet ONNX inference warning, using Haar fallback", error=str(exc))

    # Tier 1C: Built-in OpenCV Haar Cascade
    with _detector_lock:
        if _haar_face_cascade is None:
            _haar_face_cascade = cv2.CascadeClassifier(
                cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
            )
            _haar_eye_cascade = cv2.CascadeClassifier(
                cv2.data.haarcascades + "haarcascade_eye.xml"
            )
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        gray = cv2.equalizeHist(gray)
        faces = _haar_face_cascade.detectMultiScale(
            gray, scaleFactor=1.12, minNeighbors=5, minSize=(48, 48)
        )

    face_count = len(faces)
    pose = {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0}
    if face_count == 1:
        fx, fy, fw, fh = [float(v) for v in faces[0]]
        roi_gray = gray[int(fy) : int(fy + fh * 0.65), int(fx) : int(fx + fw)]
        with _detector_lock:
            eyes = _haar_eye_cascade.detectMultiScale(roi_gray, scaleFactor=1.1, minNeighbors=3)
        if len(eyes) >= 2:
            eyes_sorted = sorted(eyes, key=lambda e: e[0])[:2]
            e1, e2 = eyes_sorted[0], eyes_sorted[1]
            left_eye = (fx + e1[0] + e1[2] * 0.5, fy + e1[1] + e1[3] * 0.5)
            right_eye = (fx + e2[0] + e2[2] * 0.5, fy + e2[1] + e2[3] * 0.5)
        else:
            left_eye = (fx + fw * 0.32, fy + fh * 0.36)
            right_eye = (fx + fw * 0.68, fy + fh * 0.36)

        eye_mid_x = (left_eye[0] + right_eye[0]) * 0.5
        box_mid_x = fx + fw * 0.5
        asym_shift = (eye_mid_x - box_mid_x) * 0.6
        nose_pt = (box_mid_x + asym_shift, fy + fh * 0.56)
        chin_pt = (box_mid_x, fy + fh * 0.96)
        left_mouth = (fx + fw * 0.36 + asym_shift * 0.4, fy + fh * 0.78)
        right_mouth = (fx + fw * 0.64 + asym_shift * 0.4, fy + fh * 0.78)
        pts_2d = np.array(
            [nose_pt, chin_pt, left_eye, right_eye, left_mouth, right_mouth], dtype=np.float64
        )
        pose = solve_head_pose_pnp(pts_2d, w, h, use_pupil_centers=True)

    return {
        "detector": "OPENCV_HAAR_SOLVEPNP",
        "faceCount": face_count,
        "headPose": pose,
        "ear": None,
        "irisRatioX": 0.5,
        "mouthCenterPx": None,
    }


def apply_coco_benign_drinkware_veto(
    raw_candidates: List[Dict[str, Any]],
    benign_boxes: List[Dict[str, Any]],
    mouth_center_px: Optional[Tuple[float, float]] = None,
    img_diag_px: float = 800.0,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Lọc bỏ báo động giả `PHONE_DETECTED` khi vật thể cầm tay thực chất là cốc/chai nước (`cup: 41`, `bottle: 39`).

    Kết hợp 2 tầng đối chiếu nội bộ tốn `0 ms` (không gọi Gemini API):
      1. Điểm xác suất nội bộ trên cùng anchor (`benignDrinkScore` của `cup`/`bottle` so với `cell phone`),
         ưu tiên cao hơn khi tâm vật thể đưa lại gần vùng miệng (`mouth_center_px`) trong động tác uống nước.
      2. Độ chồng lấp không gian (`IoU >= 0.45`) giữa hộp `cell phone` và hộp `cup`/`bottle` đã qua NMS.
    """
    filtered_prohibited: List[Dict[str, Any]] = []
    vetoed_as_benign: List[Dict[str, Any]] = list(benign_boxes)

    for cand in raw_candidates:
        if cand.get("eventType") != "PHONE_DETECTED":
            filtered_prohibited.append(cand)
            continue

        phone_conf = float(cand.get("confidence", 0.0))
        anchor_drink_conf = float(cand.get("benignDrinkScore", 0.0))
        bbox = cand.get("bbox") or [0, 0, 1, 1]
        cx = bbox[0] + bbox[2] * 0.5
        cy = bbox[1] + bbox[3] * 0.5

        near_mouth = False
        if mouth_center_px is not None:
            dist_mouth = _dist2d_xy((cx, cy), mouth_center_px)
            near_mouth = dist_mouth <= max(90.0, img_diag_px * 0.20)

        # Điều kiện 1: Cùng anchor có điểm cup/bottle đáng kể (đặc biệt khi kề vùng miệng)
        veto_by_anchor = (
            anchor_drink_conf >= 0.25 and anchor_drink_conf >= phone_conf * 0.75
        ) or (
            near_mouth and anchor_drink_conf >= 0.18 and anchor_drink_conf >= phone_conf * 0.55
        )

        # Điều kiện 2: Chồng lấp trực tiếp với một hộp cup/bottle độc lập
        veto_by_overlap = False
        matched_label = str(cand.get("benignDrinkLabel") or "cup")
        for b_obj in benign_boxes:
            if _bbox_iou_xywh(bbox, b_obj["bbox"]) >= 0.45:
                b_conf = float(b_obj["confidence"])
                if b_conf >= phone_conf * 0.78 or (near_mouth and b_conf >= 0.30):
                    veto_by_overlap = True
                    matched_label = str(b_obj.get("label") or "cup")
                    break

        if veto_by_anchor or veto_by_overlap:
            vetoed_as_benign.append(
                {
                    "label": matched_label,
                    "confidence": round(max(anchor_drink_conf, phone_conf), 3),
                    "bbox": bbox,
                    "vetoedFalsePhone": True,
                }
            )
        else:
            clean_cand = {
                k: v
                for k, v in cand.items()
                if k not in ("benignDrinkScore", "benignDrinkLabel")
            }
            filtered_prohibited.append(clean_cand)

    return filtered_prohibited, vetoed_as_benign


def _detect_prohibited_objects_yolo(
    bgr: np.ndarray,
    input_size_override: Optional[int] = None,
    pipeline_mode: str = "v2",
    yolo_model_override: Optional[str] = None,
    mouth_center_px: Optional[Tuple[float, float]] = None,
    preferred_device: Optional[str] = None,
) -> Dict[str, Any]:
    """Chạy mô hình `YOLO ONNX` (`v8n` cho V0; `11m/11s` cho V1/V2) kèm đối chiếu lớp lành tính `cup`/`bottle`."""
    mode = (pipeline_mode or "v2").strip().lower()
    effective_model = yolo_model_override or ("yolov8n.onnx" if mode == "v0" else None)
    sess, model_name = _get_yolo_session(
        yolo_model_override=effective_model,
        preferred_device=preferred_device,
    )
    if sess is None or not has_package("cv2"):
        return {
            "enabled": False,
            "modelName": model_name,
            "objects": [],
            "benignObjects": [],
            "personCount": 0,
        }

    import cv2

    orig_h, orig_w = bgr.shape[:2]
    img_diag = math.hypot(orig_w, orig_h)
    inp_shape = sess.get_inputs()[0].shape
    static_dim = (
        int(inp_shape[2])
        if len(inp_shape) >= 4 and isinstance(inp_shape[2], int) and inp_shape[2] > 0
        else None
    )
    inp_size = static_dim or int(input_size_override or settings.PROCTOR_INPUT_SIZE or 640)

    scale = min(inp_size / orig_w, inp_size / orig_h)
    nw, nh = int(round(orig_w * scale)), int(round(orig_h * scale))
    resized = cv2.resize(bgr, (nw, nh), interpolation=cv2.INTER_LINEAR)

    canvas = np.full((inp_size, inp_size, 3), 114, dtype=np.uint8)
    pad_x = (inp_size - nw) // 2
    pad_y = (inp_size - nh) // 2
    canvas[pad_y : pad_y + nh, pad_x : pad_x + nw] = resized

    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    inp_meta = sess.get_inputs()[0]
    inp_dtype = np.float16 if "float16" in str(inp_meta.type).lower() else np.float32
    blob = np.transpose(rgb, (2, 0, 1))[np.newaxis, ...].astype(inp_dtype, copy=False)

    input_name = inp_meta.name
    outputs = sess.run(None, {input_name: blob})
    preds = np.squeeze(outputs[0]).astype(np.float32, copy=False)
    if preds.ndim == 2 and preds.shape[0] < preds.shape[1] and preds.shape[0] <= 128:
        preds = preds.T

    class_scores = preds[:, 4:]
    num_classes = int(class_scores.shape[1])
    is_custom_proctor_head = num_classes in (4, 5)
    prohibited_map = (
        PROCTOR_CUSTOM_PROHIBITED_CLASSES if is_custom_proctor_head else COCO_PROHIBITED_CLASSES
    )
    benign_map: Dict[int, str] = (
        ({4: "drinkware"} if num_classes == 5 else {})
        if is_custom_proctor_head
        else COCO_BENIGN_DRINKWARE_CLASSES
    )

    class_ids = np.argmax(class_scores, axis=1)
    max_confs = class_scores[np.arange(len(preds)), class_ids]

    keep_mask = max_confs >= 0.30
    boxes_xywh = preds[keep_mask, :4]
    kept_scores = class_scores[keep_mask]
    kept_ids = class_ids[keep_mask]
    kept_confs = max_confs[keep_mask]

    if len(boxes_xywh) == 0:
        return {
            "enabled": True,
            "modelName": model_name,
            "numClasses": num_classes,
            "objects": [],
            "benignObjects": [],
            "personCount": 0,
        }

    nms_boxes: List[List[int]] = []
    for bx, by, bw, bh in boxes_xywh:
        x1 = int((bx - bw / 2 - pad_x) / scale)
        y1 = int((by - bh / 2 - pad_y) / scale)
        w_box = int(bw / scale)
        h_box = int(bh / scale)
        nms_boxes.append([max(0, x1), max(0, y1), max(1, w_box), max(1, h_box)])

    indices = cv2.dnn.NMSBoxes(nms_boxes, kept_confs.tolist(), 0.30, 0.45)
    flat_idx = indices.flatten().tolist() if len(indices) > 0 else []

    raw_prohibited: List[Dict[str, Any]] = []
    benign_detected: List[Dict[str, Any]] = []
    person_count = 0

    for idx in flat_idx:
        cid = int(kept_ids[idx])
        conf = round(float(kept_confs[idx]), 3)
        row_scores = kept_scores[idx]

        if cid == 0 and conf >= 0.48:
            person_count += 1
        elif cid in benign_map and conf >= 0.32:
            benign_detected.append(
                {
                    "classId": cid,
                    "label": benign_map[cid],
                    "confidence": conf,
                    "bbox": nms_boxes[idx],
                }
            )
        elif cid in prohibited_map and conf >= 0.42:
            label, ev_type, risk_delta = prohibited_map[cid]
            benign_pairs = [
                (float(row_scores[b_cid]), b_name)
                for b_cid, b_name in benign_map.items()
                if len(row_scores) > b_cid
            ]
            best_benign_score, best_benign_label = (
                max(benign_pairs, key=lambda pair: pair[0]) if benign_pairs else (0.0, "cup")
            )
            raw_prohibited.append(
                {
                    "classId": cid,
                    "label": label,
                    "eventType": ev_type,
                    "confidence": conf,
                    "riskDelta": risk_delta,
                    "bbox": nms_boxes[idx],
                    "benignDrinkScore": best_benign_score,
                    "benignDrinkLabel": best_benign_label,
                }
            )

    if mode == "v0":
        clean_v0 = [
            {k: v for k, v in item.items() if k not in ("benignDrinkScore", "benignDrinkLabel")}
            for item in raw_prohibited
        ]
        return {
            "enabled": True,
            "modelName": model_name,
            "objects": clean_v0,
            "benignObjects": [],
            "personCount": person_count,
        }

    prohibited, benign_out = apply_coco_benign_drinkware_veto(
        raw_prohibited,
        benign_detected,
        mouth_center_px=mouth_center_px,
        img_diag_px=img_diag,
    )
    return {
        "enabled": True,
        "modelName": model_name,
        "objects": prohibited,
        "benignObjects": benign_out,
        "personCount": person_count,
    }


def _run_tier1_local_cv_from_bytes_sync(
    img_bytes: bytes,
    input_size_override: Optional[int] = None,
    pipeline_mode: str = "v2",
    yolo_model_override: Optional[str] = None,
    preferred_device: Optional[str] = None,
) -> Tuple[Optional[np.ndarray], bytes, Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """Thực thi đồng bộ giải mã byte JPEG + Face/Pose/Iris + YOLO trong worker thread."""
    bgr = decode_image_bytes(img_bytes)
    if bgr is None:
        return None, img_bytes, None, None
    face_res = _detect_faces_and_pose_cv(bgr, pipeline_mode=pipeline_mode)
    yolo_res = _detect_prohibited_objects_yolo(
        bgr,
        input_size_override=input_size_override,
        pipeline_mode=pipeline_mode,
        yolo_model_override=yolo_model_override,
        mouth_center_px=face_res.get("mouthCenterPx"),
        preferred_device=preferred_device,
    )
    return bgr, img_bytes, face_res, yolo_res


def _run_tier1_local_cv_sync(
    image_base64: str,
    input_size_override: Optional[int] = None,
    pipeline_mode: str = "v2",
    yolo_model_override: Optional[str] = None,
    preferred_device: Optional[str] = None,
) -> Tuple[Optional[np.ndarray], bytes, Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """Thực thi đồng bộ giải mã ảnh Base64 + Face/Pose/Iris + YOLO trong worker thread."""
    bgr, img_bytes = decode_base64_image(image_base64)
    if bgr is None:
        return None, img_bytes, None, None
    face_res = _detect_faces_and_pose_cv(bgr, pipeline_mode=pipeline_mode)
    yolo_res = _detect_prohibited_objects_yolo(
        bgr,
        input_size_override=input_size_override,
        pipeline_mode=pipeline_mode,
        yolo_model_override=yolo_model_override,
        mouth_center_px=face_res.get("mouthCenterPx"),
        preferred_device=preferred_device,
    )
    return bgr, img_bytes, face_res, yolo_res


async def _verify_with_gemini_vision(
    img_bytes: bytes, flagged_reasons: List[str]
) -> Optional[Dict[str, Any]]:
    """Tầng 2 (Cloud VLM Arbitrator): Dùng khóa `proctor` ưu tiên + xoay vòng đa khóa có Cooldown."""
    if not img_bytes:
        return None
    attempt_plan = build_gemini_attempt_plan(domain="proctor", max_attempts=3)
    if not attempt_plan:
        return None

    b64_data = base64.b64encode(img_bytes).decode("ascii")
    client = get_http_client()
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"inlineData": {"mimeType": "image/jpeg", "data": b64_data}},
                    {
                        "text": (
                            f"Tầng Edge CV vừa nghi ngờ vật thể gian lận trong phòng thi với mã: {', '.join(flagged_reasons)}. "
                            "Lưu ý cần phân biệt rõ các vật dụng đời thường vô hại (chuột máy tính, máy cạo râu, điều khiển điều hòa/TV, hộp kính, cốc/bình nước, ví tiền, sạc dự phòng, bút, lọn tóc che tai, tay chống cằm) "
                            "với thiết bị gian lận THỰC SỰ (điện thoại thông minh có màn hình/cụm ống kính camera sau, tai nghe nhét tai/chụp tai earphone/earbuds/headset, phao thi giấy/sách vở mở). "
                            "Nếu không thấy rõ đặc trưng của điện thoại/tai nghe/tài liệu, bắt buộc trả `violationConfirmed: false` để không phạt oan thí sinh. "
                            "Trả về JSON thuần: "
                            '{"violationConfirmed": true/false, "detectedItem": "smartphone|cheat_sheet|earphone|computer_mouse|shaver_or_gadget|drinkware|benign_object", "noteVi": "1 câu giải thích ngắn tiếng Việt"}'
                        )
                    },
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.1,
            "maxOutputTokens": 200,
            "responseMimeType": "application/json",
        },
    }

    for api_key, model_name in attempt_plan:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
        try:
            res = await client.post(
                url,
                headers={"x-goog-api-key": api_key},
                json=payload,
                timeout=8.0,
            )
            if res.status_code in (400, 403, 404, 429, 503):
                mark_key_model_cooldown(api_key, model_name, res.status_code, res.text[:200])
                logger.warning(
                    "Proctoring VLM key/model busy or rate-limited, rotating to next candidate",
                    key_mask=mask_api_key(api_key),
                    model=model_name,
                    status=res.status_code,
                )
                continue
            res.raise_for_status()
            parts = ((res.json().get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            raw_text = "".join(str(p.get("text") or "") for p in parts if not p.get("thought")).strip()
            if raw_text:
                cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.IGNORECASE).strip()
                try:
                    parsed = json.loads(cleaned)
                    if isinstance(parsed, dict):
                        confirmed = bool(parsed.get("violationConfirmed", True))
                        return {
                            "verified": True,
                            "violationConfirmed": confirmed,
                            "detectedItem": str(parsed.get("detectedItem") or "unknown"),
                            "model": model_name,
                            "vlmNote": str(parsed.get("noteVi") or raw_text)[:220],
                        }
                except Exception:
                    pass
                return {
                    "verified": True,
                    "violationConfirmed": True,
                    "detectedItem": "unparsed",
                    "model": model_name,
                    "vlmNote": raw_text[:220],
                }
        except Exception as exc:
            logger.warning(
                "Gemini Vision Tier-2 candidate failed",
                key_mask=mask_api_key(api_key),
                model=model_name,
                error=str(exc),
            )
    return None


def should_escalate_to_vlm_arbitrator(
    primary_event: str,
    confidence: float,
    pipeline_mode: str = "v2",
    escalate_vlm: bool = True,
) -> bool:
    """Khiên bảo vệ Quota Gemini: Cấm gọi cho `NO_FACE`/`MULTI_FACE`/`LOOK_AWAY`; ở V2 chỉ gọi vùng xám nghi ngờ `< 0.78`."""
    if not escalate_vlm:
        return False
    if primary_event not in VLM_ELIGIBLE_OBJECT_EVENTS:
        return False
    mode = (pipeline_mode or "v2").strip().lower()
    if mode in ("v2", "v2a", "v2b") and confidence >= VLM_HIGH_CONF_BYPASS_THRESHOLD:
        return False
    return True


async def _assemble_proctoring_verdict(
    t0: float,
    bgr: Optional[np.ndarray],
    img_bytes: bytes,
    face_res: Optional[Dict[str, Any]],
    yolo_res: Optional[Dict[str, Any]],
    escalate_vlm: bool,
    pipeline_mode: str,
) -> Dict[str, Any]:
    """Hợp nhất kết quả Face/Pose/Iris + YOLO + Khiên VLM thành hợp đồng JSON thống nhất cho API & WebSocket."""
    if bgr is None or face_res is None or yolo_res is None:
        return {
            "status": "INVALID_IMAGE",
            "state": "NORMAL",
            "eventType": "CAMERA_NORMAL",
            "confidence": 0.0,
            "riskDelta": 0.0,
            "faceCount": 1,
            "headPose": {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0},
            "ear": 0.28,
            "irisRatioX": 0.5,
            "prohibitedObjects": [],
            "benignObjects": [],
            "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
        }

    mode = (pipeline_mode or "v2").strip().lower()
    face_count = int(face_res["faceCount"])
    if yolo_res["personCount"] > face_count and yolo_res["personCount"] >= 2:
        face_count = int(yolo_res["personCount"])

    pose = face_res["headPose"]
    yaw = abs(float(pose.get("yawDeg", 0.0)))
    pitch = abs(float(pose.get("pitchDeg", 0.0)))
    ear = face_res.get("ear")
    iris_ratio_x = float(face_res.get("irisRatioX", 0.5))
    prohibited = yolo_res["objects"]
    benign_objs = yolo_res.get("benignObjects") or []

    anomalies: List[Tuple[str, float, float, str]] = []
    if any(obj["eventType"] == "PHONE_DETECTED" for obj in prohibited):
        ph = next(obj for obj in prohibited if obj["eventType"] == "PHONE_DETECTED")
        anomalies.append(
            (
                "PHONE_DETECTED",
                float(ph["confidence"]),
                30.0,
                "Phát hiện điện thoại di động trong khung hình phòng thi (YOLO ONNX).",
            )
        )
    if mode != "v0" and any(obj["eventType"] == "EARPHONE_DETECTED" for obj in prohibited):
        ep = next(obj for obj in prohibited if obj["eventType"] == "EARPHONE_DETECTED")
        anomalies.append(
            (
                "EARPHONE_DETECTED",
                float(ep["confidence"]),
                25.0,
                "Phát hiện tai nghe (earphone/headset) đeo trong khung hình phòng thi (YOLO ONNX).",
            )
        )
    if mode != "v0" and any(obj["eventType"] == "BOOK_DETECTED" for obj in prohibited):
        bk = next(obj for obj in prohibited if obj["eventType"] == "BOOK_DETECTED")
        anomalies.append(
            (
                "BOOK_DETECTED",
                float(bk["confidence"]),
                20.0,
                "Phát hiện phao thi, tài liệu giấy hoặc sách mở trong khung hình phòng thi.",
            )
        )
    if mode != "v0" and any(obj["eventType"] == "SECOND_SCREEN_DETECTED" for obj in prohibited):
        sc = next(obj for obj in prohibited if obj["eventType"] == "SECOND_SCREEN_DETECTED")
        anomalies.append(
            (
                "SECOND_SCREEN_DETECTED",
                float(sc["confidence"]),
                15.0,
                "Phát hiện màn hình thiết bị phụ xuất hiện trong góc quan sát.",
            )
        )
    if face_count >= 2:
        anomalies.append(
            (
                "MULTI_FACE",
                0.92,
                25.0,
                f"Phát hiện {face_count} người xuất hiện đồng thời trong khung hình Camera.",
            )
        )
    elif face_count == 0:
        anomalies.append(
            (
                "NO_FACE",
                0.88,
                15.0,
                "Không tìm thấy khuôn mặt thí sinh trước khung hình Camera giám sát.",
            )
        )
    elif yaw > 32.0 or pitch > 28.0:
        anomalies.append(
            (
                "LOOK_AWAY",
                round(min(0.96, 0.65 + max(yaw - 32.0, pitch - 28.0) / 60.0), 2),
                0.0,
                f"Góc nghiêng đầu vượt ngưỡng an toàn (Yaw={pose['yawDeg']}°, Pitch={pose['pitchDeg']}°).",
            )
        )

    vlm_verification = None
    if anomalies and should_escalate_to_vlm_arbitrator(
        primary_event=anomalies[0][0],
        confidence=anomalies[0][1],
        pipeline_mode=mode,
        escalate_vlm=escalate_vlm,
    ):
        vlm_verification = await _verify_with_gemini_vision(
            img_bytes, [a[0] for a in anomalies if a[0] in VLM_ELIGIBLE_OBJECT_EVENTS]
        )

    if not anomalies:
        primary_event = "CAMERA_NORMAL"
        ui_state = "NORMAL"
        conf = 0.96
        risk_delta = 0.0
        msg = "Camera ổn định — Khuôn mặt & góc nhìn hợp lệ."
    else:
        primary_event, conf, risk_delta, msg = anomalies[0]
        if (
            mode in ("v2", "v2a", "v2b")
            and vlm_verification
            and vlm_verification.get("violationConfirmed") is False
            and primary_event in VLM_ELIGIBLE_OBJECT_EVENTS
        ):
            primary_event = "BENIGN_OBJECT_CLEARED"
            ui_state = "NORMAL"
            risk_delta = 0.0
            prohibited = []
            note = vlm_verification.get("vlmNote") or "Vật thể lành tính"
            msg = f"Đã xác minh không phải thiết bị gian lận ({note})."
        else:
            ui_state = "ALERT" if primary_event in ("PHONE_DETECTED", "MULTI_FACE") else "WARNING"
            if vlm_verification and vlm_verification.get("vlmNote"):
                msg = f"{msg} [Xác minh VLM: {vlm_verification['vlmNote']}]"

    return {
        "status": "ANALYZED",
        "detectorTier1": face_res["detector"],
        "yoloModel": yolo_res.get("modelName"),
        "yoloObjectDetectorActive": bool(yolo_res["enabled"]),
        "vlmTier2Escalation": vlm_verification,
        "state": ui_state,
        "eventType": primary_event,
        "confidence": conf,
        "riskDelta": risk_delta,
        "message": msg,
        "faceCount": face_count,
        "headPose": pose,
        "ear": ear,
        "irisRatioX": iris_ratio_x,
        "imageSize": [int(bgr.shape[1]), int(bgr.shape[0])],
        "prohibitedObjects": prohibited,
        "benignObjects": benign_objs,
        "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
    }


async def analyze_exam_frame(
    image_base64: str,
    escalate_vlm: bool = True,
    input_size_override: Optional[int] = None,
    pipeline_mode: str = "v2",
    yolo_model_override: Optional[str] = None,
    preferred_device: Optional[str] = None,
) -> Dict[str, Any]:
    """Phân tích khung hình giám sát thi định dạng Base64 (`V0` | `V1` | `V2` | `V2A` | `V2B`)."""
    t0 = time.perf_counter()
    loop = asyncio.get_running_loop()
    bgr, img_bytes, face_res, yolo_res = await loop.run_in_executor(
        _cv_executor,
        _run_tier1_local_cv_sync,
        image_base64,
        input_size_override,
        pipeline_mode,
        yolo_model_override,
        preferred_device,
    )
    return await _assemble_proctoring_verdict(
        t0, bgr, img_bytes, face_res, yolo_res, escalate_vlm, pipeline_mode
    )


async def analyze_exam_frame_bytes(
    img_bytes: bytes,
    escalate_vlm: bool = True,
    input_size_override: Optional[int] = None,
    pipeline_mode: str = "v2b",
    yolo_model_override: Optional[str] = None,
    preferred_device: Optional[str] = None,
) -> Dict[str, Any]:
    """Phân tích trực tiếp byte JPEG nhị phân (không tốn CPU giải mã Base64) phục vụ luồng WebSocket `V2B`."""
    t0 = time.perf_counter()
    loop = asyncio.get_running_loop()
    bgr, raw_bytes, face_res, yolo_res = await loop.run_in_executor(
        _cv_executor,
        _run_tier1_local_cv_from_bytes_sync,
        img_bytes,
        input_size_override,
        pipeline_mode,
        yolo_model_override,
        preferred_device,
    )
    return await _assemble_proctoring_verdict(
        t0, bgr, raw_bytes, face_res, yolo_res, escalate_vlm, pipeline_mode
    )
