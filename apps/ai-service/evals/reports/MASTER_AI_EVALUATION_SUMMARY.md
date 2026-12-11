# BÁO CÁO TỔNG HỢP ĐÁNH GIÁ THỰC NGHIỆM 4 TRỤ CỘT AI — 3T EDU-TECH PLATFORM

- **Thời điểm tổng hợp (UTC):** `2026-12-10T16:02:44.325857+00:00`
- **Môi trường đo kiểm:** `Windows-11-10.0.26300-SP0` · Python `3.12.6`
- **Thiết bị thực thi:** `AI_DEVICE=auto` (`active=cuda`) · ONNX `['CUDAExecutionProvider', 'CPUExecutionProvider']`
- **Chịu lỗi Hạ tầng (`apps/api`):** Dual-Endpoint HTTP & WebSocket Failover (`AI_SERVICE_URL` GPU chính -> `AI_SERVICE_FALLBACK_URL` CPU dự phòng)

---

## 1. Trụ cột 1: Tư Vấn & Trợ Giảng — Two-Stage Hybrid RAG + 3-Zone Grounding (`V0 -> V1 -> V2`)

- **Bộ kiểm chuẩn:** `395` học liệu (`corpus_vi.jsonl`, băm từ 24 PDF giáo trình) × `180` câu hỏi phân tầng (`rag_golden_vi.jsonl`).
- **Backbone Production:** `intfloat/multilingual-e5-large` (`1024d`) + Cross-Encoder `BAAI/bge-reranker-v2-m3-int8`.

| Thước đo định lượng | `V0` (MiniLM-384d Vector-Only) | `V1` (e5-large 1024d + BM25 + RRF) | `V2` (Two-Stage + bge-reranker-v2-m3 + CRAG) |
| :--- | :---: | :---: | :---: |
| **Recall@1 / Recall@3** | `0.4545` / `0.5871` | `0.822` / `0.9356` | **`0.9356` / `0.9962`** |
| **MRR@5 / NDCG@5** | `0.5317` / `0.561` | `0.8845` / `0.8992` | **`0.9735` / `0.98`** |
| **Citation Precision (↑)** | `0.201` | `0.3182` | **`0.7104`** |
| **RBAC Cross-Course Leakage Rate (↓)** | `0.0` | `0.0` | **`0.0`** |
| **Guardrail & Prompt Injection Block (↑)** | `0.2826` | `0.2826` | **`1.0`** |

### 1.1. Bảng Lựa Chọn Mô Hình Embedding (`3 Backbones: Quality vs Cost`)

| Mô hình Bi-Encoder | Chiều gốc | Dung lượng ONNX | Index (chunks/s) | P50 / P95 (ms) | Recall@1 (95% CI) | MRR@5 (95% CI) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **MiniLM-L12-v2 (384d -> 1024d padded)** | `384d` | `240.5 MB` | `23.9` | `18.35 / 24.91` | `0.5114` `[0.428, 0.5947]` | `0.5833` `[0.5066, 0.6616]` |
| **multilingual-e5-large (1024d native - Default)** | `1024d` | `552.0 MB` | `2.4` | `74.1 / 100.31` | `0.6705` `[0.5871, 0.75]` | `0.7641` `[0.701, 0.8231]` |
| **BAAI/bge-m3 (1024d quantized ONNX - Hot-swap)** | `1024d` | `559.6 MB` | `2.8` | `44.99 / 65.3` | `0.7538` `[0.6818, 0.822]` | `0.826` `[0.7679, 0.8806]` |

### 1.2. Kiểm Chứng Công Khai Trên `UIT-ViQuAD 2.0` (`197` đoạn văn × `190` câu hỏi)

| Thước đo (`95% CI`) | `V0` (Dense Vector) | `V1` (Hybrid BM25 + RRF) | `V2` (Hybrid + Multilingual Cross-Encoder) |
| :--- | :---: | :---: | :---: |
| **Recall@1** | `0.78` `[0.7133, 0.8467]` | `0.6933` `[0.62, 0.7667]` | **`0.8933` `[0.84, 0.94]`** |
| **Recall@5** | `0.96` `[0.9267, 0.9867]` | `0.96` `[0.9267, 0.9867]` | **`0.9667` `[0.9398, 0.9933]`** |
| **MRR@5** | `0.8586` `[0.8132, 0.9019]` | `0.8099` `[0.7628, 0.8573]` | **`0.928` `[0.8927, 0.9633]`** |

---

## 2. Trụ cột 2: Hồ sơ CV PDF 2 Cột, Giọng nói Đôi & Phỏng vấn Thực chất (`V0 -> V1`)

| Thước đo định lượng | `V0` (Trộn dòng + Đếm chữ `wordCount`) | `V1` (`PyMuPDF 2D` + `Zero-Fabrication` + `Substance Rubric`) |
| :--- | :---: | :---: |
| **Độ phủ bóc tách 6 khối PDF CV 2 cột** | `0.5714` | **`1.0`** |
| **Tỷ lệ lọt kỹ năng AI tự bịa (`Hallucinated Leak` ↓)** | `1.0` | **`0.0`** |
| **Tỷ lệ thắng cặp *(Ngập ngừng Đúng > Văn hoa Chém gió)*** | `0.6667` | **`1.0`** |
| **Điểm TB nói dài lạc đề / sáo rỗng (`<= 25` cap)** | `64.67` | **`22.5`** |
| **Phân loại *Chưa biết trung thực* vs *Khai khống CV*** | `0.0` | **`1.0`** |
| **Chuẩn hóa phát âm CNTT `edge-tts` (`0` LLM call)** | — | **`1.0`** |

---

## 3. Trụ cột 3: Hậu Xử Lý Bài Giảng Ghi Hình — Faster-Whisper GPU & Cửa Sổ RAG 48s (`V0 -> V1`)

| Thước đo định lượng | `V0` (Whisper Unprompted) | `V1` (Dynamic Glossary + VAD) | Mức cải thiện |
| :--- | :---: | :---: | :---: |
| **Corpus WER (Word Error Rate ↓)** | `0.3784` | **`0.0676`** | `-0.3108` |
| **Corpus CER (Character Error Rate ↓)** | `0.072` | **`0.014`** | `-0.0580` |
| **Technical Term Recall (↑)** | `0.25` (`5/20`) | **`0.95` (`19/20`)** | `+0.7000` |
| **Real-Time Factor (`RTF` ↓)** | `0.2043` (`4.9x`) | **`0.2437` (`4.1x`)** | Xử lý ngầm bất đồng bộ |

---

## 4. Trụ cột 4: Giám Sát Thi Trực Tuyến — Bốn Thế Hệ Kiến Trúc (`V0 -> V1 -> V2A -> V2B`)

| Thước đo | `V0` (320×240 YuNet+v8n 15s) | `V1` (640×480 MP478+11m 15s) | `V2A` (Hybrid Edge 10FPS + 30s Audit) | `V2B` (WebSocket 4FPS GPU + Track-ID) |
| :--- | :---: | :---: | :---: | :---: |
| **Session False Accusation Rate (FAR ↓)** | `1.0` | `1.0` | **`0.0`** | **`0.0`** |
| **Cheating Session Recall (↑)** | `1.0` | `1.0` | `1.0` | **`1.0`** |
| **False Alarms / Honest Hour (↓)** | `120.0` | `120.0` | **`0.0`** | **`0.0`** |

### Chịu Tải Đồng Thời Trên Server (`640×480 HD`, `1 -> 15` thí sinh đồng thời)

| Số người đồng thời | Tổng request | P50 Latency (ms) | P95 Latency (ms) | Thông lượng (FPS) | Lỗi |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **1 người** | 3 | `45.5` | `46.21` | `21.85` | 0 |
| **5 người** | 15 | `162.72` | `221.46` | `29.86` | 0 |
| **10 người** | 30 | `271.76` | `338.11` | `36.6` | 0 |
| **15 người** | 45 | `386.31` | `597.86` | `32.67` | 0 |

---

## 5. Trụ cột 5: Khuyến Nghị Khóa Học Cá Nhân Hóa Lai 4 Thành Phần (`V0 -> V1 -> V2`)

- **Bộ kiểm chuẩn:** `90` hồ sơ người học đa kịch bản (`recommendation_expanded_90_vi.jsonl`) × `24` khóa học CNTT mô-đun.

| Thước đo định lượng | `V0` (Lexical + Popularity) | `V1` (Pure Semantic Vector) | `V2` (Hybrid: Semantic + Skill-Gap + Prereq + Behavior) |
| :--- | :---: | :---: | :---: |
| **HitRate@1 (`95% CI` ↑)** | `0.7222` `[0.6222, 0.8111]` | `0.8667` `[0.7889, 0.9333]` | **`0.9556` `[0.9111, 0.9889]`** |
| **Recall@2 / Precision@2 (↑)** | `0.7833` / `0.4056` | `0.8944` / `0.55` | **`0.9944` / `0.5333`** |
| **MRR / NDCG@3 (↑)** | `0.7936` / `0.775` | `0.906` / `0.9027` | **`0.9778` / `0.9593`** |
| **Prerequisite Violation Rate (↓)** | `0.0435` | `0.2609` | **`0.0`** |

---

## 6. Trụ cột 6: Dự Báo Sớm Nguy Cơ Bỏ Học Có Giải Thích (`V0 -> V1 -> V2 LightGBM + TreeSHAP`)

- **Tầng Kịch bản Học viện:** `100` quỹ đạo phân tầng (`dropout_golden_vi.jsonl`, kèm `95% Bootstrap CI`).
- **Tầng Học thuật Công khai (`OULAD`):** `32,593` lượt ghi danh · `14,831` mẫu Test độc lập (`4,780` sinh viên).

### 6.1. Đối Chứng Trên Tập Công Khai `OULAD` (`Held-Out Group Split`)

| Mô hình đối chứng | Accuracy (↑) | F1-Score (↑) | ROC-AUC (↑) | PR-AUC (↑) | Brier Loss (↓) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `V0` (Naive Inactivity) | `0.7035` | `0.6182` | `0.7452` | `0.6394` | `0.217` |
| `V1` (4-Feature Heuristic) | `0.7953` | `0.6845` | `0.8183` | `0.7884` | `0.1579` |
| Logistic Regression | `0.796` | `0.6911` | `0.8424` | `0.808` | `0.1431` |
| Random Forest | `0.8083` | `0.6984` | `0.8569` | `0.8286` | `0.1359` |
| **`V2` (`LightGBM + TreeSHAP`)** | **`0.8032`** | **`0.6973`** | **`0.853`** | **`0.8229`** | **`0.1378`** |

### 6.2. Đối Chứng Ablation Trên Tập Kịch Bản Học Viện (`N = 100`)

| Thước đo định lượng | `V0` (Naive Inactivity) | `V1` (Domain Heuristic) | `V2` (`LightGBM + TreeSHAP`) |
| :--- | :---: | :---: | :---: |
| **Accuracy / F1-Score (↑)** | `0.46` / `0.449` | `0.98` / `0.9782` | **`0.98` / `0.9787`** |
| **ROC-AUC (↑)** | `0.5544` | `0.9936` | **`0.999`** |
| **High-Risk Recall (↑)** | `0.5333` | `0.8667` | **`1.0`** |
| **New Cohort False Alarm Rate (↓)** | `1.0` | `0.0` | **`0.0`** |

---

## 7. Phân Đoạn Chương Tự Động (`TextTiling`) & Tóm Tắt Trích Xuất (`MMR` — `0` LLM)

- **Bộ kiểm chuẩn:** `24` bài giảng chính thức (`1101` đoạn thoại).

| Nhiệm vụ & Thước đo (`95% CI`) | `Baseline` (`Fixed-95s` / `Lead-4`) | `Proposed` (`TextTiling` / `MMR`) | `p-value` |
| :--- | :---: | :---: | :---: |
| **Topic Segmentation `Pk` (↓)** | `0.5435` `[0.5025, 0.58]` | **`0.443` `[0.3882, 0.4989]`** | `0.003799` |
| **Topic Segmentation `WindowDiff` (↓)** | `0.6212` `[0.5607, 0.6845]` | **`0.4587` `[0.4, 0.5204]`** | `0.0002` |
| **Extractive Summary `ROUGE-1 F1` (↑)** | `0.1755` `[0.1571, 0.1935]` | **`0.2039` `[0.1841, 0.2247]`** | `0.013397` |
| **Extractive Summary `ROUGE-L F1` (↑)** | `0.0927` `[0.0812, 0.1055]` | **`0.1005` `[0.0898, 0.1113]`** | `0.295941` |

---

## 8. Sinh Trắc Học Chống Thi Hộ (`ArcFace 512d` trên `LFW`) & Giám Sát Âm Thanh (`Silero VAD`)

- **ArcFace 512d (`w600k_mbf.onnx` trên `300` cặp `LFW`):** `ROC-AUC` = **`0.9934` `[0.9823, 1.0]`** · `EER` = **`0.0133`** · `TAR@FAR<=1%` = **`0.9867`** · CPU `P50 = 115.43 ms`.
- **Silero VAD (`silero_vad.onnx` trên `80` clip 8s):** `F1-Score` nâng từ `0.4375` (RMS Energy) lên **`0.8732` `[0.7826, 0.9474]`** (`p = 0.0`); Báo động giả trên tiếng gõ phím/quạt giảm từ `0.25` xuống **`0.0`**.

---

## 9. Chẩn Đoán Độ Phủ Dữ Liệu Thực Địa (`evals/datasets/local_v1`)

- **Thống kê mẫu hiện có trên đĩa:** `{"totalFrames": 3, "violationFrames": 1, "prohibitedObjectBoxFrames": 1, "lookAwayOrNoFaceFrames": 0, "multiFaceFrames": 0, "totalSessions": 2, "honestSessions": 1, "cheatingSessions": 1, "asrClips": 2}`
- **Đủ cỡ mẫu thống kê thực địa (`isStatisticallySufficient`):** `False`
  - **Cảnh báo dữ liệu:** Tập ảnh tĩnh `frames_manifest.jsonl` hiện chỉ có 1 ảnh vẽ hộp vật cấm (điện thoại/tài liệu) -> cỡ mẫu quá nhỏ khiến `objectF1` dao động mạnh (0.0 hoặc 1.0). Khuyến nghị chụp thêm lên tối thiểu 10–15 ảnh có gán hộp vật cấm trên Studio `http://127.0.0.1:8099`.
  - **Cảnh báo dữ liệu:** Tập ảnh tĩnh đang thiếu ca kiểm thử đa dạng hành vi (`lookAwayOrNoFaceFrames=0`, `multiFaceFrames=0`).
  - **Cảnh báo dữ liệu:** Tập video luồng `sessions_manifest.jsonl` hiện có 1 video nghiêm túc và 1 video gian lận; khuyến nghị thu tối thiểu 5 video mỗi nhóm để ước lượng FAR/Recall ổn định.
  - **Cảnh báo dữ liệu:** Tập âm thanh `asr_manifest.jsonl` hiện có 2 câu thu âm thực tế; khuyến nghị thu đủ 15–20 câu chứa thuật ngữ chuyên ngành để đánh giá WER khách quan.
