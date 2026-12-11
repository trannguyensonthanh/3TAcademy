import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request, Response } from 'express';
import { env } from '../config/env.js';

function tooManyRequests(req: Request, res: Response): void {
  const message = 'Bạn đã thử quá nhiều lần, vui lòng đợi ít phút rồi thử lại';
  res.status(429).json({
    success: false,
    status: 429,
    code: 'TOO_MANY_REQUESTS',
    message,
    error: { code: 'TOO_MANY_REQUESTS', message },
    requestId: req.correlationId,
  });
}

/**
 * Chống dò mật khẩu (brute-force) cho các route xác thực:
 * tối đa 10 lần thử thất bại / 15 phút cho mỗi cặp IP + email.
 * Lần đăng nhập thành công không bị tính. Tắt khi chạy test tự động.
 */
export const authAttemptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return `${ipKeyGenerator(req.ip ?? '')}|${email}`;
  },
  handler: tooManyRequests,
});

/**
 * Chặn credential-stuffing / dò email hàng loạt: giới hạn thêm theo DUY NHẤT địa chỉ IP
 * (không kèm email), nên không thể lách `authAttemptLimiter` bằng cách đổi email liên tục
 * ở mỗi lần thử (ví dụ 1 mật khẩu dò qua hàng nghìn email khác nhau), và vẫn có tác dụng
 * trên `/auth/register` dù email luôn mới ở mỗi request. Ngưỡng rộng hơn giới hạn theo
 * tài khoản để không chặn nhầm nhiều người dùng hợp lệ sau cùng 1 NAT/Wi-Fi công cộng.
 */
export const authAttemptLimiterByIp = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
  handler: tooManyRequests,
});
