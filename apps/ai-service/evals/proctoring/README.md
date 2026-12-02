# Bộ Đánh Giá Computer Vision Giám Sát Thi (`evals/proctoring`)

Thư mục này chứa chuẩn dữ liệu đầu vào (`schema.py`), các hàm tính toán chỉ số định lượng (`metrics.py`), và bộ chạy đánh giá đối chứng tự động `V0 vs V1 vs V2` kèm kiểm thử tải đồng thời (`runner.py`).

## 1. Cấu trúc dữ liệu đầu vào (Dùng chung cho cả `V0`, `V1`, `V2`)

### A. Cấp độ Khung hình (`frames_manifest.jsonl`)
Mỗi dòng là một JSON object theo `FrameEvalSample`:
```json
{
  "sample_id": "frame-phone-001",
  "image_path": "frames/phone_corner_01.jpg",
  "slice_tags": ["normal_light", "small_phone"],
  "ground_truth": {
    "face_count": 1,
    "head_pose": { "yaw_deg": 4.0, "pitch_deg": 18.0, "roll_deg": 0.0 },
    "prohibited_boxes": [
      { "label": "cell phone", "event_type": "PHONE_DETECTED", "bbox": [410, 320, 75, 110] }
    ],
    "expected_event": "PHONE_DETECTED",
    "is_violation": true
  }
}
```

### B. Cấp độ Phiên thi theo Thời gian (`sessions_manifest.jsonl`)
Mỗi dòng là một JSON object theo `SessionEvalSample`. Trường `edge_telemetry` là tùy chọn (nếu thu bằng công cụ trình duyệt sẽ có sẵn `iris_ratio_x` & `ear`; nếu trích xuất từ file `.mp4` thô thì `runner.py` tự động suy luận tư thế đầu tại chỗ):
```json
{
  "session_id": "sess-honest-01",
  "participant_id": "student-01",
  "is_cheating_session": false,
  "duration_sec": 180.0,
  "slice_tags": ["normal_light", "brief_head_turn"],
  "ground_truth_intervals": [
    { "start_sec": 24.0, "end_sec": 25.5, "behavior": "BRIEF_GLANCE_BENIGN", "is_violation": false }
  ],
  "frames": [
    {
      "timestamp_sec": 24.5,
      "image_path": "sessions/s01/f_0245.jpg",
      "edge_telemetry": { "face_count": 1, "yaw_deg": 35.0, "pitch_deg": 2.0, "iris_ratio_x": 0.5, "ear": 0.28 },
      "ground_truth": { "face_count": 1, "expected_event": "CAMERA_NORMAL", "is_violation": false }
    }
  ]
}
```

## 2. Lệnh chạy Đánh giá Đối chứng (`V0` / `V1` / `V2`)

Chạy từ thư mục `apps/ai-service`:

```powershell
# 1. Chạy unit test kiểm chứng toàn bộ công thức toán học, Temporal State Machine, VLM JSON override & runner
.\.venv\Scripts\python.exe -m unittest discover -s tests -v

# 2. Chạy đối chứng cả 3 thế hệ (V0 vs V1 vs V2) trên bộ Smoke + Đo tải đồng thời (1, 5, 10, 15 người)
.\.venv\Scripts\python.exe -m evals.proctoring.runner --mode smoke --variant all

# 3. Chạy riêng lẻ từng phiên bản khi cần đối chiếu độc lập
.\.venv\Scripts\python.exe -m evals.proctoring.runner --mode smoke --variant v0

# 4. Chạy trên bộ dữ liệu video người thật (sau khi thu mẫu)
.\.venv\Scripts\python.exe -m evals.proctoring.runner --mode dataset --variant all --frames path/to/frames_manifest.jsonl --sessions path/to/sessions_manifest.jsonl --report-name cv_ablation_real
```
