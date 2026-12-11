# ĐÁNH GIÁ THỰC NGHIỆM SINH TRẮC HỌC KHUÔN MẶT (`ARCFACE 512D`) & GIÁM SÁT ÂM THANH (`SILERO VAD`)

- **Thời điểm đo (UTC):** `2026-12-10T12:37:49.828103+00:00`
- **Tập kiểm chuẩn Khuôn mặt:** `LFW (Labeled Faces in the Wild — Official DevTest Pairs)` (`300` cặp = `150` Genuine + `150` Impostor).
- **Tập kiểm chuẩn Âm thanh Phòng thi:** `80` mẫu WAV `16kHz` (`40` mẫu tiếng nói/thì thầm nhắc bài vs `40` mẫu gõ bàn phím cơ, click chuột, quạt điện, hắng giọng ngắn).

## 1. Xác Thực Danh Tính Thí Sinh Chống Thi Hộ (`MobileFaceNet / ArcFace 512-dim ONNX` trên `LFW`)

- **ROC-AUC (`95% Bootstrap CI`):** **`0.9934 [0.9823, 1.0000]`**
- **Equal Error Rate (`EER ↓`):** **`0.0133`** (tại ngưỡng tối ưu $\tau = 0.1925$)
- **True Accept Rate `TAR @ FAR <= 1%` (↑):** **`0.9867`** (`TAR @ FAR <= 5%`: `0.9867`)
- **Tương đồng Cosine TB:** Cùng người = `0.5974` `[0.5772, 0.6175]` vs Khác người = `0.0056` `[-0.0057, 0.0168]`
- **Độ trễ suy luận CPU (`0 MB` VRAM):** `P50 = 115.43 ms` · `P95 = 146.29 ms`

### Bảng Hiệu Chuẩn Ngưỡng Cosine (`Threshold Calibration`)

| Ngưỡng Cosine ($\tau$) | Vai trò trong hệ thống | FAR (Nhận nhầm người lạ ↓) | FRR (Từ chối nhầm chính chủ ↓) | TAR (Độ nhạy ↑) | Accuracy | F1-Score |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| `0.30` | Ngưỡng nới lỏng (ánh sáng yếu) | `0.0` | `0.0267` | `0.9733` | `0.9867` | **`0.9865`** |
| `0.36` | Kiểm tra ngầm luồng thi `20s/lần` (`proctoring_ai.py`) | `0.0` | `0.04` | `0.96` | `0.98` | **`0.9796`** |
| `0.38` | Check-in Phòng thi chính thức (`biometrics_and_vad.py`) | `0.0` | `0.0467` | `0.9533` | `0.9767` | **`0.9761`** |
| `0.45` | Ngưỡng khắt khe cao | `0.0` | `0.0933` | `0.9067` | `0.9533` | **`0.951`** |

## 2. Giám Sát Âm Thanh Phòng Thi (`RMS Energy Baseline` vs `Silero VAD ONNX`)

| Thước đo (`95% Bootstrap CI`) | `Baseline` (RMS Energy `-33 dBFS`) | `Proposed` (`Silero VAD ONNX v5`) | Kiểm định `McNemar` |
| :--- | :---: | :---: | :---: |
| **Accuracy (↑)** | `0.5500 [0.4500, 0.6625]` | **`0.8875 [0.8125, 0.9500]`** | `p < 0.001 (***)` |
| **F1-Score (↑)** | `0.4375 [0.2744, 0.5834]` | **`0.8732 [0.7826, 0.9474]`** | — |
| **ROC-AUC (↑)** | `0.7450 [0.6102, 0.8766]` | **`1.0000 [1.0000, 1.0000]`** | — |
| **Báo động giả trên Gõ phím / Quạt (`FAR ↓`)** | `0.25` | **`0.0`** | — |
| **Độ trễ xử lý CPU / 8s Audio** | `< 1.0 ms` | **`P50 = 38.02 ms` (`P95 = 49.06 ms`)** | — |
