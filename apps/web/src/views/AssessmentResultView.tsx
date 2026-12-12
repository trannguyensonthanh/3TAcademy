import React, { useEffect } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Play,
  BookOpen,
  Award,
  ArrowLeft,
  ArrowRight,
  FileText,
  ShieldCheck,
  Compass,
  Mic,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { formatTimestamp } from '../utils/academyLogic';
import { stripLeadingQuestionLabel } from '../utils/questionText';
import { CompetencyVerifiedShield } from '../components/BotanicalStickers';
import { assessmentApi, StoredMcqAttemptResult, McqQuestionItem } from '../services/assessment.api';
import { useAsyncData } from '../hooks/useAsyncData';
import type { ClassSession } from '../types/domain';

const DEFAULT_SUBMISSION: StoredMcqAttemptResult = {
  assessmentId: '',
  isFinalExam: false,
  selectedAnswers: {},
  correctCount: 0,
  totalQuestions: 0,
  scoreOutOf10: 0,
  passed: false,
  submittedAt: '',
  updatedSkills: [],
  wrongItems: [],
};

export const AssessmentResultView: React.FC<{ assessmentId: string }> = ({ assessmentId }) => {
  const {
    sessions,
    cohorts,
    enrolledCohortIds,
    submitSessionQuiz,
    setStudentSidebarTab,
    navigate,
  } = useAcademy();

  const { data: resultData } = useAsyncData(
    () => assessmentApi.getAssessmentResult(assessmentId),
    [assessmentId]
  );

  const isFinalExamFallback =
    assessmentId.toLowerCase().includes('exam') ||
    assessmentId.toLowerCase().includes('final');
  const isFinalExam = resultData?.isFinalExam ?? isFinalExamFallback;
  const questions: McqQuestionItem[] = resultData?.questionsWithExplanations ?? [];
  const submission: StoredMcqAttemptResult = resultData?.submission ?? {
    ...DEFAULT_SUBMISSION,
    assessmentId,
    isFinalExam,
  };

  const fallbackCohortId =
    resultData?.cohortId ||
    enrolledCohortIds[0] ||
    cohorts[0]?.id ||
    '1';

  const fallbackSessionObj: ClassSession = {
    id: resultData?.sessionId || sessions[0]?.id || '1',
    cohortId: fallbackCohortId,
    sessionOrder: 1,
    title: 'Buổi học',
    activityTags: [],
    status: 'REPLAY_READY',
    scheduledStart: '',
    scheduledEnd: '',
    videoR2Key: '',
    videoProvider: 'R2_HLS_AES128',
    durationSeconds: 600,
    lastPositionSec: 0,
    isCompleted: false,
    quizStatus: 'NOT_STARTED',
    quizScore: 0,
    quizQuestions: [],
    hostInstructorName: '',
    attachmentsCount: 0,
    aiSummaryMd: '',
    aiCitations: [],
  };

  const matchedSession = sessions.find(
    (s) =>
      String(s.id) === String(resultData?.sessionId) ||
      String(s.assessmentId) === String(assessmentId) ||
      assessmentId.includes(String(s.id))
  );

  const targetSession: ClassSession = matchedSession ?? fallbackSessionObj;

  const resolvedFinalExamId =
    resultData?.finalExamId ||
    `final-exam-${resultData?.cohortId || targetSession.cohortId || '1'}`;

  // Sync session completion only when a real passing submission exists, using the student's submitted answers
  useEffect(() => {
    if (
      resultData?.hasStoredAttempt &&
      submission.passed &&
      !isFinalExam &&
      matchedSession &&
      !matchedSession.isCompleted
    ) {
      const submittedChoices =
        submission.selectedIndices ??
        Object.keys(submission.selectedAnswers || {})
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => submission.selectedAnswers[Number(k)]);
      submitSessionQuiz(matchedSession.id, submittedChoices);
    }
  }, [
    isFinalExam,
    matchedSession,
    resultData?.hasStoredAttempt,
    submission.passed,
    submission.selectedAnswers,
    submission.selectedIndices,
    submitSessionQuiz,
  ]);

  const wrongQuestions = questions.filter(
    (q) =>
      submission.selectedAnswers[q.number] !== undefined &&
      submission.selectedAnswers[q.number] !== q.correctIndex
  );

  return (
    <div className="min-h-screen bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark pb-28">
      {/* Top Bar */}
      <div className="bg-white dark:bg-surface-dark border-b border-line dark:border-line-dark px-6 py-4 sticky top-0 z-20">
        <div className="max-w-[1240px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() =>
                resultData?.sessionId || matchedSession
                  ? navigate(`/app/cohorts/${targetSession.cohortId}/sessions/${targetSession.id}`)
                  : navigate(`/app/cohorts/${targetSession.cohortId}`)
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-brand" />
              <span>
                {resultData?.sessionId || matchedSession
                  ? `Quay lại Phòng học Video Buổi ${targetSession.sessionOrder}`
                  : 'Quay lại Không gian Lớp học'}
              </span>
            </button>
            <span className="text-xs text-muted dark:text-muted-dark">
              Kết quả chấm điểm trắc nghiệm tự động
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            {isFinalExam && submission.passed ? (
              <span className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                <ShieldCheck className="w-3.5 h-3.5 text-brand" />
                <span>Đã hoàn thành Kỳ thi Cuối khóa — Đã khóa thi lại</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() =>
                  navigate(`/app/exams/${resolvedFinalExamId}/proctored`)
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-ink dark:bg-white/10 text-white text-xs font-bold hover:opacity-90 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-brand" />
                <span>Thi Cuối Khóa (Có Camera Giám Sát)</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="max-w-[1240px] mx-auto px-6 pt-8 space-y-6">
        {/* ====================================================================
            KHỐI 1: TỔNG KẾT ĐIỂM SỐ TỨC THÌ & MỞ KHÓA QUYỀN LỢI HỌC VIÊN
           ==================================================================== */}
        <section
          aria-label="Tổng kết điểm số và mở khóa hoàn thành buổi học"
          className="rounded-2xl bg-white dark:bg-surface-dark border-2 border-brand p-6 sm:p-8 shadow-[0_1px_3px_rgba(15,23,42,0.03)] space-y-5"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="flex items-start gap-4">
              <CompetencyVerifiedShield className="w-16 h-16 shrink-0" />
              <div className="space-y-2">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                  <CheckCircle2 className="w-4 h-4 text-brand" />
                  <span>
                    {!submission.passed
                      ? `Chưa đạt (${submission.scoreOutOf10.toFixed(1)}/10) — xem gợi ý ôn tập và làm lại nhé.`
                      : isFinalExam
                      ? 'Chúc mừng! Bạn đã tốt nghiệp — chứng chỉ đã được mở khóa.'
                      : `Hoàn thành buổi ${targetSession.sessionOrder}.`}
                  </span>
                </div>

                <h1 className="text-2xl sm:text-3xl font-bold text-ink dark:text-ink-dark">
                  Kết quả:{' '}
                  <span className="tabular-nums text-brand">
                    {submission.correctCount}/{submission.totalQuestions} câu —{' '}
                    {submission.scoreOutOf10.toFixed(1)} điểm
                  </span>
                </h1>

              </div>
            </div>

            <div className="flex flex-col sm:flex-row lg:flex-col gap-2.5 shrink-0">
              {isFinalExam && submission.passed ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setStudentSidebarTab('CERTIFICATES_ORDERS');
                      navigate('/app/certificates');
                    }}
                    className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card cursor-pointer whitespace-nowrap"
                  >
                    <Award className="w-4 h-4" />
                    <span>Xem Bằng Tốt Nghiệp Trong Góc Học Tập</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStudentSidebarTab('MOCK_INTERVIEW');
                      navigate('/app/mock-interview');
                    }}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold cursor-pointer whitespace-nowrap"
                  >
                    <Mic className="w-3.5 h-3.5 text-brand" />
                    <span>Luyện Phỏng Vấn AI</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStudentSidebarTab('PROFILE_CV');
                      navigate('/app/profile-cv');
                    }}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <FileText className="w-3.5 h-3.5 text-brand" />
                    <span>Mở Hồ Sơ Của Tôi Để Cập Nhật CV</span>
                  </button>
                </>
              ) : isFinalExam ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/app/exams/${resolvedFinalExamId}/proctored`)
                    }
                    className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card cursor-pointer whitespace-nowrap"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Thi Lại Kỳ Thi Cuối Khóa</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/app/cohorts/${targetSession.cohortId}`)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <span>Quay Lại Lộ Trình Lớp Học</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => navigate(`/app/cohorts/${targetSession.cohortId}`)}
                    className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card cursor-pointer whitespace-nowrap"
                  >
                    <Award className="w-4 h-4" />
                    <span>Xem Lộ Trình Lớp Đã Mở Khóa</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/app/assessments/${assessmentId}`)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <span>
                      Làm lại bài trắc nghiệm
                      {submission.totalQuestions || questions.length
                        ? ` (${submission.totalQuestions || questions.length} câu)`
                        : ''}{' '}
                      để đạt điểm tối đa
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </section>

        {/* ====================================================================
            KHỐI 2: CHỈ DẪN ÔN TẬP THÔNG MINH CHO CÂU TRẮC NGHIỆM CHỌN SAI
           ==================================================================== */}
        {wrongQuestions.length > 0 && (
          <section
            aria-label="Chỉ dẫn ôn tập thông minh cho câu chọn sai"
            className="rounded-2xl bg-amber-500/10 border-2 border-warning/60 p-6 space-y-4"
          >
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-2 max-w-3xl">
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-amber-500/20 text-warning-strong dark:text-amber-300 text-xs font-bold">
                  <AlertTriangle className="w-4 h-4 text-warning" />
                  <span>
                    GỢI Ý ÔN TẬP CHO CÂU CHỌN SAI ({wrongQuestions.length} CÂU)
                  </span>
                </div>

                <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark leading-snug">
                  Câu {wrongQuestions[0].number}: bạn chọn chưa đúng. Đáp án đúng là{' '}
                  <span className="text-brand-hover dark:text-brand-bright">
                    Đáp án {String.fromCharCode(65 + wrongQuestions[0].correctIndex)}
                  </span>
                  .
                </h2>

                <p className="text-xs text-muted dark:text-muted-dark leading-relaxed">
                  <strong>Giải thích dễ hiểu:</strong> {wrongQuestions[0].explanation}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      `/app/cohorts/${targetSession.cohortId}/sessions/${targetSession.id}?t=${wrongQuestions[0].reviewJumpSec || 0}`
                    )
                  }
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Xem lại bài giảng tại mốc {formatTimestamp(wrongQuestions[0].reviewJumpSec || 0)}</span>
                </button>
              </div>
            </div>
          </section>
        )}

        {/* ====================================================================
            KHỐI 3: CHI TIẾT ĐÁP ÁN TRẮC NGHIỆM (A, B, C, D) & CẬP NHẬT ĐIỂM KỸ NĂNG
           ==================================================================== */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Cột Trái 8 phần: Chi tiết đáp án từng câu trắc nghiệm A, B, C, D */}
          <section className="lg:col-span-8 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                  Chi tiết đáp án từng câu ({questions.length} câu)
                </h2>
              </div>
            </div>

            <div className="space-y-3.5">
              {questions.map((q) => {
                const userChoiceIdx = submission.selectedAnswers[q.number];
                const isCorrect = userChoiceIdx === q.correctIndex;
                const userLetter =
                  userChoiceIdx !== undefined ? String.fromCharCode(65 + userChoiceIdx) : 'Chưa chọn';
                const correctLetter = String.fromCharCode(65 + q.correctIndex);

                return (
                  <article
                    key={q.number}
                    className={`p-4 rounded-xl border space-y-2.5 ${
                      isCorrect
                        ? 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark'
                        : 'bg-amber-500/5 border-warning/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="tabular-nums font-bold px-2.5 py-0.5 rounded bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card">
                          Câu {q.number}
                        </span>
                        <span className="text-muted dark:text-muted-dark font-medium">
                          Kỹ năng: {q.skillName}
                        </span>
                      </div>

                      {isCorrect ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold">
                          <CheckCircle2 className="w-3.5 h-3.5 text-brand" />
                          Chọn đúng (Đáp án {correctLetter})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-amber-500/20 text-warning-strong dark:text-amber-300 font-bold">
                          <AlertTriangle className="w-3.5 h-3.5 text-warning" />
                          Chọn sai · Cần ôn lại mốc {formatTimestamp(q.reviewJumpSec || 0)}
                        </span>
                      )}
                    </div>

                    <h3 className="text-sm font-bold text-ink dark:text-ink-dark leading-snug">
                      {stripLeadingQuestionLabel(q.prompt)}
                    </h3>

                    <div className="text-xs space-y-1 pt-1">
                      <div>
                        <span className="text-muted dark:text-muted-dark">Đáp án bạn chọn: </span>
                        <span
                          className={`font-semibold ${
                            isCorrect
                              ? 'text-brand-hover dark:text-brand-bright'
                              : 'text-danger'
                          }`}
                        >
                          {userChoiceIdx !== undefined
                            ? `${userLetter}. ${q.options[userChoiceIdx]}`
                            : 'Chưa chọn đáp án'}
                        </span>
                      </div>
                      {!isCorrect && (
                        <div>
                          <span className="text-muted dark:text-muted-dark">Đáp án đúng: </span>
                          <span className="font-semibold text-brand-hover dark:text-brand-bright">
                            {correctLetter}. {q.options[q.correctIndex]}
                          </span>
                        </div>
                      )}
                    </div>

                    <p className="text-xs text-muted dark:text-muted-dark bg-white dark:bg-surface-dark p-3 rounded-lg border border-line dark:border-line-dark leading-relaxed">
                      <strong>Giải thích dễ hiểu:</strong> {q.explanation}
                    </p>

                    {!isCorrect && (
                      <div className="pt-1 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              `/app/cohorts/${targetSession.cohortId}/sessions/${targetSession.id}?t=${q.reviewJumpSec || 0}`
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          <span>Xem lại bài giảng tại mốc {formatTimestamp(q.reviewJumpSec || 0)}</span>
                        </button>
                        <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs font-semibold">
                          <FileText className="w-3.5 h-3.5 text-brand" />
                          <span>{q.slideLabel}</span>
                        </span>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>

          {/* Cột Phải 4 phần: Tự động cập nhật Điểm Kỹ Năng vào Bản đồ kỹ năng */}
          <section className="lg:col-span-4 space-y-6 lg:sticky lg:top-24">
            <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Compass className="w-5 h-5 text-brand" />
                  <h2 className="text-base font-bold text-ink dark:text-ink-dark">
                    Điểm Kỹ Năng Vừa Được Cập Nhật
                  </h2>
                </div>
              </div>

              <p className="text-xs text-muted dark:text-muted-dark leading-relaxed">
                Điểm đã được cộng vào <strong>Bản đồ kỹ năng</strong> của bạn:
              </p>

              <div className="space-y-3">
                {submission.updatedSkills.map((sk) => (
                  <div
                    key={sk.code}
                    className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                        {sk.code}
                      </span>
                      <span className="tabular-nums font-bold text-brand">
                        {sk.previousScore} ➔ {sk.newScore}/100 ({sk.delta})
                      </span>
                    </div>
                    <div className="text-xs font-bold text-ink dark:text-ink-dark">
                      {sk.name}
                    </div>
                    <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-brand rounded-full transition-all"
                        style={{ width: `${sk.newScore}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  setStudentSidebarTab('SKILL_MAP');
                  navigate('/app/progress');
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold hover:opacity-90 cursor-pointer"
              >
                Xem Bản Đồ Kỹ Năng Của Bạn
              </button>
            </div>

            <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
              <div className="flex items-center gap-2.5">
                <BookOpen className="w-5 h-5 text-brand" />
                <h3 className="text-base font-bold text-ink dark:text-ink-dark">
                  Bước Tiếp Theo Trên Lộ Trình Học
                </h3>
              </div>
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => navigate(`/app/cohorts/${targetSession.cohortId}`)}
                  className="w-full py-2.5 px-4 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Quay lại Lộ trình Lớp học</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/app/exams/${resolvedFinalExamId}/proctored`)}
                  className="w-full py-2.5 px-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Thi Cuối Khóa Trắc Nghiệm (Camera Giám Sát)</span>
                  <ArrowRight className="w-3.5 h-3.5 text-brand" />
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
