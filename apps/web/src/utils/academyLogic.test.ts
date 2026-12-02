import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatVnd,
  formatTimestamp,
  evaluatePasswordStrength,
  evaluateSessionQuizAndUnlock,
  updateSessionWatchPosition,
  calculateCohortCompetencyProgress,
  checkCohortScheduleConflict,
  formatScheduleSlots,
  calculatePathRecommendation,
  isEligibleToEnroll,
} from './academyLogic';
import { buildCertificateVerifyUrl, encodeQrMatrix } from './qrMatrix';
import {
  BrowserTemporalProctorEngine,
  computeEyeAspectRatio,
  computeIrisHorizontalRatio,
  extractEdgeTelemetryFromFaces,
  NormalizedLandmark2D,
} from './proctoringTemporalEngine';
import { ClassSession, Cohort } from '../types/domain';

const sampleSession: ClassSession = {
  id: 'sess-4',
  cohortId: 'cohort-ai-k01',
  sessionOrder: 4,
  title: 'Buổi 4: Kỹ thuật Chunking & Parsing chống Zip-bomb',
  activityTags: ['THEORY', 'LIVE_CODING'],
  hostInstructorName: 'TS. Lê Minh Khoa',
  scheduledStart: '2026-11-05T19:30:00+07:00',
  scheduledEnd: '2026-11-05T21:30:00+07:00',
  status: 'REPLAY_READY',
  videoR2Key: 'cohorts/cohort-ai-k01/sessions/sess-4/master.m3u8',
  videoProvider: 'R2_HLS_AES128',
  durationSeconds: 7200,
  isCompleted: false,
  lastPositionSec: 2535,
  aiSummaryMd: 'Tóm tắt kỹ thuật Semantic Chunking và giới hạn bộ nhớ.',
  attachmentsCount: 3,
  quizStatus: 'PENDING',
  quizScore: null,
  aiCitations: [],
  quizQuestions: [
    {
      id: 'q1',
      question: 'Tại sao cần giới hạn tỷ lệ giải nén khi xử lý tài liệu PDF/DOCX đầu vào?',
      options: [
        'Để giảm chi phí lưu trữ S3',
        'Để phòng chống tấn công Zip-bomb làm tràn bộ nhớ Worker',
        'Để tăng tốc độ hiển thị font chữ',
      ],
      correctIndex: 1,
      explanation: 'File DOCX thực chất là gói nén ZIP; kiểm tra tỷ lệ nén ngăn chặn Zip-bomb.',
    },
    {
      id: 'q2',
      question: 'Chiến lược Chunking nào giữ nguyên ngữ cảnh bảng biểu Markdown tốt nhất?',
      options: [
        'Fixed-size 200 ký tự',
        'Structure-aware Recursive Markdown Splitter',
        'Cắt ngẫu nhiên theo dòng',
      ],
      correctIndex: 1,
      explanation: 'Structure-aware giữ nguyên cấu trúc bảng và tiêu đề phân cấp.',
    },
    {
      id: 'q3',
      question: 'Overlap giữa các chunk có tác dụng chính là gì?',
      options: [
        'Tránh đứt gãy ngữ nghĩa ở ranh giới giữa hai đoạn văn bản',
        'Làm giảm kích thước vector index',
        'Thay thế hoàn toàn bước Reranking',
      ],
      correctIndex: 0,
      explanation: 'Overlap bảo toàn mạch ngữ nghĩa tại điểm cắt.',
    },
  ],
};

test('formatVnd formats Vietnamese currency accurately with dot separators', () => {
  assert.equal(formatVnd(8500000), '8.500.000 ₫');
  assert.equal(formatVnd(0), '0 ₫');
});

test('formatTimestamp formats seconds into MM:SS and HH:MM:SS', () => {
  assert.equal(formatTimestamp(2535), '42:15');
  assert.equal(formatTimestamp(3665), '01:01:05');
});

test('passive video watching to 100% NEVER unlocks session completion without passing quiz', () => {
  const watchedToEnd = updateSessionWatchPosition(sampleSession, 7200);
  assert.equal(watchedToEnd.lastPositionSec, 7200);
  assert.equal(watchedToEnd.isCompleted, false);
});

test('evaluateSessionQuizAndUnlock unlocks session completion ONLY when score >= 70%', () => {
  // Fail case: 2/3 correct (67% < 70%)
  const failedAttempt = evaluateSessionQuizAndUnlock(sampleSession, [1, 1, 2]);
  assert.equal(failedAttempt.passed, false);
  assert.equal(failedAttempt.scorePercent, 67);
  assert.equal(failedAttempt.updatedSession.isCompleted, false);
  assert.equal(failedAttempt.updatedSession.quizStatus, 'PENDING');

  // Pass case: 3/3 correct (100%)
  const passedAttempt = evaluateSessionQuizAndUnlock(sampleSession, [1, 1, 0]);
  assert.equal(passedAttempt.passed, true);
  assert.equal(passedAttempt.scorePercent, 100);
  assert.equal(passedAttempt.updatedSession.isCompleted, true);
  assert.equal(passedAttempt.updatedSession.quizStatus, 'PASSED');
});

test('calculateCohortCompetencyProgress computes completion counts accurately', () => {
  const s1 = { ...sampleSession, id: 's1', isCompleted: true, quizStatus: 'PASSED' as const, quizScore: 100 };
  const s2 = { ...sampleSession, id: 's2', isCompleted: false, quizStatus: 'PENDING' as const, quizScore: 33 };
  const progress = calculateCohortCompetencyProgress([s1, s2]);
  assert.equal(progress.completedCount, 1);
  assert.equal(progress.totalCount, 2);
  assert.equal(progress.percentage, 50);
  assert.equal(progress.eligibleForFinalExam, false);
});

test('evaluatePasswordStrength returns WEAK, MEDIUM, STRONG appropriately', () => {
  assert.equal(evaluatePasswordStrength('abc').level, 'WEAK');
  assert.equal(evaluatePasswordStrength('Abcdefgh').level, 'MEDIUM');
  assert.equal(evaluatePasswordStrength('Abcdefgh9!').level, 'STRONG');
});

test('formatScheduleSlots formats same-time and different-time weekly slots accurately', () => {
  assert.equal(
    formatScheduleSlots([
      { dayOfWeek: 2, startTime: '19:30', endTime: '21:30' },
      { dayOfWeek: 6, startTime: '19:30', endTime: '21:30' },
    ]),
    'Thứ 3 & Thứ 7 (19:30 - 21:30)'
  );

  assert.equal(
    formatScheduleSlots([
      { dayOfWeek: 1, startTime: '19:30', endTime: '21:30' },
      { dayOfWeek: 5, startTime: '16:30', endTime: '18:30' },
    ]),
    'Thứ 2 (19:30 - 21:30) · Thứ 6 (16:30 - 18:30)'
  );
});

test('checkCohortScheduleConflict detects overlapping weekly study slots by dayOfWeek and time range', () => {
  const enrolled: Cohort = {
    id: 'c1',
    courseId: 'course-1',
    instructorId: 'usr-inst-khoa',
    code: 'AI-ENG-2026-K01',
    name: 'Đợt K01',
    curriculumVersion: 'v2.4',
    tuitionVnd: 8500000,
    enrolledCount: 34,
    enrollmentOpenAt: '2026-10-01',
    startDate: '2026-11-17',
    endDate: '2026-12-28',
    scheduleSlots: [
      { dayOfWeek: 2, startTime: '19:30', endTime: '21:30' },
      { dayOfWeek: 6, startTime: '19:30', endTime: '21:30' },
    ],
    status: 'ONGOING',
    staff: [],
  };
  const conflictingTarget: Cohort = {
    ...enrolled,
    id: 'c2',
    code: 'SWE-CLOUD-2026-K01',
    scheduleSlots: [
      { dayOfWeek: 2, startTime: '20:00', endTime: '22:00' },
      { dayOfWeek: 5, startTime: '16:30', endTime: '18:30' },
    ],
  };
  const sameDayDifferentHoursTarget: Cohort = {
    ...enrolled,
    id: 'c3',
    code: 'PY-SQL-2026-K04',
    scheduleSlots: [
      { dayOfWeek: 4, startTime: '19:30', endTime: '21:30' },
      { dayOfWeek: 6, startTime: '14:00', endTime: '16:00' },
    ],
  };

  assert.equal(checkCohortScheduleConflict(conflictingTarget, [enrolled])?.code, 'AI-ENG-2026-K01');
  assert.equal(checkCohortScheduleConflict(sameDayDifferentHoursTarget, [enrolled]), null);
});

test('calculatePathRecommendation maps career goal and diagnostic answers to canonical DB course slug & cohort', () => {
  const rec = calculatePathRecommendation('AI_ENGINEER', [1, 0, 2]);
  assert.equal(rec.recommendedCourseSlug, 'ai-engineering-rag-agents-llmops');
  assert.equal(rec.recommendedCohortCode, 'AI-ENG-2026-K01');
  assert.equal(rec.diagnosticScore, 100);

  const backendRec = calculatePathRecommendation('CLOUD_BACKEND', [1, 0, 2]);
  assert.equal(backendRec.recommendedCourseSlug, 'backend-architecture-distributed-systems');
  assert.equal(backendRec.recommendedCohortCode, 'SWE-ARCH-2026-K01');
});

test('isEligibleToEnroll blocks GUEST and non-student roles, allows STUDENT only', () => {
  // GUEST cannot enroll
  const guestCheck = isEligibleToEnroll('GUEST');
  assert.equal(guestCheck.eligible, false);
  assert.match(guestCheck.reason ?? '', /Yêu cầu đăng nhập tài khoản Học viên/);

  // INSTRUCTOR and ADMIN cannot enroll
  const instCheck = isEligibleToEnroll('INSTRUCTOR');
  assert.equal(instCheck.eligible, false);

  const adminCheck = isEligibleToEnroll('ADMIN');
  assert.equal(adminCheck.eligible, false);

  // Only STUDENT is eligible
  const studentCheck = isEligibleToEnroll('STUDENT');
  assert.equal(studentCheck.eligible, true);
  assert.equal(studentCheck.reason, undefined);
});

test('encodeQrMatrix encodes certificate verification URL into a valid square ISO/IEC 18004 QR matrix with finder patterns', () => {
  const verifyUrl = buildCertificateVerifyUrl('CERT-3T-2026-0001');
  assert.match(verifyUrl, /\/certificates\/verify\/CERT-3T-2026-0001$/);

  const matrix = encodeQrMatrix(verifyUrl);
  assert.ok(matrix.length >= 25 && matrix.length % 4 === 1);
  assert.equal(matrix[0].length, matrix.length);
  // Top-left, top-right, bottom-left finder centers must be dark
  assert.equal(matrix[3][3], true);
  assert.equal(matrix[3][matrix.length - 4], true);
  assert.equal(matrix[matrix.length - 4][3], true);
});

test('proctoringTemporalEngine computes EAR blink, Iris gaze ratio, and temporal sliding-window state transitions', () => {
  const buildSyntheticFaceLandmarks = (opts?: {
    blink?: boolean;
    irisShiftX?: number;
  }): NormalizedLandmark2D[] => {
    const lms: NormalizedLandmark2D[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
    const halfEyeV = opts?.blink ? 0.004 : 0.015;
    const irisOffset = opts?.irisShiftX ?? 0.5;

    // Nose & chin (frontal face)
    lms[1] = { x: 0.5, y: 0.52 };
    lms[152] = { x: 0.5, y: 0.85 };

    // Left eye (width = 0.10)
    lms[33] = { x: 0.35, y: 0.4 };
    lms[133] = { x: 0.45, y: 0.4 };
    lms[160] = { x: 0.38, y: 0.4 - halfEyeV };
    lms[144] = { x: 0.38, y: 0.4 + halfEyeV };
    lms[158] = { x: 0.42, y: 0.4 - halfEyeV };
    lms[153] = { x: 0.42, y: 0.4 + halfEyeV };
    lms[468] = { x: 0.35 + 0.1 * irisOffset, y: 0.4 };

    // Right eye (width = 0.10)
    lms[362] = { x: 0.55, y: 0.4 };
    lms[263] = { x: 0.65, y: 0.4 };
    lms[385] = { x: 0.58, y: 0.4 - halfEyeV };
    lms[380] = { x: 0.58, y: 0.4 + halfEyeV };
    lms[387] = { x: 0.62, y: 0.4 - halfEyeV };
    lms[373] = { x: 0.62, y: 0.4 + halfEyeV };
    lms[473] = { x: 0.55 + 0.1 * irisOffset, y: 0.4 };

    return lms;
  };

  const openLm = buildSyntheticFaceLandmarks({ blink: false, irisShiftX: 0.5 });
  assert.ok(computeEyeAspectRatio(openLm) >= 0.25);
  assert.equal(computeIrisHorizontalRatio(openLm), 0.5);
  assert.equal(extractEdgeTelemetryFromFaces([openLm]).gazeLabel, 'CHÍNH DIỆN');

  const blinkLm = buildSyntheticFaceLandmarks({ blink: true, irisShiftX: 0.15 });
  assert.ok(computeEyeAspectRatio(blinkLm) < 0.19);
  assert.equal(extractEdgeTelemetryFromFaces([blinkLm]).gazeLabel, 'CHỚP MẮT');

  const glanceLeftLm = buildSyntheticFaceLandmarks({ blink: false, irisShiftX: 0.15 });
  assert.equal(extractEdgeTelemetryFromFaces([glanceLeftLm]).gazeLabel, 'LIẾC TRÁI');

  const engine = new BrowserTemporalProctorEngine();
  // Brief head turn < 2.5s must remain NORMAL and NOT upload to server
  const brief1 = engine.step(1.0, {
    faceCount: 1,
    yawDeg: 38,
    pitchDeg: 0,
    rollDeg: 0,
    irisRatioX: 0.5,
    ear: 0.28,
    gazeLabel: 'CHÍNH DIỆN',
  });
  const brief2 = engine.step(3.0, {
    faceCount: 1,
    yawDeg: 38,
    pitchDeg: 0,
    rollDeg: 0,
    irisRatioX: 0.5,
    ear: 0.28,
    gazeLabel: 'CHÍNH DIỆN',
  });
  assert.equal(brief1.uiState, 'NORMAL');
  assert.equal(brief2.uiState, 'NORMAL');
  assert.equal(brief2.shouldUploadServerSnapshot, false);

  // >= 3.0s head turn -> soft WARNING without strike; >= 6.0s -> SUSTAINED_LOOK_AWAY + server upload
  const warnStep = engine.step(4.2, {
    faceCount: 1,
    yawDeg: 38,
    pitchDeg: 0,
    rollDeg: 0,
    irisRatioX: 0.5,
    ear: 0.28,
    gazeLabel: 'CHÍNH DIỆN',
  });
  assert.equal(warnStep.uiState, 'WARNING');
  assert.equal(warnStep.shouldReportEdgeStrike, false);

  const sustainedStep = engine.step(7.2, {
    faceCount: 1,
    yawDeg: 38,
    pitchDeg: 0,
    rollDeg: 0,
    irisRatioX: 0.5,
    ear: 0.28,
    gazeLabel: 'CHÍNH DIỆN',
  });
  assert.equal(sustainedStep.eventType, 'SUSTAINED_LOOK_AWAY');
  assert.equal(sustainedStep.shouldReportEdgeStrike, true);
  assert.equal(sustainedStep.shouldUploadServerSnapshot, true);
});
