import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { attachProctoringWsBridge } from '../src/modules/assessment/proctoringWsBridge.js';

function listenAsync(srv: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      } else {
        reject(new Error('Failed to bind port'));
      }
    });
  });
}

describe('Proctoring V2B Authenticated Binary WebSocket Bridge', () => {
  const serversToClose: Array<http.Server | WebSocketServer> = [];

  afterEach(async () => {
    for (const s of serversToClose.splice(0)) {
      if ('closeAllConnections' in s && typeof s.closeAllConnections === 'function') {
        s.closeAllConnections();
      }
      await new Promise<void>((resolve) => {
        try {
          s.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
  });

  it('rejects unauthenticated or forbidden clients with 4401 / 4403 close codes', async () => {
    const apiServer = http.createServer();
    serversToClose.push(apiServer);

    attachProctoringWsBridge(apiServer, {
      authenticateToken: (token) =>
        token === 'valid-student-jwt'
          ? { id: 101, email: 'stu@3t.vn', role: 'STUDENT' }
          : null,
      authorizeAttempt: async (assessmentParam) => {
        if (assessmentParam === 'forbidden-exam') {
          throw Object.assign(new Error('FORBIDDEN_NOT_ENROLLED'), { statusCode: 403 });
        }
        return {
          attemptId: 501,
          assessmentId: 12,
          accountId: 101,
          currentRiskScore: 0,
          currentIntegrityStatus: 'CLEAN',
        };
      },
      getUpstreamTargets: () => [],
    });

    const apiPort = await listenAsync(apiServer);

    // 1. Missing/invalid token -> 4401
    const unauthCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${apiPort}/api/v1/assessments/12/proctoring-ws?token=bad`
      );
      ws.on('close', (code) => resolve(code));
    });
    expect(unauthCode).toBe(4401);

    // 2. Unenrolled student -> 4403
    const forbiddenCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${apiPort}/api/v1/assessments/forbidden-exam/proctoring-ws?token=valid-student-jwt`
      );
      ws.on('close', (code) => resolve(code));
    });
    expect(forbiddenCode).toBe(4403);
  });

  it('fails over from dead GPU primary to standby AI WS, forwards binary JPEG bytes, and persists confirmed V2B strikes', async () => {
    let receivedInternalKey = '';
    const receivedBinarySizes: number[] = [];

    // Mock upstream Python AI V2B WebSocket server (Standby node)
    const aiHttp = http.createServer();
    const aiWss = new WebSocketServer({ server: aiHttp });
    serversToClose.push(aiWss, aiHttp);

    aiWss.on('connection', (upClient, req) => {
      receivedInternalKey = String(req.headers['x-internal-key'] || '');
      upClient.on('message', (data, isBinary) => {
        if (isBinary && Buffer.isBuffer(data)) {
          receivedBinarySizes.push(data.length);
          const frameIdx = receivedBinarySizes.length;
          if (frameIdx === 1) {
            upClient.send(
              JSON.stringify({
                status: 'STREAM_ANALYZED',
                pipelineMode: 'v2b',
                frameIndex: 1,
                state: 'NORMAL',
                eventType: 'CAMERA_NORMAL',
                riskDelta: 0,
                faceCount: 1,
                headPose: { yawDeg: 2.1, pitchDeg: -1.4 },
                recommendedClientFps: 4.0,
              })
            );
          } else {
            upClient.send(
              JSON.stringify({
                status: 'STREAM_ANALYZED',
                pipelineMode: 'v2b',
                frameIndex: 2,
                state: 'ALERT',
                eventType: 'PHONE_DETECTED',
                riskDelta: 45,
                faceCount: 1,
                activeTracks: [{ trackId: 1, label: 'cell phone', hits: 2 }],
                message: 'Phát hiện điện thoại di động xác nhận qua 2 khung liên tiếp.',
                recommendedClientFps: 4.0,
              })
            );
          }
        }
      });
    });

    const aiPort = await listenAsync(aiHttp);

    const persistedStrikes: Array<{ eventType: string; riskDelta: number }> = [];
    const apiServer = http.createServer();
    serversToClose.push(apiServer);

    attachProctoringWsBridge(apiServer, {
      authenticateToken: () => ({ id: 77, email: 'student@3t.vn', role: 'STUDENT' }),
      authorizeAttempt: async () => ({
        attemptId: 900,
        assessmentId: 15,
        accountId: 77,
        currentRiskScore: 20, // Đã có 20 điểm rủi ro trước đó -> cộng 45 = 65 (>= 60 -> FLAGGED!)
        currentIntegrityStatus: 'CLEAN',
      }),
      persistStrike: async (ctx, cvMsg) => {
        const delta = Number(cvMsg.riskDelta ?? 0);
        persistedStrikes.push({ eventType: String(cvMsg.eventType), riskDelta: delta });
        ctx.currentRiskScore += delta;
        ctx.currentIntegrityStatus = ctx.currentRiskScore >= 60 ? 'FLAGGED' : 'CLEAN';
        return {
          recorded: true,
          newTotalRiskScore: ctx.currentRiskScore,
          integrityStatus: ctx.currentIntegrityStatus,
        };
      },
      getUpstreamTargets: () => [
        // Mục tiêu 1 giả lập cổng chết để kiểm chứng tự động chuyển hướng sang Mục tiêu 2
        { wsUrl: 'ws://127.0.0.1:1/api/v1/ai/proctoring/ws-stream', apiKey: 'secret-internal-2026' },
        {
          wsUrl: `ws://127.0.0.1:${aiPort}/api/v1/ai/proctoring/ws-stream`,
          apiKey: 'secret-internal-2026',
        },
      ],
    });

    const apiPort = await listenAsync(apiServer);

    const replies: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      const client = new WebSocket(
        `ws://127.0.0.1:${apiPort}/api/v1/assessments/15/proctoring-ws?token=ok`
      );
      client.on('error', reject);
      client.on('open', () => {
        client.send(Buffer.alloc(1024, 0xff), { binary: true });
      });
      client.on('message', (msg) => {
        const parsed = JSON.parse(String(msg)) as Record<string, unknown>;
        replies.push(parsed);
        if (replies.length === 1) {
          client.send(Buffer.alloc(2048, 0xaa), { binary: true });
        } else if (replies.length === 2) {
          client.close();
          resolve();
        }
      });
    });

    expect(receivedInternalKey).toBe('secret-internal-2026');
    expect(receivedBinarySizes).toEqual([1024, 2048]);
    expect(persistedStrikes).toEqual([{ eventType: 'PHONE_DETECTED', riskDelta: 45 }]);
    expect(replies[0]?.recorded).toBe(false);
    expect(replies[0]?.newTotalRiskScore).toBe(20);
    expect(replies[1]?.recorded).toBe(true);
    expect(replies[1]?.newTotalRiskScore).toBe(65);
    expect(replies[1]?.integrityStatus).toBe('FLAGGED');
  });
});
