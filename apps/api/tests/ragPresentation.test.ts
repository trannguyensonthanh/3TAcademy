import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';
import { catalogRouter } from '../src/modules/catalog/catalog.routes.js';
import { aiServiceClient } from '../src/integrations/aiService.client.js';
import {
  buildGroundedTutorCitations,
  catalogRecommendation,
  splitItSafeSentences,
  splitTranscriptIntoSubtitleCues,
  tutorSourceLabel,
} from '../src/integrations/ragPresentation.js';

import { db } from '../src/db/index.js';
import { systemSettings } from '../src/db/schema/index.js';
import * as ragService from '../src/integrations/ragAi.service.js';

describe('Advisor fallback and Tutor sources', () => {
  const courses = [
    { id: 4, title: 'Lập trình Python & SQL cho Kỹ sư Dữ liệu', slug: 'python', shortDescription: 'Python' },
    { id: 3, title: 'Kỹ sư Dữ liệu Hiện đại: Kafka', slug: 'data', shortDescription: 'Xử lý dữ liệu' },
  ];
  const cohort = { id: 22, courseId: 3, code: 'DATA-K01', status: 'OPENING', tuitionVnd: 0, startDate: '2027-01-05' };
  const question = 'Em đã biết Python, muốn học xử lý dữ liệu thì nên chọn khóa nào?';

  it('returns the same class for the text and the checkout card', () => {
    const answer = catalogRecommendation(question, courses, [cohort], new Set());
    expect(answer?.recommendedCohortCodes).toEqual(['DATA-K01']);
    expect(answer?.answerMd).toContain('DATA-K01');
    expect(answer?.answerMd).toContain('miễn phí');
    expect(answer?.answerMd).toContain(cohort.startDate);
  });

  it('forwards the selected cohort through the public HTTP route even when Python is mentioned first', async () => {
    const recommendation = catalogRecommendation(question, courses, [cohort], new Set())!;
    const ask = vi.spyOn(aiServiceClient, 'askAdvisor').mockResolvedValue(recommendation);
    const server = createServer(express().use(express.json()).use('/api/v1', catalogRouter));
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Missing test port');
      const res = await fetch('http://127.0.0.1:' + addr.port + '/api/v1/advisor/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        replyText: recommendation.answerMd, recommendedCourseSlug: 'data',
        recommendedCohortCodes: [cohort.code], recommendedCohortId: String(cohort.id),
      });
      expect(ask).toHaveBeenCalledOnce();
    } finally {
      ask.mockRestore();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it.each(['python', 'fallback', 'missing-policy'])('answers every part of a catalog question (%s)', async path => {
    const q = 'Mình mới biết cơ bản lập trình, muốn học xử lý dữ liệu theo lộ trình nào? Học phí và điều kiện cấp chứng chỉ ra sao?';
    const selection = catalogRecommendation(q, courses, [cohort], new Set())!;
    const ask = vi.spyOn(aiServiceClient, 'askAdvisor');
    const backup = vi.spyOn(ragService, 'askCareerAdvisorRag').mockResolvedValue(selection);
    if (path === 'fallback') ask.mockRejectedValue(new Error('offline'));
    else ask.mockResolvedValue(selection);
    const faqs = [{ question: 'Người mới bắt đầu học gì?', answer: 'Ôn Python trước.' }];
    if (path !== 'missing-policy') faqs.push({ question: 'Điều kiện nhận chứng chỉ?', answer: 'Bảo vệ dự án đạt yêu cầu.' });
    const select = vi.spyOn(db, 'select').mockImplementation(() => ({
      from: (table: unknown) => ({ where: () => ({ limit: async () => table === systemSettings
        ? [{ value: JSON.stringify(faqs) }]
        : [{ syllabus: [{ order: 2, title: 'Kafka' }, { order: 1, title: 'SQL' }] }] }) }),
    }) as unknown as ReturnType<typeof db.select>);
    const server = createServer(express().use(express.json()).use('/api/v1', catalogRouter));
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Missing test port');
      const res = await fetch('http://127.0.0.1:' + addr.port + '/api/v1/advisor/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: q }),
      });
      expect(res.status).toBe(200);
      const result = await res.json();
      expect(result.replyText).toBe(result.answerMd);
      expect(result.answerMd).toContain('miễn phí');
      expect(result.answerMd).toContain('Ôn Python trước.');
      expect(result.answerMd).toContain('1. SQL\n2. Kafka');
      expect(result.answerMd).toContain(path === 'missing-policy' ? 'chưa tìm thấy điều kiện' : 'Bảo vệ dự án đạt yêu cầu.');
      expect(result.epistemicMode).toBe(path === 'missing-policy' ? 'PARTIAL_EVIDENCE' : 'GROUNDED');
      expect(result.recommendedCohortCodes).toEqual([cohort.code]);
      expect(backup).toHaveBeenCalledTimes(path === 'fallback' ? 1 : 0);
    } finally {
      ask.mockRestore();
      backup.mockRestore();
      select.mockRestore();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('never substitutes a cohort from a different course', () => {
    const answer = catalogRecommendation(question, courses, [{ ...cohort, courseId: 4 }], new Set());
    expect(answer?.recommendedCohortCodes).toEqual([]);
    expect(answer?.answerMd).toContain('chưa có thông tin');
  });

  it('does not replace an unknown class code with a similar class', () => {
    const result = catalogRecommendation('Học phí DATA-K99?', courses, [cohort], new Set());
    expect(result?.epistemicMode).toBe('INSUFFICIENT_EVIDENCE');
    expect(result?.recommendedCohortCodes).toEqual([]);
  });

  it('uses real zero, missing time and page metadata distinctly', () => {
    const meta = { courseId: 1, sessionId: 1, sourceType: 'VIDEO_TRANSCRIPT', startSec: 0, pageNumber: null };
    expect(tutorSourceLabel(meta, 1, 1)).toMatchObject({ label: '[00:00]', jumpSec: 0 });
    expect(tutorSourceLabel({ ...meta, startSec: 195, endSec: 226 }, 1, 1)).toMatchObject({
      label: '[03:15 – 03:46]',
      jumpSec: 195,
      startSec: 195,
      endSec: 226,
    });
    expect(tutorSourceLabel(meta, 1, 9)).not.toHaveProperty('jumpSec');
    expect(tutorSourceLabel({ ...meta, startSec: null }, 1, 1).label).toBe('Tài liệu buổi học');
    expect(tutorSourceLabel({ ...meta, sourceType: 'ATTACHMENT_DOC', pageNumber: 8 }, 1, 1)).toMatchObject({
      label: 'Tài liệu trang 8', slideLabel: 'Tài liệu trang 8',
    });
  });

  it('merges adjacent video intervals within 5s, separates chapters, and groups PDF pages per file', () => {
    const citations = buildGroundedTutorCitations(
      [
        { courseId: 1, sessionId: 4, sourceType: 'VIDEO_TRANSCRIPT', startSec: 195, endSec: 225, pageNumber: null },
        { courseId: 1, sessionId: 4, sourceType: 'VIDEO_TRANSCRIPT', startSec: 220, endSec: 248, pageNumber: null },
        { courseId: 1, sessionId: 4, sourceType: 'VIDEO_CHAPTER', startSec: 150, endSec: 270, pageNumber: null },
        { courseId: 1, sessionId: 4, sourceType: 'VIDEO_TRANSCRIPT', startSec: 360, endSec: 390, pageNumber: null },
        {
          courseId: 1,
          sessionId: 4,
          sourceType: 'ATTACHMENT_DOC',
          attachmentId: 10,
          attachmentFileName: 'Slide-SQL.pdf',
          startSec: null,
          pageNumber: 2,
        },
        {
          courseId: 1,
          sessionId: 4,
          sourceType: 'ATTACHMENT_DOC',
          attachmentId: 10,
          attachmentFileName: 'Slide-SQL.pdf',
          startSec: null,
          pageNumber: 3,
        },
        {
          courseId: 1,
          sessionId: 4,
          sourceType: 'ATTACHMENT_DOC',
          attachmentId: 10,
          attachmentFileName: 'Slide-SQL.pdf',
          startSec: null,
          pageNumber: 4,
        },
        {
          courseId: 1,
          sessionId: 4,
          sourceType: 'ATTACHMENT_DOC',
          attachmentId: 20,
          attachmentFileName: 'Bai-Tap-Thuc-Hanh.pdf',
          startSec: null,
          pageNumber: 2,
        },
      ],
      1,
      4
    );

    expect(citations.map((c) => c.label)).toEqual([
      '[03:15 – 04:08]',
      '[06:00 – 06:30]',
      'Slide-SQL.pdf · Trang 2–4',
      'Bai-Tap-Thuc-Hanh.pdf · Trang 2',
    ]);

    const standaloneChapter = buildGroundedTutorCitations(
      [{ courseId: 1, sessionId: 4, sourceType: 'VIDEO_CHAPTER', startSec: 120, endSec: 240, pageNumber: null }],
      1,
      4
    );
    expect(standaloneChapter).toMatchObject([
      { label: 'Phần bài giảng [02:00 – 04:00]', jumpSec: 120, sourceType: 'VIDEO_CHAPTER' },
    ]);
  });

  it('splits legacy subtitles without breaking IT terms and interpolates timestamps by character length', () => {
    const raw =
      'Thiết kế Backend — [01:00 - 01:30] OK. Ta kết nối Node.js 22.12 với React.js, Socket.IO và hệ số 1.5 v.v. để xử lý thời gian thực ổn định.';
    const sentences = splitItSafeSentences(raw, 120);
    expect(sentences).toEqual([
      'OK.',
      'Ta kết nối Node.js 22.12 với React.js, Socket.IO và hệ số 1.5 v.v. để xử lý thời gian thực ổn định.',
    ]);

    const cues = splitTranscriptIntoSubtitleCues(
      [{ id: 7, startSec: 60, endSec: 90, text: raw }],
      { maxCharsPerCue: 120 }
    );
    expect(cues).toHaveLength(2);
    expect(cues[0]!.startSec).toBe(60);
    expect(cues[0]!.endSec - cues[0]!.startSec).toBeLessThanOrEqual(3);
    expect(cues[1]!.endSec).toBe(90);
    expect(cues[1]!.slidePage).toBeNull();
  });

  it('trims mid-sentence sliding-window word overlap so subsequent chunk cues never drift late', () => {
    const chunk1 = {
      id: 1,
      startSec: 0,
      endSec: 52,
      text: 'Caching Đa tầng — [00:00 - 00:51] Chào mừng mọi người đến với buổi học hôm nay. PostgreSQL là hệ quản trị cơ sở dữ liệu bền bỉ, nó sinh ra để lưu trữ dữ liệu an toàn, chứ không phải để gánh sóng thần traffic đổ về.',
    };
    const chunk2 = {
      id: 2,
      startSec: 45,
      endSec: 94,
      text: 'Caching Đa tầng — [00:45 - 01:33] nó sinh ra để lưu trữ dữ liệu an toàn, chứ không phải để gánh sóng thần traffic đổ về. Đó là lúc Redis xuất hiện ở tầng RAM. Mô hình phổ biến nhất để vận hành là Cache-Aside.',
    };

    const cues = splitTranscriptIntoSubtitleCues([chunk1, chunk2], { maxCharsPerCue: 95 });
    const allTexts = cues.map((c) => c.text);

    // Không bị lặp lại đoạn gối đầu "nó sinh ra để lưu trữ dữ liệu an toàn..."
    const overlapHits = allTexts.filter((t) => t.includes('sóng thần traffic đổ về'));
    expect(overlapHits).toHaveLength(1);

    // Câu mới đầu tiên của chunk 2 ("Đó là lúc Redis xuất hiện ở tầng RAM.") phải bắt đầu ngay tại mốc ~52.0s thay vì bị đẩy trễ sang 58-60s
    const redisCue = cues.find((c) => c.text.includes('Đó là lúc Redis xuất hiện'));
    expect(redisCue).toBeDefined();
    expect(redisCue!.startSec).toBeCloseTo(52, 1);
    expect(cues[cues.length - 1]!.endSec).toBeCloseTo(94, 1);
  });
});
