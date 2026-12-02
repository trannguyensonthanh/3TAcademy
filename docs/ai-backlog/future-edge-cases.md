# Danh Mục Nâng Cấp Mở Rộng Sau Khi Hoàn Thiện Phần Lõi (Post-Core AI Backlog)

> **Nguyên tắc quản lý mã nguồn:**
> Các tính năng và trường hợp biên dưới đây **KHÔNG** được viết sẵn dạng biến cờ rỗng (dead feature flags) trong mã nguồn `apps/` để giữ cho phần Lõi (Core) gọn sạch, rõ ràng và dễ đánh giá định lượng.
> Sau khi hoàn tất triển khai và đánh giá đầy đủ 3 mô-đun Lõi (**Computer Vision Giám sát**, **Hybrid RAG**, **Faster-Whisper Hậu kỳ**), từng hạng mục trong tài liệu này có thể được chọn để phát triển độc lập kèm bộ dữ liệu kiểm thử riêng.

---

## 1. Chống Giả Mạo Khuôn Mặt Bằng Video Quay Sẵn & Ảnh In (`Face Anti-Spoofing — FAS`)

- **Bài toán thực tế:** Kẻ gian không chỉ giơ ảnh thẻ tĩnh mà có thể quay sẵn một đoạn video bản thân đang ngồi làm bài tự nhiên (có chớp mắt, nghiêng đầu nhẹ) rồi phát lại trên màn hình iPad/điện thoại đặt trước webcam (`Replay Attack`).
- **Hướng giải quyết kiến trúc (Không dùng đếm chớp mắt thủ công):**
  - Sử dụng mô hình học sâu chuyên biệt **Presentation Attack Detection (PAD / FAS)** gọn nhẹ định dạng ONNX như **`MiniFASNetV2` / `MiniFASNetV1SE`** (Silent-Face-Anti-Spoofing, ~1.8 MB) hoặc **`CDCN` (Central Difference Convolutional Network)**.
  - Mô hình phân tích trực tiếp đặc trưng vật lý trên vùng crop khuôn mặt (`80×80` và `128×128` multi-scale): vân giao thoa lưới điểm ảnh (**Moiré pattern**) của màn hình phát lại, phản xạ gương trên mặt kính thiết bị, sai lệch phổ màu phát xạ RGB và mất chiều sâu 3D của da thật (`pseudo-depth`).
- **Cách đánh giá riêng khi triển khai:**
  - Chỉ số chuẩn ISO/IEC 30107-3: **APCER** (Attack Presentation Classification Error Rate), **BPCER** (Bona Fide Presentation Classification Error Rate) và **ACER** trên bộ dữ liệu gồm người thật vs. phát lại qua màn hình điện thoại/máy tính bảng/ảnh in.

---

## 2. Xác Thực Danh Tính Người Dự Thi Chống Thi Hộ (`Face Verification — ArcFace 512-dim`)

- **Bài toán thực tế:** Nhờ người khác ngồi vào ghế làm bài thay từ đầu hoặc tráo người giữa ca thi.
- **Điểm chờ sẵn trong CSDL (Không cần migration mới):**
  - Bảng `user_profiles` trong `apps/api/src/db/schema/identity.ts` đã có sẵn 2 cột: `face_reference_r2_key (TEXT)` và `face_embedding (vector(512))`.
- **Hướng giải quyết kiến trúc:**
  - Nạp mô hình **`MobileFaceNet` / `ArcFace` (`w600k_mbf.onnx`, ~13 MB)** căn chỉnh khuôn mặt theo 5 điểm mốc chuẩn (`112×112` similarity transform) và trích xuất vector đơn vị 512 chiều.
  - Đối chiếu khoảng cách Cosine giữa vector khuôn mặt hiện tại và `user_profiles.face_embedding` (hoặc vector neo chụp tại bước Check-in đầu giờ), phát cảnh báo `FACE_MISMATCH` nếu độ tương đồng thấp hơn ngưỡng hiệu chuẩn.
- **Cách đánh giá riêng khi triển khai:**
  - Chỉ số sinh trắc học: **TAR @ FAR = 1%**, **FRR** và **EER (Equal Error Rate)** trên các cặp ảnh cùng người (thay đổi ánh sáng, đeo/tháo kính) và khác người.

---

## 3. Giám Sát Âm Thanh Phòng Thi Phát Hiện Hội Thoại Nhắc Bài (`Audio Voice Guard`)

- **Bài toán thực tế:** Có người đứng ngoài góc nhìn của webcam đọc đáp án hoặc trao đổi bằng lời nói với thí sinh trong giờ thi.
- **Hướng giải quyết kiến trúc:**
  - Trích mẫu năng lượng âm thanh tần số giọng người (300 Hz – 3400 Hz) kết hợp **`Silero VAD`** ngay trên luồng Microphone (không ghi âm lưu trữ trái phép riêng tư nếu không có cảnh báo, chỉ phát hiện sự xuất hiện tiếng nói kéo dài `> 2.5 giây` lặp lại trong phòng thi yêu cầu im lặng).
  - Ghi nhận sự kiện riêng `AUDIO_SPEECH_DETECTED` vào bảng `proctoring_events` (bảng đã hỗ trợ sẵn `event_type VARCHAR(40)` và `details JSONB`).

---

## 4. Chế Độ Hỗ Trợ Giấy Nháp Vật Lý Có Kiểm Soát (`Scratch Paper Modes`)

- **Bài toán thực tế:** Ở phần Lõi hiện tại, phòng thi áp dụng quy chuẩn 100% câu hỏi trắc nghiệm thao tác và nhìn trực tiếp trên màn hình để loại bỏ vùng mù dưới mặt bàn của webcam laptop.
- **Hướng mở rộng khi có đề thi tính toán dài cần nháp giấy rời:**
  - Cấu hình theo từng đề thi trong cột `assessments.proctoring_config` (`allowPhysicalScratchPaper: true`).
  - Kết hợp quy trình kiểm tra giấy trắng đầu giờ hoặc luồng Camera phụ góc bàn liên tục (WebRTC thay vì chụp ảnh ngắt quãng 15 giây để không lọt hành vi dùng thiết bị thứ hai trong khoảng trống giữa hai lần chụp).

---

## 5. Các Mô-đun Đã Tinh Giản Khỏi Dịch Vụ AI Để Giữ Trọng Tâm

1. **Tối ưu lịch học tự động bằng `OR-Tools CP-SAT`:** Backend Express (`apps/api/src/modules/admin/admin.routes.ts`) đã kiểm tra chống trùng lịch giảng viên trực tiếp bằng truy vấn phần mềm (`409 SCHEDULE_CONFLICT_DETECTED`). Chỉ bổ sung lại bộ giải tổ hợp CP-SAT nếu tương lai mở rộng quy mô hàng chục phòng học/ràng buộc mềm phức tạp.
2. **Trợ giảng đồng chấm bài tự luận (`/co-grade`):** Toàn bộ bài kiểm tra và thi cuối khóa hiện đồng nhất 100% dạng trắc nghiệm 4 lựa chọn chấm tự động tức thì. Nếu tương lai mở thêm loại câu hỏi tự luận (`ESSAY`) hoặc nộp dự án code, sẽ xây dựng mới mô-đun `LLM-as-a-Judge` chấm theo Rubric có cấu trúc và đo độ đồng thuận với giảng viên bằng **Quadratic Weighted Kappa (QWK)**.
