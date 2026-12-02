import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';
import { catalogRouter } from '../src/modules/catalog/catalog.routes.js';
import { aiServiceClient } from '../src/integrations/aiService.client.js';
import { catalogRecommendation, tutorSourceLabel } from '../src/integrations/ragPresentation.js';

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
    expect(tutorSourceLabel(meta, 1, 9)).not.toHaveProperty('jumpSec');
    expect(tutorSourceLabel({ ...meta, startSec: null }, 1, 1).label).toBe('Tài liệu buổi học');
    expect(tutorSourceLabel({ ...meta, sourceType: 'ATTACHMENT_DOC', pageNumber: 8 }, 1, 1)).toEqual({
      label: 'Tài liệu trang 8', slideLabel: 'Tài liệu trang 8',
    });
  });
});
