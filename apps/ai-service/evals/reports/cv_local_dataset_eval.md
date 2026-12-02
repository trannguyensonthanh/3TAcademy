# Báo Cáo Đánh Giá Đối Chứng Computer Vision Giám Sát Thi (`V0` vs `V1` vs `V2A` vs `V2B`)

- **Chế độ dữ liệu:** `REAL_DATASET_EVALUATION`
- **Thời gian đo (UTC):** `2026-11-27T09:43:30.298674+00:00`
- **Hệ điều hành / Python:** `Windows-11-10.0.26300-SP0` · Python `3.12.6` · OpenCV `5.1.0`
- **Thiết bị tính toán:** `CUDA` · ONNX `['CUDAExecutionProvider', 'CPUExecutionProvider']`
- **Model YOLO mặc định:** `yolo11m.onnx` (`SHA256: 2eee1cf6bc4aae58...`)

## 1. Bảng Đối Chứng Ablation Bốn Thế Hệ Kiến Trúc (`V0` -> `V1` -> `V2A` -> `V2B`)

| Thước đo định lượng | `V0` (320×240 YuNet + v8n 15s) | `V1` (640×480 MP478 + 11m 15s) | `V2A` (Hybrid Edge 10FPS + 30s Audit) | `V2B` (WebSocket 4FPS GPU + Track-ID) |
| :--- | :---: | :---: | :---: | :---: |
| **Face Count Macro-F1** | `1.0` | `1.0` | `1.0` | **`1.0`** |
| **Head Pose MAE (Yaw / Pitch)** | `0.0° / 0.0°` | `0.0° / 0.0°` | `0.0° / 0.0°` | **`0.0° / 0.0°`** |
| **Prohibited Object F1 (IoU>=0.5)** | `0.0` | `0.0` | `0.0` | **`0.0`** |
| **Frame Violation F1 / FPR** | `0.0` / `0.0` | `0.0` / `0.0` | `0.0` / `0.0` | **`0.0` / `0.0`** |
| **Session False Accusation Rate (FAR ↓)** | `0.0` (`0/1`) | `0.0` (`0/1`) | **`0.0` (`0/1`)** | **`0.0` (`0/1`)** |
| **Cheating Session Recall (↑)** | `0.0` (`0/1`) | `0.0` (`0/1`) | `0.0` (`0/1`) | **`1.0` (`1/1`)** |
| **False Alarms / Honest Hour (↓)** | `0.0` | `0.0` | **`0.0`** | **`0.0`** |
| **Server Call Rate / Frame** | `0.0667` | `0.0667` | `0.0067` | `1.0` |

## 2. Kết quả Đo Tốc độ & Chịu tải Đồng thời trên Server (`640×480`, `1 -> 15` người cùng lúc)

| Mức đồng thời | Tổng request | P50 Latency (ms) | P95 Latency (ms) | Thông lượng (FPS) | Lỗi |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **1 người** | 3 | `92.78` | `95.63` | `10.71` | 0 |
| **5 người** | 15 | `144.29` | `228.87` | `29.93` | 0 |
| **10 người** | 30 | `268.98` | `339.64` | `33.35` | 0 |
| **15 người** | 45 | `404.81` | `503.86` | `33.94` | 0 |

## 3. Bảng Đọ Sức Ba Thế Hệ Trọng Số YOLO (`yolov8n` vs `yolo11s` vs `yolo11m` — Full Pipeline)

| Trọng số YOLO | Dung lượng | Object F1 (`IoU>=0.5`) | Frame FPR | Tốc độ `GPU CUDA` (`P50 ms` / `FPS`) | Dự phòng `CPU` (`P50 ms` / `FPS`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`yolov8n.onnx`** | `12.18 MB` | `0.0` | `0.0` | `62.69 ms` (`15.34 FPS`) | `356.2 ms` (`2.75 FPS`) |
| **`yolo11s.onnx`** | `36.27 MB` | `0.0` | `0.0` | `122.06 ms` (`8.25 FPS`) | `526.12 ms` (`1.92 FPS`) |
| **`yolo11m.onnx`** | `76.91 MB` | `0.0` | `0.0` | `78.34 ms` (`11.42 FPS`) | `978.33 ms` (`1.04 FPS`) |
