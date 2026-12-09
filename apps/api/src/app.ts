import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { pool } from './db/index.js';
import { correlationIdMiddleware } from './middlewares/correlationId.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { catalogRouter } from './modules/catalog/catalog.routes.js';
import {
  orderRouter,
  sepayWebhookRouter,
  getConfiguredSepayWebhookUrls,
} from './modules/order/order.routes.js';
import { learningRouter } from './modules/learning/learning.routes.js';
import { assessmentRouter } from './modules/assessment/assessment.routes.js';
import { profileRouter } from './modules/profile/profile.routes.js';
import { teachRouter } from './modules/teach/teach.routes.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { env } from './config/env.js';

export const app = express();
app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// Danh sách origin được phép gọi API kèm Cookie: KHÔNG BAO GIỜ mặc định `origin: true` (cho phép
// mọi origin) khi `CORS_ORIGIN` chưa cấu hình — mặc định an toàn là chỉ cho phép `PUBLIC_WEB_URL`.
const allowedCorsOrigins = env.CORS_ORIGIN
  ? env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean)
  : [env.PUBLIC_WEB_URL];

app.use(
  cors({
    origin: allowedCorsOrigins,
    credentials: true,
  })
);

app.use(cookieParser());
// Phục vụ tĩnh các tệp video bài giảng tải lên cục bộ (/videos/uploads/...) kèm hỗ trợ tua HTTP Range (206 Partial Content)
app.use(
  '/videos',
  express.static(path.resolve(process.cwd(), '../web/public/videos'), {
    acceptRanges: true,
    maxAge: '1h',
  })
);
app.use(
  '/materials',
  express.static(path.resolve(process.cwd(), '../web/public/materials'), {
    maxAge: '1h',
  })
);
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

app.use(correlationIdMiddleware);

// Healthcheck endpoints (supports Nginx /health, /health/live, /health/ready)
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'UP', service: '3t-academy-api', version: '3.2.0' });
});

app.get('/health/live', (_req, res) => {
  res.status(200).json({ status: 'UP', service: '3t-academy-api', version: '3.2.0' });
});

app.get('/health/ready', async (_req, res) => {
  try {
    if (typeof (pool as { query?: unknown }).query === 'function') {
      await pool.query('SELECT 1');
    }
    res.status(200).json({ status: 'READY', db: 'CONNECTED' });
  } catch (error) {
    res.status(503).json({
      status: 'NOT_READY',
      error: error instanceof Error ? error.message : 'DB_UNAVAILABLE',
    });
  }
});

// Root API welcome
app.get('/api/v1', (_req, res) => {
  res.json({
    name: '3T AI Academy Backend API',
    version: '3.2.0',
    status: 'ONLINE',
    sepayWebhook: getConfiguredSepayWebhookUrls(),
  });
});

// Mount API v1 Modules (/api/v1/*)
const v1Router = express.Router();
v1Router.use('/auth', authRouter);
v1Router.use('/', catalogRouter);
v1Router.use('/', orderRouter);
v1Router.use('/', learningRouter);
v1Router.use('/', assessmentRouter);
v1Router.use('/', profileRouter);
v1Router.use('/', teachRouter);
v1Router.use('/', adminRouter);

app.use('/api/v1', v1Router);
app.use('/api', v1Router);
// Root-level backup mount for SePay webhooks (e.g. https://<ngrok>/webhooks/sepay & /webhooks/sepay/backup)
app.use('/', sepayWebhookRouter);

// 404 Fallback for unmatched API routes
app.use((req, res) => {
  const message = `Không tìm thấy đường dẫn API: ${req.method} ${req.originalUrl}`;
  res.status(404).json({
    success: false,
    status: 404,
    code: 'ROUTE_NOT_FOUND',
    message,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message,
    },
    requestId: req.correlationId,
  });
});

app.use(errorHandler);
