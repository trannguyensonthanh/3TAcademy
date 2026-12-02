"""Bộ theo dõi hành vi theo chuỗi thời gian & Quỹ đạo Vật thể Liên tục (`temporal_tracker.py`).

Giải quyết triệt để bài toán báo động giả của kiến trúc xét ảnh đơn lẻ (`Single-Frame V0/V1`)
và bài toán đánh tráo vật thể dưới gầm bàn (`Trojan Object Swap`):
1. Lọc bỏ cử động sinh lý tự nhiên ngắn hạn:
   - Quay đầu vô tình / mỏi cổ `< 2.5 giây` -> giữ `NORMAL` (`0` điểm phạt).
   - Nhắm/nheo mắt khi mỏi mắt (`ear < 0.19`) -> bỏ qua nhiễu hướng nhìn trong lúc chớp mắt.
   - Che/khuất mặt thoáng qua `< 3.0 giây` -> chỉ nhắc nhẹ, chưa cộng phạt cứng.
2. Theo dõi Quỹ đạo Liên tục (`Continuous Track-ID`) + Xác nhận Đa khung (`object_confirm_frames`):
   - Ở luồng `V2B-WebSocket` (`4–5 FPS`, `object_confirm_frames=2`), một vật thể nghi vấn phải tồn tại
     ở `>= 2` khung liên tiếp trên cùng quỹ đạo `track_id` mới kích hoạt xác minh/phạt (khử sạch nhiễu 1 khung).
   - Nếu một `track_id` được VLM xác nhận là vật lành tính (`mark_track_benign(track_id)`), chừng nào vật đó
     di chuyển liên tục trong khung hình (ví dụ nhấc cốc từ bàn lên miệng uống rồi đặt xuống bàn), nó giữ nguyên
     `track_id` và được miễn trừ tại chỗ (`0` gọi lại Gemini!).
   - Ngay khi vật thể rời khỏi khung hình / hạ xuống dưới mép bàn quá `max_gap_sec` (`1.2s`), `track_id` cũ
     bị hủy vĩnh viễn: rút vật khác lên dù ở đúng tọa độ cũ cũng nhận `track_id` mới và bị xét duyệt lại từ đầu!
3. Cơ chế Điểm rủi ro tự hồi phục (`Leaky-Bucket Exponential Decay`) + Khóa trần Quota VLM mỗi ca thi.
"""

from dataclasses import dataclass, field
import math
from typing import Any, Dict, List, Optional, Tuple


def _bbox_iou(box_a: List[int], box_b: List[int]) -> float:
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


def _bbox_center(box: List[int]) -> Tuple[float, float]:
    return (box[0] + box[2] * 0.5, box[1] + box[3] * 0.5)


@dataclass
class ContinuousObjectTrack:
    """Trạng thái quỹ đạo liên tục của một vật thể đang hiện diện trong khung hình Camera."""

    track_id: int
    event_type: str
    bbox: List[int]
    confidence: float
    risk_delta: float
    first_seen_sec: float
    last_seen_sec: float
    hit_count: int = 1
    vlm_cleared_benign: bool = False
    strike_emitted: bool = False


class ContinuousObjectTracker:
    """Bộ gán mã `track_id` liên tục theo không gian - thời gian, tự hủy trạng thái khi vật khuất khỏi khung hình."""

    def __init__(
        self,
        max_gap_sec: float = 1.2,
        min_match_iou: float = 0.20,
        max_center_jump_ratio: float = 0.22,
        frame_size: Tuple[int, int] = (640, 480),
    ) -> None:
        self.max_gap_sec = max_gap_sec
        self.min_match_iou = min_match_iou
        self.max_center_jump_ratio = max_center_jump_ratio
        self.frame_diag = math.hypot(frame_size[0], frame_size[1])
        self._next_track_id: int = 1
        self.active_tracks: Dict[int, ContinuousObjectTrack] = {}

    def update(
        self,
        timestamp_sec: float,
        detections: List[Dict[str, Any]],
        frame_size: Optional[Tuple[int, int]] = None,
    ) -> List[ContinuousObjectTrack]:
        """Cập nhật danh sách vật thể ở thời điểm `timestamp_sec` và trả về các `ContinuousObjectTrack` đang khớp."""
        if frame_size is not None and frame_size[0] > 0 and frame_size[1] > 0:
            self.frame_diag = math.hypot(frame_size[0], frame_size[1])

        # Bước 1: Hủy vĩnh viễn mọi track đã biến mất quá `max_gap_sec` (ví dụ đút tay xuống dưới gầm bàn)
        expired_ids = [
            tid
            for tid, trk in self.active_tracks.items()
            if (timestamp_sec - trk.last_seen_sec) > self.max_gap_sec
        ]
        for tid in expired_ids:
            self.active_tracks.pop(tid, None)

        matched_track_ids: set[int] = set()
        current_tracks: List[ContinuousObjectTrack] = []
        max_jump_px = self.frame_diag * self.max_center_jump_ratio

        for det in detections:
            ev_type = str(det.get("eventType") or "")
            if not ev_type:
                continue
            raw_bbox = det.get("bbox")
            bbox = (
                [int(v) for v in raw_bbox[:4]]
                if isinstance(raw_bbox, list) and len(raw_bbox) >= 4
                else [0, 0, 64, 64]
            )
            conf = float(det.get("confidence", 0.5))
            risk_delta = float(
                det.get("riskDelta", 30.0 if ev_type == "PHONE_DETECTED" else 15.0)
            )

            best_tid: Optional[int] = None
            best_score: float = -1.0
            det_cx, det_cy = _bbox_center(bbox)

            for tid, trk in self.active_tracks.items():
                if tid in matched_track_ids or trk.event_type != ev_type:
                    continue
                iou = _bbox_iou(bbox, trk.bbox)
                trk_cx, trk_cy = _bbox_center(trk.bbox)
                dist = math.hypot(det_cx - trk_cx, det_cy - trk_cy)
                if iou >= self.min_match_iou or dist <= max_jump_px:
                    score = iou + max(0.0, 1.0 - dist / max(1.0, max_jump_px)) * 0.5
                    if score > best_score:
                        best_score = score
                        best_tid = tid

            if best_tid is not None:
                trk = self.active_tracks[best_tid]
                trk.bbox = bbox
                trk.confidence = max(trk.confidence, conf)
                trk.last_seen_sec = timestamp_sec
                trk.hit_count += 1
                matched_track_ids.add(best_tid)
                current_tracks.append(trk)
            else:
                new_id = self._next_track_id
                self._next_track_id += 1
                new_trk = ContinuousObjectTrack(
                    track_id=new_id,
                    event_type=ev_type,
                    bbox=bbox,
                    confidence=conf,
                    risk_delta=risk_delta,
                    first_seen_sec=timestamp_sec,
                    last_seen_sec=timestamp_sec,
                    hit_count=1,
                )
                self.active_tracks[new_id] = new_trk
                matched_track_ids.add(new_id)
                current_tracks.append(new_trk)

        return current_tracks

    def mark_track_benign(self, track_id: int) -> bool:
        """Đánh dấu một `track_id` đã được VLM xác nhận là vật lành tính (miễn phạt chừng nào còn giữ quỹ đạo liên tục)."""
        trk = self.active_tracks.get(track_id)
        if trk is None:
            return False
        trk.vlm_cleared_benign = True
        return True


@dataclass
class FrameBehavioralSignal:
    """Tín hiệu đầu vào tại một mốc thời gian `timestamp_sec` (từ Browser Edge hoặc từ Server CV)."""

    timestamp_sec: float
    face_count: int = 1
    yaw_deg: float = 0.0
    pitch_deg: float = 0.0
    iris_ratio_x: float = 0.5  # 0.5 = nhìn chính giữa; < 0.30 hoặc > 0.70 = liếc kịch biên
    ear: Optional[float] = None  # Eye Aspect Ratio; < 0.19 = đang chớp/nhắm mắt
    prohibited_events: List[Dict[str, Any]] = field(default_factory=list)
    frame_size: Optional[Tuple[int, int]] = None


class TemporalProctoringTracker:
    """Máy trạng thái theo thời gian cho một phiên thi (`1 học viên - 1 ca thi`)."""

    def __init__(
        self,
        yaw_threshold_deg: float = 32.0,
        pitch_threshold_deg: float = 28.0,
        gaze_deviation_threshold: float = 0.20,
        blink_ear_threshold: float = 0.19,
        warning_hold_sec: float = 3.0,
        violation_hold_sec: float = 6.0,
        no_face_hold_sec: float = 3.0,
        multi_face_hold_sec: float = 1.5,
        audit_heartbeat_sec: float = 30.0,
        soft_risk_half_life_sec: float = 180.0,
        strike_cooldown_sec: float = 12.0,
        object_confirm_frames: int = 1,
        object_max_gap_sec: float = 1.2,
        max_vlm_calls_per_session: int = 3,
        vlm_cooldown_sec: float = 45.0,
    ) -> None:
        self.yaw_threshold_deg = yaw_threshold_deg
        self.pitch_threshold_deg = pitch_threshold_deg
        self.gaze_deviation_threshold = gaze_deviation_threshold
        self.blink_ear_threshold = blink_ear_threshold
        self.warning_hold_sec = warning_hold_sec
        self.violation_hold_sec = violation_hold_sec
        self.no_face_hold_sec = no_face_hold_sec
        self.multi_face_hold_sec = multi_face_hold_sec
        self.audit_heartbeat_sec = audit_heartbeat_sec
        self.decay_lambda = math.log(2.0) / max(10.0, soft_risk_half_life_sec)
        self.strike_cooldown_sec = strike_cooldown_sec

        self.object_confirm_frames = max(1, int(object_confirm_frames))
        self.object_tracker = ContinuousObjectTracker(max_gap_sec=object_max_gap_sec)
        self.max_vlm_calls_per_session = max(0, int(max_vlm_calls_per_session))
        self.vlm_cooldown_sec = vlm_cooldown_sec
        self.vlm_calls_used: int = 0
        self.last_vlm_call_ts: float = -1e9

        self.last_ts: Optional[float] = None
        self.pose_dev_since: Optional[float] = None
        self.no_face_since: Optional[float] = None
        self.multi_face_since: Optional[float] = None

        self.in_gaze_episode: bool = False
        self.gaze_episode_start: Optional[float] = None
        self.recent_gaze_episodes: List[float] = []

        self.last_strike_ts: Dict[str, float] = {}
        self.last_server_audit_ts: float = -1e9
        self.soft_risk: float = 0.0
        self.hard_risk: float = 0.0

    @property
    def total_effective_risk(self) -> float:
        return round(self.hard_risk + self.soft_risk, 2)

    def _can_emit_strike(self, event_key: str, now_sec: float) -> bool:
        prev = self.last_strike_ts.get(event_key)
        if prev is not None and (now_sec - prev) < self.strike_cooldown_sec:
            return False
        self.last_strike_ts[event_key] = now_sec
        return True

    def can_invoke_vlm(self, now_sec: float, confidence: float) -> bool:
        """Kiểm tra ngân sách gọi Gemini Vision của ca thi (chỉ vùng xám `< 0.78`, tối đa `3 lần/ca`, giãn cách `45s`)."""
        if self.vlm_calls_used >= self.max_vlm_calls_per_session:
            return False
        if confidence >= 0.78:
            return False
        if (now_sec - self.last_vlm_call_ts) < self.vlm_cooldown_sec:
            return False
        return True

    def record_vlm_call(self, now_sec: float, track_id: Optional[int], violation_confirmed: bool) -> None:
        """Cập nhật bộ đếm ngân sách VLM và gắn cờ miễn trừ cho `track_id` nếu VLM xác nhận vật lành tính."""
        self.vlm_calls_used += 1
        self.last_vlm_call_ts = now_sec
        if not violation_confirmed and track_id is not None:
            self.object_tracker.mark_track_benign(track_id)

    def apply_confirmed_hard_strike(self, event_type: str, risk_delta: float, now_sec: float) -> float:
        """Cộng điểm phạt cứng sau khi vật thể đã qua bước xác thực cuối cùng (có chống cộng trùng theo cooldown)."""
        if self._can_emit_strike(event_type, now_sec):
            self.hard_risk += risk_delta
            self.last_server_audit_ts = now_sec
            return risk_delta
        return 0.0

    def step(self, sig: FrameBehavioralSignal, defer_hard_strike: bool = False) -> Dict[str, Any]:
        """Cập nhật trạng thái phiên thi tại mốc `sig.timestamp_sec` và trả quyết định giám sát."""
        t = float(sig.timestamp_sec)
        dt = max(0.0, t - self.last_ts) if self.last_ts is not None else 0.0
        self.last_ts = t

        matched_tracks = self.object_tracker.update(
            timestamp_sec=t,
            detections=sig.prohibited_events,
            frame_size=sig.frame_size,
        )
        active_track_summaries = [
            {
                "trackId": trk.track_id,
                "eventType": trk.event_type,
                "hitCount": trk.hit_count,
                "confidence": round(trk.confidence, 3),
                "bbox": trk.bbox,
                "vlmClearedBenign": trk.vlm_cleared_benign,
            }
            for trk in matched_tracks
        ]

        is_blinking = sig.ear is not None and sig.ear < self.blink_ear_threshold
        pose_deviated = (
            sig.face_count == 1
            and (abs(sig.yaw_deg) > self.yaw_threshold_deg or abs(sig.pitch_deg) > self.pitch_threshold_deg)
        )
        gaze_deviated = (
            sig.face_count == 1
            and not is_blinking
            and abs(sig.yaw_deg) <= 22.0
            and abs(sig.iris_ratio_x - 0.5) > self.gaze_deviation_threshold
        )

        unignored_tracks = [trk for trk in matched_tracks if not trk.vlm_cleared_benign]
        is_clean_moment = (
            sig.face_count == 1
            and not pose_deviated
            and not gaze_deviated
            and len(unignored_tracks) == 0
        )
        if is_clean_moment and dt > 0 and self.soft_risk > 0:
            self.soft_risk *= math.exp(-self.decay_lambda * dt)
            if self.soft_risk < 0.25:
                self.soft_risk = 0.0

        # 1. Xét vật thể cấm qua bộ theo dõi Quỹ đạo Liên tục (`Continuous Track-ID`) + Xác nhận Đa khung
        if matched_tracks and not unignored_tracks:
            return {
                "state": "NORMAL",
                "eventType": "BENIGN_OBJECT_CLEARED",
                "riskDelta": 0.0,
                "totalEffectiveRisk": self.total_effective_risk,
                "shouldEscalateServer": False,
                "activeTracks": active_track_summaries,
                "reason": "TRACK_ID_BENIGN_EXEMPT",
            }

        for trk in unignored_tracks:
            if trk.event_type in ("PHONE_DETECTED", "BOOK_DETECTED", "SECOND_SCREEN_DETECTED"):
                if trk.hit_count < self.object_confirm_frames:
                    return {
                        "state": "NORMAL",
                        "eventType": "CAMERA_NORMAL",
                        "riskDelta": 0.0,
                        "totalEffectiveRisk": self.total_effective_risk,
                        "shouldEscalateServer": False,
                        "activeTracks": active_track_summaries,
                        "pendingTrackId": trk.track_id,
                        "reason": f"PENDING_MULTI_FRAME_CONFIRM_{trk.hit_count}_OF_{self.object_confirm_frames}",
                    }
                if defer_hard_strike:
                    return {
                        "state": "ALERT" if trk.event_type == "PHONE_DETECTED" else "WARNING",
                        "eventType": trk.event_type,
                        "riskDelta": trk.risk_delta,
                        "totalEffectiveRisk": self.total_effective_risk,
                        "shouldEscalateServer": True,
                        "confirmedTrackId": trk.track_id,
                        "confirmedConfidence": trk.confidence,
                        "activeTracks": active_track_summaries,
                        "reason": "PROHIBITED_OBJECT_TRACK_CONFIRMED_DEFERRED",
                    }
                if self._can_emit_strike(trk.event_type, t):
                    self.hard_risk += trk.risk_delta
                    trk.strike_emitted = True
                    self.last_server_audit_ts = t
                    return {
                        "state": "ALERT" if trk.event_type == "PHONE_DETECTED" else "WARNING",
                        "eventType": trk.event_type,
                        "riskDelta": trk.risk_delta,
                        "totalEffectiveRisk": self.total_effective_risk,
                        "shouldEscalateServer": True,
                        "confirmedTrackId": trk.track_id,
                        "activeTracks": active_track_summaries,
                        "reason": "PROHIBITED_OBJECT_CONFIRMED",
                    }

        # 2. Xét nhiều người trong khung hình (`MULTI_FACE` >= 1.5s)
        if sig.face_count >= 2:
            if self.multi_face_since is None:
                self.multi_face_since = t
            held = t - self.multi_face_since
            if held >= self.multi_face_hold_sec and self._can_emit_strike("MULTI_FACE", t):
                self.hard_risk += 25.0
                self.last_server_audit_ts = t
                return {
                    "state": "ALERT",
                    "eventType": "MULTI_FACE",
                    "riskDelta": 25.0,
                    "totalEffectiveRisk": self.total_effective_risk,
                    "shouldEscalateServer": True,
                    "activeTracks": active_track_summaries,
                    "reason": f"SUSTAINED_MULTI_FACE_{held:.1f}S",
                }
            return {
                "state": "WARNING",
                "eventType": "CAMERA_NORMAL",
                "riskDelta": 0.0,
                "totalEffectiveRisk": self.total_effective_risk,
                "shouldEscalateServer": False,
                "activeTracks": active_track_summaries,
                "reason": "TRANSIENT_MULTI_FACE_PENDING",
            }
        else:
            self.multi_face_since = None

        # 3. Xét mất khuôn mặt (`NO_FACE` kéo dài >= 3.0s)
        if sig.face_count == 0:
            self.pose_dev_since = None
            if self.no_face_since is None:
                self.no_face_since = t
            held = t - self.no_face_since
            if held >= self.no_face_hold_sec and self._can_emit_strike("NO_FACE", t):
                self.soft_risk += 15.0
                self.last_server_audit_ts = t
                return {
                    "state": "WARNING",
                    "eventType": "NO_FACE",
                    "riskDelta": 15.0,
                    "totalEffectiveRisk": self.total_effective_risk,
                    "shouldEscalateServer": True,
                    "activeTracks": active_track_summaries,
                    "reason": f"SUSTAINED_NO_FACE_{held:.1f}S",
                }
            return {
                "state": "WARNING" if held >= 1.5 else "NORMAL",
                "eventType": "CAMERA_NORMAL",
                "riskDelta": 0.0,
                "totalEffectiveRisk": self.total_effective_risk,
                "shouldEscalateServer": False,
                "activeTracks": active_track_summaries,
                "reason": "BRIEF_NO_FACE_FILTERED",
            }
        else:
            self.no_face_since = None

        # 4. Xét quay đầu lệch góc kéo dài (`pose_deviated`)
        if pose_deviated:
            if self.pose_dev_since is None:
                self.pose_dev_since = t
            held = t - self.pose_dev_since
            if held >= self.violation_hold_sec and self._can_emit_strike("SUSTAINED_LOOK_AWAY", t):
                self.soft_risk += 15.0
                self.last_server_audit_ts = t
                return {
                    "state": "WARNING",
                    "eventType": "SUSTAINED_LOOK_AWAY",
                    "riskDelta": 15.0,
                    "totalEffectiveRisk": self.total_effective_risk,
                    "shouldEscalateServer": True,
                    "activeTracks": active_track_summaries,
                    "reason": f"SUSTAINED_HEAD_TURN_{held:.1f}S",
                }
            if held >= self.warning_hold_sec:
                return {
                    "state": "WARNING",
                    "eventType": "LOOK_AWAY_WARNING",
                    "riskDelta": 0.0,
                    "totalEffectiveRisk": self.total_effective_risk,
                    "shouldEscalateServer": False,
                    "activeTracks": active_track_summaries,
                    "reason": f"HEAD_TURN_WARNING_{held:.1f}S",
                }
            return {
                "state": "NORMAL",
                "eventType": "CAMERA_NORMAL",
                "riskDelta": 0.0,
                "totalEffectiveRisk": self.total_effective_risk,
                "shouldEscalateServer": False,
                "activeTracks": active_track_summaries,
                "reason": "BRIEF_HEAD_TURN_IGNORED",
            }
        else:
            self.pose_dev_since = None

        # 5. Xét liếc mắt lặp lại có chu kỳ (`SUSPICIOUS_GAZE`: >= 4 lần liếc >= 1.0s trong 30 giây)
        self.recent_gaze_episodes = [ep_t for ep_t in self.recent_gaze_episodes if (t - ep_t) <= 30.0]
        if gaze_deviated:
            if not self.in_gaze_episode:
                self.in_gaze_episode = True
                self.gaze_episode_start = t
            elif self.gaze_episode_start is not None and (t - self.gaze_episode_start) >= 1.0:
                if not self.recent_gaze_episodes or (t - self.recent_gaze_episodes[-1]) >= 2.0:
                    self.recent_gaze_episodes.append(t)
                    self.gaze_episode_start = t + 999.0
        else:
            self.in_gaze_episode = False
            self.gaze_episode_start = None

        if len(self.recent_gaze_episodes) >= 4 and self._can_emit_strike("SUSPICIOUS_GAZE", t):
            self.soft_risk += 15.0
            self.recent_gaze_episodes.clear()
            self.last_server_audit_ts = t
            return {
                "state": "WARNING",
                "eventType": "SUSPICIOUS_GAZE",
                "riskDelta": 15.0,
                "totalEffectiveRisk": self.total_effective_risk,
                "shouldEscalateServer": True,
                "activeTracks": active_track_summaries,
                "reason": "PERIODIC_SIDEWAYS_GAZE_PATTERN",
            }

        # 6. Bình thường: kiểm tra xem đã đến nhịp gửi 1 ảnh kiểm toán định kỳ lên Server (~30s/lần) chưa
        due_audit = (t - self.last_server_audit_ts) >= self.audit_heartbeat_sec
        if due_audit:
            self.last_server_audit_ts = t

        return {
            "state": "NORMAL",
            "eventType": "CAMERA_NORMAL",
            "riskDelta": 0.0,
            "totalEffectiveRisk": self.total_effective_risk,
            "shouldEscalateServer": due_audit,
            "activeTracks": active_track_summaries,
            "reason": "PERIODIC_AUDIT_HEARTBEAT" if due_audit else "CLEAN_FOCUS",
        }
