import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  CheckCircle2,
  FileText,
  Download,
  Search,
  Send,
  Sparkles,
  ArrowLeft,
  Award,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { formatTimestamp, formatCleanSummaryText } from '../utils/academyLogic';
import { AiTutorCompanionSticker } from '../components/BotanicalStickers';
import { FormattedChatMessage } from '../components/FormattedChatMessage';
import {
  SessionVideoPlayer,
  type VideoChapterItem,
} from '../components/SessionVideoPlayer';
import { studentLearningApi } from '../services/learning.api';
import { useAsyncQuery } from '../hooks/useAsyncData';
import type { ClassSession } from '../types/domain';

interface TranscriptLine {
  id?: string;
  sec: number;
  startSec?: number;
  endSec?: number;
  timeLabel: string;
  rangeLabel?: string;
  speaker: string;
  text: string;
  slidePage?: number | null;
}

interface AiTutorMessage {
  id: string;
  sender: 'STUDENT' | 'AI_TUTOR';
  text: string;
  citations?: {
    label: string;
    jumpSec?: number;
    startSec?: number;
    endSec?: number;
    sourceType?: string;
    slideLabel?: string;
  }[];
}

export const SessionVideoRoomView: React.FC<{
  cohortId: string;
  sessionId: string;
}> = ({ cohortId, sessionId }) => {
  const {
    cohorts,
    sessions,
    materials,
    discussions,
    enrolledCohortIds,
    role,
    currentUser,
    updateWatchSec,
    navigate,
  } = useAcademy();

  const lastSyncedSecRef = useRef<number>(0);

  const cohort =
    cohorts.find(
      (c) => String(c.id) === String(cohortId) || c.code.toLowerCase() === cohortId.toLowerCase()
    ) ?? {
      id: cohortId,
      courseId: '',
      code: cohortId,
      name: '',
      mode: 'HYBRID' as const,
      startDate: '',
      endDate: '',
      scheduleLabel: '',
      scheduleSlots: [],
      tuitionVnd: 0,
      capacity: 0,
      enrolledCount: 0,
      seatsRemaining: 0,
      status: 'UPCOMING' as const,
      staff: [],
    };

  const fallbackSession: ClassSession =
    sessions.find((s) => String(s.id) === String(sessionId)) ?? {
      id: sessionId,
      cohortId: cohort.id,
      sessionOrder: 1,
      title: 'Đang tải buổi học...',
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

  const {
    data: sessionDetail,
    isLoading: isSessionLoading,
    hasSettled: hasSessionSettled,
    error: sessionError,
    errorStatus: sessionErrorStatus,
    errorCode: sessionErrorCode,
    refetch: refetchSession,
  } = useAsyncQuery(
    () => studentLearningApi.getSessionDetail(cohortId, sessionId),
    {
      session: fallbackSession,
      videoUrl: '',
      transcript: [],
      attachments: [],
      quizSummary: {
        assessmentId: `quiz-${fallbackSession.id}`,
        questionCount: 10,
        passingScoreOutOf10: 7.0,
        isCompleted: fallbackSession.isCompleted,
        bestScorePercent: fallbackSession.quizScore,
      },
      discussions: [],
      isPlaceholder: true,
    } as {
      session: typeof fallbackSession;
      videoUrl: string;
      playbackType?: 'MP4' | 'HLS' | 'NONE';
      storageKey?: string;
      chapters?: { sec: number; timeLabel: string; title: string; slideRange: string }[];
      aiChatHistory?: {
        id: string;
        role: 'AI' | 'USER';
        content: string;
        citations?: {
          label: string;
          jumpSec?: number;
          startSec?: number;
          endSec?: number;
          sourceType?: string;
          slideLabel: string;
        }[];
      }[];
      accessDenied?: boolean;
      isPlaceholder?: boolean;
      transcript: TranscriptLine[];
      attachments: typeof materials;
      quizSummary: {
        assessmentId: string;
        questionCount: number;
        passingScoreOutOf10: number;
        isCompleted: boolean;
        bestScorePercent?: number | null;
      };
      discussions: typeof discussions;
    },
    [cohortId, sessionId, role, currentUser?.id]
  );

  const session = sessionDetail.session ?? fallbackSession;
  const quizAssessmentId =
    sessionDetail.quizSummary?.assessmentId ||
    session.assessmentId ||
    `quiz-${session.id}`;
  const videoUrl = sessionDetail.videoUrl || '';
  const rawTranscriptLines = sessionDetail.transcript ?? [];
  const sessionAttachments = sessionDetail.attachments ?? [];
  const quizQuestionCount =
    sessionDetail.quizSummary?.questionCount || session.quizQuestions.length || 4;

  const { data: sessionDiscussions, refetch: refetchDiscussions } = useAsyncQuery(
    () => studentLearningApi.getSessionDiscussions(session.id),
    sessionDetail.discussions ?? [],
    [session.id]
  );

  const rawEffectiveDiscussions =
    sessionDiscussions ?? sessionDetail.discussions ?? [];

  const querySeekSec = (() => {
    if (typeof window === 'undefined') return null;
    const tParam = new URLSearchParams(window.location.search).get('t');
    if (!tParam) return null;
    const parsed = Number(tParam);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
  })();

  const initialResumeSec =
    querySeekSec !== null ? querySeekSec : Math.max(0, session.lastPositionSec || 0);

  const [currentSec, setCurrentSec] = useState<number>(initialResumeSec);
  const [actualVideoDurationSec, setActualVideoDurationSec] = useState<number>(0);
  const [seekRequest, setSeekRequest] = useState<{
    sec: number;
    label?: string;
    nonce: number;
  } | null>(null);

  const effectiveMaxDurationSec =
    actualVideoDurationSec > 0
      ? actualVideoDurationSec
      : Math.max(1, session.durationSeconds || 600);

  const rawMaxPointSec = Math.max(
    ...rawTranscriptLines.map((l) => l.endSec ?? l.sec ?? 0),
    ...(sessionDetail.chapters ?? []).map((c) => c.sec || 0),
    1
  );

  const roundTenth = (val: number): number => Math.round(Math.max(0, val) * 10) / 10;

  const scaleTimestampToActualDuration = (
    rawSec: number,
    index?: number,
    totalItems?: number
  ): number => {
    const cleanRaw = roundTenth(rawSec || 0);
    // Giữ nguyên mốc thời gian thật từ Whisper / VTT; chỉ co giãn tuyến tính khi mốc lớn vượt quá thời lượng video thực > 2 giây
    if (actualVideoDurationSec <= 0 || rawMaxPointSec <= actualVideoDurationSec + 2) {
      return actualVideoDurationSec > 0
        ? Math.min(actualVideoDurationSec, cleanRaw)
        : cleanRaw;
    }
    const maxPlayableSec = Math.max(0, actualVideoDurationSec - 0.2);
    if (maxPlayableSec <= 0) {
      return 0;
    }
    // Khi có đủ chỉ mục (>= 2 mốc) và video đủ dài để giãn đều từng mốc tối thiểu 1 giây,
    // ưu tiên phân bố đều theo chỉ mục thay vì tỉ lệ thuần theo giá trị thô: tránh dồn hầu hết
    // phụ đề/chương vào một khoảng hẹp khi mốc thời gian thô phân bố không đều (cụm đầu, khoảng trống lớn...).
    if (
      typeof index === 'number' &&
      typeof totalItems === 'number' &&
      totalItems > 1 &&
      maxPlayableSec >= totalItems - 1
    ) {
      return Math.min(
        maxPlayableSec,
        roundTenth((index / (totalItems - 1)) * maxPlayableSec)
      );
    }
    return Math.min(
      maxPlayableSec,
      roundTenth((cleanRaw / rawMaxPointSec) * maxPlayableSec)
    );
  };

  const scaleArbitrarySec = (rawSec: number): number => {
    return scaleTimestampToActualDuration(rawSec);
  };

  const transcriptLines: TranscriptLine[] = rawTranscriptLines.map((line, idx, arr) => {
    const rawStart = line.startSec ?? line.sec ?? 0;
    const scaledSec = scaleTimestampToActualDuration(rawStart, idx, arr.length);
    const nextLine = arr[idx + 1];
    const nextRawStart = nextLine ? (nextLine.startSec ?? nextLine.sec ?? rawStart + 3) : rawStart + 5;
    const fallbackEndRaw =
      line.endSec != null && line.endSec > rawStart
        ? line.endSec
        : Math.max(rawStart + 1.2, nextRawStart);
    const scaledEndSec = Math.max(roundTenth(scaledSec + 0.6), scaleArbitrarySec(fallbackEndRaw));
    const startFmt = formatTimestamp(scaledSec);
    const endFmt = formatTimestamp(scaledEndSec);
    return {
      ...line,
      sec: scaledSec,
      startSec: scaledSec,
      endSec: scaledEndSec,
      timeLabel: startFmt,
      rangeLabel: scaledEndSec > scaledSec ? `${startFmt} – ${endFmt}` : startFmt,
      slidePage: line.slidePage != null && line.slidePage > 0 ? line.slidePage : null,
    };
  });

  const videoChapters: VideoChapterItem[] =
    sessionDetail.chapters && sessionDetail.chapters.length > 0
      ? sessionDetail.chapters.map((ch, idx, arr) => {
          const startSec = Math.floor(scaleTimestampToActualDuration(ch.sec, idx, arr.length));
          const nextStartSec = arr[idx + 1]
            ? Math.floor(scaleTimestampToActualDuration(arr[idx + 1].sec, idx + 1, arr.length))
            : Math.floor(effectiveMaxDurationSec);
          const timeLabel = formatTimestamp(startSec);
          return {
            id: `chap-api-${idx + 1}`,
            title: ch.title,
            startSec,
            endSec: Math.max(startSec, nextStartSec - 1),
            label: `${timeLabel} · ${ch.slideRange}`,
          };
        })
      : [];

  const effectiveDiscussions = rawEffectiveDiscussions.map((th) => {
    const rawSec = th.videoTimestampSec ?? th.timestampSec ?? 0;
    const scaledSec = scaleArbitrarySec(rawSec);
    return {
      ...th,
      videoTimestampSec: scaledSec,
      timestampSec: scaledSec,
      timestampLabel: formatTimestamp(scaledSec),
    };
  });

  const [leftTab, setLeftTab] = useState<'SUMMARY' | 'TRANSCRIPT' | 'RESOURCES' | 'DISCUSSION'>(
    'SUMMARY'
  );
  const [transcriptSearch, setTranscriptSearch] = useState<string>('');
  const [aiMessages, setAiMessages] = useState<AiTutorMessage[]>([]);
  const [aiInput, setAiInput] = useState<string>('');
  const [seekBanner, setSeekBanner] = useState<string | null>(null);
  const [qaTitle, setQaTitle] = useState<string>('');

  // Cách ly hoàn toàn luồng chat khi học viên chuyển sang buổi học hoặc khóa học khác (chống dính tin nhắn cũ)
  useEffect(() => {
    setAiMessages([]);
    setAiInput('');
  }, [cohortId, sessionId]);

  useEffect(() => {
    if (sessionDetail.isPlaceholder) return;
    const history = sessionDetail.aiChatHistory ?? [];
    setAiMessages(
      history.map((m) => ({
        id: m.id,
        sender: m.role === 'USER' ? 'STUDENT' : 'AI_TUTOR',
        text: m.content,
        citations: m.citations,
      }))
    );
  }, [cohortId, sessionId, sessionDetail.isPlaceholder, sessionDetail.aiChatHistory]);

  const persistProgress = (sec: number, completed?: boolean, explicitDurSec?: number) => {
    const rounded = Math.max(0, Math.floor(sec));
    const effectiveDur =
      explicitDurSec && explicitDurSec > 0
        ? Math.round(explicitDurSec)
        : actualVideoDurationSec > 0
        ? Math.round(actualVideoDurationSec)
        : undefined;
    lastSyncedSecRef.current = rounded;
    if (completed !== undefined) {
      void studentLearningApi.updateVideoProgress(
        session.id,
        rounded,
        completed,
        effectiveDur
      );
    } else {
      updateWatchSec(session.id, rounded, effectiveDur);
    }
  };

  const handleJumpToSecond = async (sec: number, labelInfo?: string) => {
    const targetSec = scaleArbitrarySec(sec);
    setCurrentSec(targetSec);
    setSeekRequest({ sec: targetSec, label: labelInfo, nonce: Date.now() });
    persistProgress(targetSec);
    setSeekBanner(
      labelInfo
        ? `Đã tua video tới mốc ${formatTimestamp(targetSec)} (${labelInfo})`
        : `Đã tua video tới mốc ${formatTimestamp(targetSec)}`
    );
    setTimeout(() => setSeekBanner(null), 4000);
  };

   const handleSendAiQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiInput.trim()) return;
    const q = aiInput.trim();
    setAiInput('');

    const recentHistory = aiMessages.slice(-4).map((m) => ({
      role: (m.sender === 'STUDENT' ? 'user' : 'assistant') as 'user' | 'assistant',
      content: m.text,
    }));

    const userMsg: AiTutorMessage = {
      id: `u-${Date.now()}`,
      sender: 'STUDENT',
      text: q,
    };
    setAiMessages((prev) => [...prev, userMsg]);

    try {
      const res = await studentLearningApi.askSessionAiTutor(
        session.id,
        q,
        Math.floor(currentSec),
        recentHistory
      );
      const aiReply: AiTutorMessage = {
        id: `a-${Date.now()}`,
        sender: 'AI_TUTOR',
        text: res.answerMd,
        citations: res.citations,
      };

      setAiMessages((prev) => [...prev, aiReply]);
    } catch {
      setAiMessages((prev) => [
        ...prev,
        {
          id: `a-err-${Date.now()}`,
          sender: 'AI_TUTOR',
          text: 'Trợ giảng AI tạm thời chưa phản hồi được câu hỏi này. Bạn vui lòng thử gửi lại sau ít giây nhé.',
        },
      ]);
    }
  };

  const handlePostClassQa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qaTitle.trim()) return;
    const title = qaTitle.trim();
    setQaTitle('');
    try {
      await studentLearningApi.createSessionQuestion(
        session.id,
        title,
        Math.floor(currentSec),
        title
      );
      await refetchDiscussions();
    } catch {
      setQaTitle(title);
    }
  };

  // Khớp phụ đề theo thời gian thực với độ mở sớm tự nhiên 0.35s (lead-in) và cắt ngay khi câu kế tiếp bắt đầu để câu cũ không bao giờ chặn câu mới
  const activeSubtitleLine = (() => {
    if (transcriptLines.length === 0) return null;
    const SUBTITLE_LEAD_IN_SEC = 0.35;
    const SUBTITLE_TAIL_GRACE_SEC = 0.3;

    for (let i = transcriptLines.length - 1; i >= 0; i -= 1) {
      const line = transcriptLines[i]!;
      const lineStart = (line.startSec ?? line.sec) - SUBTITLE_LEAD_IN_SEC;
      const rawEnd = (line.endSec ?? line.sec + 4.5) + SUBTITLE_TAIL_GRACE_SEC;
      const nextLine = transcriptLines[i + 1];
      const nextWindowStart = nextLine
        ? (nextLine.startSec ?? nextLine.sec) - SUBTITLE_LEAD_IN_SEC
        : Number.POSITIVE_INFINITY;
      const lineEnd = Math.max(lineStart + 0.25, Math.min(rawEnd, nextWindowStart));

      if (currentSec >= lineStart && currentSec < lineEnd) {
        return line;
      }
    }
    return null;
  })();

  const filteredTranscript = transcriptLines.filter(
    (line) =>
      !transcriptSearch.trim() ||
      line.text.toLowerCase().includes(transcriptSearch.toLowerCase()) ||
      line.timeLabel.includes(transcriptSearch)
  );

  const hasCohortInContext = enrolledCohortIds.some(
    (id) => String(id) === String(cohort.id) || String(id) === String(cohortId)
  );
  const isPendingInitialLoad =
    isSessionLoading || (!hasSessionSettled && Boolean(sessionDetail.isPlaceholder));
  const isExplicitNotEnrolled =
    Boolean(sessionDetail.accessDenied) ||
    sessionErrorCode === 'NOT_ENROLLED_IN_COHORT' ||
    sessionErrorStatus === 403;
  const hasNonEnrollmentError =
    Boolean(sessionError) && !isExplicitNotEnrolled && Boolean(sessionDetail.isPlaceholder);

  if (isPendingInitialLoad) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-20 text-center space-y-3">
        <div className="w-8 h-8 rounded-full border-2 border-brand border-t-transparent animate-spin mx-auto" />
        <p className="text-sm font-semibold text-ink dark:text-ink-dark">
          Đang tải phòng học video &amp; trợ giảng AI...
        </p>
      </div>
    );
  }

  if (hasNonEnrollmentError) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-16 text-center space-y-5">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 tabular-nums text-xs font-bold">
            KHÔNG THỂ TẢI PHÒNG HỌC VIDEO
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
            Tạm thời không tải được bài giảng đợt {cohort.code || cohortId}
          </h1>
          <p className="text-xs sm:text-sm text-muted dark:text-muted-dark">
            {sessionError}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => void refetchSession()}
            className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Thử tải lại bài giảng
          </button>
          <button
            type="button"
            onClick={() => navigate(`/app/cohorts/${cohort.id || cohortId}`)}
            className="px-4 py-2.5 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Quay lại Không gian lớp học
          </button>
        </div>
      </div>
    );
  }

  const hasBackendAuthorizedSession =
    !sessionError &&
    !sessionDetail.accessDenied &&
    !sessionDetail.isPlaceholder;
  const isEnrolledInCohort =
    role === 'INSTRUCTOR' ||
    role === 'ADMIN' ||
    hasBackendAuthorizedSession ||
    (hasCohortInContext && !isExplicitNotEnrolled);

  if (!isEnrolledInCohort) {
    return (
      <div className="max-w-2xl mx-auto px-6 py-16 text-center space-y-5">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 tabular-nums text-xs font-bold">
            PHÒNG HỌC VIDEO NỘI BỘ · YÊU CẦU GHI DANH
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
            Bạn cần ghi danh vào đợt {cohort.code} để xem bài giảng này
          </h1>
          <p className="text-xs sm:text-sm text-muted dark:text-muted-dark">
            Bài giảng video, lời giảng đồng bộ từng giây và Trợ giảng AI chỉ mở cho học viên chính thức của đợt học.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => navigate(`/checkout/${cohort.code}`)}
            className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Đăng ký đợt học {cohort.code}
          </button>
          <button
            type="button"
            onClick={() => navigate('/courses')}
            className="px-4 py-2.5 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs sm:text-sm font-semibold cursor-pointer"
          >
            Quay lại Danh mục Khóa học
          </button>
        </div>
      </div>
    );
  }

  const cleanSessionTitle = (session.title || '')
    .replace(/^Buổi\s+\d+\s*(?:\([^)]*\))?\s*:\s*/i, '')
    .trim() || session.title;

  const hasSavedVideo = Boolean(videoUrl.trim() || (session.videoR2Key || '').trim());
  const sampleTimestampLabels =
    transcriptLines.length > 0
      ? transcriptLines.slice(0, 3).map((l) => `[${l.timeLabel}]`)
      : ['[00:00]', `[${formatTimestamp(Math.min(2, Math.max(0, effectiveMaxDurationSec - 2)))}]`, `[${formatTimestamp(Math.max(1, effectiveMaxDurationSec - 1))}]`];
  const suggestedAiPrompt = `Tóm tắt trọng tâm bài "${cleanSessionTitle}" và giải thích các ý chính giúp mình với ạ?`;

  if ((session.status === 'SCHEDULED' || !hasSavedVideo) && !videoUrl && session.status !== 'LIVE') {
    const formattedStart = (() => {
      if (!session.scheduledStart) return 'Theo lịch khai giảng của đợt học';
      const d = new Date(session.scheduledStart);
      if (Number.isNaN(d.getTime())) return session.scheduledStart;
      return d.toLocaleString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        timeZone: 'Asia/Ho_Chi_Minh',
      });
    })();

    return (
      <div className="min-h-screen bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark py-16 px-6">
        <div className="max-w-xl mx-auto rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-8 text-center space-y-5 shadow-card">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-muted dark:text-muted-dark text-xs font-semibold">
            Buổi {session.sessionOrder.toString().padStart(2, '0')} · Chưa tới giờ mở lớp / Chưa có video bài giảng
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
            Buổi {session.sessionOrder}: {cleanSessionTitle}
          </h1>
          <p className="text-xs sm:text-sm text-muted dark:text-muted-dark leading-relaxed">
            Buổi học dự kiến diễn ra lúc <strong>{formattedStart}</strong>. Video và bài kiểm tra sẽ mở sau buổi dạy.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => navigate(`/app/cohorts/${cohort.id}`)}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Quay lại Lộ trình lớp {cohort.code}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark pb-24">
      {/* Slim Top Navigation Bar */}
      <div className="h-14 px-6 bg-white dark:bg-surface-dark border-b border-line dark:border-line-dark flex items-center justify-between gap-4 sticky top-0 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate(`/app/cohorts/${cohort.id}`)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold text-ink dark:text-ink-dark cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-brand" />
            <span className="hidden sm:inline">Lớp {cohort.code}</span>
          </button>
          <div className="truncate text-xs sm:text-sm font-bold text-ink dark:text-ink-dark">
            Buổi {session.sessionOrder.toString().padStart(2, '0')}: {cleanSessionTitle}
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {session.status === 'LIVE' && (
            <button
              type="button"
              onClick={() => navigate(`/live/${session.id}`)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-danger hover:bg-red-600 text-white text-xs font-bold cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Vào Phòng Live</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate(`/app/assessments/${quizAssessmentId}`)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
          >
            <Award className="w-3.5 h-3.5" />
            <span>Làm bài kiểm tra</span>
          </button>
        </div>
      </div>

      {/* Main 2-Column Workspace (Left 70% = 8 cols | Right 30% = 4 cols) */}
      <div className="max-w-[1400px] mx-auto px-6 pt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* CỘT TRÁI (70% CHIỀU RỘNG) — TRÌNH PHÁT VIDEO TÁI SỬ DỤNG & MỞ KHÓA BUỔI HỌC */}
        <div className="lg:col-span-8 space-y-6">
          {seekBanner && (
            <div className="px-4 py-2.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark border border-brand/50 text-brand-strong dark:text-brand-bright text-xs font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-brand shrink-0" />
              <span>{seekBanner}</span>
            </div>
          )}

          <SessionVideoPlayer
            src={videoUrl}
            title={session.title}
            initialPositionSec={initialResumeSec}
            seekRequest={seekRequest}
            watermarkText={`${currentUser?.email || currentUser?.fullName || 'Học viên'} · Học viên ${cohort.code}`}
            chapters={videoChapters}
            activeSubtitle={
              activeSubtitleLine
                ? {
                    timeLabel: activeSubtitleLine.timeLabel,
                    speaker: activeSubtitleLine.speaker,
                    text: activeSubtitleLine.text,
                  }
                : null
            }
            onDurationChange={(dur) => {
              if (dur > 0) {
                setActualVideoDurationSec(dur);
                if (Math.abs((session.durationSeconds || 0) - dur) >= 2) {
                  persistProgress(currentSec, undefined, dur);
                }
              }
            }}
            onTimeUpdate={(sec, dur) => {
              setCurrentSec(sec);
              if (dur > 0 && dur !== actualVideoDurationSec) {
                setActualVideoDurationSec(dur);
              }
              if (Math.abs(sec - lastSyncedSecRef.current) >= 5) {
                persistProgress(sec, undefined, dur > 0 ? dur : undefined);
              }
            }}
            onPauseSave={(sec, dur) => {
              if (sec > 0 && sec !== lastSyncedSecRef.current) {
                persistProgress(sec, undefined, dur > 0 ? dur : undefined);
              }
            }}
            onEnded={(dur) => {
              const endPos = dur > 0 ? dur : Math.max(currentSec, actualVideoDurationSec);
              persistProgress(endPos, undefined, dur > 0 ? dur : undefined);
            }}
            onJumpChapter={(sec, labelTitle) => {
              setCurrentSec(sec);
              persistProgress(sec);
              setSeekBanner(`Đã tua video tới mốc ${formatTimestamp(sec)} (${labelTitle})`);
              setTimeout(() => setSeekBanner(null), 4000);
            }}
          />

          {/* Thanh mở khóa buổi học (gọn, một dòng) */}
          <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  session.isCompleted ? 'bg-brand/10 text-brand' : 'bg-amber-500/10 text-warning'
                }`}
              >
                {session.isCompleted ? (
                  <CheckCircle2 className="w-5 h-5" />
                ) : (
                  <Award className="w-5 h-5" />
                )}
              </div>
              <div className="min-w-0">
                {session.isCompleted ? (
                  <>
                    <div className="text-sm font-bold text-ink dark:text-ink-dark">
                      Đã hoàn thành buổi học
                    </div>
                    <div className="text-xs text-muted dark:text-muted-dark">
                      Điểm kiểm tra {((session.quizScore ?? 100) / 10).toFixed(1)}/10
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-sm font-bold text-ink dark:text-ink-dark">
                      Làm bài kiểm tra để hoàn tất Buổi {session.sessionOrder}
                    </div>
                    <div className="text-xs text-muted dark:text-muted-dark">
                      {quizQuestionCount} câu trắc nghiệm · cần đạt ≥{' '}
                      {Math.round((sessionDetail.quizSummary?.passingScoreOutOf10 ?? 7) * 10)}%
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {session.isCompleted ? (
                <>
                  <button
                    type="button"
                    onClick={() => navigate(`/app/assessments/${quizAssessmentId}/results`)}
                    className="px-3.5 py-2 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer"
                  >
                    Xem kết quả
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/app/assessments/${quizAssessmentId}`)}
                    className="px-3.5 py-2 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold cursor-pointer"
                  >
                    Làm lại
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate(`/app/assessments/${quizAssessmentId}`)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  <Award className="w-4 h-4" />
                  <span>Làm bài kiểm tra</span>
                </button>
              )}
            </div>
          </div>

          {/* Nội dung phụ dạng tab (gộp mọi thứ thay vì xếp chồng nhiều thẻ) */}
          <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark overflow-hidden">
            <div
              role="tablist"
              aria-label="Nội dung buổi học"
              className="flex gap-1 p-1.5 border-b border-line dark:border-line-dark bg-canvas/50 dark:bg-canvas-dark/40 overflow-x-auto"
            >
              {([
                { id: 'SUMMARY', label: 'Tóm tắt' },
                { id: 'TRANSCRIPT', label: 'Lời giảng' },
                {
                  id: 'RESOURCES',
                  label: `Tài liệu${sessionAttachments.length ? ` (${sessionAttachments.length})` : ''}`,
                },
                { id: 'DISCUSSION', label: 'Thảo luận' },
              ] as const).map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={leftTab === t.id}
                  type="button"
                  onClick={() => setLeftTab(t.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    leftTab === t.id
                      ? 'bg-brand text-white'
                      : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* TÓM TẮT + các mốc chính */}
            {leftTab === 'SUMMARY' && (
              <div className="p-5 space-y-4">
                <p className="text-sm text-prose dark:text-line-strong leading-relaxed whitespace-pre-line">
                  {formatCleanSummaryText(session.aiSummaryMd)}
                </p>
                {videoChapters.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-xs font-bold text-ink dark:text-ink-dark">Các mốc chính</div>
                    <ul className="space-y-0.5">
                      {videoChapters.map((chap) => (
                        <li key={chap.id}>
                          <button
                            type="button"
                            onClick={() => handleJumpToSecond(chap.startSec, chap.title)}
                            className="w-full flex items-start gap-2.5 p-2 rounded-lg hover:bg-canvas dark:hover:bg-canvas-dark text-left cursor-pointer group"
                          >
                            <span className="px-1.5 py-0.5 rounded bg-brand/10 text-brand-strong dark:text-brand-bright text-[11px] font-semibold tabular-nums shrink-0 mt-0.5">
                              {formatTimestamp(chap.startSec)}
                            </span>
                            <span className="text-xs text-ink dark:text-ink-dark group-hover:text-brand-hover dark:group-hover:text-brand-bright">
                              {chap.title}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* LỜI GIẢNG — bấm mốc để tua video */}
            {leftTab === 'TRANSCRIPT' && (
              <div className="p-4 space-y-3">
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <Search className="w-3.5 h-3.5 text-brand shrink-0" />
                  <input
                    type="text"
                    value={transcriptSearch}
                    onChange={(e) => setTranscriptSearch(e.target.value)}
                    placeholder="Tìm trong lời giảng..."
                    className="w-full bg-transparent text-xs focus:outline-none"
                  />
                </div>
                <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
                  {filteredTranscript.map((line, idx) => {
                    const cueEnd = line.endSec ?? line.sec + 6;
                    const isActive = currentSec >= line.sec && currentSec < cueEnd;
                    const hasRealSlidePage = line.slidePage != null && line.slidePage > 0;
                    const jumpContextLabel = hasRealSlidePage
                      ? `Slide trang ${line.slidePage}`
                      : line.rangeLabel
                        ? `Đoạn ${line.rangeLabel}`
                        : undefined;
                    return (
                      <button
                        key={`${line.id || line.sec}-${idx}`}
                        type="button"
                        onClick={() => handleJumpToSecond(line.sec, jumpContextLabel)}
                        className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer flex gap-3 ${
                          isActive
                            ? 'bg-brand-soft/60 dark:bg-brand-soft-dark border-brand'
                            : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark hover:border-brand'
                        }`}
                      >
                        <span className="text-[11px] font-semibold text-brand-strong dark:text-brand-bright tabular-nums shrink-0 mt-0.5">
                          {line.rangeLabel || line.timeLabel}
                        </span>
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5 text-xs font-semibold text-ink dark:text-ink-dark">
                            {line.speaker}
                            {hasRealSlidePage && (
                              <span className="text-[11px] font-normal text-brand-hover dark:text-brand-bright">
                                · Slide trang {line.slidePage}
                              </span>
                            )}
                          </span>
                          <span className="block text-xs text-muted dark:text-muted-dark leading-relaxed">
                            {line.text}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TÀI LIỆU */}
            {leftTab === 'RESOURCES' && (
              <div className="p-4">
                {sessionAttachments.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {sessionAttachments.slice(0, 6).map((mat) => (
                      <div
                        key={mat.id}
                        className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="w-4 h-4 text-brand shrink-0" />
                          <div className="min-w-0">
                            <div className="text-xs font-bold truncate">{mat.title}</div>
                            <div className="text-[11px] text-muted dark:text-muted-dark">
                              {mat.fileType} · {mat.fileSize}
                            </div>
                          </div>
                        </div>
                        <a
                          href={mat.downloadUrl || '#'}
                          download={mat.title}
                          onClick={(e) => {
                            if (!mat.downloadUrl || mat.downloadUrl.startsWith('#')) {
                              e.preventDefault();
                            }
                            setSeekBanner(`Đã tải tài liệu "${mat.title}" về máy của bạn!`);
                            setTimeout(() => setSeekBanner(null), 3500);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold text-brand-hover dark:text-brand-bright shrink-0 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Tải về</span>
                        </a>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-6 text-center text-xs text-muted dark:text-muted-dark">
                    Buổi học chưa có tài liệu đính kèm.
                  </div>
                )}
              </div>
            )}

            {/* THẢO LUẬN LỚP */}
            {leftTab === 'DISCUSSION' && (
              <div className="p-4 space-y-4">
                <form onSubmit={handlePostClassQa} className="flex gap-2">
                  <input
                    type="text"
                    value={qaTitle}
                    onChange={(e) => setQaTitle(e.target.value)}
                    placeholder={`Hỏi tại mốc ${formatTimestamp(Math.floor(currentSec))}...`}
                    className="flex-1 px-3 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs focus:outline-none focus:border-brand"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    Đăng
                  </button>
                </form>
                {effectiveDiscussions.length > 0 ? (
                  <div className="space-y-3 max-h-[440px] overflow-y-auto pr-1">
                    {effectiveDiscussions.slice(0, 8).map((th) => (
                      <div
                        key={th.id}
                        className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              handleJumpToSecond(th.videoTimestampSec ?? th.timestampSec ?? 25)
                            }
                            className="text-brand-strong dark:text-brand-bright font-semibold tabular-nums hover:underline cursor-pointer"
                          >
                            {th.timestampLabel}
                          </button>
                          {th.verifiedByStaff && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-semibold text-[11px]">
                              <CheckCircle2 className="w-3 h-3 text-brand" />
                              Giảng viên đã trả lời
                            </span>
                          )}
                        </div>
                        <div className="font-bold text-ink dark:text-ink-dark">{th.questionTitle}</div>
                        {th.replies[0] && (
                          <p className="text-muted dark:text-muted-dark leading-relaxed pt-1 border-t border-line dark:border-line-dark">
                            {th.replies[0].content}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-6 text-center text-xs text-muted dark:text-muted-dark">
                    Chưa có thảo luận nào. Đặt câu hỏi đầu tiên cho lớp nhé.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* CỘT PHẢI — TRỢ GIẢNG AI LUÔN HIỂN THỊ (không còn chuyển tab mới tới được) */}
        <aside className="lg:col-span-4 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark overflow-hidden lg:sticky lg:top-20 flex flex-col">
          <div className="px-4 py-3 border-b border-line dark:border-line-dark flex items-center gap-2.5">
            <AiTutorCompanionSticker className="w-8 h-8 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold text-ink dark:text-ink-dark">Trợ giảng AI</div>
              <div className="text-[11px] text-muted dark:text-muted-dark">
                Hỏi về bài giảng · bấm mốc giờ để tua video
              </div>
            </div>
          </div>

          <div className="p-4 flex flex-col justify-between gap-4 min-h-[560px]">
              <div className="space-y-3 flex-1 overflow-y-auto pr-1 max-h-[460px]">
                <div className="p-3 rounded-xl bg-brand-soft/50 dark:bg-brand-soft-dark border border-brand/40 flex items-center gap-2.5 text-xs text-brand-strong dark:text-brand-bright">
                  <AiTutorCompanionSticker className="w-7 h-7 shrink-0" />
                  <span>
                    Hỏi bất cứ điều gì về bài giảng. Bấm mốc thời gian{' '}
                    <strong>{sampleTimestampLabels.join(', ')}</strong> để tua video.
                  </span>
                </div>

                {aiMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`p-3.5 rounded-xl text-xs space-y-2.5 ${
                      msg.sender === 'STUDENT'
                        ? 'bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark'
                        : 'bg-white dark:bg-surface-dark border-2 border-brand/60 shadow-card'
                    }`}
                  >
                    <div className="font-bold text-ink dark:text-ink-dark flex items-center gap-1.5">
                      {msg.sender === 'AI_TUTOR' && (
                        <Sparkles className="w-3.5 h-3.5 text-brand" />
                      )}
                      <span>
                        {msg.sender === 'STUDENT' ? 'Bạn hỏi:' : 'Trợ giảng AI giải đáp:'}
                      </span>
                    </div>

                    <FormattedChatMessage
                      text={msg.text}
                      className="text-xs text-muted dark:text-muted-dark"
                    />

                    {msg.citations && msg.citations.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {msg.citations.map((cit, i) => {
                          if (
                            cit.jumpSec == null ||
                            cit.sourceType === 'ATTACHMENT_DOC' ||
                            (cit.jumpSec === 0 && /PDF|trang|tài liệu/i.test(cit.label))
                          ) {
                            return (
                              <span
                                key={i}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-brand-soft/60 dark:bg-brand-soft-dark border border-brand/30 text-brand-strong dark:text-brand-bright text-[11px] font-semibold"
                              >
                                <FileText className="w-3 h-3 text-brand shrink-0" />
                                <span>{cit.label}</span>
                              </span>
                            );
                          }
                          const rawSec = cit.jumpSec;
                          const scaledStart = scaleArbitrarySec(cit.startSec ?? cit.jumpSec);
                          const scaledEnd =
                            cit.endSec != null && cit.endSec > (cit.startSec ?? cit.jumpSec)
                              ? Math.max(scaledStart + 1, scaleArbitrarySec(cit.endSec))
                              : scaledStart;
                          const rangeText =
                            scaledEnd > scaledStart
                              ? `[${formatTimestamp(scaledStart)} – ${formatTimestamp(scaledEnd)}]`
                              : `[${formatTimestamp(scaledStart)}]`;
                          const isChapterCit =
                            cit.sourceType === 'VIDEO_CHAPTER' || /^Phần bài giảng/i.test(cit.label);
                          const displayCitLabel = isChapterCit
                            ? `Phần bài giảng ${rangeText}`
                            : `Đoạn giảng ${rangeText}`;
                          return (
                            <button
                              key={i}
                              type="button"
                              onClick={() => handleJumpToSecond(rawSec, displayCitLabel)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-brand-soft dark:bg-brand-soft-dark hover:bg-brand hover:text-white text-brand-strong dark:text-brand-bright text-[11px] font-semibold tabular-nums transition-colors cursor-pointer"
                            >
                              <Play className="w-3 h-3 fill-current shrink-0" />
                              <span>{displayCitLabel}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="space-y-2 pt-2 border-t border-line dark:border-line-dark">
                <button
                  type="button"
                  onClick={() => setAiInput(suggestedAiPrompt)}
                  className="text-left text-[11px] font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
                >
                  + Gợi ý hỏi: {suggestedAiPrompt}
                </button>

                <form onSubmit={handleSendAiQuestion} className="flex gap-2">
                  <input
                    type="text"
                    value={aiInput}
                    onChange={(e) => setAiInput(e.target.value)}
                    placeholder="Hỏi Trợ giảng AI về bài giảng này..."
                    className="flex-1 px-3 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs focus:outline-none focus:border-brand"
                  />
                  <button
                    type="submit"
                    aria-label="Gửi câu hỏi cho Trợ giảng AI"
                    className="px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>
            </div>
        </aside>
      </div>
    </div>
  );
};
