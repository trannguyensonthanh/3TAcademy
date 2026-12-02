# Báo cáo Thực nghiệm Đối chứng Career AI (`V0` vs `V1`)

- **Thời điểm chạy:** `2026-11-30T06:03:44.767756+00:00`
- **Tập kiểm chuẩn:** `career_golden_vi.jsonl` (`6` cặp chống Ảo giác Độ dài + `6` ca Trung thực Kỹ thuật) + PDF CV 2 cột thực sinh bằng `PyMuPDF`

## 1. Bóc tách PDF CV 2 Cột & Chống Bịa Kỹ Năng (`Zero-Fabrication`)

| Chỉ số | `V0` (Trộn dòng + Không lọc kỹ năng LLM) | `V1` (`PyMuPDF 2D Blocks` + `prune_unverified_cv_skills`) |
| :--- | :---: | :---: |
| Nhận diện bố cục 2 cột (`twoColumnDetected`) | `False` | `True` |
| Độ phủ trích xuất 6 khối CV (`6-Block Recall`) | `0.5714` | **`1.0`** |
| Recall kỹ năng có thật trong CV | `1.0` | **`1.0`** |
| Tỷ lệ lọt kỹ năng bịa (`Hallucinated Skill Leak`) | `1.0` | **`0.0`** |

## 2. Chấm điểm Thực chất Kỹ thuật, Công bằng Văn nói & Trung thực Hồ sơ

| Chỉ số | `V0` (Đếm từ `wordCount * 0.7` + Phạt ngập ngừng) | `V1` (`Substance & Honesty Rubric`) |
| :--- | :---: | :---: |
| Tỷ lệ thắng cặp *(Ngập ngừng Đúng > Văn hoa Chém gió)* | `0.6667` | **`1.0`** |
| Điểm TB ứng viên ngập ngừng nhưng đúng cơ chế | `82.23` | **`90.65`** |
| Điểm TB ứng viên nói dài lạc đề / từ khóa sáo rỗng | `64.67` | **`21.3`** |
| Tỷ lệ khóa trần câu lạc đề (`<= 25/100`) | `0.0` | **`1.0`** |
| Độ chính xác phân loại *Chưa biết trung thực* vs *Khai khống CV* | `0.0` | **`1.0`** |

## 3. Đường ống Giọng nói Đôi (`edge-tts` + `PyAV 16kHz`) & Phong thái Tech Lead

- **Độ chính xác chuẩn hóa ký hiệu phát âm CNTT (`normalize_tech_speech_vi`):** `1.0` (`0` LLM calls)
- **Khử văn mẫu khen nịnh AI (`strip_ai_flattery_vi`):** `True`
- **Tổng hợp MP3 `edge-tts` & giải mã `PyAV 16kHz`:** `{"tested": false, "maleMp3Bytes": 0, "femaleMp3Bytes": 0, "decoded16kDurationSec": 0.0}`
