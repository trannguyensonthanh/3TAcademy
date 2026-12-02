# Báo Cáo Đánh Giá Computer Vision Giám Sát Thi — `V0_SINGLE_FRAME_320x240`

- **Thời gian đo (UTC):** `2026-11-26T09:16:45.820010+00:00`
- **Hệ điều hành / Python:** `Windows-11-10.0.26300-SP0` · Python `3.12.6` · OpenCV `5.1.0`
- **Thiết bị & Pipeline:** `OPENCV_YUNET_SOLVEPNP_PLUS_YOLO_ONNX` (`['CPUExecutionProvider']`)
- **Model YOLO:** `yolov8n.onnx` (`SHA256: dd48a79dd7fec8ca...`)

## 1. Chỉ số Chất lượng Cấp độ Khung hình & Phiên thi

| Nhóm chỉ số | Kết quả đo | Ghi chú |
| :--- | :---: | :--- |
| **Face Count Macro-F1** | `1.0` | Accuracy: `1.0` (`n=2`) |
| **Head Pose MAE (Yaw / Pitch)** | `0.0° / 0.0°` | Trung bình 3 trục: `0.0°` |
| **Prohibited Object F1 (IoU>=0.5)** | `0.0` | Precision `0.0`, Recall `0.0` |
| **Frame Violation F1 / FPR** | `F1=1.0` / `FPR=0.0` | Wilson 95% CI cho FPR: `[0.0, 0.0]` |
| **Session False Accusation Rate** | `1.0` | Phiên trung thực bị gắn cờ oan (`1/1`) |
| **Cheating Session Recall** | `1.0` | Phiên gian lận bắt đúng (`1/1`) |

## 2. Kết quả Đo Tốc độ & Chịu tải Đồng thời (`1 -> 15` người cùng lúc)

| Mức đồng thời | Tổng request | P50 Latency (ms) | P95 Latency (ms) | Thông lượng (FPS) | Lỗi |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **1 người** | 3 | `34.93` | `35.21` | `28.95` | 0 |
| **5 người** | 15 | `117.16` | `154.29` | `38.32` | 0 |
| **10 người** | 30 | `295.51` | `721.08` | `22.64` | 0 |
| **15 người** | 45 | `1101.79` | `1323.14` | `12.19` | 0 |
