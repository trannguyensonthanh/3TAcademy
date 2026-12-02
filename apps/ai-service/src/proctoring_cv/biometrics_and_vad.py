"""
Sinh trắc học Khuôn mặt Chống Thi Hộ (`ArcFace / MobileFaceNet 512-dim`) & Giám sát Âm thanh (`Silero VAD ONNX`)
----------------------------------------------------------------------------------------------------------------
1. `extract_arcface_512_from_bytes` & `verify_face_against_reference_bytes`:
   - Căn chỉnh khuôn mặt theo 5 điểm mốc chuẩn (`112x112` Similarity Transform) từ MediaPipe 478 / YuNet.
   - Trích xuất vector đơn vị 512 chiều bằng `w600k_mbf.onnx` (MobileFaceNet huấn luyện trên WebFace600K),
     khớp 1-1 với cột `user_profiles.face_embedding vector(512)` trong PostgreSQL.
   - Kiểm định chất lượng ảnh mẫu đầu vào (số mặt, độ sáng, góc chính diện, kích thước khuôn mặt) để hướng dẫn
     học viên bằng tiếng Việt tự nhiên ngay khi đăng ký trong Hồ sơ cá nhân hoặc Check-in Phòng thi.
2. `analyze_exam_audio_vad_bytes`:
   - Giải mã WAV PCM / WebM / MP4 sang sóng âm `16kHz Mono float32`.
   - Chạy mạng nơ-ron `Silero VAD ONNX` (`silero_vad.onnx`, cửa sổ `512` mẫu = `32ms`) kết hợp ngưỡng năng lượng
     dBFS để phân biệt tiếng người đọc nhắc bài (`>= 2.2s`) với tiếng gõ bàn phím, click chuột hoặc quạt máy.
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
import io
import math
from pathlib import Path
import tempfile
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
import wave
import numpy as np

from ..core.logging import logger
from ..core.model_registry import (
    ARCFACE_MBF_ONNX_PATH,
    SILERO_VAD_ONNX_PATH,
    YUNET_ONNX_PATH,
    has_package,
    resolve_onnx_providers,
)
from ..live_copilot.asr_whisper import _decode_media_via_pyav_16k_wav, load_wav16k_float32
from .detector import (
    _get_mediapipe_tasks_landmarker,
    _get_yunet_detector,
    _order_left_right_pair,
    decode_image_bytes,
    solve_head_pose_pnp,
)

# Tọa độ 5 điểm mốc chuẩn ArcFace trên khung ảnh căn chỉnh 112x112:
# [Mắt trái ảnh, Mắt phải ảnh, Đầu mũi, Khóe miệng trái ảnh, Khóe miệng phải ảnh]
ARCFACE_TEMPLATE_112 = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)

_bio_lock = threading.Lock()
_bio_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="proctor-bio")
_arcface_session: Any = None
_silero_vad_session: Any = None


def _get_arcface_session() -> Any:
    """Khởi tạo lười phiên ONNX Runtime cho `w600k_mbf.onnx` (ArcFace 512-dim)."""
    global _arcface_session
    if _arcface_session is not None:
        return _arcface_session
    if not (has_package("onnxruntime") and ARCFACE_MBF_ONNX_PATH.exists()):
        return None
    with _bio_lock:
        if _arcface_session is not None:
            return _arcface_session
        try:
            import onnxruntime as ort

            # Chạy MobileFaceNet 112x112 trực tiếp trên CPU (~5ms) để tốn 0 MB VRAM, tránh tranh chấp bộ nhớ cuDNN trên GPU 4GB
            _arcface_session = ort.InferenceSession(
                str(ARCFACE_MBF_ONNX_PATH), providers=["CPUExecutionProvider"]
            )
            return _arcface_session
        except Exception as exc:
            logger.warning("ArcFace ONNX init failed", error=str(exc))
            return None


def _get_silero_vad_session() -> Any:
    """Khởi tạo lười phiên ONNX Runtime trên CPU cho `silero_vad.onnx` (~2.2MB, < 2ms/giây âm thanh)."""
    global _silero_vad_session
    if _silero_vad_session is not None:
        return _silero_vad_session
    if not (has_package("onnxruntime") and SILERO_VAD_ONNX_PATH.exists()):
        return None
    with _bio_lock:
        if _silero_vad_session is not None:
            return _silero_vad_session
        try:
            import onnxruntime as ort

            _silero_vad_session = ort.InferenceSession(
                str(SILERO_VAD_ONNX_PATH), providers=["CPUExecutionProvider"]
            )
            return _silero_vad_session
        except Exception as exc:
            logger.warning("Silero VAD ONNX init failed", error=str(exc))
            return None


def _detect_single_face_5pts_and_pose(bgr: np.ndarray) -> Dict[str, Any]:
    """Trích xuất số khuôn mặt, 5 điểm mốc mắt-mũi-miệng, hộp bao và góc đầu 3D."""
    import cv2

    h, w = bgr.shape[:2]
    mean_luma = float(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).mean())

    mp_tasks = _get_mediapipe_tasks_landmarker()
    if mp_tasks is not None:
        try:
            import mediapipe as mp

            rgb = np.ascontiguousarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            with _bio_lock:
                res = mp_tasks.detect(mp_img)
            face_lms = getattr(res, "face_landmarks", None) or []
            if len(face_lms) != 1:
                return {"faceCount": len(face_lms), "meanLuma": round(mean_luma, 1)}

            lm = face_lms[0]
            if len(lm) >= 474:
                eye_l_raw = (float(lm[468].x * w), float(lm[468].y * h))
                eye_r_raw = (float(lm[473].x * w), float(lm[473].y * h))
            else:
                eye_l_raw = ((float(lm[33].x) + float(lm[133].x)) * 0.5 * w, (float(lm[33].y) + float(lm[133].y)) * 0.5 * h)
                eye_r_raw = ((float(lm[362].x) + float(lm[263].x)) * 0.5 * w, (float(lm[362].y) + float(lm[263].y)) * 0.5 * h)

            eye_l, eye_r = _order_left_right_pair(eye_l_raw, eye_r_raw)
            nose = (float(lm[1].x * w), float(lm[1].y * h))
            mouth_l, mouth_r = _order_left_right_pair(
                (float(lm[61].x * w), float(lm[61].y * h)),
                (float(lm[291].x * w), float(lm[291].y * h)),
            )

            xs = [float(p.x * w) for p in lm]
            ys = [float(p.y * h) for p in lm]
            x1, y1 = max(0, int(min(xs))), max(0, int(min(ys)))
            x2, y2 = min(w, int(max(xs))), min(h, int(max(ys)))

            pts_pnp = np.array(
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
            pose = solve_head_pose_pnp(pts_pnp, w, h, use_pupil_centers=False)
            pts_5 = np.array([eye_l, eye_r, nose, mouth_l, mouth_r], dtype=np.float32)
            return {
                "faceCount": 1,
                "meanLuma": round(mean_luma, 1),
                "pts5": pts_5,
                "bbox": [x1, y1, max(1, x2 - x1), max(1, y2 - y1)],
                "headPose": pose,
                "interEyePx": round(math.hypot(eye_r[0] - eye_l[0], eye_r[1] - eye_l[1]), 1),
            }
        except Exception as exc:
            logger.warning("MediaPipe 5pt extraction fallback to YuNet", error=str(exc))

    if YUNET_ONNX_PATH.exists() and hasattr(cv2, "FaceDetectorYN"):
        yunet = _get_yunet_detector(w, h)
        _, faces = yunet.detect(bgr) if yunet is not None else (0, None)
        rows = faces if faces is not None else []
        if len(rows) != 1:
            return {"faceCount": len(rows), "meanLuma": round(mean_luma, 1)}
        f = rows[0]
        bx, by, bw, bh = int(f[0]), int(f[1]), int(f[2]), int(f[3])
        eye_l, eye_r = _order_left_right_pair((float(f[4]), float(f[5])), (float(f[6]), float(f[7])))
        nose = (float(f[8]), float(f[9]))
        mouth_l, mouth_r = _order_left_right_pair((float(f[10]), float(f[11])), (float(f[12]), float(f[13])))
        chin = ((mouth_l[0] + mouth_r[0]) * 0.5, float(by + bh * 0.98))
        pose = solve_head_pose_pnp(
            np.array([nose, chin, eye_l, eye_r, mouth_l, mouth_r], dtype=np.float64),
            w,
            h,
            use_pupil_centers=True,
        )
        return {
            "faceCount": 1,
            "meanLuma": round(mean_luma, 1),
            "pts5": np.array([eye_l, eye_r, nose, mouth_l, mouth_r], dtype=np.float32),
            "bbox": [max(0, bx), max(0, by), max(1, bw), max(1, bh)],
            "headPose": pose,
            "interEyePx": round(math.hypot(eye_r[0] - eye_l[0], eye_r[1] - eye_l[1]), 1),
        }

    return {"faceCount": 0, "meanLuma": round(mean_luma, 1)}


def _compute_arcface_embedding_sync(
    img_bytes: bytes, strict_enrollment_quality: bool = True
) -> Dict[str, Any]:
    """Căn chỉnh 5 điểm mốc khuôn mặt -> 112x112 -> suy luận vector đơn vị 512 chiều (`w600k_mbf.onnx`)."""
    import cv2

    t0 = time.perf_counter()
    bgr = decode_image_bytes(img_bytes)
    if bgr is None:
        return {
            "ok": False,
            "reasonCode": "INVALID_IMAGE",
            "faceCount": 0,
            "messageVi": "Ảnh chụp từ camera không hợp lệ, vui lòng thử chụp lại.",
            "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
        }

    det = _detect_single_face_5pts_and_pose(bgr)
    fc = int(det.get("faceCount", 0))
    luma = float(det.get("meanLuma", 100.0))

    if fc == 0:
        return {
            "ok": False,
            "reasonCode": "NO_FACE",
            "faceCount": 0,
            "meanLuma": luma,
            "messageVi": "Chưa nhận diện được khuôn mặt. Vui lòng ngồi chính diện trước camera ở nơi đủ sáng.",
            "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
        }
    if fc >= 2:
        return {
            "ok": False,
            "reasonCode": "MULTI_FACE",
            "faceCount": fc,
            "meanLuma": luma,
            "messageVi": f"Phát hiện {fc} khuôn mặt trong khung hình. Vui lòng đảm bảo chỉ có mình bạn trước camera.",
            "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
        }

    pose = det["headPose"]
    inter_eye = float(det["interEyePx"])
    yaw = abs(float(pose.get("yawDeg", 0.0)))
    pitch = abs(float(pose.get("pitchDeg", 0.0)))

    if strict_enrollment_quality:
        if luma < 32.0:
            return {
                "ok": False,
                "reasonCode": "LOW_LIGHT",
                "faceCount": 1,
                "headPose": pose,
                "meanLuma": luma,
                "messageVi": "Ánh sáng hiện tại hơi tối. Bạn vui lòng bật thêm đèn hoặc hướng mặt về phía nguồn sáng nhé.",
                "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
            }
        if inter_eye < 26.0:
            return {
                "ok": False,
                "reasonCode": "FACE_TOO_SMALL",
                "faceCount": 1,
                "headPose": pose,
                "meanLuma": luma,
                "messageVi": "Khuôn mặt hơi xa camera. Bạn vui lòng ngồi gần màn hình hơn một chút để lấy mẫu rõ nét.",
                "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
            }
        if yaw > 26.0 or pitch > 22.0:
            return {
                "ok": False,
                "reasonCode": "POSE_TILTED",
                "faceCount": 1,
                "headPose": pose,
                "meanLuma": luma,
                "messageVi": "Khuôn mặt đang nghiêng lệch góc. Vui lòng nhìn thẳng vào chính giữa camera khi chụp ảnh mẫu.",
                "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
            }

    pts5 = det["pts5"]
    tform, _ = cv2.estimateAffinePartial2D(pts5, ARCFACE_TEMPLATE_112, method=cv2.LMEDS)
    if tform is not None:
        aligned_bgr = cv2.warpAffine(bgr, tform, (112, 112), borderValue=0.0)
    else:
        bx, by, bw, bh = det["bbox"]
        crop = bgr[by : by + bh, bx : bx + bw]
        aligned_bgr = cv2.resize(crop, (112, 112), interpolation=cv2.INTER_LINEAR)

    sess = _get_arcface_session()
    if sess is not None:
        rgb = cv2.cvtColor(aligned_bgr, cv2.COLOR_BGR2RGB).astype(np.float32)
        blob = np.transpose((rgb - 127.5) / 127.5, (2, 0, 1))[np.newaxis, ...]
        inp_name = sess.get_inputs()[0].name
        raw_vec = np.squeeze(sess.run(None, {inp_name: blob})[0]).astype(np.float32)
        model_used = "ARCFACE_W600K_MBF_512D"
    else:
        # Dự phòng bất biến hình học + phổ xám chuẩn hóa L2 512 chiều nếu môi trường test thiếu file ONNX
        gray_16x32 = cv2.resize(cv2.cvtColor(aligned_bgr, cv2.COLOR_BGR2GRAY), (32, 16)).astype(np.float32)
        raw_vec = (gray_16x32.flatten() - float(gray_16x32.mean())).astype(np.float32)
        model_used = "GEOMETRIC_APPEARANCE_FALLBACK_512D"

    norm = float(np.linalg.norm(raw_vec))
    unit_vec = (raw_vec / norm) if norm > 1e-8 else np.zeros(512, dtype=np.float32)

    quality_score = round(
        min(
            99.0,
            max(
                60.0,
                100.0
                - max(0.0, yaw - 5.0) * 0.7
                - max(0.0, pitch - 5.0) * 0.7
                - (12.0 if luma < 65.0 else 0.0),
            ),
        ),
        1,
    )

    return {
        "ok": True,
        "reasonCode": "ENROLLED_READY",
        "model": model_used,
        "faceCount": 1,
        "bbox": det["bbox"],
        "headPose": pose,
        "meanLuma": luma,
        "qualityScore": quality_score,
        "embedding512": [round(float(x), 6) for x in unit_vec.tolist()],
        "messageVi": "Khuôn mặt rõ nét, chính diện — Đã trích xuất thành công đặc trưng định danh 512 chiều.",
        "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
    }


def cosine_to_human_match_percent(cosine_sim: float, threshold: float = 0.38) -> float:
    """Chuyển đổi độ tương đồng Cosine trên mặt cầu 512 chiều sang thang % trực quan cho giao diện học viên/giảng viên."""
    c = max(-0.2, min(1.0, float(cosine_sim)))
    if c >= threshold:
        # Trên ngưỡng xác thực (0.38..0.86) -> hiển thị 82%..99.4% tương ứng mức khớp sinh trắc học thực tế
        ratio = min(1.0, (c - threshold) / max(0.05, 0.86 - threshold))
        return round(82.0 + ratio * 17.4, 1)
    ratio = max(0.0, (c + 0.15) / max(0.05, threshold + 0.15))
    return round(12.0 + ratio * 66.0, 1)


def _verify_face_sync(
    img_bytes: bytes,
    reference_embedding_512: List[float],
    cosine_threshold: float = 0.38,
) -> Dict[str, Any]:
    """Đối sánh khuôn mặt trực tiếp trên Webcam với vector mẫu 512 chiều đã đăng ký trong Hồ sơ cá nhân."""
    extracted = _compute_arcface_embedding_sync(img_bytes, strict_enrollment_quality=False)
    if not extracted.get("ok"):
        return {
            "status": "NO_SINGLE_FACE",
            "matched": False,
            "reasonCode": extracted.get("reasonCode", "NO_FACE"),
            "faceCount": extracted.get("faceCount", 0),
            "headPose": extracted.get("headPose") or {"yawDeg": 0.0, "pitchDeg": 0.0, "rollDeg": 0.0},
            "cosineSimilarity": 0.0,
            "matchPercent": 0.0,
            "messageVi": extracted.get("messageVi") or "Chưa nhận diện rõ 1 khuôn mặt duy nhất trước camera.",
            "latencyMs": extracted.get("latencyMs", 0.0),
        }

    live_vec = np.asarray(extracted["embedding512"], dtype=np.float32)
    ref_vec = np.asarray(reference_embedding_512, dtype=np.float32)
    if ref_vec.size != 512:
        return {
            "status": "INVALID_REFERENCE",
            "matched": False,
            "reasonCode": "INVALID_REFERENCE",
            "faceCount": 1,
            "headPose": extracted["headPose"],
            "cosineSimilarity": 0.0,
            "matchPercent": 0.0,
            "messageVi": "Hồ sơ chưa có dữ liệu đặc trưng khuôn mặt hợp lệ. Vui lòng cập nhật lại khuôn mặt trong Hồ sơ cá nhân.",
            "latencyMs": extracted.get("latencyMs", 0.0),
        }

    ref_norm = float(np.linalg.norm(ref_vec))
    if ref_norm > 1e-8:
        ref_vec = ref_vec / ref_norm

    cosine_sim = float(np.dot(live_vec, ref_vec))
    matched = cosine_sim >= cosine_threshold
    match_pct = cosine_to_human_match_percent(cosine_sim, threshold=cosine_threshold)

    if matched:
        msg = f"Xác thực danh tính trùng khớp với hồ sơ dự thi ({match_pct}%)."
    else:
        msg = (
            f"Khuôn mặt trước camera chưa khớp với hồ sơ dự thi (độ khớp {match_pct}%). "
            "Vui lòng ngồi chính diện đủ sáng hoặc dùng đúng tài khoản chính chủ."
        )

    return {
        "status": "VERIFIED" if matched else "MISMATCH",
        "matched": matched,
        "model": extracted.get("model"),
        "faceCount": 1,
        "bbox": extracted.get("bbox"),
        "headPose": extracted["headPose"],
        "cosineSimilarity": round(cosine_sim, 4),
        "matchPercent": match_pct,
        "threshold": cosine_threshold,
        "messageVi": msg,
        "latencyMs": extracted.get("latencyMs", 0.0),
    }


def _decode_audio_bytes_to_16k_float32(audio_bytes: bytes, ext_hint: str = ".wav") -> np.ndarray:
    """Giải mã byte âm thanh `.wav` hoặc `.webm`/`.mp4` sang sóng âm `16kHz Mono float32`."""
    if not audio_bytes:
        return np.zeros(0, dtype=np.float32)

    if audio_bytes[:4] == b"RIFF" and b"WAVE" in audio_bytes[:16]:
        try:
            with wave.open(io.BytesIO(audio_bytes), "rb") as wf:
                n_ch = wf.getnchannels()
                sw = wf.getsampwidth()
                sr = wf.getframerate()
                raw = wf.readframes(wf.getnframes())
            if sw == 2:
                pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            elif sw == 4:
                pcm = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
            else:
                pcm = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
            if n_ch > 1 and pcm.size >= n_ch:
                pcm = pcm[: (pcm.size // n_ch) * n_ch].reshape(-1, n_ch).mean(axis=1)
            if sr != 16000 and pcm.size > 0 and sr > 0:
                target_len = max(1, int(round(pcm.size * (16000.0 / float(sr)))))
                pcm = np.interp(
                    np.linspace(0.0, 1.0, num=target_len, endpoint=False),
                    np.linspace(0.0, 1.0, num=pcm.size, endpoint=False),
                    pcm,
                ).astype(np.float32)
            return np.ascontiguousarray(pcm, dtype=np.float32)
        except Exception:
            pass

    suffix = ext_hint if ext_hint.startswith(".") else f".{ext_hint}"
    with tempfile.TemporaryDirectory() as td:
        in_p = Path(td) / f"clip{suffix}"
        out_wav = Path(td) / "clip16k.wav"
        in_p.write_bytes(audio_bytes)
        if _decode_media_via_pyav_16k_wav(in_p, out_wav) and out_wav.exists():
            return load_wav16k_float32(out_wav)
    return np.zeros(0, dtype=np.float32)


def _analyze_audio_vad_sync(
    audio_bytes: bytes,
    ext_hint: str = ".wav",
    speech_threshold_sec: float = 2.2,
    prob_threshold: float = 0.52,
) -> Dict[str, Any]:
    """Phát hiện hội thoại / đọc nhắc bài bằng mạng nơ-ron `Silero VAD ONNX` (cửa sổ `512` mẫu = `32ms`)."""
    t0 = time.perf_counter()
    waveform = _decode_audio_bytes_to_16k_float32(audio_bytes, ext_hint=ext_hint)
    if waveform.size < 1600:
        return {
            "status": "EMPTY_AUDIO",
            "speechDetected": False,
            "eventType": "AUDIO_NORMAL",
            "totalDurationSec": 0.0,
            "speechDurationSec": 0.0,
            "longestContinuousSpeechSec": 0.0,
            "maxSpeechProb": 0.0,
            "rmsDbfs": -90.0,
            "riskDelta": 0.0,
            "messageVi": "Không gian âm thanh phòng thi yên tĩnh.",
            "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
        }

    total_sec = waveform.size / 16000.0
    rms_global = float(np.sqrt(np.mean(np.square(waveform)) + 1e-12))
    rms_dbfs = round(20.0 * math.log10(max(1e-6, rms_global)), 1)

    vad_sess = _get_silero_vad_session()
    window_size = 512  # 32ms @ 16kHz
    frame_sec = window_size / 16000.0
    speech_flags: List[bool] = []
    max_prob = 0.0
    engine_name = "SILERO_VAD_ONNX_V5"

    if vad_sess is not None:
        state = np.zeros((2, 1, 128), dtype=np.float32)
        context = np.zeros((1, 64), dtype=np.float32)
        sr_arr = np.array(16000, dtype=np.int64)
        n_wins = waveform.size // window_size
        for i in range(n_wins):
            chunk = waveform[i * window_size : (i + 1) * window_size]
            chunk_rms_db = 20.0 * math.log10(max(1e-6, float(np.sqrt(np.mean(chunk * chunk) + 1e-12))))
            inp = np.concatenate([context, chunk[np.newaxis, :]], axis=1).astype(np.float32)
            out_prob, state = vad_sess.run(None, {"input": inp, "state": state, "sr": sr_arr})
            context = inp[:, -64:]
            prob = float(np.squeeze(out_prob))
            if prob > max_prob:
                max_prob = prob
            speech_flags.append(bool(prob >= prob_threshold and chunk_rms_db > -46.0))
    else:
        engine_name = "SPECTRAL_VOICE_BAND_VAD"
        n_wins = waveform.size // window_size
        for i in range(n_wins):
            chunk = waveform[i * window_size : (i + 1) * window_size]
            chunk_rms_db = 20.0 * math.log10(max(1e-6, float(np.sqrt(np.mean(chunk * chunk) + 1e-12))))
            spec = np.abs(np.fft.rfft(chunk))
            freqs = np.fft.rfftfreq(window_size, d=1.0 / 16000.0)
            voice_mask = (freqs >= 250.0) & (freqs <= 3400.0)
            voice_ratio = float(spec[voice_mask].sum() / max(1e-8, spec.sum()))
            is_sp = chunk_rms_db > -38.0 and voice_ratio >= 0.58
            if is_sp:
                max_prob = max(max_prob, round(voice_ratio, 3))
            speech_flags.append(is_sp)

    speech_sec = sum(1 for f in speech_flags if f) * frame_sec

    # Tính chuỗi tiếng nói liên tục dài nhất (cho phép nghỉ lấy hơi ngắn <= 10 cửa sổ ~ 0.32s giữa các từ)
    longest_frames = 0
    cur_speech = 0
    gap_budget = 0
    for f in speech_flags:
        if f:
            cur_speech += 1
            gap_budget = 10
            if cur_speech > longest_frames:
                longest_frames = cur_speech
        elif gap_budget > 0 and cur_speech > 0:
            gap_budget -= 1
        else:
            cur_speech = 0
            gap_budget = 0

    longest_sec = longest_frames * frame_sec
    detected = speech_sec >= speech_threshold_sec or longest_sec >= max(1.8, speech_threshold_sec * 0.82)

    return {
        "status": "ANALYZED",
        "engine": engine_name,
        "speechDetected": detected,
        "eventType": "AUDIO_SPEECH_DETECTED" if detected else "AUDIO_NORMAL",
        "totalDurationSec": round(total_sec, 2),
        "speechDurationSec": round(speech_sec, 2),
        "longestContinuousSpeechSec": round(longest_sec, 2),
        "maxSpeechProb": round(max_prob, 3),
        "rmsDbfs": rms_dbfs,
        "riskDelta": 20.0 if detected else 0.0,
        "messageVi": (
            f"Phát hiện tiếng nói hội thoại trong phòng thi ({round(speech_sec, 1)}s) — Vui lòng giữ không gian làm bài yên tĩnh độc lập."
            if detected
            else "Không gian âm thanh phòng thi yên tĩnh."
        ),
        "latencyMs": round((time.perf_counter() - t0) * 1000, 2),
    }


async def extract_arcface_512_from_bytes(
    img_bytes: bytes, strict_enrollment_quality: bool = True
) -> Dict[str, Any]:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _bio_executor, _compute_arcface_embedding_sync, img_bytes, strict_enrollment_quality
    )


async def verify_face_against_reference_bytes(
    img_bytes: bytes,
    reference_embedding_512: List[float],
    cosine_threshold: float = 0.38,
) -> Dict[str, Any]:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _bio_executor, _verify_face_sync, img_bytes, reference_embedding_512, cosine_threshold
    )


async def analyze_exam_audio_vad_bytes(
    audio_bytes: bytes,
    ext_hint: str = ".wav",
    speech_threshold_sec: float = 2.2,
) -> Dict[str, Any]:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        _bio_executor, _analyze_audio_vad_sync, audio_bytes, ext_hint, speech_threshold_sec
    )
