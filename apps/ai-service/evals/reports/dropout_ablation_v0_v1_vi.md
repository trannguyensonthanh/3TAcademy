# ĐÁNH GIÁ THỰC NGHIỆM MÔ HÌNH DỰ BÁO SỚM NGUY CƠ BỎ HỌC (`V0 -> V1`)

- **Thời điểm chạy (UTC):** `2026-12-05T08:39:42.636134+00:00`
- **Cỡ mẫu kiểm chuẩn:** `30` quỹ đạo hành vi học tập thực tế (`dropout_golden_vi.jsonl`).

| Thước đo định lượng | `V0` (Naive Inactivity Baseline) | `V1` (4-Feature Early-Warning + Explainable) | Mức cải thiện |
| :--- | :---: | :---: | :---: |
| **Accuracy (↑)** | `0.5333` | **`1.0`** | `+0.4667` |
| **Precision (↑)** | `0.5333` | **`1.0`** | `+0.4667` |
| **Recall (↑)** | `0.5333` | **`1.0`** | `+0.4667` |
| **F1-Score (↑)** | `0.5333` | **`1.0`** | `+0.4667` |
| **ROC-AUC (↑)** | `0.6422` | **`1.0`** | `+0.3578` |
| **High-Risk Recall (↑)** | `0.5556` | **`1.0`** | `+0.4444` |
| **New Cohort False Alarm Rate (↓)** | `1.0` | **`0.0`** | `-1.0000` |
