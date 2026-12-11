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
