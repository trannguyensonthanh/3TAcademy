# Báo Cáo Đánh Giá Đối Chứng Computer Vision Giám Sát Thi (`V0` vs `V1` vs `V2A` vs `V2B`)

- **Chế độ dữ liệu:** `SMOKE_PIPELINE_CHECK (Kiểm chứng đường ống tự động)`
- **Thời gian đo (UTC):** `2026-11-27T07:19:18.508376+00:00`
- **Hệ điều hành / Python:** `Windows-11-10.0.26300-SP0` · Python `3.12.6` · OpenCV `5.1.0`
- **Thiết bị tính toán:** `CUDA` · ONNX `['CUDAExecutionProvider', 'CPUExecutionProvider']`
- **Model YOLO mặc định:** `yolo11m.onnx` (`SHA256: 2eee1cf6bc4aae58...`)

> **Lưu ý học thuật:** Chế độ `smoke` kiểm chứng tính chính xác toán học của pipeline, máy trạng thái thời gian và tốc độ phần cứng thực tế. Sau khi quay bộ video người thật tại `localhost:8099`, chạy lại đúng lệnh này với `--mode dataset` để xuất bảng độ chính xác thực nghiệm cuối cùng.

## 1. Bảng Đối Chứng Ablation Bốn Thế Hệ Kiến Trúc (`V0` -> `V1` -> `V2A` -> `V2B`)

| Thước đo định lượng | `V0` (320×240 YuNet + v8n 15s) | `V1` (640×480 MP478 + 11m 15s) | `V2A` (Hybrid Edge 10FPS + 30s Audit) | `V2B` (WebSocket 4FPS GPU + Track-ID) |
| :--- | :---: | :---: | :---: | :---: |
| **Face Count Macro-F1** | `1.0` | `1.0` | `1.0` | **`1.0`** |
| **Head Pose MAE (Yaw / Pitch)** | `0.0° / 0.0°` | `0.0° / 0.0°` | `0.0° / 0.0°` | **`0.0° / 0.0°`** |
| **Prohibited Object F1 (IoU>=0.5)** | `0.0` | `0.0` | `0.0` | **`0.0`** |
| **Frame Violation F1 / FPR** | `1.0` / `0.0` | `1.0` / `0.0` | `1.0` / `0.0` | **`1.0` / `0.0`** |
| **Session False Accusation Rate (FAR ↓)** | `1.0` (`1/1`) | `1.0` (`1/1`) | **`0.0` (`0/1`)** | **`0.0` (`0/1`)** |
| **Cheating Session Recall (↑)** | `1.0` (`1/1`) | `1.0` (`1/1`) | `1.0` (`1/1`) | **`1.0` (`1/1`)** |
| **False Alarms / Honest Hour (↓)** | `120.0` | `120.0` | **`0.0`** | **`0.0`** |
| **Server Call Rate / Frame** | `0.4737` | `0.4737` | `0.4211` | `1.0` |

## 2. Kết quả Đo Tốc độ & Chịu tải Đồng thời trên Server (`640×480`, `1 -> 15` người cùng lúc)

| Mức đồng thời | Tổng request | P50 Latency (ms) | P95 Latency (ms) | Thông lượng (FPS) | Lỗi |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **1 người** | 3 | `45.5` | `46.21` | `21.85` | 0 |
| **5 người** | 15 | `162.72` | `221.46` | `29.86` | 0 |
| **10 người** | 30 | `271.76` | `338.11` | `36.6` | 0 |
| **15 người** | 45 | `386.31` | `597.86` | `32.67` | 0 |

## 3. Bảng Đọ Sức Ba Thế Hệ Trọng Số YOLO (`yolov8n` vs `yolo11s` vs `yolo11m` — Full Pipeline)

| Trọng số YOLO | Dung lượng | Object F1 (`IoU>=0.5`) | Frame FPR | Tốc độ `GPU CUDA` (`P50 ms` / `FPS`) | Dự phòng `CPU` (`P50 ms` / `FPS`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`yolov8n.onnx`** | `12.18 MB` | `0.0` | `0.0` | `18.95 ms` (`52.72 FPS`) | `33.85 ms` (`29.3 FPS`) |
| **`yolo11s.onnx`** | `36.27 MB` | `0.0` | `0.0` | `31.84 ms` (`32.01 FPS`) | `78.68 ms` (`12.77 FPS`) |
| **`yolo11m.onnx`** | `76.91 MB` | `0.0` | `0.0` | `40.66 ms` (`24.72 FPS`) | `180.39 ms` (`5.33 FPS`) |
