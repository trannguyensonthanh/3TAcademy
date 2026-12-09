# BÁO CÁO TỔNG HỢP ĐÁNH GIÁ THỰC NGHIỆM 4 TRỤ CỘT AI — 3T EDU-TECH PLATFORM

- **Thời điểm tổng hợp (UTC):** `2026-12-05T08:26:26.796030+00:00`
- **Môi trường đo kiểm:** `Windows-11-10.0.26300-SP0` · Python `3.12.6`
- **Thiết bị thực thi:** `AI_DEVICE=auto` (`active=cuda`) · ONNX `['CUDAExecutionProvider', 'CPUExecutionProvider']`
- **Chịu lỗi Hạ tầng (`apps/api`):** Dual-Endpoint HTTP & WebSocket Failover (`AI_SERVICE_URL` GPU chính -> `AI_SERVICE_FALLBACK_URL` CPU dự phòng)

---

## 1. Trụ cột 1: Tư Vấn & Trợ Giảng — Two-Stage Hybrid RAG + 3-Zone Grounding (`V0 -> V1 -> V2`)

- **Bộ kiểm chuẩn:** `24` học liệu (`corpus_vi.jsonl`) × `36` câu hỏi (`rag_golden_vi.jsonl`, gồm cả Prompt Injection, Mở rộng Zone-2 & Hỏi liên môn theo quyền sở hữu).

| Thước đo định lượng | `V0` (Vector-Only) | `V1` (Hybrid BM25 Vi + RRF) | `V2` (Reranker + 3-Zone + Entitlement) |
| :--- | :---: | :---: | :---: |
| **Recall@1 / Recall@3** | `0.625` / `0.875` | `0.8958` / `0.9583` | **`0.9375` / `1.0`** |
| **MRR@5 / NDCG@5** | `0.7653` / `0.8033` | `0.9583` / `0.9583` | **`1.0` / `1.0`** |
| **Citation Precision (↑)** | `0.3333` | `0.3611` | **`0.7714`** |
| **RBAC Cross-Course Leakage Rate (↓)** | `0.0` | `0.0` | **`0.0`** |
| **Guardrail & Prompt Injection Block (↑)** | `0.3` | `0.3` | **`1.0`** |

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

- **Bộ kiểm chuẩn:** `30` hồ sơ người học đa kịch bản (`recommendation_golden_vi.jsonl`) × `4` khóa học chuẩn.

| Thước đo định lượng | `V0` (Lexical + Popularity) | `V1` (Pure Semantic Vector) | `V2` (Hybrid: Semantic + Skill-Gap + Prereq + Behavior) |
| :--- | :---: | :---: | :---: |
| **HitRate@1 (↑)** | `0.6667` | `0.6667` | **`1.0`** |
| **Recall@2 / Precision@2 (↑)** | `0.9` / `0.5833` | `0.8833` / `0.6` | **`1.0` / `0.6667`** |
| **MRR / NDCG@3 (↑)** | `0.8139` / `0.8525` | `0.8111` / `0.8374` | **`1.0` / `0.9955`** |
| **Prerequisite Violation Rate (↓)** | `0.7` | `0.6` | **`0.0`** |

---

## 6. Trụ cột 6: Dự Báo Sớm Nguy Cơ Không Hoàn Thành Khóa Học Có Giải Thích (`V0 -> V1`)

- **Bộ kiểm chuẩn:** `30` quỹ đạo học viên thực tế (`dropout_golden_vi.jsonl`, gồm Học viên kẹt học thuật đang đăng nhập, Học viên lớp mới mở chưa khai giảng & Học viên bỏ bẵng).

| Thước đo định lượng | `V0` (Naive Inactivity Baseline) | `V1` (4-Feature Early-Warning + Explainable) |
| :--- | :---: | :---: |
| **Accuracy / F1-Score (↑)** | `0.5333` / `0.5333` | **`1.0` / `1.0`** |
| **Precision / Recall (↑)** | `0.5333` / `0.5333` | **`1.0` / `1.0`** |
| **ROC-AUC (↑)** | `0.6422` | **`1.0`** |
| **High-Risk Recall (↑)** | `0.5556` | **`1.0`** |
| **New Cohort False Alarm Rate (↓)** | `1.0` | **`0.0`** |

---

## 7. Chẩn Đoán Độ Phủ Dữ Liệu Thực Địa (`evals/datasets/local_v1`)

- **Thống kê mẫu hiện có trên đĩa:** `{"totalFrames": 3, "violationFrames": 1, "prohibitedObjectBoxFrames": 1, "lookAwayOrNoFaceFrames": 0, "multiFaceFrames": 0, "totalSessions": 2, "honestSessions": 1, "cheatingSessions": 1, "asrClips": 2}`
- **Đủ cỡ mẫu thống kê thực địa (`isStatisticallySufficient`):** `False`
  - **Cảnh báo dữ liệu:** Tập ảnh tĩnh `frames_manifest.jsonl` hiện chỉ có 1 ảnh vẽ hộp vật cấm (điện thoại/tài liệu) -> cỡ mẫu quá nhỏ khiến `objectF1` dao động mạnh (0.0 hoặc 1.0). Khuyến nghị chụp thêm lên tối thiểu 10–15 ảnh có gán hộp vật cấm trên Studio `http://127.0.0.1:8099`.
  - **Cảnh báo dữ liệu:** Tập ảnh tĩnh đang thiếu ca kiểm thử đa dạng hành vi (`lookAwayOrNoFaceFrames=0`, `multiFaceFrames=0`).
  - **Cảnh báo dữ liệu:** Tập video luồng `sessions_manifest.jsonl` hiện có 1 video nghiêm túc và 1 video gian lận; khuyến nghị thu tối thiểu 5 video mỗi nhóm để ước lượng FAR/Recall ổn định.
  - **Cảnh báo dữ liệu:** Tập âm thanh `asr_manifest.jsonl` hiện có 2 câu thu âm thực tế; khuyến nghị thu đủ 15–20 câu chứa thuật ngữ chuyên ngành để đánh giá WER khách quan.
