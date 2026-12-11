# ĐÁNH GIÁ THỰC NGHIỆM PHÂN ĐOẠN CHƯƠNG (`TEXTTILING`) & TÓM TẮT BÀI GIẢNG (`MMR` — `0` LLM)

- **Thời điểm đo (UTC):** `2026-12-10T12:36:23.658606+00:00`
- **Bộ dữ liệu:** `3T-LectureChapters-24 (Extracted from 24 Official Course Lesson PDFs)` (`24` bài giảng · `1101` đoạn thoại).

## 1. Phân Đoạn Chủ Đề Tự Động (`Fixed-Interval 95s` vs `TextTiling Cosine-Shift`)

| Thước đo (`95% Bootstrap CI`) | `Baseline` (Fixed-Window 95s) | `Proposed` (`TextTiling Cosine-Shift`) | Kiểm định cặp (`p-value`) |
| :--- | :---: | :---: | :---: |
| **Pk Error Rate (↓)** | `0.5435 [0.5025, 0.5800]` | **`0.4430 [0.3882, 0.4989]`** | `p = 0.0038 (**)` |
| **WindowDiff (↓)** | `0.6212 [0.5607, 0.6845]` | **`0.4587 [0.4000, 0.5204]`** | `p < 0.001 (***)` |
| **Boundary F1 (±2 seg, ↑)** | `0.4673 [0.3849, 0.5473]` | **`0.5303 [0.4491, 0.6063]`** | `p = 0.1478 (ns)` |

## 2. Tóm Tắt Trích Xuất Giảm Trùng Lặp (`Lead-4 Baseline` vs `MMR lambda=0.72`)

| Thước đo (`95% Bootstrap CI`) | `Baseline` (`Lead-4` Extractive) | `Proposed` (`MMR` Extractive) | Kiểm định cặp (`p-value`) |
| :--- | :---: | :---: | :---: |
| **ROUGE-1 F1 (↑)** | `0.1755 [0.1571, 0.1935]` | **`0.2039 [0.1841, 0.2247]`** | `p = 0.0134 (*)` |
| **ROUGE-2 F1 (↑)** | `0.0481 [0.0378, 0.0584]` | **`0.0577 [0.0478, 0.0691]`** | `p = 0.1546 (ns)` |
| **ROUGE-L F1 (↑)** | `0.0927 [0.0812, 0.1055]` | **`0.1005 [0.0898, 0.1113]`** | `p = 0.2959 (ns)` |
