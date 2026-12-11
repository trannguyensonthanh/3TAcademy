# BÁO CÁO ĐÁNH GIÁ THỰC NGHIỆM HỆ THỐNG KHUYẾN NGHỊ KHÓA HỌC CÁ NHÂN HÓA (`V0 -> V1 -> V2`)

- **Thời điểm đánh giá (UTC):** `2026-12-10T16:02:26.127405+00:00`
- **Mô hình Bi-Encoder:** `intfloat/multilingual-e5-large` (`1024-dim` Native L2 Vector)
- **Quy mô tập kiểm chuẩn:** `90` hồ sơ người học phân tầng (`recommendation_expanded_90_vi.jsonl`) × `24` khóa học CNTT mô-đun (`Level 1 -> Level 2 -> Level 3`, xác suất đoán ngẫu nhiên `Top-1 = 4.17%`).

## 1. Bảng Đối Sánh Định Lượng Ba Thế Hệ Mô Hình (`Ablation Study`)

| Thước đo đánh giá | `V0` (Lexical + Popularity) | `V1` (Pure Semantic Vector) | `V2` (Hybrid: Semantic + Skill-Gap + Prereq + Behavior) |
| :--- | :---: | :---: | :---: |
| **HitRate@1 (95% Bootstrap CI ↑)** | `0.7222` `[0.6222, 0.8111]` | `0.8667` `[0.7889, 0.9333]` | **`0.9556` `[0.9111, 0.9889]`** |
| **Recall@2 (↑)** | `0.7833` | `0.8944` | **`0.9944`** |
| **Precision@2 (↑)** | `0.4056` | `0.55` | **`0.5333`** |
| **MRR (95% Bootstrap CI ↑)** | `0.7936` `[0.7185, 0.8625]` | `0.906` `[0.8533, 0.9544]` | **`0.9778` `[0.9556, 0.9944]`** |
| **NDCG@3 (95% Bootstrap CI ↑)** | `0.775` `[0.6962, 0.8458]` | `0.9027` `[0.8503, 0.9504]` | **`0.9593` `[0.9399, 0.976]`** |
| **Prerequisite Violation Rate (↓)** | `0.0435` | `0.2609` | **`0.0`** |

- **Kiểm định ý nghĩa thống kê:** `V2 vs V0` trên NDCG@3 đạt `p < 0.001 (***)` (McNemar HitRate@1: `p < 0.001 (***)`); `V2 vs V1` trên NDCG@3 đạt `p = 0.0254 (*)` (McNemar HitRate@1: `p = 0.0768 (ns)`).

## 2. Độ Chính Xác Top-1 (`HitRate@1`) Theo Từng Nhóm Chân Dung Người Học

| Nhóm chân dung người học | `V0` | `V1` | `V2` (Đề xuất) |
| :--- | :---: | :---: | :---: |
| `BEGINNER_CAREER_SWITCH` | `0.3889` | `0.6111` | **`0.9444`** |
| `AI_ENGINEERING_ADVANCE` | `0.7778` | `0.8333` | **`0.9444`** |
| `BACKEND_SYSTEMS` | `0.8` | `1.0` | **`0.95`** |
| `DATA_ENGINEERING` | `0.875` | `0.875` | **`0.875`** |
| `COLD_START_BEHAVIORAL` | `0.7059` | `0.9412` | **`1.0`** |
| `FRONTEND_AND_QA_ENGINEERING` | `1.0` | `1.0` | **`1.0`** |
