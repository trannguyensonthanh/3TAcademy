"""Unit tests cho Computer Vision Giám sát Thi (`V0`, `V1`, `V2 Hybrid Temporal + VLM JSON`) và `evals.proctoring`."""

import asyncio
import math
import unittest
from unittest.mock import AsyncMock, patch
import cv2
import numpy as np

from evals.proctoring.metrics import (
    compute_bbox_iou,
    evaluate_binary_violations,
    evaluate_face_count,
    evaluate_head_pose,
    evaluate_object_detection,
    evaluate_session_outcomes,
    wilson_ci_95,
)
from evals.proctoring.runner import (
    ensure_smoke_dataset,
    evaluate_v0_baseline,
    evaluate_v1_highres,
    evaluate_v2_hybrid_temporal,
)
from evals.proctoring.schema import load_frames_manifest, load_sessions_manifest
from src.proctoring_cv.detector import (
    MODEL_3D_FACE_OUTER_EYE_POINTS,
    analyze_exam_frame,
    solve_head_pose_pnp,
)
from src.proctoring_cv.temporal_tracker import FrameBehavioralSignal, TemporalProctoringTracker


class ProctoringBaselineAndMetricsTests(unittest.TestCase):
    def test_solve_head_pose_pnp_recovers_exact_3d_angles(self) -> None:
        w, h = 640, 480
        cam_k = np.array([[w, 0, w / 2.0], [0, w, h / 2.0], [0, 0, 1.0]], dtype=np.float64)
        dist = np.zeros((4, 1), dtype=np.float64)

        test_angles = [
            (0.0, 0.0, 0.0),
            (34.0, 0.0, 0.0),
            (-34.0, 0.0, 0.0),
            (0.0, 29.0, 0.0),
            (0.0, -24.0, 0.0),
            (18.0, -14.0, 8.0),
        ]
        for yaw_gt, pitch_gt, roll_gt in test_angles:
            ry, rp, rr = map(math.radians, (yaw_gt, pitch_gt, roll_gt))
            rot_y = np.array([[math.cos(ry), 0, math.sin(ry)], [0, 1, 0], [-math.sin(ry), 0, math.cos(ry)]])
            rot_x = np.array([[1, 0, 0], [0, math.cos(rp), -math.sin(rp)], [0, math.sin(rp), math.cos(rp)]])
            rot_z = np.array([[math.cos(rr), -math.sin(rr), 0], [math.sin(rr), math.cos(rr), 0], [0, 0, 1]])
            rvec_gt, _ = cv2.Rodrigues(rot_z @ rot_y @ rot_x)
            tvec_gt = np.array([[0.0], [0.0], [1500.0]])

            pts_2d, _ = cv2.projectPoints(MODEL_3D_FACE_OUTER_EYE_POINTS, rvec_gt, tvec_gt, cam_k, dist)
            pts_2d = pts_2d.reshape(-1, 2)

            swapped = pts_2d.copy()
            swapped[[2, 3]] = swapped[[3, 2]]

            pose = solve_head_pose_pnp(swapped, w, h, use_pupil_centers=False)
            self.assertAlmostEqual(pose["yawDeg"], yaw_gt, delta=0.25)
            self.assertAlmostEqual(pose["pitchDeg"], pitch_gt, delta=0.25)
            self.assertAlmostEqual(pose["rollDeg"], roll_gt, delta=0.25)

    def test_bbox_iou_and_object_detection_metrics(self) -> None:
        self.assertAlmostEqual(compute_bbox_iou([10, 10, 100, 100], [10, 10, 100, 100]), 1.0)
        self.assertAlmostEqual(compute_bbox_iou([0, 0, 50, 50], [100, 100, 50, 50]), 0.0)

        preds = [
            [{"eventType": "PHONE_DETECTED", "confidence": 0.88, "bbox": [100, 100, 80, 140]}],
            [{"eventType": "PHONE_DETECTED", "confidence": 0.45, "bbox": [10, 10, 40, 40]}],
            [],
        ]
        gts = [
            [{"event_type": "PHONE_DETECTED", "bbox": [104, 102, 80, 140]}],
            [],
            [{"event_type": "PHONE_DETECTED", "bbox": [200, 200, 60, 100]}],
        ]
        stats = evaluate_object_detection(preds, gts, iou_threshold=0.5)
        self.assertEqual(stats["tp"], 1)
        self.assertEqual(stats["fp"], 1)
        self.assertEqual(stats["fn"], 1)
        self.assertAlmostEqual(stats["precision"], 0.5)
        self.assertAlmostEqual(stats["recall"], 0.5)
        self.assertAlmostEqual(stats["f1"], 0.5)

    def test_face_count_pose_violation_and_session_metrics(self) -> None:
        fc = evaluate_face_count([0, 1, 2, 3, 1], [0, 1, 2, 2, 0])
        self.assertEqual(fc["total"], 5)
        self.assertAlmostEqual(fc["accuracy"], 0.8)

        pose_stats = evaluate_head_pose(
            [{"yawDeg": 12.0, "pitchDeg": -5.0, "rollDeg": 2.0}],
            [{"yaw_deg": 10.0, "pitch_deg": -2.0, "roll_deg": 1.0}],
        )
        self.assertAlmostEqual(pose_stats["yawMaeDeg"], 2.0)
        self.assertAlmostEqual(pose_stats["pitchMaeDeg"], 3.0)
        self.assertAlmostEqual(pose_stats["rollMaeDeg"], 1.0)

        bin_stats = evaluate_binary_violations([True, False, True, False], [True, False, False, False])
        self.assertEqual(bin_stats["tp"], 1)
        self.assertEqual(bin_stats["fp"], 1)
        self.assertEqual(bin_stats["tn"], 2)
        self.assertAlmostEqual(bin_stats["falsePositiveRate"], round(1 / 3, 4))

        ci_low, ci_high = wilson_ci_95(0, 24)
        self.assertEqual(ci_low, 0.0)
        self.assertGreater(ci_high, 0.10)

        sess_stats = evaluate_session_outcomes(
            [
                {"is_cheating_session": False, "duration_sec": 1800, "accumulated_risk": 60.0, "false_alarm_events": 4, "server_calls": 60, "total_frames": 60},
                {"is_cheating_session": False, "duration_sec": 1800, "accumulated_risk": 15.0, "false_alarm_events": 1, "server_calls": 60, "total_frames": 60},
                {"is_cheating_session": True, "duration_sec": 1800, "accumulated_risk": 75.0, "false_alarm_events": 0, "server_calls": 60, "total_frames": 60},
            ],
            flag_risk_threshold=60.0,
        )
        self.assertAlmostEqual(sess_stats["sessionFalseAccusationRate"], 0.5)
        self.assertAlmostEqual(sess_stats["cheatingSessionRecall"], 1.0)
        self.assertAlmostEqual(sess_stats["falseAlarmsPerHonestHour"], 5.0)

    def test_temporal_tracker_filters_benign_gestures_and_decays_soft_risk(self) -> None:
        tracker = TemporalProctoringTracker(soft_risk_half_life_sec=180.0)

        # 1. Quay đầu ngắn < 2.5s (t=0 -> t=2.0) -> bỏ qua hoàn toàn, 0 rủi ro
        d0 = tracker.step(FrameBehavioralSignal(timestamp_sec=0.0, face_count=1, yaw_deg=40.0))
        d1 = tracker.step(FrameBehavioralSignal(timestamp_sec=2.0, face_count=1, yaw_deg=40.0))
        self.assertEqual(d0["eventType"], "CAMERA_NORMAL")
        self.assertEqual(d1["eventType"], "CAMERA_NORMAL")
        self.assertEqual(tracker.total_effective_risk, 0.0)

        # 2. Quay đầu 3.5s -> nhắc nhẹ LOOK_AWAY_WARNING (0 rủi ro); kéo tới 6.2s -> SUSTAINED_LOOK_AWAY (+15 soft risk)
        d_warn = tracker.step(FrameBehavioralSignal(timestamp_sec=3.5, face_count=1, yaw_deg=40.0))
        self.assertEqual(d_warn["eventType"], "LOOK_AWAY_WARNING")
        self.assertEqual(d_warn["riskDelta"], 0.0)

        d_viol = tracker.step(FrameBehavioralSignal(timestamp_sec=6.2, face_count=1, yaw_deg=40.0))
        self.assertEqual(d_viol["eventType"], "SUSTAINED_LOOK_AWAY")
        self.assertEqual(d_viol["riskDelta"], 15.0)
        self.assertTrue(d_viol["shouldEscalateServer"])

        # 3. Ngồi tập trung chính diện trong 180s (đúng 1 chu kỳ bán rã) -> soft_risk giảm từ 15.0 xuống ~7.5
        tracker.step(FrameBehavioralSignal(timestamp_sec=7.0, face_count=1, yaw_deg=0.0))
        tracker.step(FrameBehavioralSignal(timestamp_sec=187.0, face_count=1, yaw_deg=0.0))
        self.assertAlmostEqual(tracker.soft_risk, 7.5, delta=0.15)

        # 4. Chớp/nhắm mắt (ear = 0.14 < 0.19) kèm lệch mống mắt KHÔNG bị tính là liếc mắt gian lận
        for idx in range(5):
            t_b = 190.0 + idx * 3.0
            tracker.step(FrameBehavioralSignal(timestamp_sec=t_b, face_count=1, yaw_deg=0.0, iris_ratio_x=0.15, ear=0.14))
            res_b = tracker.step(FrameBehavioralSignal(timestamp_sec=t_b + 1.2, face_count=1, yaw_deg=0.0, iris_ratio_x=0.15, ear=0.14))
            self.assertNotEqual(res_b["eventType"], "SUSPICIOUS_GAZE")

        # 5. Mở mắt bình thường (ear = 0.28), giữ thẳng đầu nhưng liếc mắt kịch biên 4 nhịp trong 30s -> SUSPICIOUS_GAZE
        gaze_event_triggered = False
        for ep in range(4):
            t_g = 220.0 + ep * 4.0
            tracker.step(FrameBehavioralSignal(timestamp_sec=t_g, face_count=1, yaw_deg=4.0, iris_ratio_x=0.16, ear=0.28))
            res_g = tracker.step(FrameBehavioralSignal(timestamp_sec=t_g + 1.2, face_count=1, yaw_deg=4.0, iris_ratio_x=0.16, ear=0.28))
            if res_g["eventType"] == "SUSPICIOUS_GAZE":
                gaze_event_triggered = True
            tracker.step(FrameBehavioralSignal(timestamp_sec=t_g + 2.0, face_count=1, yaw_deg=0.0, iris_ratio_x=0.50, ear=0.28))
        self.assertTrue(gaze_event_triggered)

        # 6. Vi phạm vật cấm cứng (PHONE_DETECTED) cộng vào hard_risk và KHÔNG bị giảm theo thời gian
        d_phone = tracker.step(
            FrameBehavioralSignal(
                timestamp_sec=250.0,
                face_count=1,
                prohibited_events=[{"eventType": "PHONE_DETECTED", "riskDelta": 30.0}],
            )
        )
        self.assertEqual(d_phone["eventType"], "PHONE_DETECTED")
        self.assertEqual(tracker.hard_risk, 30.0)
        tracker.step(FrameBehavioralSignal(timestamp_sec=600.0, face_count=1, yaw_deg=0.0))
        self.assertEqual(tracker.hard_risk, 30.0)

    def test_v2_vlm_structured_json_cancels_false_positive_object_alert(self) -> None:
        dummy_bgr = np.zeros((480, 640, 3), dtype=np.uint8)
        fake_tier1 = (
            dummy_bgr,
            b"jpeg-bytes",
            {"detector": "OPENCV_YUNET_ONNX_SOLVEPNP", "faceCount": 1, "headPose": {"yawDeg": 2.0, "pitchDeg": 1.0, "rollDeg": 0.0}},
            {
                "enabled": True,
                "personCount": 1,
                "objects": [
                    {"classId": 67, "label": "cell phone", "eventType": "PHONE_DETECTED", "confidence": 0.44, "riskDelta": 30.0, "bbox": [50, 50, 80, 120]}
                ],
            },
        )
        fake_vlm_benign = {
            "verified": True,
            "violationConfirmed": False,
            "detectedItem": "benign_object",
            "model": "gemini-2.5-flash",
            "vlmNote": "Thí sinh đang cầm cốc nước trắng, không phải điện thoại.",
        }

        async def _run() -> None:
            with patch("src.proctoring_cv.detector._run_tier1_local_cv_sync", return_value=fake_tier1), patch(
                "src.proctoring_cv.detector._verify_with_gemini_vision",
                new=AsyncMock(return_value=fake_vlm_benign),
            ):
                res_v1 = await analyze_exam_frame("ZmFrZQ==", escalate_vlm=True, pipeline_mode="v1")
                self.assertEqual(res_v1["eventType"], "PHONE_DETECTED")
                self.assertEqual(res_v1["riskDelta"], 30.0)

                res_v2 = await analyze_exam_frame("ZmFrZQ==", escalate_vlm=True, pipeline_mode="v2")
                self.assertEqual(res_v2["eventType"], "BENIGN_OBJECT_CLEARED")
                self.assertEqual(res_v2["state"], "NORMAL")
                self.assertEqual(res_v2["riskDelta"], 0.0)

        asyncio.run(_run())

    def test_invalid_image_and_ablation_v0_v1_v2_pipeline_end_to_end(self) -> None:
        async def _run() -> None:
            bad = await analyze_exam_frame("not-valid-base64", escalate_vlm=False)
            self.assertEqual(bad["status"], "INVALID_IMAGE")
            self.assertEqual(bad["riskDelta"], 0.0)

            paths = ensure_smoke_dataset()
            frames = load_frames_manifest(paths["frames_manifest"])
            sessions = load_sessions_manifest(paths["sessions_manifest"])

            rep_v0 = await evaluate_v0_baseline(frames, sessions, base_dir=paths["dataset_dir"], resize_v0=True)
            rep_v1 = await evaluate_v1_highres(frames, sessions, base_dir=paths["dataset_dir"])
            rep_v2 = await evaluate_v2_hybrid_temporal(frames, sessions, base_dir=paths["dataset_dir"])

            self.assertEqual(rep_v0["variant"], "V0_SINGLE_FRAME_320x240")
            self.assertEqual(rep_v1["variant"], "V1_SINGLE_FRAME_640x480")
            self.assertEqual(rep_v2["variant"], "V2_HYBRID_EDGE_TEMPORAL_640x480")
            self.assertEqual(rep_v2["frameLevel"]["faceCount"]["accuracy"], 1.0)

            # V0 & V1 không có bộ lọc thời gian -> gắn cờ oan phiên trung thực (FAR = 1.0)
            self.assertEqual(rep_v0["sessionLevel"]["honestFlaggedCount"], 1)
            self.assertEqual(rep_v1["sessionLevel"]["honestFlaggedCount"], 1)

            # V2 lọc sạch cử động ngắn < 2.5s/3.0s -> 0 gắn cờ oan (FAR = 0.0), vẫn bắt 100% phiên gian lận, giảm gọi Server!
            self.assertEqual(rep_v2["sessionLevel"]["honestFlaggedCount"], 0)
            self.assertEqual(rep_v2["sessionLevel"]["cheatingDetectedCount"], 1)
            self.assertLess(
                rep_v2["sessionLevel"]["serverCallRatePerFrame"],
                rep_v0["sessionLevel"]["serverCallRatePerFrame"],
            )

        asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
