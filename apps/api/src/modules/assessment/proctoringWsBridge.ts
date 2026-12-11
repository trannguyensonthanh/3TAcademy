/**
 * ============================================================================
 * TỆP: apps/api/src/modules/assessment/proctoringWsBridge.ts
 * VAI TRÒ TRONG KIẾN TRÚC 3 TẦNG:
 *   - Cầu nối WebSocket Nhị phân Thời gian thực (`V2B Binary Stream`, `4 FPS`)
 *     giữa Trình duyệt Phòng thi (`ProctoredExamRoomView.tsx`) <-> Node.js API <-> Python GPU AI Service.
 *   - Đảm bảo 4 nguyên tắc an toàn Production:
 *     1. Xác thực chặt JWT của thí sinh + kiểm tra quyền vào phòng thi (`verifyAssessmentAccess`)
 *        ngay khi bắt tay WebSocket (`WS /api/v1/assessments/:assessmentId/proctoring-ws?token=...`).
 *     2. Giấu kín hoàn toàn `INTERNAL_API_KEY` ở phía Backend (tuyệt đối không lộ xuống trình duyệt).
 *     3. Truyền thẳng khung hình nén nhị phân `JPEG` (`~22 KB/frame`, không qua Base64) kèm chống nghẽn
 *        `bufferedAmount` và tự động chuyển đổi dự phòng `GPU Primary -> CPU Standby`.
 *     4. Khi luồng `V2B` của Python xác nhận vi phạm (`riskDelta > 0`, đã lọc `Continuous Track-ID >= 2`
 *        và `Gemini VLM Gray-Zone`), tự động ghi biên bản vào `proctoring_events` & cộng dồn
 *        `assessment_attempts.total_risk_score` (`>= 60 -> FLAGGED`) trong Transaction ACID.
 * ============================================================================
 */
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { db } from '../../db/index.js';
import { assessmentAttempts, proctoringEvents, userProfiles } from '../../db/schema/index.js';
import { resolveAssessment } from '../../db/helpers.js';
import { aiServiceClient } from '../../integrations/aiService.client.js';
import { saveProctoringJpegBuffer } from '../../integrations/proctoringStorage.service.js';
import { getAcademicCompletionPolicy } from '../../config/academicPolicy.js';
import type { AuthUser } from '../../middlewares/auth.js';
import {
  classifyIncomingProctoringEvent,
  getOrCreateOpenAttempt,
  verifyAssessmentAccess,
} from './assessment.routes.js';

const PROCTORING_WS_PATH_REGEX = /^\/api\/v1\/assessments\/([^/]+)\/proctoring-ws\/?$/;
const MAX_FRAME_BYTES = 512 * 1024; // Giới hạn tối đa 512KB mỗi khung hình JPEG chống tràn RAM

export type AttemptIntegrityStatus =
  | 'CLEAN'
  | 'FLAGGED'
  | 'CONFIRMED_CHEAT'
  | 'CLEARED_BY_INSTRUCTOR';

export interface ProctoringStrikeContext {
  attemptId: number;
  assessmentId: number;
  accountId: number;
  currentRiskScore: number;
  currentIntegrityStatus: AttemptIntegrityStatus;
  lastStrikeAtMsByType?: Map<string, number>;
}

export interface ProctoringWsBridgeDeps {
  authenticateToken?: (token: string) => AuthUser | null;
  authorizeAttempt?: (
    assessmentParam: string,
    user: AuthUser
  ) => Promise<ProctoringStrikeContext>;
  persistStrike?: (
    ctx: ProctoringStrikeContext,
    cvMsg: Record<string, unknown>,
    latestFrameBuffer?: Buffer | null
  ) => Promise<{
    recorded: boolean;
    newTotalRiskScore: number;
    integrityStatus: string;
    evidenceUrl?: string | null;
  }>;
  getUpstreamTargets?: () => Array<{ wsUrl: string; apiKey: string }>;
}

function defaultAuthenticateToken(token: string): AuthUser | null {
  if (!token) return null;
  try {
    const raw = jwt.verify(token, env.JWT_ACCESS_SECRET) as {
      id?: unknown;
      email?: unknown;
      role?: unknown;
    };
    const id = Number(raw?.id);
    if (!Number.isInteger(id) || id <= 0) return null;
    const upperRole = String(raw?.role || 'STUDENT').trim().toUpperCase();
    const role: AuthUser['role'] =
      upperRole === 'ADMIN' || upperRole === 'INSTRUCTOR' || upperRole === 'STUDENT'
        ? upperRole
        : 'STUDENT';
    return {
      id,
      email: String(raw?.email || '').trim().toLowerCase(),
      role,
    };
  } catch {
    return null;
  }
}

function extractTokenFromUpgradeReq(req: IncomingMessage, parsedUrl: URL): string {
  const queryToken = parsedUrl.searchParams.get('token');
  if (queryToken && queryToken.trim()) {
    return queryToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/(?:^|;\s*)access_token=([^;]+)/);
  if (match && match[1]) {
    return decodeURIComponent(match[1].trim());
  }
  return '';
}

async function defaultAuthorizeAttempt(
  assessmentParam: string,
  user: AuthUser
): Promise<ProctoringStrikeContext> {
  const assessment = await resolveAssessment(assessmentParam);
  if (!assessment) {
    throw Object.assign(new Error('ASSESSMENT_NOT_FOUND'), { closeCode: 4404 });
  }
  await verifyAssessmentAccess({
    assessment,
    userId: user.id,
    userRole: user.role,
  });
  const openAttempt = await getOrCreateOpenAttempt({
    assessment,
    accountId: user.id,
  });
  return {
    attemptId: openAttempt.id,
    assessmentId: assessment.id,
    accountId: user.id,
    currentRiskScore: Number(openAttempt.totalRiskScore ?? 0),
    currentIntegrityStatus: (openAttempt.integrityStatus || 'CLEAN') as AttemptIntegrityStatus,
  };
}

async function defaultPersistStrike(
  ctx: ProctoringStrikeContext,
  cvMsg: Record<string, unknown>,
  latestFrameBuffer?: Buffer | null
): Promise<{
  recorded: boolean;
  newTotalRiskScore: number;
  integrityStatus: string;
  evidenceUrl?: string | null;
}> {
  const rawRisk = Number(cvMsg.riskDelta ?? 0);
  if (!(rawRisk > 0)) {
    return {
      recorded: false,
      newTotalRiskScore: ctx.currentRiskScore,
      integrityStatus: ctx.currentIntegrityStatus,
    };
  }

  const policy = await getAcademicCompletionPolicy();
  const classified = classifyIncomingProctoringEvent(
    String(cvMsg.eventType || ''),
    {
      faceCount: cvMsg.faceCount,
    },
    policy.proctoringRiskWeights
  );
  if (classified.benign) {
    return {
      recorded: false,
      newTotalRiskScore: ctx.currentRiskScore,
      integrityStatus: ctx.currentIntegrityStatus,
    };
  }

  // Chống ghi trùng dồn dập cùng một loại sự kiện trong cửa sổ 8 giây trên luồng 4 FPS
  const nowEpochMs = Date.now();
  if (!ctx.lastStrikeAtMsByType) {
    ctx.lastStrikeAtMsByType = new Map<string, number>();
  }
  const prevAt = ctx.lastStrikeAtMsByType.get(classified.eventType) ?? 0;
  if (nowEpochMs - prevAt < 8000) {
    return {
      recorded: false,
      newTotalRiskScore: ctx.currentRiskScore,
      integrityStatus: ctx.currentIntegrityStatus,
    };
  }
  ctx.lastStrikeAtMsByType.set(classified.eventType, nowEpochMs);

  const appliedDelta = classified.riskDelta;
  const nextTotal = Math.round((ctx.currentRiskScore + appliedDelta) * 100) / 100;
  const nextStatus: AttemptIntegrityStatus =
    ctx.currentIntegrityStatus === 'CONFIRMED_CHEAT'
      ? 'CONFIRMED_CHEAT'
      : nextTotal >= policy.proctoringFlagRiskThreshold
        ? 'FLAGGED'
        : ctx.currentIntegrityStatus;

  const offsetSec =
    typeof cvMsg.timestampSec === 'number' && cvMsg.timestampSec >= 0
      ? Math.round(cvMsg.timestampSec)
      : undefined;

  let evidenceUrl: string | null = null;
  if (latestFrameBuffer && latestFrameBuffer.byteLength > 256) {
    try {
      evidenceUrl = await saveProctoringJpegBuffer({
        category: 'evidence',
        ownerKey: `att-${ctx.attemptId}`,
        jpegBuffer: latestFrameBuffer,
      });
    } catch {
      // Giữ luồng WebSocket ổn định nếu lưu ảnh bằng chứng gặp lỗi tạm
    }
  }

  await db.transaction(async (tx) => {
    await tx.insert(proctoringEvents).values({
      attemptId: ctx.attemptId,
      tier: 'SERVER',
      eventType: classified.eventType,
      videoOffsetSec: offsetSec,
      confidence: 0.92,
      riskDelta: appliedDelta.toFixed(2),
      snapshotR2Key: evidenceUrl,
      details: {
        pipelineMode: 'v2b_ws',
        detectorTier1: cvMsg.detectorTier1,
        yoloModel: cvMsg.yoloModel,
        faceCount: cvMsg.faceCount,
        headPose: cvMsg.headPose,
        activeTracks: cvMsg.activeTracks,
        vlmTier2Escalation: cvMsg.vlmTier2Escalation,
        evidenceUrl,
        note: cvMsg.message,
      },
    });

    await tx
      .update(assessmentAttempts)
      .set({
        totalRiskScore: nextTotal.toFixed(2),
        integrityStatus: nextStatus,
      })
      .where(eq(assessmentAttempts.id, ctx.attemptId));
  });

  ctx.currentRiskScore = nextTotal;
  ctx.currentIntegrityStatus = nextStatus;

  return {
    recorded: true,
    newTotalRiskScore: nextTotal,
    integrityStatus: nextStatus,
    evidenceUrl,
  };
}

function connectUpstreamWithFailover(
  targets: Array<{ wsUrl: string; apiKey: string }>,
  querySuffix: string,
  connectTimeoutMs = 1800
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let idx = 0;

    const tryNext = () => {
      if (idx >= targets.length) {
        reject(new Error('ALL_UPSTREAM_AI_WS_TARGETS_FAILED'));
        return;
      }
      const target = targets[idx++]!;
      const fullUrl = `${target.wsUrl}${querySuffix}`;
      const ws = new WebSocket(fullUrl, {
        headers: {
          'X-Internal-Key': target.apiKey,
        },
        handshakeTimeout: connectTimeoutMs,
      });

      let settled = false;
      const failAndAdvance = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guardTimer);
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        tryNext();
      };

      const guardTimer = setTimeout(failAndAdvance, connectTimeoutMs);

      ws.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(guardTimer);
        resolve(ws);
      });
      ws.on('error', failAndAdvance);
      ws.on('close', () => {
        if (!settled) failAndAdvance();
      });
    };

    tryNext();
  });
}

function rawDataByteLength(data: RawData): number {
  if (Buffer.isBuffer(data)) return data.length;
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (Array.isArray(data)) return data.reduce((acc, b) => acc + b.length, 0);
  return 0;
}

export function attachProctoringWsBridge(
  server: HttpServer,
  deps: ProctoringWsBridgeDeps = {}
): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
  });

  const authFn = deps.authenticateToken ?? defaultAuthenticateToken;
  const authorizeFn = deps.authorizeAttempt ?? defaultAuthorizeAttempt;
  const persistFn = deps.persistStrike ?? defaultPersistStrike;
  const getTargetsFn =
    deps.getUpstreamTargets ??
    (() => aiServiceClient.getWebSocketTargets('/api/v1/ai/proctoring/ws-stream'));

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      return;
    }

    const match = PROCTORING_WS_PATH_REGEX.exec(parsedUrl.pathname);
    if (!match) {
      return;
    }

    const assessmentParam = decodeURIComponent(match[1] || '');
    const token = extractTokenFromUpgradeReq(req, parsedUrl);

    wss.handleUpgrade(req, socket, head, async (clientWs) => {
      const user = authFn(token);
      if (!user) {
        clientWs.close(4401, 'UNAUTHORIZED_TOKEN');
        return;
      }

      // Đăng ký lắng nghe tin nhắn NGAY LẬP TỨC trước các lệnh `await` để không bao giờ đánh rơi khung hình đầu tiên!
      let upstreamWs = null as WebSocket | null;
      let pendingFirstFrame = null as { isBinary: boolean; payload: Buffer | string } | null;
      let latestBinaryFrame = null as Buffer | null;

      const forwardFrameToUpstream = (up: WebSocket, isBinary: boolean, payload: Buffer | string) => {
        if (up.readyState !== WebSocket.OPEN) return;
        if (up.bufferedAmount > 262144) return;
        if (isBinary && Buffer.isBuffer(payload)) {
          up.send(payload, { binary: true });
        } else {
          up.send(typeof payload === 'string' ? payload : payload.toString('utf8'));
        }
      };

      clientWs.on('message', (data: RawData, isBinary: boolean) => {
        if (rawDataByteLength(data) > MAX_FRAME_BYTES) return;
        const normalizedPayload: Buffer | string = isBinary
          ? Buffer.isBuffer(data)
            ? data
            : data instanceof ArrayBuffer
              ? Buffer.from(data)
              : Buffer.concat(data)
          : Buffer.isBuffer(data)
            ? data.toString('utf8')
            : String(data);

        if (isBinary && Buffer.isBuffer(normalizedPayload)) {
          latestBinaryFrame = normalizedPayload;
        }

        if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) {
          pendingFirstFrame = { isBinary, payload: normalizedPayload };
          return;
        }
        forwardFrameToUpstream(upstreamWs, isBinary, normalizedPayload);
      });

      let strikeCtx: ProctoringStrikeContext;
      try {
        strikeCtx = await authorizeFn(assessmentParam, user);
      } catch (err: any) {
        const closeCode =
          typeof err?.closeCode === 'number'
            ? err.closeCode
            : err?.statusCode === 403
              ? 4403
              : 4400;
        clientWs.close(closeCode, String(err?.code || err?.message || 'ACCESS_DENIED').slice(0, 80));
        return;
      }

      const escalateParam = parsedUrl.searchParams.get('escalate_vlm') ?? 'true';
      const baseYawParam = parsedUrl.searchParams.get('baseline_yaw') ?? '0';
      const basePitchParam = parsedUrl.searchParams.get('baseline_pitch') ?? '0';
      const querySuffix = `?escalate_vlm=${encodeURIComponent(escalateParam)}&baseline_yaw=${encodeURIComponent(baseYawParam)}&baseline_pitch=${encodeURIComponent(basePitchParam)}`;

      try {
        upstreamWs = await connectUpstreamWithFailover(getTargetsFn(), querySuffix);
      } catch (err) {
        logger.warn({ err, assessmentParam }, 'Upstream V2B AI WebSocket unavailable, closing for client fallback');
        clientWs.close(4503, 'AI_STREAM_UNAVAILABLE');
        return;
      }

      if (clientWs.readyState !== WebSocket.OPEN) {
        try {
          upstreamWs.close();
        } catch {
          // ignore
        }
        return;
      }

      const activeUp = upstreamWs;
      if (!deps.authorizeAttempt) {
        try {
          const [prof] = await db
            .select({ faceEmbedding: userProfiles.faceEmbedding })
            .from(userProfiles)
            .where(eq(userProfiles.accountId, strikeCtx.accountId))
            .limit(1);
          if (prof && Array.isArray(prof.faceEmbedding) && prof.faceEmbedding.length === 512) {
            activeUp.send(
              JSON.stringify({
                type: 'init_reference',
                referenceEmbedding512: prof.faceEmbedding,
              })
            );
          }
        } catch {
          // Tiếp tục luồng giám sát bình thường nếu chưa có vector mặt mẫu
        }
      }
      if (pendingFirstFrame) {
        const first = pendingFirstFrame;
        pendingFirstFrame = null;
        forwardFrameToUpstream(activeUp, first.isBinary, first.payload);
      }

      const cleanupBoth = () => {
        if (activeUp.readyState === WebSocket.OPEN || activeUp.readyState === WebSocket.CONNECTING) {
          try {
            activeUp.close();
          } catch {
            // ignore
          }
        }
        if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
          try {
            clientWs.close();
          } catch {
            // ignore
          }
        }
      };

      activeUp.on('message', async (rawUpData: RawData) => {
        if (clientWs.readyState !== WebSocket.OPEN) return;
        const textStr = Buffer.isBuffer(rawUpData)
          ? rawUpData.toString('utf8')
          : rawUpData instanceof ArrayBuffer
            ? Buffer.from(rawUpData).toString('utf8')
            : Buffer.concat(rawUpData).toString('utf8');

        try {
          const parsed = JSON.parse(textStr) as Record<string, unknown>;
          if (Number(parsed.riskDelta ?? 0) > 0) {
            const persisted = await persistFn(strikeCtx, parsed, latestBinaryFrame);
            const enriched = {
              ...parsed,
              attemptId: String(strikeCtx.attemptId),
              recorded: persisted.recorded,
              evidenceUrl: persisted.evidenceUrl ?? null,
              newTotalRiskScore: persisted.newTotalRiskScore,
              integrityStatus: persisted.integrityStatus,
            };
            clientWs.send(JSON.stringify(enriched));
            return;
          }
          clientWs.send(
            JSON.stringify({
              ...parsed,
              attemptId: String(strikeCtx.attemptId),
              recorded: false,
              newTotalRiskScore: strikeCtx.currentRiskScore,
              integrityStatus: strikeCtx.currentIntegrityStatus,
            })
          );
        } catch {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(textStr);
          }
        }
      });

      clientWs.on('close', cleanupBoth);
      clientWs.on('error', cleanupBoth);
      activeUp.on('close', cleanupBoth);
      activeUp.on('error', cleanupBoth);
    });
  });

  return wss;
}
