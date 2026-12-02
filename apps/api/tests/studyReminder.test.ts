import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('AI Study Reminder Mailer & Cooldown Guardrails', () => {
  let mockSmtpServer: net.Server;
  let smtpPort = 0;
  let receivedCommands: string[] = [];
  let receivedMailData = '';

  beforeAll(async () => {
    mockSmtpServer = net.createServer((socket) => {
      let inDataMode = false;
      let buf = '';
      socket.write('220 smtp.mock-gmail.local ESMTP ready\r\n');

      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (!inDataMode) {
          let idx: number;
          while ((idx = buf.indexOf('\r\n')) !== -1) {
            const cmd = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            receivedCommands.push(cmd);
            const upper = cmd.toUpperCase();

            if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
              socket.write('250-smtp.mock-gmail.local\r\n250 AUTH LOGIN PLAIN\r\n');
            } else if (upper === 'AUTH LOGIN') {
              socket.write('334 VXNlcm5hbWU6\r\n');
            } else if (
              receivedCommands.length >= 2 &&
              receivedCommands[receivedCommands.length - 2]?.toUpperCase() === 'AUTH LOGIN'
            ) {
              socket.write('334 UGFzc3dvcmQ6\r\n');
            } else if (
              receivedCommands.length >= 3 &&
              receivedCommands[receivedCommands.length - 3]?.toUpperCase() === 'AUTH LOGIN'
            ) {
              socket.write('235 2.7.0 Accepted\r\n');
            } else if (upper.startsWith('MAIL FROM:')) {
              socket.write('250 2.1.0 OK\r\n');
            } else if (upper.startsWith('RCPT TO:')) {
              socket.write('250 2.1.5 OK\r\n');
            } else if (upper === 'DATA') {
              inDataMode = true;
              socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
              break;
            } else if (upper === 'QUIT') {
              socket.write('221 2.0.0 Bye\r\n');
              socket.end();
            }
          }
        }

        if (inDataMode) {
          const endIdx = buf.indexOf('\r\n.\r\n');
          if (endIdx !== -1) {
            receivedMailData = buf.slice(0, endIdx);
            buf = buf.slice(endIdx + 5);
            inDataMode = false;
            socket.write('250 2.0.0 OK queued as TEST12345\r\n');
          }
        }
      });
    });

    await new Promise<void>((resolve) => {
      mockSmtpServer.listen(0, '127.0.0.1', () => {
        const addr = mockSmtpServer.address();
        if (addr && typeof addr === 'object') {
          smtpPort = addr.port;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockSmtpServer.close(() => resolve()));
  });

  it('builds a clean Gmail-compatible Emerald HTML reminder card (< 20KB, table layout) and delivers over SMTP AUTH LOGIN', async () => {
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(smtpPort);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_USER = 'academy.3t@gmail.com';
    process.env.SMTP_APP_PASSWORD = 'abcd efgh ijkl mnop';

    const { env } = await import('../src/config/env.js');
    Object.assign(env, {
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: smtpPort,
      SMTP_SECURE: false,
      SMTP_USER: 'academy.3t@gmail.com',
      SMTP_APP_PASSWORD: 'abcd efgh ijkl mnop',
    });

    const { buildStudyReminderEmailHtml, sendStudyReminderEmail } = await import(
      '../src/integrations/mailer.service.js'
    );
    const { isInReminderCooldown, isWithinVietnamQuietHours } = await import(
      '../src/integrations/studyReminder.service.js'
    );

    const payload = {
      toEmail: 'mai.student@3t.edu.vn',
      studentName: 'Nguyễn Ngọc Mai',
      cohortCode: 'AI-ENG-2026-K01',
      courseTitle: 'Kỹ sư AI Thực chiến: RAG, Agents & LLMOps',
      scheduleLabel: 'Thứ 3 & Thứ 6 (19:30 - 21:30)',
      subject: '🌱 [3T Academy] Mai ơi, xem tiếp Buổi 3 từ mốc 04:15 nhé!',
      headline: 'Tiếp nối mạch bài giảng Buổi 3 đang xem dở',
      aiCoachingNote:
        'Mình thấy bạn đã nắm xong 2 buổi đầu rất chắc và đang dừng ở phút 04:15 của Buổi 3 Hybrid Search. Tối nay dành 15 phút xem nốt và mở khóa bài tiếp theo nhé!',
      progressPercent: 33,
      completedSessionsCount: 2,
      totalSessionsCount: 6,
      ctaLabel: 'Xem tiếp Buổi 3 từ 04:15',
      ctaUrl: 'http://localhost:3000/app/cohorts/2/sessions/9?t=255',
      reasonBadge: 'Đang xem dở tại 04:15',
    };

    const html = buildStudyReminderEmailHtml(payload);
    expect(html).toContain('3T Academy');
    expect(html).toContain('Nguyễn Ngọc Mai');
    expect(html).toContain('http://localhost:3000/app/cohorts/2/sessions/9?t=255');
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(20 * 1024);

    const sent = await sendStudyReminderEmail(payload, { skipRateLimitDelay: true });
    expect(sent.delivered).toBe(true);
    expect(sent.mode).toBe('GMAIL_SMTP_SENT');
    expect(receivedCommands.some((c) => c.startsWith('MAIL FROM:<academy.3t@gmail.com>'))).toBe(
      true
    );
    expect(receivedCommands.some((c) => c.startsWith('RCPT TO:<mai.student@3t.edu.vn>'))).toBe(
      true
    );
    expect(receivedMailData).toContain('Content-Type: multipart/alternative');

    // Verify Cooldown & Vietnam Quiet Hours (UTC+7)
    const nowUtcNoon = new Date('2026-12-02T12:00:00Z'); // 19:00 VN -> Active study hour
    const nowUtcLateNight = new Date('2026-12-02T19:00:00Z'); // 02:00 AM VN -> Quiet hour
    expect(isWithinVietnamQuietHours(nowUtcNoon)).toBe(false);
    expect(isWithinVietnamQuietHours(nowUtcLateNight)).toBe(true);

    const twoHoursAgo = new Date(nowUtcNoon.getTime() - 2 * 3600 * 1000);
    const threeDaysAgo = new Date(nowUtcNoon.getTime() - 72 * 3600 * 1000);
    expect(isInReminderCooldown(twoHoursAgo, 48, nowUtcNoon)).toBe(true);
    expect(isInReminderCooldown(threeDaysAgo, 48, nowUtcNoon)).toBe(false);
  });
});
