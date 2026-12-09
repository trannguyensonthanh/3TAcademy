# BÁO CÁO ĐÁNH GIÁ THỰC NGHIỆM HỆ THỐNG KHUYẾN NGHỊ KHÓA HỌC CÁ NHÂN HÓA (`V0 -> V1 -> V2`)

- **Thời điểm đánh giá (UTC):** `2026-12-05T08:26:34.906529+00:00`
- **Mô hình Bi-Encoder:** `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (`1024-dim` Isometric Projection)
- **Quy mô tập kiểm chuẩn:** `30` hồ sơ người học đa kịch bản (`recommendation_golden_vi.jsonl`) × `4` khóa học chuẩn.

## 1. Bảng Đối Sánh Định Lượng Ba Thế Hệ Mô Hình (`Ablation Study`)

| Thước đo đánh giá | `V0` (Lexical + Popularity) | `V1` (Pure Semantic Vector) | `V2` (Hybrid: Semantic + Skill-Gap + Prereq + Behavior) |
| :--- | :---: | :---: | :---: |
| **HitRate@1 (↑)** | `0.6667` | `0.6667` | **`1.0`** |
| **Recall@2 (↑)** | `0.9` | `0.8833` | **`1.0`** |
| **Precision@2 (↑)** | `0.5833` | `0.6` | **`0.6667`** |
| **MRR (↑)** | `0.8139` | `0.8111` | **`1.0`** |
| **NDCG@3 (↑)** | `0.8525` | `0.8374` | **`0.9955`** |
| **Prerequisite Violation Rate (↓)** | `0.7` | `0.6` | **`0.0`** |

## 2. Độ Chính Xác Top-1 (`HitRate@1`) Theo Từng Nhóm Chân Dung Người Học

| Nhóm chân dung người học | `V0` | `V1` | `V2` (Đề xuất) |
| :--- | :---: | :---: | :---: |
| `BEGINNER_CAREER_SWITCH` | `0.375` | `0.375` | **`1.0`** |
| `AI_ENGINEERING_ADVANCE` | `1.0` | `0.5` | **`1.0`** |
| `BACKEND_SYSTEMS` | `0.6667` | `1.0` | **`1.0`** |
| `DATA_ENGINEERING` | `1.0` | `0.8` | **`1.0`** |
| `COLD_START_BEHAVIORAL` | `0.4` | `0.8` | **`1.0`** |
