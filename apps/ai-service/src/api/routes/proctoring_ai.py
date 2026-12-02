"""Router API Giám sát Thi Trực tuyến bằng Thị giác Máy tính (REST Snapshot + Binary WebSocket V2B Stream).

Hỗ trợ đồng thời 2 phương thức giao tiếp:
1. `POST /api/v1/ai/proctoring/analyze-frame`:
   - Phân tích khung hình đơn lẻ (dùng cho `V0`, `V1` và nhịp kiểm toán/leo thang của `V2A`).
   - Hỗ trợ chọn động `pipelineMode` (`v0|v1|v2|v2a|v2b`) và `yoloModel` (`yolov8n.onnx|yolo11s.onnx|yolo11m.onnx`).
2. `WS /api/v1/ai/proctoring/ws-stream`:
   - Đường ống WebSocket Nhị phân Thời gian thực (`V2B-ServerStream`, `4–5 FPS` trên GPU `RTX 3050 / T4`).
   - Nhận trực tiếp gói byte JPEG nén (`~25 KB/hình`, không tốn CPU giải mã Base64) hoặc gói JSON,
     duy trì `TemporalProctoringTracker` có nhớ theo phiên (`object_confirm_frames=2`, `Continuous Track-ID`,
     ngân sách tối đa `3` lượt gọi Gemini VLM/ca thi) và tự điều tiết `recommendedClientFps` (`4.0` trên GPU, `1.0` trên CPU).
"""

import base64
import hmac
import json
import re
import time
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from ...core.config import settings
from ...core.security import verify_internal_api_key
from ...proctoring_cv.biometrics_and_vad import (
    analyze_exam_audio_vad_bytes,
    extract_arcface_512_from_bytes,
    verify_face_against_reference_bytes,
)
from ...proctoring_cv.detector import (
    _verify_with_gemini_vision,
    analyze_exam_frame,
    analyze_exam_frame_bytes,
    decode_base64_image,
)
from ...proctoring_cv.temporal_tracker import FrameBehavioralSignal, TemporalProctoringTracker

proctoring_router = APIRouter(
    prefix="/api/v1/ai/proctoring",
    tags=["Two-Tier Edge-Cloud Proctoring CV (MediaPipe 478 + YOLO11m/s + Track-ID + WebSocket V2B)"],
)


class AnalyzeProctoringFrameRequest(BaseModel):
    """Schema chứa ảnh chụp webcam thí sinh dạng base64 và cấu hình thế hệ pipeline tùy chọn."""

    imageBase64: str = Field(..., min_length=32)
    escalateVlm: bool = Field(default=True)
    pipelineMode: str = Field(default="v2")
    yoloModel: Optional[str] = Field(default=None)
    inputSize: Optional[int] = Field(default=None, ge=160, le=1280)


class EnrollReferenceFaceRequest(BaseModel):
    """Schema đăng ký ảnh khuôn mặt chuẩn vào Hồ sơ cá nhân (trích xuất vector ArcFace 512 chiều)."""

    imageBase64: str = Field(..., min_length=32)
    strictQuality: bool = Field(default=True)


class VerifyReferenceFaceRequest(BaseModel):
    """Schema đối sánh khuôn mặt trực tiếp trên Camera với vector mẫu 512 chiều của thí sinh."""

    imageBase64: str = Field(..., min_length=32)
    referenceEmbedding512: List[float] = Field(..., min_length=512, max_length=512)
    threshold: float = Field(default=0.38, ge=0.15, le=0.85)


class AnalyzeProctoringAudioRequest(BaseModel):
    """Schema phân tích đoạn âm thanh phòng thi (16kHz WAV/WebM) bằng Silero VAD ONNX."""

    audioBase64: str = Field(..., min_length=32)
    extHint: str = Field(default=".wav")
    speechThresholdSec: float = Field(default=2.2, ge=0.8, le=15.0)


class ProctoringStreamSession:
    """Bộ xử lý phiên luồng liên tục `V2B` kết hợp CV GPU + `Continuous Track-ID` + Khiên khóa Quota VLM."""

    def __init__(
        self,
        object_confirm_frames: int = 2,
        max_vlm_calls_per_session: int = 3,
        yolo_model_override: Optional[str] = None,
        baseline_yaw_deg: float = 0.0,
        baseline_pitch_deg: float = 0.0,
    ) -> None:
        self.tracker = TemporalProctoringTracker(
            object_confirm_frames=object_confirm_frames,
            max_vlm_calls_per_session=max_vlm_calls_per_session,
            vlm_cooldown_sec=18.0,
        )
        self.yolo_model_override = yolo_model_override
        self.baseline_yaw_deg = max(-25.0, min(25.0, float(baseline_yaw_deg or 0.0)))
        self.baseline_pitch_deg = max(-20.0, min(20.0, float(baseline_pitch_deg or 0.0)))
        self.reference_embedding_512: Optional[List[float]] = None
        self.next_identity_check_sec: float = 2.0
        self.identity_mismatch_streak: int = 0
        self.last_identity_match_pct: Optional[float] = None
        self.started_monotonic = time.perf_counter()
        self.frames_processed: int = 0

    def set_reference_embedding(self, embedding: Optional[List[float]]) -> None:
        if isinstance(embedding, list) and len(embedding) == 512:
            self.reference_embedding_512 = [float(x) for x in embedding]

    async def process_jpeg_bytes(
        self,
        img_bytes: bytes,
        timestamp_sec: Optional[float] = None,
        escalate_vlm: bool = True,
    ) -> Dict[str, Any]:
        """Xử lý 1 khung hình JPEG trong luồng liên tục `V2B`."""
        now_sec = (
            float(timestamp_sec)
            if timestamp_sec is not None
            else round(time.perf_counter() - self.started_monotonic, 3)
        )
        self.frames_processed += 1

        # Chạy tầng CV cục bộ trước (chưa gọi VLM ngay ở khung đầu tiên để chờ xác nhận đa khung `hit_count >= 2`)
        cv_out = await analyze_exam_frame_bytes(
            img_bytes=img_bytes,
            escalate_vlm=False,
            pipeline_mode="v2b",
            yolo_model_override=self.yolo_model_override,
        )
        if cv_out.get("status") != "ANALYZED":
            return {
                **cv_out,
                "timestampSec": now_sec,
                "totalEffectiveRisk": self.tracker.total_effective_risk,
                "vlmCallsUsed": self.tracker.vlm_calls_used,
                "recommendedClientFps": 4.0,
            }

        img_size = cv_out.get("imageSize") or [640, 480]
        pose = cv_out.get("headPose") or {}
        adj_yaw = round(float(pose.get("yawDeg", 0.0)) - self.baseline_yaw_deg, 2)
        adj_pitch = round(float(pose.get("pitchDeg", 0.0)) - self.baseline_pitch_deg, 2)
        sig = FrameBehavioralSignal(
            timestamp_sec=now_sec,
            face_count=int(cv_out.get("faceCount", 1)),
            yaw_deg=adj_yaw,
            pitch_deg=adj_pitch,
            iris_ratio_x=float(cv_out.get("irisRatioX", 0.5)),
            ear=cv_out.get("ear"),
            prohibited_events=cv_out.get("prohibitedObjects") or [],
            frame_size=(int(img_size[0]), int(img_size[1])),
        )

        decision = self.tracker.step(sig, defer_hard_strike=True)
        vlm_info = None
        final_state = decision["state"]
        final_event = decision["eventType"]
        applied_risk = 0.0
        msg = cv_out.get("message", "")

        confirmed_tid = decision.get("confirmedTrackId")
        if confirmed_tid is not None:
            violation_ok = True
            # BẮT BUỘC qua Trọng tài Ngữ nghĩa Thế giới mở (VLM) cho mọi quỹ đạo vật thể mới (kể cả khi YOLO quá tự tin >= 0.78 trên con chuột / máy cạo râu!)
            can_arbitrate_open_world = (
                escalate_vlm
                and self.tracker.vlm_calls_used < self.tracker.max_vlm_calls_per_session
                and (now_sec - self.tracker.last_vlm_call_ts) >= self.tracker.vlm_cooldown_sec
            )
            if can_arbitrate_open_world:
                vlm_info = await _verify_with_gemini_vision(img_bytes, [final_event])
                if vlm_info is not None:
                    violation_ok = bool(vlm_info.get("violationConfirmed", True))
                    self.tracker.record_vlm_call(now_sec, confirmed_tid, violation_ok)

            if not violation_ok:
                final_state = "NORMAL"
                final_event = "BENIGN_OBJECT_CLEARED"
                applied_risk = 0.0
                note = (vlm_info or {}).get("vlmNote") or "Vật thể lành tính"
                msg = f"Đã xác minh vật thể lành tính trên quỹ đạo #{confirmed_tid} ({note})."
            else:
                applied_risk = self.tracker.apply_confirmed_hard_strike(
                    final_event, float(decision.get("riskDelta", 30.0)), now_sec
                )
                if applied_risk == 0.0:
                    # Đang trong thời gian cooldown vừa phạt xong -> giữ cảnh báo nhưng không cộng trùng điểm
                    msg = f"{msg} (Đang theo dõi liên tục quỹ đạo #{confirmed_tid})."
        else:
            applied_risk = float(decision.get("riskDelta", 0.0))
            if final_event == "CAMERA_NORMAL":
                msg = "Luồng giám sát thời gian thực ổn định."

        # Kiểm tra định danh sinh trắc học ArcFace 512 chiều định kỳ mỗi 20s (chống tráo người thi hộ giữa ca, tốn ~6ms)
        if (
            self.reference_embedding_512 is not None
            and now_sec >= self.next_identity_check_sec
            and int(cv_out.get("faceCount", 0)) == 1
            and abs(adj_yaw) <= 24.0
            and abs(adj_pitch) <= 20.0
        ):
            id_res = await verify_face_against_reference_bytes(
                img_bytes=img_bytes,
                reference_embedding_512=self.reference_embedding_512,
                cosine_threshold=0.36,
            )
            if id_res.get("status") in ("VERIFIED", "MISMATCH"):
                self.last_identity_match_pct = float(id_res.get("matchPercent", 0.0))
                if id_res.get("matched"):
                    self.identity_mismatch_streak = 0
                    self.next_identity_check_sec = now_sec + 20.0
                else:
                    self.identity_mismatch_streak += 1
                    # Xác nhận 2 nhịp lệch liên tiếp cách nhau 3.5s để không phạt nhầm khung hình rung tay/nhòe sáng
                    if self.identity_mismatch_streak >= 2:
                        self.identity_mismatch_streak = 0
                        self.next_identity_check_sec = now_sec + 25.0
                        strike_delta = self.tracker.apply_confirmed_hard_strike("FACE_MISMATCH", 50.0, now_sec)
                        if strike_delta > 0:
                            final_state = "ALERT"
                            final_event = "FACE_MISMATCH"
                            applied_risk = strike_delta
                            msg = (
                                f"Cảnh báo định danh: Khuôn mặt trước Camera không khớp với hồ sơ thí sinh dự thi "
                                f"(độ khớp {self.last_identity_match_pct}%)."
                            )
                    else:
                        self.next_identity_check_sec = now_sec + 3.5

        latency_ms = float(cv_out.get("latencyMs", 0.0))
        active_tracks_list = decision.get("activeTracks") or []
        has_suspicion = (
            final_state != "NORMAL"
            or len(active_tracks_list) > 0
            or abs(adj_yaw) > 26.0
            or abs(adj_pitch) > 22.0
            or int(cv_out.get("faceCount", 1)) != 1
        )
        if latency_ms >= 260.0:
            recommended_fps = 1.0
        elif has_suspicion:
            recommended_fps = 3.5 if latency_ms < 130.0 else 2.0
        else:
            # Khi thí sinh ngồi ổn định bình thường: tự hạ nhịp xuống 1.2 FPS để giảm ~70% tải GPU/CPU trên máy cá nhân
            recommended_fps = 1.25

        return {
            "status": "STREAM_ANALYZED",
            "pipelineMode": "v2b",
            "frameIndex": self.frames_processed,
            "timestampSec": now_sec,
            "detectorTier1": cv_out.get("detectorTier1"),
            "yoloModel": cv_out.get("yoloModel"),
            "vlmTier2Escalation": vlm_info,
            "vlmCallsUsed": self.tracker.vlm_calls_used,
            "state": final_state,
            "eventType": final_event,
            "reason": decision.get("reason"),
            "riskDelta": applied_risk,
            "totalEffectiveRisk": self.tracker.total_effective_risk,
            "faceCount": cv_out.get("faceCount"),
            "headPose": pose,
            "ear": cv_out.get("ear"),
            "irisRatioX": cv_out.get("irisRatioX"),
            "identityMatchPercent": self.last_identity_match_pct,
            "activeTracks": decision.get("activeTracks") or [],
            "benignObjects": cv_out.get("benignObjects") or [],
            "message": msg,
            "latencyMs": latency_ms,
            "recommendedClientFps": recommended_fps,
        }


@proctoring_router.post("/analyze-frame", dependencies=[Depends(verify_internal_api_key)])
async def analyze_proctoring_frame_endpoint(req: AnalyzeProctoringFrameRequest):
    """Phân tích một khung hình webcam phòng thi qua HTTP REST (`V0 / V1 / V2 / V2A`)."""
    return await analyze_exam_frame(
        image_base64=req.imageBase64,
        escalate_vlm=req.escalateVlm,
        input_size_override=req.inputSize,
        pipeline_mode=req.pipelineMode,
        yolo_model_override=req.yoloModel,
    )


@proctoring_router.post("/enroll-face", dependencies=[Depends(verify_internal_api_key)])
async def enroll_reference_face_endpoint(req: EnrollReferenceFaceRequest):
    """Kiểm định chất lượng ảnh chân dung và trích xuất vector định danh ArcFace 512 chiều lưu vào Hồ sơ cá nhân."""
    _, img_bytes = decode_base64_image(req.imageBase64)
    return await extract_arcface_512_from_bytes(
        img_bytes=img_bytes, strict_enrollment_quality=req.strictQuality
    )


@proctoring_router.post("/verify-face", dependencies=[Depends(verify_internal_api_key)])
async def verify_reference_face_endpoint(req: VerifyReferenceFaceRequest):
    """Xác thực sinh trắc học khuôn mặt thí sinh lúc Check-in hoặc hậu kiểm định kỳ với vector mẫu 512 chiều."""
    _, img_bytes = decode_base64_image(req.imageBase64)
    return await verify_face_against_reference_bytes(
        img_bytes=img_bytes,
        reference_embedding_512=req.referenceEmbedding512,
        cosine_threshold=req.threshold,
    )


@proctoring_router.post("/analyze-audio", dependencies=[Depends(verify_internal_api_key)])
async def analyze_proctoring_audio_endpoint(req: AnalyzeProctoringAudioRequest):
    """Phát hiện hội thoại / đọc nhắc bài qua Microphone bằng Silero VAD ONNX."""
    raw_str = re.sub(r"^data:[^;]+;base64,", "", (req.audioBase64 or "").strip())
    try:
        audio_bytes = base64.b64decode(raw_str, validate=False)
    except Exception:
        audio_bytes = b""
    return await analyze_exam_audio_vad_bytes(
        audio_bytes=audio_bytes,
        ext_hint=req.extHint,
        speech_threshold_sec=req.speechThresholdSec,
    )


@proctoring_router.websocket("/ws-stream")
async def proctoring_binary_ws_stream(websocket: WebSocket):
    """Kênh WebSocket luồng nhị phân `V2B` (`4–5 FPS` đẩy thẳng JPEG nhị phân về GPU Server)."""
    provided_key = (
        websocket.headers.get("x-internal-key")
        or websocket.query_params.get("internal_key")
        or ""
    ).strip()
    expected_key = (settings.INTERNAL_API_KEY or "").strip()
    if not provided_key or not hmac.compare_digest(provided_key, expected_key):
        await websocket.close(code=4401, reason="Unauthorized Internal Key")
        return

    yolo_override = websocket.query_params.get("yolo_model") or None
    escalate_default = (websocket.query_params.get("escalate_vlm") or "true").lower() != "false"
    try:
        base_yaw = float(websocket.query_params.get("baseline_yaw") or 0.0)
        base_pitch = float(websocket.query_params.get("baseline_pitch") or 0.0)
    except ValueError:
        base_yaw, base_pitch = 0.0, 0.0
    await websocket.accept()

    session = ProctoringStreamSession(
        object_confirm_frames=3,
        max_vlm_calls_per_session=6,
        yolo_model_override=yolo_override,
        baseline_yaw_deg=base_yaw,
        baseline_pitch_deg=base_pitch,
    )

    try:
        while True:
            msg = await websocket.receive()
            if msg.get("type") == "websocket.disconnect":
                break

            raw_bytes = msg.get("bytes")
            raw_text = msg.get("text")

            if raw_bytes is not None:
                res = await session.process_jpeg_bytes(
                    img_bytes=raw_bytes,
                    timestamp_sec=None,
                    escalate_vlm=escalate_default,
                )
                await websocket.send_json(res)
            elif raw_text is not None:
                try:
                    payload = json.loads(raw_text)
                except Exception:
                    await websocket.send_json({"status": "INVALID_JSON"})
                    continue

                if payload.get("type") == "ping":
                    await websocket.send_json({"type": "pong", "vlmCallsUsed": session.tracker.vlm_calls_used})
                    continue

                if payload.get("type") == "init_reference":
                    session.set_reference_embedding(payload.get("referenceEmbedding512"))
                    await websocket.send_json(
                        {
                            "type": "reference_ready",
                            "hasReference": session.reference_embedding_512 is not None,
                        }
                    )
                    continue

                _, decoded_bytes = decode_base64_image(str(payload.get("imageBase64") or ""))
                res = await session.process_jpeg_bytes(
                    img_bytes=decoded_bytes,
                    timestamp_sec=payload.get("timestampSec"),
                    escalate_vlm=bool(payload.get("escalateVlm", escalate_default)),
                )
                await websocket.send_json(res)
    except WebSocketDisconnect:
        return
