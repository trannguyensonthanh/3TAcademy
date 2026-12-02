/**
 * ============================================================================
 * TỆP: apps/api/src/integrations/mailer.service.ts
 * VAI TRÒ:
 *   Dịch vụ gửi Email Nhắc nhở Học tập qua Gmail miễn phí (`smtp.gmail.com:465` SMTPS
 *   với Google App Password 16 ký tự) kèm Hàng đợi Điều tiết Tốc độ (`1 mail / 2 giây`)
 *   chống khóa tài khoản Gmail và Khung Giao diện HTML thân thiện, hiển thị mượt trên
 *   cả Gmail Web lẫn Gmail Mobile (< 20KB, bảng `<table>` + inline CSS + multipart/alternative).
 * ============================================================================
 */
import net from 'node:net';
import tls from 'node:tls';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export interface StudyReminderEmailPayload {
  toEmail: string;
  studentName: string;
  cohortCode: string;
  courseTitle: string;
  scheduleLabel?: string;
  subject: string;
  headline: string;
  aiCoachingNote: string;
  progressPercent: number;
  completedSessionsCount: number;
  totalSessionsCount: number;
  ctaLabel: string;
  ctaUrl: string;
  reasonBadge: string;
}

export interface EmailSendResult {
  delivered: boolean;
  mode: 'GMAIL_SMTP_SENT' | 'PREVIEW_NO_SMTP_CREDENTIALS' | 'SMTP_ERROR';
  recipient: string;
  subject: string;
  messageId?: string;
  error?: string;
  htmlPreview: string;
}

function getEffectiveSmtpPassword(): string {
  const raw = (env.SMTP_APP_PASSWORD || env.SMTP_PASS || '').trim();
  // Google App Password thường hiển thị dạng "abcd efgh ijkl mnop" -> tự gọt khoảng trắng
  return raw.replace(/\s+/g, '');
}

export function isGmailSmtpConfigured(): boolean {
  const user = (env.SMTP_USER || '').trim();
  const pass = getEffectiveSmtpPassword();
  if (!user || !pass) return false;
  if (
    user.startsWith('your_') ||
    pass.startsWith('your_') ||
    user === 'example@gmail.com'
  ) {
    return false;
  }
  return user.includes('@') && pass.length >= 8;
}

function escapeHtml(raw: string): string {
  return (raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function encodeMimeHeaderUtf8(text: string): string {
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function wrapBase64Lines(buf: Buffer): string {
  const b64 = buf.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

/**
 * Tạo khung giao diện HTML dễ thương, ấm áp chuẩn Gmail (dùng `<table>` + inline CSS, không bị cắt >102KB).
 */
export function buildStudyReminderEmailHtml(p: StudyReminderEmailPayload): string {
  const safeProgress = Math.max(0, Math.min(100, Math.round(p.progressPercent)));
  const progressBarWidth = Math.max(6, safeProgress);

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(p.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F3F8F5;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F3F8F5;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="580" cellspacing="0" cellpadding="0" border="0" style="max-width:580px;width:100%;background-color:#FFFFFF;border-radius:20px;border:1px solid #D1FAE5;overflow:hidden;box-shadow:0 8px 24px rgba(15,23,42,0.05);">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#065F46 0%,#10B981 100%);background-color:#059669;padding:24px 28px;color:#FFFFFF;">
              <div style="font-size:12px;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;color:#D1FAE5;margin-bottom:6px;">
                🌱 3T Academy · Người bạn đồng hành học tập
              </div>
              <div style="font-size:20px;font-weight:800;line-height:1.35;color:#FFFFFF;">
                ${escapeHtml(p.headline)}
              </div>
            </td>
          </tr>

          <!-- Greeting & AI Coaching Card -->
          <tr>
            <td style="padding:26px 28px 12px 28px;">
              <div style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#ECFDF5;color:#047857;font-size:11px;font-weight:700;margin-bottom:14px;">
                ${escapeHtml(p.reasonBadge)} · Lớp ${escapeHtml(p.cohortCode)}
              </div>
              <p style="margin:0 0 12px 0;font-size:15px;line-height:1.6;color:#1E293B;">
                Chào <strong>${escapeHtml(p.studentName)}</strong> ơi,
              </p>
              <p style="margin:0 0 18px 0;font-size:14px;line-height:1.7;color:#334155;">
                ${escapeHtml(p.aiCoachingNote)}
              </p>

              <!-- Progress Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7FBF9;border:1px solid #D1FAE5;border-radius:14px;padding:16px 18px;margin-bottom:22px;">
                <tr>
                  <td>
                    <div style="font-size:12px;font-weight:700;color:#065F46;margin-bottom:4px;">
                      📚 ${escapeHtml(p.courseTitle)}
                    </div>
                    <div style="font-size:12px;color:#475569;margin-bottom:10px;">
                      Tiến độ hiện tại: <strong>${p.completedSessionsCount}/${p.totalSessionsCount} buổi hoàn thành (${safeProgress}%)</strong>
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#E2ECE7;border-radius:999px;height:10px;overflow:hidden;">
                      <tr>
                        <td width="${progressBarWidth}%" style="background-color:#10B981;height:10px;border-radius:999px;font-size:1px;line-height:1px;">&nbsp;</td>
                        <td width="${100 - progressBarWidth}%" style="font-size:1px;line-height:1px;">&nbsp;</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom:18px;">
                <tr>
                  <td align="center">
                    <a href="${escapeHtml(p.ctaUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;background-color:#10B981;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:700;border-radius:12px;">
                      ${escapeHtml(p.ctaLabel)} →
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:16px 28px 22px 28px;border-top:1px solid #E2ECE7;background-color:#FAFCFB;font-size:12px;line-height:1.6;color:#64748B;">
              ${
                p.scheduleLabel
                  ? `<div>📅 Lịch học cố định của lớp: <strong style="color:#334155;">${escapeHtml(p.scheduleLabel)}</strong></div>`
                  : ''
              }
              <div style="margin-top:4px;">
                Thư này được gửi tự động từ Trợ lý Học tập AI của <strong>3T Academy</strong> để giúp bạn giữ nhịp học đều đặn mỗi tuần. Chúc bạn một buổi học thật hiệu quả nhé! 💚
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildStudyReminderPlainText(p: StudyReminderEmailPayload): string {
  return [
    `[3T Academy] ${p.headline}`,
    '',
    `Chào ${p.studentName} ơi,`,
    p.aiCoachingNote,
    '',
    `Khóa học: ${p.courseTitle} (${p.cohortCode})`,
    `Tiến độ: ${p.completedSessionsCount}/${p.totalSessionsCount} buổi (${Math.round(p.progressPercent)}%)`,
    ...(p.scheduleLabel ? [`Lịch học: ${p.scheduleLabel}`] : []),
    '',
    `${p.ctaLabel}: ${p.ctaUrl}`,
  ].join('\r\n');
}

/**
 * Giao thức SMTP thuần qua `node:tls` / `node:net` (tương thích 100% `smtp.gmail.com:465` SSL/TLS).
 */
async function sendViaSmtpSocket(params: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromName: string;
  toEmail: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}): Promise<{ messageId: string }> {
  const socket: net.Socket | tls.TLSSocket = params.secure
    ? tls.connect({
        host: params.host,
        port: params.port,
        servername: params.host,
        rejectUnauthorized: params.host !== '127.0.0.1' && params.host !== 'localhost',
      })
    : net.createConnection({ host: params.host, port: params.port });

  socket.setTimeout(15000);

  let buffer = '';
  let waiter: ((lineBlock: { code: number; text: string }) => void) | null = null;
  let rejecter: ((err: Error) => void) | null = null;
  const pendingBlocks: Array<{ code: number; text: string }> = [];

  const pushBlock = (block: { code: number; text: string }) => {
    if (waiter) {
      const w = waiter;
      waiter = null;
      rejecter = null;
      w(block);
    } else {
      pendingBlocks.push(block);
    }
  };

  let multiLineAcc: string[] = [];
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let idx: number;
    while ((idx = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      multiLineAcc.push(line);
      // Dòng cuối của phản hồi SMTP có ký tự thứ 4 là khoảng trắng (ví dụ "250 OK"), còn dòng giữa là dấu '-' ("250-PIPELINING")
      if (/^\d{3}(?: |$)/.test(line)) {
        const code = Number(line.slice(0, 3));
        const fullText = multiLineAcc.join('\n');
        multiLineAcc = [];
        pushBlock({ code, text: fullText });
      }
    }
  });

  const failSocket = (err: Error) => {
    if (rejecter) {
      const r = rejecter;
      waiter = null;
      rejecter = null;
      r(err);
    }
  };

  socket.on('error', failSocket);
  socket.on('timeout', () => failSocket(new Error('SMTP connection timeout')));

  const readReply = (): Promise<{ code: number; text: string }> => {
    if (pendingBlocks.length > 0) {
      return Promise.resolve(pendingBlocks.shift()!);
    }
    return new Promise((resolve, reject) => {
      waiter = resolve;
      rejecter = reject;
    });
  };

  const sendCommand = async (cmd: string, expectedCodes: number[]) => {
    socket.write(`${cmd}\r\n`);
    const rep = await readReply();
    if (!expectedCodes.includes(rep.code)) {
      throw new Error(`SMTP error (${rep.code}): ${rep.text}`);
    }
    return rep;
  };

  try {
    const banner = await readReply();
    if (banner.code !== 220) {
      throw new Error(`Unexpected SMTP banner (${banner.code}): ${banner.text}`);
    }

    await sendCommand('EHLO edutech.3t.edu.vn', [250]);
    await sendCommand('AUTH LOGIN', [334]);
    await sendCommand(Buffer.from(params.user, 'utf8').toString('base64'), [334]);
    await sendCommand(Buffer.from(params.pass, 'utf8').toString('base64'), [235]);

    await sendCommand(`MAIL FROM:<${params.user}>`, [250]);
    await sendCommand(`RCPT TO:<${params.toEmail}>`, [250, 251]);
    await sendCommand('DATA', [354]);

    const msgId = `<reminder-${Date.now()}-${Math.random().toString(36).slice(2, 9)}@3t.edu.vn>`;
    const boundary = `----=_Part_3TAcademy_${Date.now().toString(36)}`;
    const mimeMessage = [
      `From: ${encodeMimeHeaderUtf8(params.fromName)} <${params.user}>`,
      `To: <${params.toEmail}>`,
      `Subject: ${encodeMimeHeaderUtf8(params.subject)}`,
      `Message-ID: ${msgId}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64Lines(Buffer.from(params.textBody, 'utf8')),
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64Lines(Buffer.from(params.htmlBody, 'utf8')),
      '',
      `--${boundary}--`,
      '.',
    ].join('\r\n');

    await sendCommand(mimeMessage, [250]);
    await sendCommand('QUIT', [221]).catch(() => undefined);
    socket.end();
    return { messageId: msgId };
  } finally {
    if (!socket.destroyed) {
      socket.destroy();
    }
  }
}

// Hàng đợi điều tiết tốc độ tuần tự (1 mail / 2 giây) bảo vệ tài khoản Gmail miễn phí không bao giờ bị chặn do bắn dồn dập
let mailRateLimitChain: Promise<void> = Promise.resolve();
let lastMailSentAtMs = 0;
const MIN_GMAIL_INTERVAL_MS = 2000;

export async function sendStudyReminderEmail(
  payload: StudyReminderEmailPayload,
  options?: { skipRateLimitDelay?: boolean }
): Promise<EmailSendResult> {
  const htmlBody = buildStudyReminderEmailHtml(payload);
  const textBody = buildStudyReminderPlainText(payload);

  if (!isGmailSmtpConfigured()) {
    return {
      delivered: false,
      mode: 'PREVIEW_NO_SMTP_CREDENTIALS',
      recipient: payload.toEmail,
      subject: payload.subject,
      htmlPreview: htmlBody,
    };
  }

  let result: EmailSendResult = {
    delivered: false,
    mode: 'SMTP_ERROR',
    recipient: payload.toEmail,
    subject: payload.subject,
    htmlPreview: htmlBody,
  };

  const runTask = async () => {
    if (!options?.skipRateLimitDelay) {
      const elapsed = Date.now() - lastMailSentAtMs;
      if (lastMailSentAtMs > 0 && elapsed < MIN_GMAIL_INTERVAL_MS) {
        await new Promise((r) => setTimeout(r, MIN_GMAIL_INTERVAL_MS - elapsed));
      }
    }

    try {
      const isLiveGmail = env.SMTP_HOST.toLowerCase().includes('gmail.com');
      const isSyntheticSeedAddress = payload.toEmail.toLowerCase().endsWith('@3t.edu.vn');
      const effectiveToEmail =
        isLiveGmail && isSyntheticSeedAddress ? env.SMTP_USER!.trim() : payload.toEmail;
      const effectiveSubject =
        isLiveGmail && isSyntheticSeedAddress
          ? `${payload.subject} (Demo: ${payload.toEmail})`
          : payload.subject;

      const sent = await sendViaSmtpSocket({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER!,
        pass: getEffectiveSmtpPassword(),
        fromName: env.SMTP_FROM_NAME,
        toEmail: effectiveToEmail,
        subject: effectiveSubject,
        textBody,
        htmlBody,
      });
      lastMailSentAtMs = Date.now();
      result = {
        delivered: true,
        mode: 'GMAIL_SMTP_SENT',
        recipient: effectiveToEmail,
        subject: effectiveSubject,
        messageId: sent.messageId,
        htmlPreview: htmlBody,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn({ err: errMsg, recipient: payload.toEmail }, 'Gmail SMTP reminder delivery warning');
      result = {
        delivered: false,
        mode: 'SMTP_ERROR',
        recipient: payload.toEmail,
        subject: payload.subject,
        error: errMsg,
        htmlPreview: htmlBody,
      };
    }
  };

  mailRateLimitChain = mailRateLimitChain.then(runTask, runTask);
  await mailRateLimitChain;
  return result;
}
