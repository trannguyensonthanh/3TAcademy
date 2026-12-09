# Backend Core API (`apps/api`)

Dịch vụ nghiệp vụ lõi của hệ thống **3T EduTech**, xây dựng trên nền **Node.js 22**, **TypeScript**, **Express 5** và **Drizzle ORM** (kết nối **PostgreSQL 16 + `pgvector`** và **Redis 7**).

## Trách nhiệm chính
- Xác thực tài khoản (`Argon2id`, Google OAuth 2.0, `JWT` 15 phút kết hợp xoay vòng `HttpOnly Refresh Cookie`) và kiểm soát quyền truy cập theo vai trò (`STUDENT`, `INSTRUCTOR`, `ADMIN`).
- Quản lý danh mục khóa học, đợt khai giảng, buổi học trực tuyến (`LiveKit` + `SSE`), đơn hàng chuyển khoản tự động qua **VietQR – SePay Webhook**, bài kiểm tra trắc nghiệm, chứng chỉ số **HMAC-SHA256** và quy chế học vụ động (`academicPolicy.ts`).
- Điều phối kết nối nội bộ sang `apps/ai-service` (qua khóa `X-Internal-Key` và cầu nối WebSocket giám sát thi `/ws/proctoring`), đồng thời vận hành các dịch vụ gợi ý khóa học, theo dõi tiến độ, nhắc học qua Web/Email và tổng hợp báo cáo thống kê.

## Các lệnh thường dùng

```bash
# Chạy máy chủ phát triển tại cổng 4000
npm run dev

# Thực thi SQL Migrations và khởi tạo dữ liệu mẫu
npm run db:migrate
npm run db:seed

# Kiểm tra kiểu TypeScript và chạy bộ kiểm thử Vitest
npm run typecheck
npm test
```
