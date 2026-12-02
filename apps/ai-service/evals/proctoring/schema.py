"""Chuẩn cấu trúc dữ liệu kiểm thử (Dataset Manifest Schema) cho bài toán Computer Vision Giám sát Thi.

Thiết kế tách rõ 2 cấp độ đánh giá độc lập để dùng chung xuyên suốt từ `Baseline V0` (Single-Frame)
đến `V1 / V2` (Kiến trúc Hybrid Trình duyệt + Server xét chuỗi thời gian):
1. `FrameEvalSample`: Đánh giá độ chính xác của mô hình trên từng khung hình tĩnh (số mặt, góc quay đầu 3D,
   hộp vật thể cấm `bbox` và sự kiện vi phạm).
2. `SessionEvalSample`: Đánh giá trên chuỗi khung hình theo thời gian của một phiên thi thực tế
   (phân biệt hành vi sinh lý tự nhiên ngắn hạn như chớp mắt / quay đầu < 2.5s với hành vi gian lận thực sự).
"""

import json
from pathlib import Path
from typing import List, Optional
from pydantic import BaseModel, Field


class GroundTruthBox(BaseModel):
    """Nhãn chuẩn cho vật thể cấm xuất hiện trong khung hình theo tọa độ `[x, y, w, h]` (pixel)."""

    label: str = Field(..., description="Tên lớp COCO, ví dụ 'cell phone', 'book', 'laptop'")
    event_type: str = Field(..., description="Mã sự kiện chuẩn, ví dụ 'PHONE_DETECTED'")
    bbox: List[int] = Field(..., min_length=4, max_length=4, description="[x, y, width, height]")


class HeadPoseAngles(BaseModel):
    """Nhãn góc xoay đầu 3D theo độ (`yaw_deg`, `pitch_deg`, `roll_deg`)."""

    yaw_deg: float = 0.0
    pitch_deg: float = 0.0
    roll_deg: float = 0.0


class EdgeTelemetrySignal(BaseModel):
    """Tín hiệu hành vi trích xuất tại trình duyệt (`MediaPipe Face + Iris`) gắn kèm khung hình phiên thi."""

    face_count: int = Field(default=1, ge=0)
    yaw_deg: float = 0.0
    pitch_deg: float = 0.0
    roll_deg: float = 0.0
    iris_ratio_x: float = Field(default=0.5, ge=0.0, le=1.0)
    ear: Optional[float] = Field(default=None, ge=0.0, le=1.0)


class FrameGroundTruth(BaseModel):
    """Nhãn đáp án chuẩn cho 1 khung hình kiểm thử."""

    face_count: int = Field(default=1, ge=0)
    head_pose: Optional[HeadPoseAngles] = None
    prohibited_boxes: List[GroundTruthBox] = Field(default_factory=list)
    expected_event: str = Field(default="CAMERA_NORMAL")
    is_violation: bool = Field(default=False)


class FrameEvalSample(BaseModel):
    """Một mẫu kiểm thử cấp độ khung hình đơn lẻ trong file `frames_manifest.jsonl`."""

    sample_id: str
    image_path: Optional[str] = None
    image_base64: Optional[str] = None
    slice_tags: List[str] = Field(default_factory=list)
    ground_truth: FrameGroundTruth


class SessionTimelineInterval(BaseModel):
    """Khoảng thời gian diễn ra một hành vi trong phiên thi (`is_violation=False` nếu là cử động tự nhiên ngắn)."""

    start_sec: float = Field(..., ge=0.0)
    end_sec: float = Field(..., ge=0.0)
    behavior: str
    is_violation: bool = False


class SessionFrameEntry(BaseModel):
    """Một khung hình trích xuất theo dấu thời gian `timestamp_sec` trong phiên thi."""

    timestamp_sec: float = Field(..., ge=0.0)
    image_path: Optional[str] = None
    image_base64: Optional[str] = None
    edge_telemetry: Optional[EdgeTelemetrySignal] = None
    ground_truth: Optional[FrameGroundTruth] = None


class SessionEvalSample(BaseModel):
    """Một mẫu kiểm thử cấp độ phiên thi theo thời gian trong file `sessions_manifest.jsonl`.

    Hỗ trợ đồng thời 2 định dạng đầu vào:
      1. `video_path`: Đường dẫn tới file video gốc (`.webm` / `.mp4`) — bộ `runner.py` sẽ tự trích xuất
         khung hình theo đúng tần số lấy mẫu của từng kiến trúc (`1/15 FPS` cho V0/V1, `5-10 FPS` cho V2A, `4 FPS` cho V2B).
      2. `frames`: Danh sách khung hình rời đã trích xuất sẵn theo `timestamp_sec`.
    """

    session_id: str
    participant_id: str = "participant-01"
    video_path: Optional[str] = None
    audio_path: Optional[str] = None
    reference_face_path: Optional[str] = None
    scenario_type: str = "CORE_BEHAVIORAL"
    is_cheating_session: bool = False
    duration_sec: float = Field(default=60.0, gt=0.0)
    slice_tags: List[str] = Field(default_factory=list)
    ground_truth_intervals: List[SessionTimelineInterval] = Field(default_factory=list)
    frames: List[SessionFrameEntry] = Field(default_factory=list)


def load_frames_manifest(manifest_path: Path) -> List[FrameEvalSample]:
    """Đọc danh sách mẫu khung hình từ file `.jsonl`."""
    samples: List[FrameEvalSample] = []
    for line in manifest_path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#"):
            continue
        samples.append(FrameEvalSample.model_validate(json.loads(raw)))
    return samples


def load_sessions_manifest(manifest_path: Path) -> List[SessionEvalSample]:
    """Đọc danh sách mẫu phiên thi theo chuỗi thời gian từ file `.jsonl`."""
    sessions: List[SessionEvalSample] = []
    for line in manifest_path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#"):
            continue
        sessions.append(SessionEvalSample.model_validate(json.loads(raw)))
    return sessions
