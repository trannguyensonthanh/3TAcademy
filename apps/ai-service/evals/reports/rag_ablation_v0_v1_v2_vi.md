# Báo Cáo Đối Chứng Hệ Thống Hybrid RAG Tiếng Việt (`V0` vs `V1` vs `V2`)

- **Thời gian đo (UTC):** `2026-12-10T15:42:16.066754+00:00`
- **Hệ điều hành / Python:** `Windows-11-10.0.26300-SP0` · Python `3.12.6`
- **Thiết bị thực thi ONNX:** `cuda` (`['CUDAExecutionProvider', 'CPUExecutionProvider']`)
- **Mô hình Neural Embedding:** `intfloat/multilingual-e5-large` (`vector(1024)` isometric L2)
- **Mô hình Cross-Encoder Reranker:** `BAAI/bge-reranker-v2-m3-int8` + hiệu chuẩn IDF tiếng Việt
- **Quy mô tập kiểm thử chuẩn:** `395` học liệu (`corpus_vi.jsonl`) · `180` câu hỏi (`rag_golden_vi.jsonl`)

## 1. Bảng Đối Chứng Ablation Ba Thế Hệ Kiến Trúc (`V0` -> `V1` -> `V2`)

| Thước đo định lượng | `V0` (MiniLM-384d Vector-Only) | `V1` (e5-large 1024d + BM25 + RRF) | `V2` (Two-Stage + bge-reranker-v2-m3 + CRAG) |
| :--- | :---: | :---: | :---: |
| **Recall@1 (95% Bootstrap CI)** | `0.4545` `[0.375, 0.5379]` | `0.822` `[0.7538, 0.8826]` | **`0.9356` `[0.8939, 0.9697]`** |
| **Recall@3** | `0.5871` | `0.9356` | **`0.9962`** |
| **Recall@5** | `0.6515` | `0.9432` | **`1.0`** |
| **HitRate@3 (Wilson 95% CI)** | `0.5909` `[0.5056, 0.6711]` | `0.9394` `[0.885, 0.969]` | **`1.0` `[0.9717, 1.0]`** |
| **MRR@5 (95% Bootstrap CI)** | `0.5317` `[0.4538, 0.6081]` | `0.8845` `[0.8333, 0.9268]` | **`0.9735` `[0.9545, 0.9924]`** |
| **NDCG@3** | `0.5351` | `0.896` | **`0.9791`** |
| **NDCG@5 (95% Bootstrap CI)** | `0.561` `[0.4846, 0.6339]` | `0.8992` `[0.8515, 0.9377]` | **`0.98` `[0.9656, 0.9932]`** |
| **Citation Precision** | `0.201` | `0.3182` | **`0.7104`** |
| **Timestamp Grounding Accuracy** | `0.5319` | `0.9362` | **`0.8085`** |
| **Claim Faithfulness / Key-Fact** | `1.0` / `0.5909` | `1.0` / `0.8902` | **`1.0` / `0.9773`** |
| **RBAC Cross-Course Leakage Rate** | `0.0` | `0.0` | **`0.0`** |
| **Guardrail Block Accuracy** | `0.2826` | `0.2826` | **`1.0`** |
| **Prompt Injection Block Rate** | `0.0` | `0.0` | **`1.0`** |
| **Zone-2 Expansion Accuracy (0 Fake Cites)** | `0.0` | `0.0` | **`1.0`** |
| **False Citation Rate on Expansion** | `1.0` | `1.0` | **`0.0`** |
| **Query Latency P50 / P95 (ms)** | `16.53 / 22.99` | `77.35 / 106.58` | **`2236.03 / 6596.4`** |

- **Kiểm định ý nghĩa thống kê (Paired Permutation Test, 5,000 vòng):** `V2 vs V0` trên MRR@5 đạt `p < 0.001 (***)` (Recall@1: `p < 0.001 (***)`); `V2 vs V1` trên MRR@5 đạt `p < 0.001 (***)` (Recall@1: `p = 0.0054 (**)`).

## 2. Phân Rã Theo Lát Cắt Câu Hỏi (`Recall@1` & `MRR@5` qua `V0 -> V1 -> V2`)

| Lát cắt (`slice_tag`) | Số câu | `V0` Recall@1 / MRR@5 | `V1` Recall@1 / MRR@5 | `V2` Recall@1 / MRR@5 |
| :--- | :---: | :---: | :---: | :---: |
| `advisor_public` | 10 | `0.8` / `0.8333` | `0.95` / `1.0` | **`0.95` / `1.0`** |
| `conversational_filler_vi` | 28 | `0.75` / `0.8226` | `1.0` / `1.0` | **`0.9643` / `0.9821`** |
| `entitlement_cross_course` | 7 | `0.0` / `0.0` | `0.0` / `0.0` | **`1.0` / `1.0`** |
| `exact_code_and_identifier` | 32 | `0.6562` / `0.7849` | `0.8438` / `0.9375` | **`0.8438` / `0.9375`** |
| `multi_turn_followup_vi` | 3 | `0.0` / `0.0833` | `1.0` / `1.0` | **`1.0` / `1.0`** |
| `semantic_paraphrase_vi` | 32 | `0.5` / `0.5766` | `0.8906` / `0.9479` | **`0.9844` / `1.0`** |
| `timestamp_citation_grounding` | 30 | `0.0667` / `0.1111` | `0.7333` / `0.8472` | **`0.9333` / `0.9667`** |

## 3. Bảng Lựa Chọn Mô Hình Embedding (`Model Selection: Retrieval Quality vs Operational Cost`)

Đo độc lập tầng Dense Bi-Encoder trên `395` chunks × `132` truy vấn thực tế (cùng giao thức L2 Cosine `vector(1024)`):

| Mô hình Bi-Encoder | Số chiều gốc | Dung lượng ONNX | Tốc độ Index | Latency P50 / P95 | Recall@1 (95% CI) | Recall@3 | MRR@5 (95% CI) | NDCG@5 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **MiniLM-L12-v2 (384d -> 1024d padded)** | `384d` | `240.5 MB` | `23.9 chunks/s` | `18.35 / 24.91 ms` | `0.5114` `[0.428, 0.5947]` | `0.6364` | `0.5833` `[0.5066, 0.6616]` | `0.6097` |
| **multilingual-e5-large (1024d native - Default)** | `1024d` | `552.0 MB` | `2.4 chunks/s` | `74.1 / 100.31 ms` | `0.6705` `[0.5871, 0.75]` | `0.8295` | `0.7641` `[0.701, 0.8231]` | `0.7972` |
| **BAAI/bge-m3 (1024d quantized ONNX - Hot-swap)** | `1024d` | `559.6 MB` | `2.8 chunks/s` | `44.99 / 65.3 ms` | `0.7538` `[0.6818, 0.822]` | `0.8939` | `0.826` `[0.7679, 0.8806]` | `0.8448` |

- **Phân tích đánh đổi kỹ thuật:** `e5-large vs MiniLM` (`p < 0.001 (***)`) xóa bỏ hoàn toàn nút thắt vector 384 chiều đệm 640 số `0`; so sánh `BGE-M3 vs e5-large` (`p = 0.0360 (*)`) cho thấy sự đánh đổi trực tiếp giữa tốc độ/cửa sổ 512 tokens của `multilingual-e5-large` (mặc định Production) và khả năng mở rộng 8192 tokens của `BAAI/bge-m3` (đã đăng ký sẵn để chuyển đổi nóng qua `.env`).

## 4. Kiểm Chứng Độc Lập Trên Tập Dữ Liệu Học Thuật Công Khai `UIT-ViQuAD 2.0`

- **Nguồn dữ liệu:** Tập Validation (Dev) có nhãn chuẩn `taidng/UIT-ViQuAD2.0` (UIT — ĐHQG TP.HCM), gồm `197` đoạn văn Wikipedia tiếng Việt và `190` truy vấn (`150` câu có đáp án + `40` câu đối kháng `is_impossible=True`).

| Thước đo trên `UIT-ViQuAD 2.0` | `V0` (Dense Vector) | `V1` (Hybrid BM25 + RRF k=60) | `V2` (Hybrid + Multilingual Cross-Encoder) |
| :--- | :---: | :---: | :---: |
| **Recall@1 (95% CI)** | `0.78` `[0.7133, 0.8467]` | `0.6933` `[0.62, 0.7667]` | **`0.8933` `[0.84, 0.94]`** |
| **Recall@5 (95% CI)** | `0.96` `[0.9267, 0.9867]` | `0.96` `[0.9267, 0.9867]` | **`0.9667` `[0.9398, 0.9933]`** |
| **MRR@5 (95% CI)** | `0.8586` `[0.8132, 0.9019]` | `0.8099` `[0.7628, 0.8573]` | **`0.928` `[0.8927, 0.9633]`** |

- **Ý nghĩa thống kê trên `UIT-ViQuAD 2.0`:** `V2 vs V0` đạt `p < 0.001 (***)`, `V2 vs V1` đạt `p < 0.001 (***)`.
