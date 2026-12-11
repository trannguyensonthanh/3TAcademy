# 3T EduTech — Hệ thống Học trực tuyến Tích hợp Trợ lý Học tập Thông minh

3T EduTech là nền tảng quản lý và đào tạo trực tuyến được xây dựng theo mô hình học viện tổ chức theo đợt học (**Khóa học** → **Đợt khai giảng** → **Buổi học trực tuyến & Bản ghi bài giảng**). Hệ thống tích hợp trợ lý học tập dựa trên mô hình ngôn ngữ lớn (LLM) và cơ chế truy xuất tăng cường (RAG) xuyên suốt hành trình của người học: từ khâu chọn khóa học, học trực tuyến, hỏi đáp bài giảng, làm bài kiểm tra, nhận nhắc nhở ôn tập cá nhân hóa cho đến thi cấp chứng chỉ và luyện phỏng vấn nghề nghiệp.

---

## 1. Tổng quan cách hệ thống vận hành

Khác với các chợ khóa học bán video rời rạc, 3T EduTech quản lý quá trình đào tạo có lộ trình, có lịch học và giảng viên phụ trách cho từng lớp. Toàn bộ nền tảng được chia thành ba không gian làm việc tách biệt theo vai trò tài khoản (`STUDENT`, `INSTRUCTOR`, `ADMIN`), kết nối chung vào hệ thống nghiệp vụ lõi và dịch vụ AI nội bộ:

- **Tư vấn chọn khóa học và ghi danh tự động:** Người dùng có thể trao đổi với trợ lý tư vấn công khai để tìm hiểu lộ trình học hoặc nhận danh sách khóa học gợi ý dựa trên mục tiêu nghề nghiệp, các kỹ năng đã có trong hồ sơ và lịch sử tìm kiếm. Khi đăng ký một đợt khai giảng, hệ thống sinh mã chuyển khoản **VietQR** gắn với mã đơn hàng; ngay khi ngân hàng xác nhận qua **SePay Webhook**, lớp học được mở khóa tự động trong vài giây.
- **Phòng học trực tuyến và trợ giảng bám sát bài giảng:** Buổi học trực tuyến truyền tải âm thanh, hình ảnh qua **LiveKit WebRTC** kết hợp kênh tương tác thời gian thực (**Server-Sent Events**). Sau buổi học, bản ghi video trên **Cloudflare R2** được tách lời giảng bằng **Faster-Whisper**, chia thành các đoạn ngữ nghĩa gắn mốc thời gian và lưu vào kho tri thức vector (**PostgreSQL `pgvector`**) cùng với tài liệu PDF đính kèm. Khi xem lại bài giảng, học viên có thể đặt câu hỏi ngay tại thời điểm đang dừng video; trợ giảng AI chỉ sử dụng học liệu của khóa học để giải thích và đính kèm trích dẫn bấm được giúp tua thẳng tới đúng phút-giây video hoặc trang tài liệu liên quan.
- **Theo dõi tiến độ, phát hiện sớm nguy cơ bỏ học và hướng dẫn ôn tập:** Hệ thống ghi nhận tiến độ xem bài giảng, kết quả các bài kiểm tra cuối buổi, mức độ thành thạo từng kỹ năng và nhịp độ học tập so với tiến độ chung của lớp. Những học viên bị chững lại (trượt bài kiểm tra nhiều lần, bỏ dở video hoặc vắng mặt dài ngày) sẽ được hệ thống nhận diện sớm kèm nguyên nhân cụ thể để giảng viên kịp thời hỗ trợ, đồng thời tự động gửi thông báo trên Web và Email nhắc học phù hợp. Trên trang cá nhân, học viên có sẵn danh sách các phần kiến thức cần ôn lại gắn trực tiếp với những câu đã làm sai.
- **Khảo thí trực tuyến có giám sát và chứng chỉ số:** Mỗi buổi học đi kèm bài kiểm tra trắc nghiệm để củng cố kiến thức. Kỳ thi cuối khóa sử dụng luồng giám sát qua webcam thời gian thực (**MediaPipe** kết hợp **YOLO ONNX**) nhằm phát hiện các bất thường như rời khỏi khung hình, nhiều người xuất hiện hoặc sử dụng tài liệu/thiết bị cấm. Các ca thi có dấu hiệu bất thường được chuyển sang hàng đợi để giảng viên hậu kiểm bằng chứng trước khi công nhận kết quả. Học viên hoàn thành đủ điều kiện quy chế được cấp chứng chỉ số ký xác thực **HMAC-SHA256** kèm mã QR tra cứu công khai.
- **Hồ sơ năng lực và luyện phỏng vấn giọng nói:** Học viên có thể tải lên tệp CV định dạng PDF (hỗ trợ cả bố cục hai cột) để trích xuất thông tin kỹ năng, dự án, kinh nghiệm và tham gia phòng luyện phỏng vấn 2 vòng với AI (vòng rà soát mức độ khớp CV theo mô tả công việc và vòng vấn đáp chuyên môn bằng giọng nói 1-1).
- **Quản lý giảng dạy và điều hành học viện:** Giảng viên có cổng làm việc riêng (`/teach`) để cập nhật hồ sơ chuyên môn, biên soạn khóa học và buổi học, nhờ AI soạn bộ câu hỏi trắc nghiệm từ nội dung bài giảng, giải đáp thảo luận và theo dõi sát tình hình học viên trong lớp. Quản trị viên (`/admin`) quản lý danh mục đào tạo, mở đợt khai giảng có kiểm tra chống trùng lịch giảng viên, đối soát sổ cái thanh toán, điều chỉnh linh hoạt các ngưỡng quy chế học vụ ngay trên giao diện mà không cần sửa mã nguồn, và theo dõi báo cáo thống kê toàn học viện.

---

## 2. Kiến trúc kỹ thuật và công nghệ sử dụng

Hệ thống được tổ chức dưới dạng Monorepo gồm 3 dịch vụ tách biệt. Trình duyệt của người dùng chỉ giao tiếp với **Backend Core API**; mọi tác vụ suy luận mô hình ngôn ngữ, thị giác máy tính và xử lý âm thanh đều được cô lập ở **AI Service** nội bộ thông qua khóa xác thực `X-Internal-Key` và cơ chế tự động chuyển mạch dự phòng (Circuit Breaker).

| Thành phần | Thư mục | Công nghệ chính | Cổng mặc định |
| :--- | :--- | :--- | :---: |
| **Giao diện Web** | [`apps/web`](./apps/web) | React 18, TypeScript, Vite 6, Tailwind CSS v4, `livekit-client`, `hls.js`, `react-markdown`, hệ thống biểu đồ SVG thuần | `3000` |
| **Backend Core API** | [`apps/api`](./apps/api) | Node.js 22, TypeScript, Express 5, Drizzle ORM, `pg`, `ioredis`, BullMQ, `argon2`, `jsonwebtoken`, `zod`, `pino` | `4000` |
| **Dịch vụ AI & Worker** | [`apps/ai-service`](./apps/ai-service) | Python 3.12, FastAPI, `asyncpg`, `arq`, Gemini API & Groq (xoay vòng khóa theo miền nghiệp vụ), `onnxruntime` (MiniLM, Cross-Encoder, YOLO), `mediapipe`, `faster-whisper`, `PyMuPDF`, `edge-tts` | `8000` |
| **Cơ sở dữ liệu** | Docker `postgres` | PostgreSQL 16 tích hợp `pgvector` (chỉ mục HNSW 1024 chiều), Full-Text Search (`tsvector` GIN), `citext`, `btree_gist` | `5432` (`54320` local) |
| **Bộ nhớ đệm & Hàng đợi** | Docker `redis` | Redis 7 Alpine (quản lý phiên Refresh Token và hàng đợi tác vụ nền) | `6379` |
| **Lưu trữ & Dịch vụ ngoài** | Cloud / SMTP | Cloudflare R2 (video bài giảng MP4, slide PDF, ảnh bằng chứng thi), LiveKit Cloud SFU, VietQR & SePay Webhook, Gmail SMTP | HTTPS / WSS |

---

## 3. Cấu trúc thư mục dự án

```text
edutech-ai-platform/
├── apps/
│   ├── web/                                # Ứng dụng giao diện người dùng (React 18 + Vite)
│   │   └── src/
│   │       ├── views/                      # 18 màn hình chính (Công khai, Học viên, Phòng học/Thi, Giảng viên, Admin)
│   │       ├── components/                 # Các thành phần nghiệp vụ, trình phát video, biểu đồ thống kê, phòng LiveKit
│   │       ├── context/                    # Quản lý trạng thái phiên đăng nhập và dữ liệu học viện (AcademyContext)
│   │       ├── services/                   # Lớp gọi REST API chuẩn hóa theo từng miền nghiệp vụ
│   │       ├── types/                      # Định nghĩa kiểu dữ liệu miền (domain.ts)
│   │       └── utils/                      # Xử lý logic học vụ, tạo mã QR, xuất chứng chỉ PDF, tiền xử lý khung hình thi
│   │
│   ├── api/                                # Dịch vụ nghiệp vụ lõi (Express 5 + Drizzle ORM)
│   │   ├── src/
│   │   │   ├── config/                     # Cấu hình biến môi trường, Redis, Logger và Quy chế học vụ động (academicPolicy)
│   │   │   ├── db/                         # Kết nối PostgreSQL, SQL Migrations (33 bảng), Drizzle Schema và dữ liệu mẫu
│   │   │   ├── middlewares/                # Xác thực JWT, kiểm tra phân quyền RBAC, kiểm dữ liệu Zod, xử lý lỗi tập trung
│   │   │   ├── integrations/               # Cầu nối AI Service, RAG, Khuyến nghị khóa học, Phân tích học tập, Nhắc học,
│   │   │   │                               # Báo cáo thống kê, LiveKit, Cloudflare R2 và gửi Email SMTP
│   │   │   └── modules/                    # 8 phân hệ REST/SSE/WS: auth, catalog, order, learning, assessment, profile, teach, admin
│   │   └── tests/                          # Bộ kiểm thử đơn vị và tích hợp Backend (Vitest)
│   │
│   └── ai-service/                         # Dịch vụ trí tuệ nhân tạo nội bộ (FastAPI + Python 3.12)
│       ├── src/
│       │   ├── core/                       # Cấu hình, bảo mật X-Internal-Key, kết nối asyncpg, quản lý ONNX và LLM Gateway
│       │   ├── rag/                        # Băm tài liệu, nhúng vector 1024 chiều, truy xuất lai RRF, Reranker và luồng trả lời
│       │   ├── recommendation/             # Thuật toán gợi ý khóa học kết hợp ngữ nghĩa, khoảng trống kỹ năng và hành vi
│       │   ├── analytics/                  # Mô hình đánh giá mức độ rủi ro bỏ học và giải thích nguyên nhân
│       │   ├── career/                     # Trích xuất CV PDF 2 cột, chấm độ khớp JD và phỏng vấn giọng nói
│       │   ├── live_copilot/               # Nhận dạng giọng nói bài giảng (Faster-Whisper) và phân đoạn chủ đề
│       │   ├── proctoring_cv/              # Giám sát thi qua webcam (MediaPipe 478 điểm mốc + YOLO ONNX + theo vết đối tượng)
│       │   ├── worker/                     # Tác vụ xử lý âm thanh và học liệu bất đồng bộ qua Redis ARQ
│       │   └── api/routes/                 # Các cổng giao tiếp nội bộ phục vụ Backend API
│       ├── tests/                          # Kiểm thử đơn vị Python (Pytest)
│       └── evals/                          # Bộ dữ liệu kiểm chuẩn và kịch bản thực nghiệm đánh giá 6 bài toán AI
│
├── docs/                                   # Hồ sơ kiến trúc, thiết kế cơ sở dữ liệu, sơ đồ luồng và đặc tả hệ thống
├── infra/nginx/                            # Cấu hình Reverse Proxy cho HTTP, SSE và WebSocket
├── docker-compose.dev.yml                  # Khởi tạo nhanh PostgreSQL 16 (pgvector) và Redis 7 cho môi trường phát triển
└── package.json                            # Quản lý npm workspaces và các tập lệnh chung
```

---

## 4. Hướng dẫn cài đặt và chạy môi trường phát triển

### Yêu cầu môi trường
- **Node.js** phiên bản `>= 22.x` và `npm`
- **Python** phiên bản `3.12`
- **Docker Desktop** (để chạy PostgreSQL 16 tích hợp `pgvector` và Redis 7)

### Bước 1: Thiết lập tệp biến môi trường
Tệp `.env.example` ở thư mục gốc đã được điền sẵn toàn bộ cấu hình mặc định cho PostgreSQL, Redis và khóa nội bộ chạy Local. Bạn chỉ cần sao chép ra `.env` và điền thêm `GEMINI_API_KEY` (lấy miễn phí tại https://aistudio.google.com/apikey) để kiểm thử đầy đủ các luồng hội thoại AI:

```bash
cp .env.example .env
```

### Bước 2: Khởi động cơ sở dữ liệu PostgreSQL và Redis
```bash
npm run dev:infra
```

> Nếu máy đã có Redis khác chiếm cổng `6379`, đổi `REDIS_PORT` (ví dụ `6380`) và cổng trong `REDIS_URL` ở `.env` — `docker-compose.dev.yml` đọc cổng từ biến này.

### Bước 3: Cài đặt thư viện, chạy Migration và khởi tạo dữ liệu mẫu
```bash
npm install
npm --prefix apps/api run db:migrate
npm --prefix apps/api run db:seed
```

### Bước 4: Khởi chạy 3 dịch vụ ứng dụng
Mở 3 cửa sổ dòng lệnh riêng biệt:

1. **Backend Core API (`http://localhost:4000`):**
   ```bash
   npm run dev:api
   ```
2. **Giao diện Web (`http://localhost:3000`):**
   ```bash
   npm run dev:web
   ```
3. **Dịch vụ AI (`http://127.0.0.1:8000`):**
   ```bash
   cd apps/ai-service
   python -m venv .venv
   # Trên Windows PowerShell: .\.venv\Scripts\Activate.ps1
   # Trên Linux / macOS: source .venv/bin/activate
   pip install -e .
   python scripts/download_models.py
   uvicorn src.main:app --host 127.0.0.1 --port 8000 --reload
   ```

> **Tài khoản mẫu có sẵn sau khi chạy `db:seed` (mật khẩu chung: `123456`):**
> - Học viên: `an.student@3t.edu.vn` / `mai.student@3t.edu.vn`
> - Giảng viên: `khoa.instructor@3t.edu.vn` / `ha.instructor@3t.edu.vn`
> - Quản trị viên: `admin@3t.edu.vn`
>
> Xem thêm hướng dẫn rút gọn dành cho người mới clone dự án tại [**`docs/08-quickstart-clone-and-test.md`**](./docs/08-quickstart-clone-and-test.md).

---

## 5. Kiểm thử và đánh giá chất lượng

Để kiểm tra kiểu dữ liệu TypeScript và chạy toàn bộ bộ kiểm thử tự động của Backend cùng Frontend:

```bash
npm run typecheck
npm test
```

Các test đối chiếu với AI Service (`courseRecommendation`, `learningAnalytics`) tự động **bỏ qua** phần gọi Python khi AI Service chưa chạy ở `AI_SERVICE_URL`, nên có thể kiểm thử riêng phần phần mềm.

**Kiểm thử E2E trên API thật** (cần đã chạy Bước 2–4, dữ liệu seed sạch, API ở cổng `4000`):

```bash
# Phân quyền / chống IDOR (chỉ đọc, không đổi dữ liệu)
cd apps/api && E2E_API_URL=http://localhost:4000/api/v1 npx vitest run tests/e2e

# Luồng nghiệp vụ: mua khóa -> SePay webhook -> ghi danh -> làm bài -> admin (CÓ ghi dữ liệu)
python3 scripts/qa/api_e2e_business.py
npm --prefix apps/api run db:seed   # làm sạch lại dữ liệu sau khi chạy
```

> Dự án dùng **npm workspaces**: luôn chạy `npm install` ở thư mục gốc (chỉ một `package-lock.json` ở gốc).

Để chạy kiểm thử đơn vị và bộ kịch bản đánh giá thực nghiệm các mô hình AI trong `apps/ai-service`:

```bash
cd apps/ai-service
pytest
python -m evals.run_all
```

Kết quả đo lường định lượng của các mô hình (truy xuất RAG, gợi ý khóa học, cảnh báo nguy cơ bỏ học, trích xuất CV & chấm phỏng vấn, nhận dạng lời giảng ASR và giám sát thi qua hình ảnh) được xuất tự động tại [`apps/ai-service/evals/reports/MASTER_AI_EVALUATION_SUMMARY.md`](./apps/ai-service/evals/reports/MASTER_AI_EVALUATION_SUMMARY.md).

---

## 6. Danh mục tài liệu thiết kế chi tiết

Chi tiết về quy tắc nghiệp vụ, thiết kế cơ sở dữ liệu, đặc tả giao diện, danh sách API và toàn bộ sơ đồ hệ thống được trình bày trong thư mục [`docs/`](./docs/):

| Tài liệu | Nội dung chính |
| :--- | :--- |
| [**`docs/01-architecture-and-business-rules.md`**](./docs/01-architecture-and-business-rules.md) | Mô hình nghiệp vụ học viện theo đợt học, phân quyền người dùng và 14 quyết định thiết kế cốt lõi. |
| [**`docs/02-database-schema-33-tables.md`**](./docs/02-database-schema-33-tables.md) | Đặc tả chi tiết 33 bảng dữ liệu PostgreSQL 16 + `pgvector` chia theo 6 miền dữ liệu và quy tắc truy vấn an toàn. |
| [**`docs/03-frontend-functional-specifications.md`**](./docs/03-frontend-functional-specifications.md) | Đặc tả chức năng và luồng thao tác trên các màn hình giao diện Học viên, Giảng viên và Quản trị viên. |
| [**`docs/04-backend-and-ai-service-specifications.md`**](./docs/04-backend-and-ai-service-specifications.md) | Đặc tả các nhóm REST/SSE/WebSocket endpoints của Backend API và các cổng xử lý nội bộ của AI Service. |
| [**`docs/05-implementation-roadmap.md`**](./docs/05-implementation-roadmap.md) | Các giai đoạn xây dựng và tiêu chí hoàn thành từng phần của hệ thống. |
| [**`docs/07-system-design-diagrams-and-flows.md`**](./docs/07-system-design-diagrams-and-flows.md) | **Tài liệu tổng hợp sơ đồ thiết kế hệ thống và các luồng hoạt động:** Kiến trúc tổng thể, Use Case, Class Diagram, sơ đồ ERD 33 bảng, kiến trúc RAG/AI và các sơ đồ tuần tự (Sequence) của toàn bộ hệ thống. |
| [**`docs/08-quickstart-clone-and-test.md`**](./docs/08-quickstart-clone-and-test.md) | Hướng dẫn ngắn gọn từng bước để thành viên nhóm hoặc giảng viên clone mã nguồn về chạy và kiểm thử nhanh các phân hệ. |
