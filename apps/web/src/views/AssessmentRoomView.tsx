import React, { useState, useEffect } from 'react';
import {
  Clock,
  CheckCircle2,
  Send,
  ArrowLeft,
  ArrowRight,
  Award,
  Lock,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { assessmentApi, StudentSafePromptConfigItem } from '../services/assessment.api';
import { useAsyncQuery } from '../hooks/useAsyncData';
import { stripLeadingQuestionLabel } from '../utils/questionText';

const FALLBACK_SINGLE_QUESTION: StudentSafePromptConfigItem = {
  number: 1,
  scenarioTag: 'Câu 1 · Tình huống thực tế',
  prompt: 'Đang tải đề kiểm tra trắc nghiệm...',
  options: ['Phương án A', 'Phương án B', 'Phương án C', 'Phương án D'],
  skillCode: 'GENERAL',
  skillName: 'Kiến thức trọng tâm buổi học',
  slideLabel: 'Slide bài giảng',
};

export const AssessmentRoomView: React.FC<{ assessmentId: string }> = ({ assessmentId }) => {
  const {
    sessions,
    refreshEnrollments,
    refreshCertificates,
    setInterviewCredits,
    navigate,
  } = useAcademy();

  const isFinalExamFallback =
    assessmentId.toLowerCase().includes('final') ||
    assessmentId.toLowerCase().includes('exam');

  const { data: assessmentPayload, isLoading: isAssessmentLoading, error: assessmentError } =
    useAsyncQuery(
      () => assessmentApi.getAssessmentForStudent(assessmentId),
      {
        assessmentId,
        isFinalExam: isFinalExamFallback,
        title: 'Đang tải đề kiểm tra trắc nghiệm...',
        questionCount: 0,
        timeLimitMinutes: 15,
        isRetakeLocked: false,
        promptConfig: [],
      },
      [assessmentId]
    );

  const isFinalExam = assessmentPayload.isFinalExam;
  const questions = assessmentPayload.promptConfig;

  const normalizedSessionId =
    assessmentPayload.sessionId || assessmentId.replace(/^quiz-/, '');
  const session = sessions.find(
    (s) => s.id === normalizedSessionId || s.assessmentId === assessmentId
  );

  const [currentIdx, setCurrentIdx] = useState<number>(0);

  // Selected option index (0=A, 1=B, 2=C, 3=D) per question number — starts empty so student genuinely answers
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});

  const [remainingSeconds, setRemainingSeconds] = useState<number>(15 * 60);
  const [autoSaveText, setAutoSaveText] = useState<string>('Tự động lưu khi bạn chọn đáp án');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (assessmentPayload.timeLimitMinutes > 0) {
      setRemainingSeconds(assessmentPayload.timeLimitMinutes * 60);
    }
  }, [assessmentPayload.timeLimitMinutes]);

  useEffect(() => {
    // Chờ dữ liệu đề thi tải xong rồi mới quyết định có mở attempt mới hay không —
    // tránh tạo attempt dựa trên giá trị fallback `isRetakeLocked = false` trong khi
    // giá trị thực từ server (đề đã khoá do hết lượt làm bài) chưa kịp phản hồi.
    if (!assessmentId || isAssessmentLoading || assessmentPayload.isRetakeLocked) return;
    void assessmentApi.startAssessmentAttempt(assessmentId).catch(() => undefined);
  }, [assessmentId, isAssessmentLoading, assessmentPayload.isRetakeLocked]);

  useEffect(() => {
    // Không đếm ngược khi đề đang tải hoặc đã bị khoá (hết lượt làm bài) — học viên
    // không còn khả năng nộp bài nên đồng hồ chạy chỉ gây hiểu nhầm.
    if (isAssessmentLoading || assessmentPayload.isRetakeLocked) return;
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isAssessmentLoading, assessmentPayload.isRetakeLocked]);

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60)
      .toString()
      .padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const handleSelectOption = (questionNumber: number, optionIndex: number) => {
    setSelectedAnswers((prev) => ({
      ...prev,
      [questionNumber]: optionIndex,
    }));
    const letter = String.fromCharCode(65 + optionIndex);
    setAutoSaveText(`Đã tự động lưu đáp án ${letter} cho Câu ${questionNumber}`);
  };

  const handleSubmitInstantMcq = async () => {
    if (isSubmitting || questions.length === 0) return;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const result = await assessmentApi.submitAssessmentAttempt(
        assessmentId,
        selectedAnswers
      );

      if (typeof result.updatedInterviewCredits === 'number') {
        setInterviewCredits(result.updatedInterviewCredits);
      }

      await Promise.all([refreshEnrollments(), refreshCertificates()]);
      navigate(`/app/assessments/${assessmentId}/results`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Không thể nộp bài kiểm tra lúc này.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isAssessmentLoading && questions.length === 0) {
    return (
      <div className="max-w-xl mx-auto px-6 py-20 text-center space-y-3">
        <div className="w-8 h-8 rounded-full border-2 border-brand border-t-transparent animate-spin mx-auto" />
        <p className="text-sm font-semibold text-ink dark:text-ink-dark">
          Đang tải đề kiểm tra...
        </p>
      </div>
    );
  }

  if (assessmentError && questions.length === 0) {
    return (
      <div className="max-w-xl mx-auto px-6 py-16 text-center space-y-4">
        <h1 className="text-lg font-bold text-ink dark:text-ink-dark">
          {assessmentError}
        </h1>
        <button
          type="button"
          onClick={() => navigate('/app')}
          className="px-5 py-2.5 rounded-xl bg-brand text-white text-xs font-semibold cursor-pointer"
        >
          Quay lại Góc học tập
        </button>
      </div>
    );
  }

  const currentQuestion = questions[currentIdx] ?? FALLBACK_SINGLE_QUESTION;
  const answeredCount = Object.keys(selectedAnswers).length;
  const isLockedFinalRetake = isFinalExam && assessmentPayload.isRetakeLocked;

  return (
    <div className="min-h-screen bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark pb-24">
      {/* Sticky Top Header Bar */}
      <div className="bg-white dark:bg-surface-dark border-b border-line dark:border-line-dark px-6 py-3.5 sticky top-0 z-30">
        <div className="max-w-[1280px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() =>
                session
                  ? navigate(`/app/cohorts/${session.cohortId}/sessions/${session.id}`)
                  : navigate('/app')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-brand" />
              <span>Quay lại bài giảng</span>
            </button>

            <div className="min-w-0">
              <div className="text-[11px] font-bold text-brand">
                {isFinalExam
                  ? `Thi tốt nghiệp cuối khóa · ${questions.length} câu trắc nghiệm`
                  : `Kiểm tra mở khóa buổi ${session?.sessionOrder || ''} · ${questions.length} câu trắc nghiệm`}
              </div>
              <h1 className="text-sm sm:text-base font-bold truncate">
                {assessmentPayload.title ||
                  (isFinalExam
                    ? 'Đánh Giá Tổng Kết Toàn Khóa'
                    : `Kiểm tra nhanh kiến thức: ${session?.title || ''}`)}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <span className="inline-flex items-center gap-1.5 text-xs text-brand-hover dark:text-brand-bright font-medium">
              <CheckCircle2 className="w-3.5 h-3.5 text-brand" />
              <span>{autoSaveText}</span>
            </span>

            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark tabular-nums text-xs font-bold text-ink dark:text-ink-dark">
              <Clock className="w-3.5 h-3.5 text-brand" />
              <span>Thời gian còn lại: {formatTimer(remainingSeconds)}</span>
            </span>

            {!isLockedFinalRetake && (
              <button
                type="button"
                onClick={handleSubmitInstantMcq}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isSubmitting ? 'Đang chấm điểm...' : 'Nộp bài'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      {isLockedFinalRetake ? (
        <div className="max-w-3xl mx-auto px-6 pt-12">
          <div className="rounded-2xl bg-white dark:bg-surface-dark border-2 border-brand p-8 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-brand-soft dark:bg-brand-soft-dark text-brand-hover dark:text-brand-bright flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold">
              Bạn đã hoàn thành kỳ thi tốt nghiệp cuối khóa &amp; Nhận Chứng chỉ
            </h2>
            <p className="text-xs sm:text-sm text-muted dark:text-muted-dark max-w-xl mx-auto leading-relaxed">
              Bài thi cuối khóa đã khóa sau khi bạn vượt qua.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => navigate(`/app/assessments/${assessmentId}/results`)}
                className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold cursor-pointer"
              >
                Xem bảng điểm &amp; Chứng chỉ của bạn
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="max-w-[1280px] mx-auto px-6 pt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Question Navigator */}
          <aside className="lg:col-span-3 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-5 space-y-4 lg:sticky lg:top-20">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold text-muted dark:text-muted-dark">
                Danh sách {questions.length} câu hỏi
              </h2>
              <span className="tabular-nums text-xs font-bold text-brand">
                {answeredCount}/{questions.length} đã chọn
              </span>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {questions.map((q, idx) => {
                const isCurrent = idx === currentIdx;
                const hasChosen = selectedAnswers[q.number] !== undefined;
                return (
                  <button
                    key={q.number}
                    type="button"
                    onClick={() => setCurrentIdx(idx)}
                    className={`py-2.5 rounded-xl tabular-nums text-xs font-bold border transition-all cursor-pointer ${
                      isCurrent
                        ? 'bg-ink dark:bg-white text-white dark:text-ink border-brand ring-2 ring-brand/30'
                        : hasChosen
                        ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright border-brand'
                        : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark'
                    }`}
                  >
                    {q.number}
                  </button>
                );
              })}
            </div>

            <div className="pt-3 border-t border-line dark:border-line-dark space-y-2 text-[11px] text-muted dark:text-muted-dark">
              <div className="font-semibold text-ink dark:text-ink-dark">
                Hình thức làm bài thống nhất:
              </div>
              <p>
                • Chọn 1 đáp án đúng cho mỗi câu.
              </p>
              <p>
                • Chấm điểm tự động ngay lập tức khi bạn bấm Nộp bài.
              </p>
              <p>
                • Đạt từ <strong>7.0/10</strong> trở lên sẽ mở khóa hoàn thành buổi học.
              </p>
            </div>
          </aside>

          {/* Right Question Workspace */}
          <div className="lg:col-span-9 space-y-6">
            {submitError && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/40 text-xs font-semibold text-rose-600 dark:text-rose-300">
                {submitError}
              </div>
            )}
            <article className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 sm:p-8 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-line dark:border-line-dark">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright tabular-nums text-xs font-bold">
                  <Award className="w-3.5 h-3.5 text-brand" />
                  <span>{currentQuestion.scenarioTag}</span>
                </span>
                <span className="text-xs font-semibold text-muted dark:text-muted-dark">
                  Kỹ năng đánh giá: {currentQuestion.skillName}
                </span>
              </div>

              <h2 className="text-base sm:text-xl font-bold text-ink dark:text-ink-dark leading-snug">
                Câu {currentQuestion.number}: {stripLeadingQuestionLabel(currentQuestion.prompt)}
              </h2>

              {/* 4 Radio Options A, B, C, D */}
              <div className="space-y-3">
                {currentQuestion.options.map((opt, optIdx) => {
                  const chosen = selectedAnswers[currentQuestion.number] === optIdx;
                  const letter = String.fromCharCode(65 + optIdx);
                  return (
                    <button
                      key={optIdx}
                      type="button"
                      onClick={() => handleSelectOption(currentQuestion.number, optIdx)}
                      className={`w-full text-left p-4 rounded-xl border transition-all flex items-start gap-3.5 cursor-pointer ${
                        chosen
                          ? 'bg-brand-soft/60 dark:bg-brand-soft-dark border-2 border-brand text-ink dark:text-white font-semibold'
                          : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark hover:border-brand'
                      }`}
                    >
                      <span
                        className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs tabular-nums font-bold shrink-0 mt-0.5 ${
                          chosen
                            ? 'bg-brand text-white'
                            : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card'
                        }`}
                      >
                        {letter}
                      </span>
                      <span className="text-xs sm:text-sm leading-relaxed">{opt}</span>
                    </button>
                  );
                })}
              </div>

              {/* Bottom Navigation */}
              <div className="pt-5 border-t border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={currentIdx === 0}
                  onClick={() => setCurrentIdx((prev) => Math.max(0, prev - 1))}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs font-semibold disabled:opacity-40 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Câu trước</span>
                </button>

                <div className="flex items-center gap-3">
                  {currentIdx < questions.length - 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setCurrentIdx((prev) => Math.min(questions.length - 1, prev + 1))
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold cursor-pointer"
                    >
                      <span>Câu tiếp theo</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleSubmitInstantMcq}
                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                    <span>Nộp bài &amp; Xem kết quả ngay</span>
                  </button>
                </div>
              </div>
            </article>
          </div>
        </div>
      )}
    </div>
  );
};
