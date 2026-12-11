# ĐÁNH GIÁ THỰC NGHIỆM MÔ HÌNH DỰ BÁO SỚM NGUY CƠ BỎ HỌC (`V0 -> V1 -> V2 LightGBM + TreeSHAP`)

- **Thời điểm chạy (UTC):** `2026-12-11T03:16:37.586125+00:00`
- **Tầng Kiểm chuẩn Nghiệp vụ:** `100` quỹ đạo hành vi học viên (`dropout_golden_vi.jsonl`, kèm `95% Bootstrap CI`).
- **Tầng Học thuật Công khai (`OULAD`):** `32,593` lượt ghi danh (`73,998` mẫu cắt thời gian sớm `25%/50%/75%`, Tập Test độc lập `14,831` mẫu trên `4,780` sinh viên không trùng tập Train).

## 1. Bảng Đối Chứng Trên Tập Học Thuật Công Khai `OULAD` (`Group-Split Held-Out Test`)

| Mô hình / Phiên bản | Accuracy (↑) | Precision (↑) | Recall (↑) | F1-Score (↑) | ROC-AUC (↑) | PR-AUC (↑) | Brier Loss (↓) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `V0` (Naive Inactivity Baseline) | `0.7035` | `0.5849` | `0.6554` | `0.6182` | **`0.7452`** | `0.6394` | `0.217` |
| `V1` (4-Feature Domain Heuristic) | `0.7953` | `0.7858` | `0.6064` | `0.6845` | **`0.8183`** | `0.7884` | `0.1579` |
| Logistic Regression (Linear ML) | `0.796` | `0.7757` | `0.6232` | `0.6911` | **`0.8424`** | `0.808` | `0.1431` |
| Random Forest (Bagging ML) | `0.8083` | `0.8242` | `0.6059` | `0.6984` | **`0.8569`** | `0.8286` | `0.1359` |
| **`V2` (LightGBM + Exact TreeSHAP)** | `0.8032` | `0.7984` | `0.6189` | `0.6973` | **`0.853`** | `0.8229` | `0.1378` |

- **Độ quan trọng đặc trưng toàn cục `TreeSHAP` ($\mathbb{E}[|\phi_i|]$ trên đơn vị Log-Odds):** `pace_lag` = `1.0633`, `inactivity_norm` = `0.4977`, `engagement_dropoff` = `0.4826`, `course_maturity` = `0.3582`, `quiz_fail_ratio` = `0.0658`, `score_deficit_norm` = `0.0608` *(Sai số bảo toàn tổng Shapley: `1.02e-14`)_.

## 2. Bảng Ablation Ba Thế Hệ Trên Tập Kịch Bản Học Viện (`N = 100`, `95% Bootstrap CI`)

| Thước đo định lượng | `V0` (Naive Inactivity) | `V1` (Domain Heuristic) | `V2` (`LightGBM + TreeSHAP`) | Kiểm định `V0 vs V2` |
| :--- | :---: | :---: | :---: | :---: |
| **Accuracy (↑)** | `0.4600 [0.3600, 0.5502]` | `0.9800 [0.9500, 1.0000]` | **`0.9800 [0.9500, 1.0000]`** | `p < 0.001 (***)` |
| **F1-Score (↑)** | `0.4490 [0.3218, 0.5686]` | `0.9782 [0.9428, 1.0000]` | **`0.9787 [0.9434, 1.0000]`** | — |
| **ROC-AUC (↑)** | `0.5544 [0.4344, 0.6646]` | `0.9936 [0.9801, 1.0000]` | **`0.9990 [0.9954, 1.0000]`** | — |
| **Precision / Recall** | `0.4314` / `0.4681` | `1.0` / `0.9574` | **`0.9787` / `0.9787`** | — |
| **High-Risk Recall (↑)** | `0.5333` | `0.8667` | **`1.0`** | — |
| **New Cohort False Alarm (↓)** | `1.0` | `0.0` | **`0.0`** | — |
