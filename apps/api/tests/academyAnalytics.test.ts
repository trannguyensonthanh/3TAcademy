import { describe, expect, it } from 'vitest';
import {
  buildAcademyAnalyticsReport,
  inferTechnicalTopicVi,
} from '../src/integrations/academyAnalytics.service.js';
import type { DropoutRiskEvaluation } from '../src/integrations/learningAnalytics.service.js';

describe('Academy Analytics Report (9/9 Syllabus Section 3.6 Metrics) & Topic Classifier', () => {
  it('classifies Vietnamese & English technical inquiries into canonical academic topics', () => {
    expect(inferTechnicalTopicVi('Làm sao tối ưu chỉ mục HNSW trên pgvector cho Hybrid RAG?')).toBe(
      'Hybrid RAG & Tìm kiếm Vector (pgvector)'
    );
    expect(inferTechnicalTopicVi('Cách xử lý bất đồng bộ với Python asyncio và FastAPI')).toBe(
      'Python 3.12, AsyncIO & FastAPI'
    );
    expect(inferTechnicalTopicVi('Em trái ngành muốn hỏi học phí và lộ trình đăng ký')).toBe(
      'Tư vấn Lộ trình, Học phí & Chứng chỉ'
    );
  });

  it('computes all 9/9 syllabus analytics dimensions accurately across courses, weeks, AI traffic, topics, and reminder funnel', () => {
    const now = new Date('2026-12-09T06:00:00Z');
    const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);

    const riskMap = new Map<number, DropoutRiskEvaluation>([
      [
        1,
        {
          enrollmentId: '1',
          dropoutRiskScore: 0.02,
          riskLevel: 'LOW',
          featureBreakdown: {
            paceLag: 0,
            inactivity: 0,
            quizStruggle: 0,
            videoDropoff: 0,
            synergyBoost: 0,
          },
          riskReasonsVi: ['Đã hoàn thành khóa học'],
          lastActivityAt: twoDaysAgo,
        },
      ],
      [
        2,
        {
          enrollmentId: '2',
          dropoutRiskScore: 0.72,
          riskLevel: 'HIGH',
          featureBreakdown: {
            paceLag: 0.75,
            inactivity: 0.4,
            quizStruggle: 0.65,
            videoDropoff: 0.5,
            synergyBoost: 0.12,
          },
          riskReasonsVi: ['Trễ 3/4 buổi'],
          lastActivityAt: twoDaysAgo,
        },
      ],
    ]);

    const report = buildAcademyAnalyticsReport({
      now,
      passScorePct: 70,
      coursesList: [
        {
          id: 1,
          categoryId: 1,
          title: 'Kỹ sư AI Thực chiến: Hybrid RAG & Agents',
          slug: 'ky-su-ai-thuc-chien-rag-agents-llmops',
          shortDescription: 'RAG & Agents',
          descriptionMd: 'RAG & Agents',
          thumbnailUrl: null,
          difficultyLevel: 2,
          syllabusTemplate: [],
          status: 'PUBLISHED',
          embedding: null,
          searchTsv: '',
          createdAt: twoDaysAgo,
          updatedAt: twoDaysAgo,
        },
      ],
      categoriesList: [
        {
          id: 1,
          name: 'Trí tuệ nhân tạo & AI',
          slug: 'ai-llm-engineering',
          description: null,
          parentId: null,
          createdAt: twoDaysAgo,
        },
      ],
      cohortsList: [
        {
          id: 10,
          courseId: 1,
          code: 'AI-K01',
          name: 'AI K01',
          instructorId: 2,
          curriculumVersion: 'v2026',
          techStackNotes: null,
          tuitionVnd: 10000,
          maxSeats: 35,
          enrolledCount: 3,
          enrollmentOpenAt: twoDaysAgo,
          startDate: '2026-11-01',
          endDate: '2026-12-30',
          scheduleSlots: [],
          replayExpiresAt: null,
          status: 'ONGOING',
          createdAt: twoDaysAgo,
          updatedAt: twoDaysAgo,
        },
      ],
      enrollmentsList: [
        {
          id: 1,
          accountId: 101,
          cohortId: 10,
          orderId: null,
          status: 'COMPLETED',
          finalExamPassed: true,
          dropoutRiskScore: 0.02,
          riskLevel: 'LOW',
          lastRemindedAt: null,
          enrolledAt: twoDaysAgo,
          completedAt: twoDaysAgo,
        },
        {
          id: 2,
          accountId: 102,
          cohortId: 10,
          orderId: null,
          status: 'ACTIVE',
          finalExamPassed: false,
          dropoutRiskScore: 0.72,
          riskLevel: 'HIGH',
          lastRemindedAt: twoDaysAgo,
          enrolledAt: twoDaysAgo,
          completedAt: null,
        },
        {
          id: 3,
          accountId: 103,
          cohortId: 10,
          orderId: null,
          status: 'REVOKED',
          finalExamPassed: false,
          dropoutRiskScore: 0.5,
          riskLevel: 'MEDIUM',
          lastRemindedAt: null,
          enrolledAt: twoDaysAgo,
          completedAt: null,
        },
      ],
      riskSnapshotMap: riskMap,
      sessionsList: [
        {
          id: 100,
          cohortId: 10,
          instructorId: 2,
          sessionOrder: 1,
          activityTags: [],
          title: 'Buổi 1: Hybrid RAG',
          descriptionMd: null,
          scheduledStart: twoDaysAgo,
          scheduledEnd: twoDaysAgo,
          status: 'REPLAY_READY',
          livekitRoomName: null,
          videoProvider: 'R2_MP4',
          videoR2Key: 'demo.mp4',
          durationSeconds: 3600,
          aiSummaryMd: null,
          lastUpdatedBy: null,
          createdAt: twoDaysAgo,
          updatedAt: twoDaysAgo,
        },
      ],
      progressList: [
        {
          accountId: 101,
          sessionId: 100,
          lastPositionSec: 3600,
          maxWatchedSec: 3600,
          attendedLive: true,
          isCompleted: true,
          completedAt: twoDaysAgo,
          lastActivityAt: twoDaysAgo,
        },
      ],
      assessmentsList: [
        {
          id: 500,
          cohortId: 10,
          sessionId: 100,
          purpose: 'SESSION_ASSIGNMENT',
          gradingMode: 'AUTO',
          title: 'Quiz 1',
          instructionsMd: null,
          durationMinutes: 15,
          passScorePct: 70,
          maxAttempts: 3,
          dueAt: null,
          proctoringConfig: {},
          status: 'PUBLISHED',
          createdAt: twoDaysAgo,
          updatedAt: twoDaysAgo,
        },
      ],
      attemptsList: [
        {
          id: 900,
          assessmentId: 500,
          accountId: 101,
          attemptNumber: 1,
          startedAt: twoDaysAgo,
          expiresAt: null,
          submittedAt: twoDaysAgo,
          gradingCompletedAt: twoDaysAgo,
          totalScore: '9.00',
          maxPossibleScore: '10.00',
          scorePct: '90.00',
          isPassed: true,
          remedialRecommendations: [],
          totalRiskScore: '0.00',
          integrityStatus: 'CLEAN',
          verdictNote: null,
          verdictBy: null,
          verdictAt: null,
        },
        {
          id: 901,
          assessmentId: 500,
          accountId: 102,
          attemptNumber: 1,
          startedAt: twoDaysAgo,
          expiresAt: null,
          submittedAt: twoDaysAgo,
          gradingCompletedAt: twoDaysAgo,
          totalScore: '5.00',
          maxPossibleScore: '10.00',
          scorePct: '50.00',
          isPassed: false,
          remedialRecommendations: [],
          totalRiskScore: '0.00',
          integrityStatus: 'CLEAN',
          verdictNote: null,
          verdictBy: null,
          verdictAt: null,
        },
      ],
      courseSkillsList: [
        {
          courseId: 1,
          skillId: 1,
          skillRole: 'LEARNING_OUTCOME',
          targetWeight: 1.0,
        },
      ],
      skillStatesList: [
        {
          accountId: 101,
          skillId: 1,
          masteryScore: 88,
          evidenceCount: 3,
          trend: 5,
          updatedAt: twoDaysAgo,
        },
      ],
      reviewsList: [
        {
          id: 1,
          courseId: 1,
          cohortId: 10,
          accountId: 101,
          rating: 5,
          comment: 'Rất thực chiến!',
          isPublic: true,
          createdAt: twoDaysAgo,
        },
      ],
      chatSessionsList: [
        {
          id: 1,
          publicId: '00000000-0000-0000-0000-000000000001',
          accountId: 101,
          scope: 'SESSION_TUTOR',
          cohortId: 10,
          sessionId: 100,
          title: 'Tutor',
          contextSummary: null,
          createdAt: twoDaysAgo,
          updatedAt: twoDaysAgo,
        },
        {
          id: 2,
          publicId: '00000000-0000-0000-0000-000000000002',
          accountId: 102,
          scope: 'ADVISOR_GLOBAL',
          cohortId: null,
          sessionId: null,
          title: 'Advisor',
          contextSummary: null,
          createdAt: twoDaysAgo,
          updatedAt: twoDaysAgo,
        },
      ],
      chatMessagesList: [
        {
          id: 1,
          chatSessionId: 1,
          role: 'user',
          content: 'Giải thích chỉ mục HNSW trên pgvector trong RAG',
          detectedTopic: null,
          citations: [],
          llmProvider: null,
          llmModel: null,
          promptTokens: null,
          completionTokens: null,
          latencyMs: null,
          langfuseTraceId: null,
          createdAt: twoDaysAgo,
        },
        {
          id: 2,
          chatSessionId: 1,
          role: 'assistant',
          content: 'HNSW là đồ thị phân tầng...',
          detectedTopic: 'Hybrid RAG & Tìm kiếm Vector (pgvector)',
          citations: [],
          llmProvider: 'gemini',
          llmModel: 'gemini-3.5-flash-lite',
          promptTokens: 120,
          completionTokens: 180,
          latencyMs: 420,
          langfuseTraceId: null,
          createdAt: twoDaysAgo,
        },
        {
          id: 3,
          chatSessionId: 2,
          role: 'user',
          content: 'Tư vấn lộ trình học phí khóa AI',
          detectedTopic: 'Tư vấn Lộ trình, Học phí & Chứng chỉ',
          citations: [],
          llmProvider: null,
          llmModel: null,
          promptTokens: null,
          completionTokens: null,
          latencyMs: null,
          langfuseTraceId: null,
          createdAt: twoDaysAgo,
        },
      ],
      discussionThreadsList: [],
      notificationsList: [
        {
          id: 1,
          recipientId: 102,
          type: 'AI_STUDY_REMINDER',
          title: 'Nhắc ôn tập',
          body: 'Ôn lại Buổi 1',
          metadata: { cohortId: 10 },
          isRead: true,
          readAt: twoDaysAgo,
          actedAt: twoDaysAgo,
          createdAt: twoDaysAgo,
        },
        {
          id: 2,
          recipientId: 102,
          type: 'AI_STUDY_REMINDER',
          title: 'Nhắc ôn tập 2',
          body: 'Ôn lại Buổi 2',
          metadata: { cohortId: 10 },
          isRead: true,
          readAt: twoDaysAgo,
          actedAt: null,
          createdAt: twoDaysAgo,
        },
      ],
      interactionsList: [],
    });

    const c = report.courseAnalytics[0]!;
    expect(c.totalEnrollments).toBe(3);
    expect(c.completedCount).toBe(1);
    expect(c.revokedCount).toBe(1);
    expect(c.completionRatePct).toBe(50); // 1 of 2 non-revoked
    expect(c.dropoutRevokedRatePct).toBeCloseTo(33.3, 1); // 1 of 3 total
    expect(c.highRiskCount).toBe(1);
    expect(c.avgScorePct).toBe(70); // (90 + 50) / 2
    expect(c.effectivenessIndexPct).toBeGreaterThanOrEqual(70);

    // Timeline 8 weeks
    expect(report.learningProgressTimeline).toHaveLength(8);
    expect(report.learningProgressTimeline[7]!.completedSessionsCount).toBe(1);
    expect(report.learningProgressTimeline[7]!.quizSubmissionsCount).toBe(2);

    // AI traffic, topics & reminder funnel
    expect(report.aiAnalytics.totalQuestionsCount).toBe(2);
    expect(report.aiAnalytics.sessionTutorQuestionsCount).toBe(1);
    expect(report.aiAnalytics.advisorQuestionsCount).toBe(1);
    expect(report.aiAnalytics.topTopics.length).toBeGreaterThanOrEqual(2);
    expect(report.aiAnalytics.reminderEffectiveness.totalSent).toBe(2);
    expect(report.aiAnalytics.reminderEffectiveness.totalRead).toBe(2);
    expect(report.aiAnalytics.reminderEffectiveness.totalActed).toBe(1);
    expect(report.aiAnalytics.reminderEffectiveness.actedRatePct).toBe(50);
  });
});
