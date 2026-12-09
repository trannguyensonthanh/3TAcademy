# Hướng dẫn cài đặt nhanh khi Clone dự án về máy mới

Tài liệu này tóm tắt gọn các bước cần thiết để bất kỳ thành viên nào trong nhóm (hoặc giảng viên chấm bài) sau khi `git clone` dự án về đều có thể khởi chạy và kiểm thử đầy đủ hệ thống trong vài phút.

---

## 1. Những thành phần không đẩy lên GitHub sẽ lấy từ đâu?

Trên GitHub không lưu thư viện cài đặt, dữ liệu DB, trọng số mô hình AI nặng hàng trăm MB và khóa API cá nhân. Khi clone về máy mới, từng phần được khôi phục tự động như sau:

| Thành phần bị ẩn khỏi Git | Cách máy mới có được để chạy |
| :--- | :--- |
| **`node_modules/` & `.venv/`** | Tự động cài lại qua `npm install` và `pip install -e .`. |
| **Cơ sở dữ liệu & Dữ liệu mẫu** | `npm run dev:infra` bật PostgreSQL 16 (`pgvector`) + Redis 7 qua Docker; lệnh `db:seed` tự tạo đủ 33 bảng, khóa học, lớp học, đề kiểm tra, kho tri thức và tài khoản mẫu. *(Video bài giảng mẫu đã có sẵn trong repo nên không cần Cloudflare R2 vẫn xem và tua video bình thường).* |
| **Trọng số mô hình AI (`models/*.onnx`)** | Chạy 1 lệnh `python scripts/download_models.py` trong `apps/ai-service` để tự tải toàn bộ model nhúng vector, xếp hạng lại, giám sát webcam (YOLO, YuNet, MediaPipe) và nhận dạng giọng nói. |
| **Tệp biến môi trường (`.env`)** | Tệp `.env.example` ở thư mục gốc đã điền sẵn toàn bộ cấu hình Local. Người test chỉ cần sao chép ra `.env` và dán thêm 1 mã `GEMINI_API_KEY` miễn phí (lấy tại https://aistudio.google.com/apikey) là dùng được đầy đủ hội thoại AI. *(Nếu là thành viên cùng nhóm muốn dùng chung cả Gmail SMTP, LiveKit, R2: chủ dự án chỉ cần gửi riêng tệp `.env` qua tin nhắn cá nhân).* |

---

## 2. Quy trình 5 bước chạy hệ thống từ con số 0

**Yêu cầu máy tính đã cài:** `Node.js >= 22`, `Python 3.12`, `Git` và `Docker Desktop` (đang bật).

### Bước 1: Clone mã nguồn và tạo tệp `.env`
```bash
git clone https://github.com/trannguyensonthanh/3TAcademy.git
cd 3TAcademy
cp .env.example .env
```
> Mở tệp `.env` vừa tạo, điền mã `GEMINI_API_KEY=...` của bạn vào phần số 2 (hoặc chép đè tệp `.env` do nhóm trưởng gửi riêng). Các thông số khác giữ nguyên.

### Bước 2: Bật PostgreSQL (`pgvector`) và Redis bằng Docker
```bash
npm run dev:infra
```

### Bước 3: Cài thư viện Node.js và nạp dữ liệu mẫu vào Database
```bash
npm install
npm --prefix apps/api run db:migrate
npm --prefix apps/api run db:seed
```

### Bước 4: Cài môi trường Python và tải trọng số mô hình AI cục bộ
```bash
cd apps/ai-service
python -m venv .venv

# Kích hoạt môi trường ảo:
# - Trên Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# - Trên macOS / Linux:
# source .venv/bin/activate

pip install -e .
python scripts/download_models.py
cd ../..
```

### Bước 5: Mở 3 cửa sổ Terminal để chạy 3 dịch vụ

- **Terminal 1 — Backend API (`http://localhost:4000`):**
  ```bash
  npm run dev:api
  ```
- **Terminal 2 — Giao diện Web (`http://localhost:3000`):**
  ```bash
  npm run dev:web
  ```
- **Terminal 3 — Dịch vụ AI (`http://127.0.0.1:8000`):**
  ```bash
  cd apps/ai-service
  # Nhớ kích hoạt .venv trước khi chạy:
  uvicorn src.main:app --host 127.0.0.1 --port 8000 --reload
  ```

---

## 3. Tài khoản đăng nhập có sẵn để kiểm thử các phân hệ

Sau khi chạy `db:seed`, mở trình duyệt tại **`http://localhost:3000`** và đăng nhập bằng các tài khoản mẫu (mật khẩu chung cho tất cả tài khoản là **`123456`**):

| Vai trò | Email đăng nhập | Mật khẩu | Các luồng có thể kiểm thử ngay |
| :--- | :--- | :---: | :--- |
| **Học viên** | `an.student@3t.edu.vn`<br>`mai.student@3t.edu.vn` | `123456` | Xem gợi ý khóa học & kế hoạch ôn tập tại `/app`, đăng ký lớp mới & bấm giả lập thanh toán VietQR, xem video bài giảng & hỏi Trợ giảng AI gắn mốc giây, làm Quiz cuối buổi, thi cuối khóa có giám sát webcam, tải CV PDF & luyện phỏng vấn giọng nói. |
| **Giảng viên** | `khoa.instructor@3t.edu.vn`<br>`ha.instructor@3t.edu.vn` | `123456` | Quản lý hồ sơ & tạo khóa học/buổi học tại `/teach`, dùng AI sinh đề Quiz từ bài giảng, xem danh sách học viên có nguy cơ bỏ học & bấm gửi lời nhắc AI, hậu kiểm ca thi. |
| **Quản trị viên** | `admin@3t.edu.vn` | `123456` | Xem 3 bảng báo cáo thống kê đào tạo & hiệu quả AI tại `/admin`, mở đợt khai giảng chống trùng lịch, đối soát học phí, cấp chứng chỉ và chỉnh sửa động các ngưỡng quy chế học vụ tại `/admin/policy`. |
