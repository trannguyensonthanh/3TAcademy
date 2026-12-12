import React, { useState, useEffect, useRef } from 'react';
import {
  Video,
  Layers,
  MessageSquare,
  Send,
  Bell,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Save,
  FileText,
  Film,
  Camera,
  UserCheck,
  RotateCcw,
  ArrowLeft,
  BookOpen,
  Award,
  Sparkles,
  Edit3,
  Lock,
  BarChart3,
  LogOut,
  Search,
  X,
  Upload,
  Trash2,
  Loader2,
  Mic,
  Square,
  SlidersHorizontal,
  Menu,
} from 'lucide-react';
import { useAcademy, InstructorSidebarTab } from '../context/AcademyContext';
import { Enrollment, Notification, ChatMessage, ClassSession, CohortMaterial } from '../types/domain';
import {
  formatScheduleSlots,
  formatSessionDateTimeVi,
  formatCleanSummaryText,
} from '../utils/academyLogic';
import { AvatarWithFallback } from '../components/BotanicalStickers';
import { CoverArt } from '../components/ui';
import {
  StackedBarChart,
  ScoreHistogramChart,
  HorizontalTopicBarChart,
  DonutGaugeChart,
} from '../components/charts';
import {
  teachApi,
  McqQuestionItem,
  AssessmentPublishStatus,
  CourseSkillOption,
  QuizDifficultyLevel,
} from '../services/teach.api';
import { authApi } from '../services/auth.api';
import { useAsyncData } from '../hooks/useAsyncData';
import { SessionVideoPlayer } from '../components/SessionVideoPlayer';
import {
  InstructorCoursesManager,
  InstructorProfileWorkspace,
} from '../components/InstructorProfileAndCoursesPanel';
import {
  InstructorExamProctoringWorkbench,
  ProctoredExamReviewItem,
} from '../components/InstructorExamProctoringWorkbench';

interface BehindScheduleStudent {
  id: string;
  fullName: string;
  email: string;
  cohortCode: string;
  missingSessionsText: string;
  completedSessions: string;
  lastActive: string;
  reminded: boolean;
}

function formatChatTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(date);
}

function formatRelativeDayLabel(iso?: string | null): { chip: string; date: string } {
  if (!iso) return { chip: '', date: '' };
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return { chip: '', date: '' };
  const now = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(target) - startOfDay(now)) / 86400000);
  const date = new Intl.DateTimeFormat('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(target);
  const time = new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(target);
  if (diffDays === 0) return { chip: 'Hôm nay', date: time };
  if (diffDays === 1) return { chip: 'Ngày mai', date: time };
  if (diffDays > 1 && diffDays <= 6) return { chip: `Còn ${diffDays} ngày`, date: `${date} · ${time}` };
  return { chip: date, date: time };
}

function formatProctoringEventLabel(eventType: string): string {
  const upper = (eventType || '').toUpperCase();
  if (upper === 'FACE_MISMATCH') return 'Không khớp khuôn mặt hồ sơ';
  if (upper === 'PHONE_DETECTED') return 'Phát hiện thiết bị / tài liệu';
  if (upper === 'MULTI_FACE') return 'Nhiều người trong khung hình';
  if (upper === 'AUDIO_SPEECH_DETECTED') return 'Phát hiện hội thoại phòng thi';
  if (upper === 'NO_FACE') return 'Rời khỏi khung hình Camera';
  if (upper === 'FULLSCREEN_EXIT') return 'Thoát toàn màn hình';
  if (upper === 'WINDOW_FOCUS_LOST') return 'Mất tiêu điểm cửa sổ';
  if (upper === 'TAB_HIDDEN') return 'Chuyển sang tab khác';
  return eventType || 'Cảnh báo giám sát';
}

export const InstructorPortalView: React.FC = () => {
  const {
    instructorSidebarTab,
    setInstructorSidebarTab,
    cohorts,
    sessions,
    updateSessionDetails,
    discussions,
    replyToDiscussionAsStaff,
    materials,
    addCohortMaterial,
    currentUser,
    setRole,
    navigate,
  } = useAcademy();

  const { data: scheduleData, refetch: refetchSchedule } = useAsyncData(
    () => teachApi.getInstructorSchedule(),
    [currentUser?.id]
  );
  const { data: instructorCohortsData, refetch: refetchInstructorCohorts } = useAsyncData(
    () => teachApi.getInstructorCohorts(),
    [currentUser?.id]
  );
  const [manageModeTab, setManageModeTab] = useState<'COHORTS' | 'COURSES'>('COHORTS');
  const [isMobileNavOpen, setIsMobileNavOpen] = useState<boolean>(false);
  const [showNewLessonForm, setShowNewLessonForm] = useState<boolean>(false);
  const [newLessonTitle, setNewLessonTitle] = useState<string>('');
  const [newLessonSummary, setNewLessonSummary] = useState<string>('');
  const [newLessonScheduledStart, setNewLessonScheduledStart] = useState<string>('');
  const [newLessonSaving, setNewLessonSaving] = useState<boolean>(false);
  const [newLessonNotice, setNewLessonNotice] = useState<string | null>(null);

  const [analyticsCohortId, setAnalyticsCohortId] = useState<string>('1');
  const [enrollmentsState, setEnrollmentsState] = useState<Enrollment[]>([]);
  const [notificationsState, setNotificationsState] = useState<Notification[]>([]);
  const [chatMessagesState, setChatMessagesState] = useState<ChatMessage[]>([]);
  const [remindedEnrollmentIds, setRemindedEnrollmentIds] = useState<Record<string, boolean>>({});
  const [analyticsReminderToast, setAnalyticsReminderToast] = useState<string | null>(null);

  // State cho Tab Quản lý học viên (STUDENT_MANAGEMENT) & Modal Hồ sơ học viên chi tiết
  const [studentMgmtCohortFilter, setStudentMgmtCohortFilter] = useState<string>('ALL');
  const [studentMgmtStatusFilter, setStudentMgmtStatusFilter] = useState<
    'ALL' | 'NEW' | 'ON_TRACK' | 'BEHIND'
  >('ALL');
  const [studentMgmtSearch, setStudentMgmtSearch] = useState<string>('');
  const [selectedStudentDetail, setSelectedStudentDetail] = useState<Enrollment | null>(null);

  // 6 mục trên Sidebar của Giảng viên (có Quản lý học viên & Thống kê lớp học)
  const sidebarItems: {
    id: InstructorSidebarTab;
    label: string;
    path: string;
    icon: React.FC<{ className?: string }>;
    badge?: string;
  }[] = [
    {
      id: 'LIVE_SCHEDULE',
      label: 'Lịch dạy hôm nay',
      path: '/teach',
      icon: Video,
      badge: 'Hôm nay',
    },
    {
      id: 'MANAGE_COHORTS',
      label: 'Lớp đang phụ trách',
      path: '/teach/cohorts',
      icon: Layers,
    },
    {
      id: 'STUDENT_MANAGEMENT',
      label: 'Quản lý học viên',
      path: '/teach/students',
      icon: UserCheck,
      badge: enrollmentsState.length > 0 ? `${enrollmentsState.length} HV` : undefined,
    },
    {
      id: 'CLASS_ANALYTICS',
      label: 'Thống kê lớp học',
      path: '/teach/analytics',
      icon: BarChart3,
    },
    {
      id: 'STUDENT_QA',
      label: 'Hỏi đáp học viên',
      path: '/teach/discussions',
      icon: MessageSquare,
    },
    {
      id: 'AVAILABILITY',
      label: 'Xem lại ca thi cuối khóa',
      path: '/teach/schedule',
      icon: Camera,
      badge: (() => {
        const cnt = (scheduleData?.examReviews || []).filter(
          (r) =>
            (r.hasAlerts ?? ((r.totalRiskScore ?? 0) > 0 || (r.evidenceEvents?.length ?? 0) > 0)) &&
            r.decision === 'PENDING'
        ).length;
        return cnt > 0 ? `${cnt} chờ` : undefined;
      })(),
    },
    {
      id: 'INSTRUCTOR_PROFILE',
      label: 'Hồ sơ giảng viên',
      path: '/teach/profile',
      icon: Award,
    },
  ];

  // Tab 1: Lịch dạy hôm nay — Danh sách học viên chậm tiến độ lấy từ API enrollments
  const behindStudents: BehindScheduleStudent[] = enrollmentsState
    .filter((enr) => enr.missingQuizzesCount > 0 || enr.riskLevel !== 'LOW')
    .map((enr) => ({
      id: enr.id,
      fullName: enr.studentName,
      email: enr.studentEmail,
      cohortCode: enr.cohortCode,
      missingSessionsText: `Chưa hoàn thành ${enr.missingQuizzesCount} bài kiểm tra mở khóa`,
      completedSessions: `${enr.completedSessionsCount}/${enr.totalSessionsCount} buổi`,
      lastActive: enr.lastActivityAt,
      reminded:
        Boolean(remindedEnrollmentIds[enr.id]) ||
        notificationsState.some((n) => n.userId === enr.userId && n.type === 'AI_STUDY_REMINDER'),
    }));
  const [remindToast, setRemindToast] = useState<string | null>(null);

  // Tab 2: Lớp đang phụ trách — Luồng 3 cấp rõ ràng (LEVEL_1 -> LEVEL_2 -> LEVEL_3)
  const [cohortFlowLevel, setCohortFlowLevel] = useState<
    'LEVEL_1_COHORTS' | 'LEVEL_2_COHORT_DETAIL' | 'LEVEL_3_SESSION_DETAIL'
  >('LEVEL_1_COHORTS');
  const [selectedCohortId, setSelectedCohortId] = useState<string>('1');
  const [cohortDetailSessions, setCohortDetailSessions] = useState<ClassSession[]>([]);

  const effectiveCohorts = (() => {
    if (instructorCohortsData && instructorCohortsData.length > 0) {
      return instructorCohortsData;
    }
    if (currentUser?.role === 'INSTRUCTOR') {
      const matched = cohorts.filter(
        (c) =>
          String(c.instructorId) === String(currentUser.id) ||
          c.staff?.some(
            (s) =>
              s.role === 'INSTRUCTOR' &&
              (String(s.id) === String(currentUser.id) ||
                s.fullName === currentUser.fullName)
          )
      );
      if (matched.length > 0) return matched;
    }
    return cohorts;
  })();

  useEffect(() => {
    if (effectiveCohorts.length === 0) return;
    if (!effectiveCohorts.some((c) => String(c.id) === String(selectedCohortId))) {
      setSelectedCohortId(String(effectiveCohorts[0].id));
    }
    if (!effectiveCohorts.some((c) => String(c.id) === String(analyticsCohortId))) {
      setAnalyticsCohortId(String(effectiveCohorts[0].id));
    }
  }, [effectiveCohorts, selectedCohortId, analyticsCohortId]);

  const selectedCohort =
    effectiveCohorts.find((c) => String(c.id) === String(selectedCohortId)) ??
    effectiveCohorts[0] ?? {
      id: selectedCohortId,
      courseId: '',
      instructorId: currentUser?.id ?? '',
      code: '',
      name: 'Chưa có lớp học',
      curriculumVersion: 'v2026',
      tuitionVnd: 0,
      enrolledCount: 0,
      enrollmentOpenAt: '',
      startDate: '',
      endDate: '',
      scheduleSlots: [],
      status: 'ONGOING' as const,
      staff: [],
    };

  const allInstructorSessions =
    scheduleData?.allSessions && scheduleData.allSessions.length > 0
      ? scheduleData.allSessions
      : sessions;

  const cohortSessions = allInstructorSessions
    .filter((s) => String(s.cohortId) === String(selectedCohort.id))
    .sort((a, b) => a.sessionOrder - b.sessionOrder);

  const detailMatchesSelectedCohort =
    cohortDetailSessions.length > 0 &&
    cohortDetailSessions.every((s) => String(s.cohortId) === String(selectedCohort.id));

  const displayCohortSessions = detailMatchesSelectedCohort
    ? [...cohortDetailSessions].sort((a, b) => a.sessionOrder - b.sessionOrder)
    : cohortSessions;

  const [selectedSessionId, setSelectedSessionId] = useState<string>('1');

  useEffect(() => {
    if (displayCohortSessions.length === 0) return;
    if (!displayCohortSessions.some((s) => String(s.id) === String(selectedSessionId))) {
      setSelectedSessionId(String(displayCohortSessions[0].id));
    }
  }, [displayCohortSessions, selectedSessionId]);

  const activeSession =
    displayCohortSessions.find((s) => String(s.id) === String(selectedSessionId)) ??
    displayCohortSessions[0] ?? {
      id: selectedSessionId,
      cohortId: selectedCohort.id,
      sessionOrder: 1,
      title: 'Chưa có buổi học',
      activityTags: [],
      hostInstructorName: currentUser?.fullName ?? 'Giảng viên',
      scheduledStart: '',
      scheduledEnd: '',
      status: 'SCHEDULED' as const,
      videoR2Key: '',
      videoProvider: 'R2_HLS_AES128' as const,
      durationSeconds: 7200,
      isCompleted: false,
      lastPositionSec: 0,
      aiSummaryMd: '',
      attachmentsCount: 0,
      quizStatus: 'PENDING' as const,
      quizScore: null,
      aiCitations: [],
      quizQuestions: [],
    };

  // Cấp 2: Đề thi tốt nghiệp cuối khóa của lớp (25 câu A, B, C, D)
  const [showAllCleanExamReviews, setShowAllCleanExamReviews] = useState<boolean>(false);
  const [showFinalQuestionsPreview, setShowFinalQuestionsPreview] = useState<boolean>(false);
  const [showSessionQuizPreview, setShowSessionQuizPreview] = useState<boolean>(false);
  const [showAllFinalQuestions, setShowAllFinalQuestions] = useState<boolean>(false);
  const [showAddFinalQForm, setShowAddFinalQForm] = useState<boolean>(false);
  const [finalExamAssessmentId, setFinalExamAssessmentId] = useState<string>('');
  const [finalMcqList, setFinalMcqList] = useState<McqQuestionItem[]>([]);
  const [finalExamPublishStatus, setFinalExamPublishStatus] =
    useState<AssessmentPublishStatus>('PUBLISHED');
  const [finalExamSavedNotice, setFinalExamSavedNotice] = useState<string | null>(null);

  // Cấp 3: Khối 1 (Video bài giảng / Bản ghi), Khối 2 (Tài liệu & Tóm tắt), Khối 3 (Bài kiểm tra 10 câu của buổi)
  const [sessionVideoUrlById, setSessionVideoUrlById] = useState<Record<string, string>>({});
  const [editSessionSummary, setEditSessionSummary] = useState<string>(
    activeSession.aiSummaryMd
  );
  const [sessionSavedMsg, setSessionSavedMsg] = useState<string | null>(null);
  const [newMatTitle, setNewMatTitle] = useState<string>('');
  const [newMatUrl, setNewMatUrl] = useState<string>('');
  const [newMatType, setNewMatType] = useState<
    'VIDEO' | 'SLIDE' | 'PDF' | 'REPO' | 'NOTEBOOK'
  >('SLIDE');
  const [localMaterials, setLocalMaterials] = useState<CohortMaterial[]>([]);
  const [previewSuppVideoUrl, setPreviewSuppVideoUrl] = useState<string | null>(null);
  const [isUploadingPdfMaterial, setIsUploadingPdfMaterial] = useState<boolean>(false);

  // Bài kiểm tra 10 câu A, B, C, D gắn trực tiếp với từng buổi học + Trạng thái DRAFT / PUBLISHED
  const [sessionAssessmentIdById, setSessionAssessmentIdById] = useState<
    Record<string, string>
  >({});
  const [sessionQuizzesById, setSessionQuizzesById] = useState<
    Record<string, McqQuestionItem[]>
  >({});
  const [sessionQuizStatusById, setSessionQuizStatusById] = useState<
    Record<string, AssessmentPublishStatus>
  >({});
  const currentSessionQuestions =
    sessionQuizzesById[activeSession.id] ?? [];
  const currentSessionQuizStatus: AssessmentPublishStatus =
    sessionQuizStatusById[activeSession.id] ?? 'PUBLISHED';

  const [editingQuestionIdx, setEditingQuestionIdx] = useState<number | null>(null);
  const [showAddSessionQForm, setShowAddSessionQForm] = useState<boolean>(false);
  const [newQPrompt, setNewQPrompt] = useState<string>('');
  const [newQOptA, setNewQOptA] = useState<string>('');
  const [newQOptB, setNewQOptB] = useState<string>('');
  const [newQOptC, setNewQOptC] = useState<string>('');
  const [newQOptD, setNewQOptD] = useState<string>('');
  const [newQCorrectIdx, setNewQCorrectIdx] = useState<number>(0);
  const [newQExplanation, setNewQExplanation] = useState<string>('');
  const [cohortCourseSkills, setCohortCourseSkills] = useState<CourseSkillOption[]>([]);
  const [newQSkillCode, setNewQSkillCode] = useState<string>('');
  const [quizNotice, setQuizNotice] = useState<string | null>(null);

  // Tùy chỉnh AI tạo câu hỏi trắc nghiệm linh hoạt (số lượng, độ khó, prompt riêng & thu âm Whisper)
  const [showAiQuizStudio, setShowAiQuizStudio] = useState<boolean>(true);
  const [aiQuizQuestionCount, setAiQuizQuestionCount] = useState<number>(5);
  const [aiQuizDifficulty, setAiQuizDifficulty] = useState<QuizDifficultyLevel>('MIXED');
  const [aiQuizMode, setAiQuizMode] = useState<'REPLACE' | 'APPEND'>('REPLACE');
  const [aiQuizInstructorPrompt, setAiQuizInstructorPrompt] = useState<string>('');
  const [isGeneratingAiQuiz, setIsGeneratingAiQuiz] = useState<boolean>(false);

  const [isRecordingQuizVoice, setIsRecordingQuizVoice] = useState<boolean>(false);
  const [isTranscribingQuizVoice, setIsTranscribingQuizVoice] = useState<boolean>(false);
  const [quizVoiceSeconds, setQuizVoiceSeconds] = useState<number>(0);
  const [quizVoiceError, setQuizVoiceError] = useState<string | null>(null);
  const quizMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const quizAudioChunksRef = useRef<Blob[]>([]);
  const quizVoiceTimerRef = useRef<number | null>(null);
  const quizAudioStreamRef = useRef<MediaStream | null>(null);

  // Tab 3: Hỏi đáp học viên (Lọc theo lớp)
  const [qaCohortFilter, setQaCohortFilter] = useState<string>('ALL');
  const [qaStatusFilter, setQaStatusFilter] = useState<'ALL' | 'UNANSWERED' | 'ANSWERED'>(
    'UNANSWERED'
  );
  const [expandedAnsweredThreadIds, setExpandedAnsweredThreadIds] = useState<string[]>([]);
  const [replyTexts, setReplyTexts] = useState<Record<string, string>>({});
  const [verifiedThreadIds, setVerifiedThreadIds] = useState<string[]>([]);

  // Tab 4: Xem lại ca thi cuối khóa
  const [examReviews, setExamReviews] = useState<ProctoredExamReviewItem[]>([]);
  const [examAnswersModal, setExamAnswersModal] = useState<{
    studentName: string;
    examTitle: string;
    scorePct: number;
    questions: Array<{
      id: string;
      number: number;
      skillName: string;
      prompt: string;
      options: string[];
      correctIndex: number;
      selectedIndex: number | null;
      isCorrect: boolean;
      explanation: string;
    }>;
  } | null>(null);
  const [examAnswersLoading, setExamAnswersLoading] = useState<string | null>(null);

  const handleViewExamAnswers = async (reviewId: string, studentName: string) => {
    setExamAnswersLoading(reviewId);
    try {
      const data = await teachApi.getExamAttemptAnswers(reviewId);
      setExamAnswersModal({
        studentName,
        examTitle: data.examTitle,
        scorePct: data.scorePct,
        questions: data.questions,
      });
    } catch {
      // ignore — modal simply won't open
    } finally {
      setExamAnswersLoading(null);
    }
  };

  useEffect(() => {
    if (scheduleData) {
      if (scheduleData.enrollments) {
        setEnrollmentsState(scheduleData.enrollments);
      }
      if (scheduleData.notifications) {
        setNotificationsState(scheduleData.notifications);
      }
      if (scheduleData.chatMessages) {
        setChatMessagesState(scheduleData.chatMessages);
      }
      if (scheduleData.materials) {
        setLocalMaterials(scheduleData.materials);
      }
      if (scheduleData.examReviews) {
        setExamReviews(
          scheduleData.examReviews.map((r) => ({
            ...r,
            studentEmail: r.studentEmail ?? 'hocvien@3t.edu.vn',
            examTitle: r.examTitle ?? 'Kỳ thi tốt nghiệp cuối khóa (Trắc nghiệm)',
            submittedAt: r.submittedAt ?? 'Đã nộp bài',
          }))
        );
      }
    }
  }, [scheduleData]);

  const [cohortDetailEnrollments, setCohortDetailEnrollments] = useState<Enrollment[]>([]);

  useEffect(() => {
    if (!selectedCohort.id) return;
    let cancelled = false;
    teachApi
      .getInstructorCohortDetail(selectedCohort.id)
      .then((detail) => {
        if (cancelled) return;
        if (detail.sessions && detail.sessions.length > 0) {
          setCohortDetailSessions(detail.sessions);
        }
        if (detail.finalExamAssessmentId) {
          setFinalExamAssessmentId(detail.finalExamAssessmentId);
        }
        if (detail.finalExamQuestions) {
          setFinalMcqList(detail.finalExamQuestions);
        }
        if (detail.finalExamPublishStatus) {
          setFinalExamPublishStatus(detail.finalExamPublishStatus);
        }
        if (detail.enrollments) {
          setCohortDetailEnrollments(detail.enrollments);
        }
        if (detail.courseSkills && detail.courseSkills.length > 0) {
          setCohortCourseSkills(detail.courseSkills);
          setNewQSkillCode((prev) =>
            detail.courseSkills!.some((s) => s.code === prev) ? prev : detail.courseSkills![0]!.code
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedCohort.id]);

  useEffect(() => {
    if (!selectedCohort.id || !selectedSessionId) return;
    let cancelled = false;
    teachApi
      .getInstructorSessionDetail(selectedCohort.id, selectedSessionId)
      .then((detail) => {
        if (cancelled) return;
        if (detail.assessmentId) {
          setSessionAssessmentIdById((prev) => ({
            ...prev,
            [selectedSessionId]: detail.assessmentId!,
          }));
        }
        if (detail.questions) {
          setSessionQuizzesById((prev) => ({
            ...prev,
            [selectedSessionId]: prev[selectedSessionId] ?? detail.questions,
          }));
        }
        if (detail.publishStatus) {
          setSessionQuizStatusById((prev) => ({
            ...prev,
            [selectedSessionId]: prev[selectedSessionId] ?? detail.publishStatus,
          }));
        }
        if (detail.courseSkills && detail.courseSkills.length > 0) {
          setCohortCourseSkills(detail.courseSkills);
          setNewQSkillCode((prev) =>
            detail.courseSkills!.some((s) => s.code === prev) ? prev : detail.courseSkills![0]!.code
          );
        }
        if (detail.videoUrl !== undefined) {
          setSessionVideoUrlById((prev) => ({
            ...prev,
            [selectedSessionId]: detail.videoUrl || '',
          }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedCohort.id, selectedSessionId]);

  const instructorCohortIds = new Set(effectiveCohorts.map((c) => String(c.id)));

  const scopedInstructorSessions = allInstructorSessions.filter(
    (s) => instructorCohortIds.size === 0 || instructorCohortIds.has(String(s.cohortId))
  );

  const upcomingScheduledSessions = (
    scheduleData?.upcomingSessions && scheduleData.upcomingSessions.length > 0
      ? scheduleData.upcomingSessions.filter((s) => s.status === 'SCHEDULED')
      : scopedInstructorSessions.filter((s) => s.status === 'SCHEDULED')
  ).sort((a, b) => {
    const tA = new Date(a.scheduledStart).getTime();
    const tB = new Date(b.scheduledStart).getTime();
    if (!Number.isNaN(tA) && !Number.isNaN(tB) && tA !== tB) return tA - tB;
    return a.sessionOrder - b.sessionOrder;
  });

  const nextScheduledSession = upcomingScheduledSessions[0] ?? null;

  const todaySession =
    nextScheduledSession ??
    displayCohortSessions[displayCohortSessions.length - 1] ??
    activeSession;

  const todaySessionCohort =
    effectiveCohorts.find((c) => String(c.id) === String(todaySession.cohortId)) ??
    cohorts.find((c) => String(c.id) === String(todaySession.cohortId)) ??
    selectedCohort;

  // Mở Cấp 2 (Chi tiết 1 lớp)
  const handleOpenCohortLevel2 = async (cohortId: string) => {
    setSelectedCohortId(cohortId);
    setCohortFlowLevel('LEVEL_2_COHORT_DETAIL');
    setFinalExamSavedNotice(null);
    const detail = await teachApi.getInstructorCohortDetail(cohortId);
    if (detail.sessions && detail.sessions.length > 0) {
      setCohortDetailSessions(detail.sessions);
    }
    if (detail.finalExamAssessmentId) {
      setFinalExamAssessmentId(detail.finalExamAssessmentId);
    }
    if (detail.finalExamQuestions) {
      setFinalMcqList(detail.finalExamQuestions);
    }
    if (detail.finalExamPublishStatus) {
      setFinalExamPublishStatus(detail.finalExamPublishStatus);
    }
    if (detail.enrollments) {
      setCohortDetailEnrollments(detail.enrollments);
    }
  };

  // Mở Cấp 3 (Chi tiết 1 buổi học cụ thể trong lớp)
  const handleOpenSessionLevel3 = async (sessId: string, overrideCohortId?: string) => {
    const targetCohortId = overrideCohortId || selectedCohort.id;
    if (overrideCohortId && overrideCohortId !== selectedCohortId) {
      setSelectedCohortId(overrideCohortId);
    }
    setSelectedSessionId(sessId);
    const found =
      displayCohortSessions.find((s) => String(s.id) === String(sessId)) ??
      scopedInstructorSessions.find((s) => String(s.id) === String(sessId));
    if (found) {
      setEditSessionSummary(formatCleanSummaryText(found.aiSummaryMd));
    }
    setSessionSavedMsg(null);
    setQuizNotice(null);
    setEditingQuestionIdx(null);
    setShowAddSessionQForm(false);
    setCohortFlowLevel('LEVEL_3_SESSION_DETAIL');
    const detail = await teachApi.getInstructorSessionDetail(targetCohortId, sessId);
    if (detail.session) {
      setCohortDetailSessions((prev) =>
        prev.map((s) =>
          String(s.id) === String(sessId)
            ? {
                ...s,
                status: detail.session.status,
                videoR2Key: detail.session.videoR2Key || '',
                durationSeconds: detail.session.durationSeconds || s.durationSeconds,
              }
            : s
        )
      );
    }
    if (detail.session?.aiSummaryMd !== undefined) {
      setEditSessionSummary(formatCleanSummaryText(detail.session.aiSummaryMd));
    }
    if (detail.videoUrl !== undefined) {
      setSessionVideoUrlById((prev) => ({
        ...prev,
        [sessId]: detail.videoUrl || '',
      }));
    }
    if (detail.assessmentId) {
      setSessionAssessmentIdById((prev) => ({
        ...prev,
        [sessId]: detail.assessmentId!,
      }));
    }
    if (detail.materials) {
      setLocalMaterials((prev) => {
        const map = new Map(prev.map((m) => [m.id, m]));
        for (const m of detail.materials!) {
          map.set(m.id, m);
        }
        return Array.from(map.values());
      });
    }
    if (detail.questions) {
      setSessionQuizzesById((prev) => ({
        ...prev,
        [sessId]: prev[sessId] ?? detail.questions,
      }));
    }
  };

  const [isUploadingDraftVideo, setIsUploadingDraftVideo] = useState<boolean>(false);
  const [isPublishingDraftVideo, setIsPublishingDraftVideo] = useState<boolean>(false);
  const [confirmPublishSessionId, setConfirmPublishSessionId] = useState<string | null>(null);
  const [draftVideoUrlInput, setDraftVideoUrlInput] = useState<string>('');
  const [draftVideoNotice, setDraftVideoNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const measureBrowserVideoDurationSec = (file: File): Promise<number | undefined> =>
    new Promise((resolve) => {
      if (typeof document === 'undefined' || typeof URL === 'undefined') {
        resolve(undefined);
        return;
      }
      const tempUrl = URL.createObjectURL(file);
      const vid = document.createElement('video');
      vid.preload = 'metadata';
      const cleanup = () => {
        URL.revokeObjectURL(tempUrl);
        vid.removeAttribute('src');
      };
      vid.onloadedmetadata = () => {
        const d = Number.isFinite(vid.duration) && vid.duration > 0 ? Math.round(vid.duration) : undefined;
        cleanup();
        resolve(d);
      };
      vid.onerror = () => {
        cleanup();
        resolve(undefined);
      };
      vid.src = tempUrl;
    });

  const handleUploadDraftVideoFile = async (
    targetSessionId: string,
    file?: File,
    manualUrl?: string
  ) => {
    setDraftVideoNotice(null);
    setConfirmPublishSessionId(null);
    if (!file && !(manualUrl && manualUrl.trim())) {
      setDraftVideoNotice({
        type: 'error',
        text: 'Vui lòng chọn tệp video (.mp4 / .webm) hoặc nhập đường dẫn video trước khi tải lên.',
      });
      return;
    }

    setIsUploadingDraftVideo(true);
    try {
      const measuredDur = file ? await measureBrowserVideoDurationSec(file) : undefined;
      const res = await teachApi.uploadSessionDraftVideo(targetSessionId, {
        file,
        videoUrl: manualUrl?.trim(),
        durationSeconds: measuredDur,
      });
      setSessionVideoUrlById((prev) => ({
        ...prev,
        [targetSessionId]: res.videoUrl || res.videoR2Key,
      }));
      updateSessionDetails(targetSessionId, {
        status: 'SCHEDULED',
        videoR2Key: res.videoR2Key,
      });
      setCohortDetailSessions((prev) =>
        prev.map((s) =>
          String(s.id) === String(targetSessionId)
            ? { ...s, status: 'SCHEDULED', videoR2Key: res.videoR2Key }
            : s
        )
      );
      setDraftVideoUrlInput('');
      setDraftVideoNotice({
        type: 'success',
        text: 'Đã tải video vào chế độ Xem thử nháp (học viên chưa thấy). Bạn hãy kiểm tra hình ảnh & âm thanh trước khi bấm Công bố chính thức.',
      });
      await refetchSchedule();
    } catch (err) {
      setDraftVideoNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể tải video nháp lúc này, vui lòng kiểm tra định dạng tệp và thử lại.',
      });
    } finally {
      setIsUploadingDraftVideo(false);
    }
  };

  const handleRemoveDraftVideo = async (targetSessionId: string) => {
    setDraftVideoNotice(null);
    setConfirmPublishSessionId(null);
    setIsUploadingDraftVideo(true);
    try {
      await teachApi.deleteSessionDraftVideo(targetSessionId);
      setSessionVideoUrlById((prev) => ({ ...prev, [targetSessionId]: '' }));
      updateSessionDetails(targetSessionId, { status: 'SCHEDULED', videoR2Key: '' });
      setCohortDetailSessions((prev) =>
        prev.map((s) =>
          String(s.id) === String(targetSessionId)
            ? { ...s, status: 'SCHEDULED', videoR2Key: '' }
            : s
        )
      );
      setDraftVideoNotice({
        type: 'success',
        text: 'Đã gỡ bản nháp video. Bạn có thể chọn tệp khác hoặc mở phòng dạy trực tuyến như bình thường.',
      });
      await refetchSchedule();
    } catch (err) {
      setDraftVideoNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể gỡ bản nháp video lúc này.',
      });
    } finally {
      setIsUploadingDraftVideo(false);
    }
  };

  const handlePublishDraftVideo = async (targetSessionId: string) => {
    setDraftVideoNotice(null);
    setIsPublishingDraftVideo(true);
    try {
      const res = await teachApi.publishSessionDraftVideo(targetSessionId);
      setConfirmPublishSessionId(null);
      setSessionVideoUrlById((prev) => ({
        ...prev,
        [targetSessionId]: res.videoUrl || res.videoR2Key,
      }));
      updateSessionDetails(targetSessionId, {
        status: 'REPLAY_READY',
        videoR2Key: res.videoR2Key,
      });
      setCohortDetailSessions((prev) =>
        prev.map((s) =>
          String(s.id) === String(targetSessionId)
            ? { ...s, status: 'REPLAY_READY', videoR2Key: res.videoR2Key }
            : s
        )
      );
      await refetchSchedule();
    } catch (err) {
      setDraftVideoNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể công bố bản ghi lúc này.',
      });
    } finally {
      setIsPublishingDraftVideo(false);
    }
  };

  const handleRemindStudent = async (studentId: string, name: string) => {
    const res = await teachApi.sendAiPersonalizedReminder(studentId);
    setRemindedEnrollmentIds((prev) => ({ ...prev, [studentId]: true }));
    await refetchSchedule();
    const mailNote = res.emailDelivered
      ? ' (đã gửi thông báo Web & Gmail)'
      : ' (đã gửi chuông thông báo Web · sẵn sàng khung Gmail)';
    setRemindToast(`${res.title || `Đã nhắc học AI cho ${name}`}${mailNote}`);
    setTimeout(() => setRemindToast(null), 4500);
  };

  const handleRemindAllBehind = async () => {
    const sweepRes = await teachApi.runStudyReminderSweep({ forceIgnoreCooldown: true });
    const updatedMap: Record<string, boolean> = {};
    behindStudents.forEach((st) => {
      updatedMap[st.id] = true;
    });
    setRemindedEnrollmentIds((prev) => ({ ...prev, ...updatedMap }));
    await refetchSchedule();
    setRemindToast(
      `Trợ lý AI đã chẩn đoán & gửi ${sweepRes.sentCount} lời nhắc cá nhân hóa${
        sweepRes.smtpConfigured ? ' qua Web + Gmail (điều tiết an toàn)' : ' trên Chuông thông báo Web'
      }.`
    );
    setTimeout(() => setRemindToast(null), 4500);
  };

  // Lưu tóm tắt kiến thức trọng tâm & tải tài liệu / video bổ sung cho buổi học (Cấp 3 - Khối 2)
  const handleSaveSessionSummaryAndMaterials = async (e: React.FormEvent) => {
    e.preventDefault();
    const summaryMd = formatCleanSummaryText(editSessionSummary.trim() || activeSession.aiSummaryMd);
    const matTitle = newMatTitle.trim();
    const matUrl = newMatUrl.trim();
    const res = await teachApi.updateSessionMaterials(activeSession.id, {
      aiSummaryMd: summaryMd,
      ...(matTitle
        ? {
            materialTitle: matTitle,
            materialUrl: matUrl || undefined,
            fileType: newMatType,
          }
        : {}),
    });
    updateSessionDetails(activeSession.id, {
      aiSummaryMd: summaryMd,
    });
    setCohortDetailSessions((prev) =>
      prev.map((s) =>
        String(s.id) === String(activeSession.id)
          ? {
              ...s,
              aiSummaryMd: summaryMd,
              attachmentsCount: matTitle ? s.attachmentsCount + 1 : s.attachmentsCount,
            }
          : s
      )
    );
    if (res.material) {
      setLocalMaterials((prev) => [
        res.material!,
        ...prev.filter((m) => m.id !== res.material!.id),
      ]);
      setNewMatTitle('');
      setNewMatUrl('');
    } else if (matTitle) {
      addCohortMaterial(
        selectedCohort.id,
        activeSession.sessionOrder,
        matTitle,
        newMatType,
        matUrl || undefined
      );
      setNewMatTitle('');
      setNewMatUrl('');
    }
    setSessionSavedMsg(
      matTitle
        ? `Đã lưu ghi chú tóm tắt và đính kèm "${matTitle}" cho Buổi ${activeSession.sessionOrder}.`
        : `Đã lưu ghi chú tóm tắt kiến thức trọng tâm cho Buổi ${activeSession.sessionOrder}.`
    );
    setTimeout(() => setSessionSavedMsg(null), 4000);
  };

  const handleUploadSessionPdfFile = async (targetSessionId: string, file: File) => {
    setSessionSavedMsg(null);
    setIsUploadingPdfMaterial(true);
    try {
      const res = await teachApi.uploadSessionPdfMaterial(
        targetSessionId,
        file,
        newMatTitle.trim() || undefined
      );
      if (res.material) {
        setLocalMaterials((prev) => [
          res.material,
          ...prev.filter(
            (m) =>
              m.id !== res.material.id &&
              !(
                String(m.sessionId) === String(targetSessionId) &&
                m.title.toLowerCase() === res.material.title.toLowerCase()
              )
          ),
        ]);
        setCohortDetailSessions((prev) =>
          prev.map((s) =>
            String(s.id) === String(targetSessionId)
              ? { ...s, attachmentsCount: Math.max(1, s.attachmentsCount + 1) }
              : s
          )
        );
      }
      setNewMatTitle('');
      setSessionSavedMsg(
        `Đã tải tệp PDF "${res.material?.title || file.name}" lên Cloud R2 và kích hoạt đồng bộ kho tri thức AI RAG cho Buổi ${activeSession.sessionOrder}.`
      );
      await refetchSchedule();
      setTimeout(() => setSessionSavedMsg(null), 5000);
    } catch (err) {
      setSessionSavedMsg(
        err instanceof Error
          ? `Lỗi tải PDF: ${err.message}`
          : 'Không thể tải tệp PDF lúc này, vui lòng kiểm tra tệp và thử lại.'
      );
    } finally {
      setIsUploadingPdfMaterial(false);
    }
  };

  useEffect(() => {
    return () => {
      if (quizVoiceTimerRef.current !== null) {
        window.clearInterval(quizVoiceTimerRef.current);
      }
      if (quizAudioStreamRef.current) {
        quizAudioStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const stopQuizVoiceStreamAndTimer = () => {
    if (quizVoiceTimerRef.current !== null) {
      window.clearInterval(quizVoiceTimerRef.current);
      quizVoiceTimerRef.current = null;
    }
    if (quizAudioStreamRef.current) {
      quizAudioStreamRef.current.getTracks().forEach((t) => t.stop());
      quizAudioStreamRef.current = null;
    }
  };

  const handleToggleQuizVoiceDictation = async () => {
    setQuizVoiceError(null);

    if (isRecordingQuizVoice && quizMediaRecorderRef.current) {
      setIsRecordingQuizVoice(false);
      try {
        quizMediaRecorderRef.current.stop();
      } catch {
        stopQuizVoiceStreamAndTimer();
      }
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setQuizVoiceError('Trình duyệt hiện tại không hỗ trợ thu âm Microphone trực tiếp.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      quizAudioStreamRef.current = stream;
      quizAudioChunksRef.current = [];

      const candidateMimes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ];
      const chosenMime =
        candidateMimes.find((m) =>
          typeof MediaRecorder.isTypeSupported === 'function' ? MediaRecorder.isTypeSupported(m) : false
        ) || '';

      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      quizMediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          quizAudioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const effectiveMime = recorder.mimeType || chosenMime || 'audio/webm';
        const audioBlob = new Blob(quizAudioChunksRef.current, { type: effectiveMime });
        quizAudioChunksRef.current = [];
        stopQuizVoiceStreamAndTimer();

        if (audioBlob.size < 400) {
          setQuizVoiceError('Đoạn thu âm quá ngắn. Giảng viên vui lòng nói rõ yêu cầu ra đề rồi bấm dừng nhé.');
          return;
        }

        setIsTranscribingQuizVoice(true);
        try {
          const base64Audio = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const raw = typeof reader.result === 'string' ? reader.result : '';
              const commaIdx = raw.indexOf(',');
              resolve(commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw);
            };
            reader.onerror = () => reject(new Error('Không thể đọc dữ liệu âm thanh'));
            reader.readAsDataURL(audioBlob);
          });

          const sttRes = await teachApi.transcribeInstructorVoicePrompt({
            audioBase64: base64Audio,
            mimeType: effectiveMime,
            sessionId: activeSession.id,
          });

          const spokenText = (sttRes.transcript || '').trim();
          if (!spokenText) {
            setQuizVoiceError('Whisper chưa nhận diện được giọng nói rõ ràng. Vui lòng thử thu lại gần Mic hơn.');
          } else {
            setAiQuizInstructorPrompt((prev) =>
              prev.trim() ? `${prev.trim()} ${spokenText}` : spokenText
            );
          }
        } catch (err) {
          setQuizVoiceError(
            err instanceof Error
              ? `Không thể gỡ băng giọng nói: ${err.message}`
              : 'Không thể kết nối dịch vụ Whisper lúc này.'
          );
        } finally {
          setIsTranscribingQuizVoice(false);
        }
      };

      recorder.start(250);
      setQuizVoiceSeconds(0);
      setIsRecordingQuizVoice(true);
      quizVoiceTimerRef.current = window.setInterval(() => {
        setQuizVoiceSeconds((prev) => prev + 1);
      }, 1000);
    } catch {
      stopQuizVoiceStreamAndTimer();
      setIsRecordingQuizVoice(false);
      setQuizVoiceError('Vui lòng cấp quyền truy cập Microphone trên trình duyệt để thu âm yêu cầu ra đề.');
    }
  };

  // Sinh câu hỏi trắc nghiệm linh hoạt theo số lượng, độ khó và định hướng riêng (hoặc mặc định) -> Bản nháp (DRAFT)
  const handleAutoSuggest5QuestionsForSession = async () => {
    if (isGeneratingAiQuiz) return;
    const clampedCount = Math.min(25, Math.max(1, Math.round(aiQuizQuestionCount || 5)));
    setIsGeneratingAiQuiz(true);
    try {
      const res = await teachApi.generateSessionQuizByAi(activeSession.id, {
        questionCount: clampedCount,
        difficulty: aiQuizDifficulty,
        instructorPrompt: aiQuizInstructorPrompt.trim() || undefined,
        mode: aiQuizMode,
      });
      if (res.assessmentId) {
        setSessionAssessmentIdById((prev) => ({
          ...prev,
          [activeSession.id]: res.assessmentId,
        }));
      }
      const suggested: McqQuestionItem[] = res.items.map((q, idx) => ({
        ...q,
        number: idx + 1,
        scenarioTag:
          q.scenarioTag ||
          `Câu ${idx + 1}/${res.items.length} · Buổi ${activeSession.sessionOrder}`,
      }));
      setSessionQuizzesById((prev) => ({
        ...prev,
        [activeSession.id]: suggested,
      }));
      setSessionQuizStatusById((prev) => ({
        ...prev,
        [activeSession.id]: res.status,
      }));

      const diffLabelMap: Record<QuizDifficultyLevel, string> = {
        MIXED: 'phân hóa cân đối',
        EASY: 'cơ bản',
        MEDIUM: 'trung bình thực hành',
        HARD: 'nâng cao / tình huống',
      };
      const modeDesc = aiQuizInstructorPrompt.trim()
        ? 'theo định hướng riêng của giảng viên'
        : `ở chế độ mặc định (${diffLabelMap[aiQuizDifficulty]})`;

      setQuizNotice(
        `Đã sinh xong bộ đề gồm ${suggested.length} câu hỏi ${modeDesc} ở trạng thái Bản nháp. Giảng viên có thể chỉnh sửa thêm hoặc bấm "Duyệt & Xuất bản đề".`
      );
      setTimeout(() => setQuizNotice(null), 6000);
    } catch (err) {
      setQuizNotice(
        err instanceof Error
          ? `Không thể sinh câu hỏi lúc này: ${err.message}`
          : 'Không thể sinh câu hỏi lúc này, vui lòng thử lại.'
      );
      setTimeout(() => setQuizNotice(null), 5000);
    } finally {
      setIsGeneratingAiQuiz(false);
    }
  };

  const handleDeleteSessionQuestion = async (removeIdx: number) => {
    const nextList = currentSessionQuestions
      .filter((_, idx) => idx !== removeIdx)
      .map((q, idx) => ({
        ...q,
        number: idx + 1,
      }));

    const targetSessionAssessmentId =
      sessionAssessmentIdById[activeSession.id] ||
      activeSession.assessmentId ||
      `quiz-${activeSession.id}`;

    const res = await teachApi.publishAssessment(
      targetSessionAssessmentId,
      nextList,
      'DRAFT'
    );
    setSessionQuizzesById((prev) => ({
      ...prev,
      [activeSession.id]: nextList,
    }));
    setSessionQuizStatusById((prev) => ({
      ...prev,
      [activeSession.id]: res.status,
    }));
    if (editingQuestionIdx !== null) {
      if (editingQuestionIdx === removeIdx) {
        setShowAddSessionQForm(false);
        setEditingQuestionIdx(null);
      } else if (editingQuestionIdx > removeIdx) {
        // Danh sách đã dồn lại 1 vị trí sau khi xóa câu phía trước, nên form đang sửa phải trỏ lại đúng câu
        setEditingQuestionIdx(editingQuestionIdx - 1);
      }
    }
    setQuizNotice(
      `Đã xóa Câu hỏi số ${removeIdx + 1} (còn ${nextList.length} câu ở trạng thái Bản nháp). Hãy bấm "Duyệt & Xuất bản đề" khi hoàn tất.`
    );
    setTimeout(() => setQuizNotice(null), 4500);
  };

  // Duyệt & Xuất bản bộ đề buổi học
  const handlePublishSessionQuiz = async () => {
    const targetAssessmentId =
      sessionAssessmentIdById[activeSession.id] ||
      activeSession.assessmentId ||
      `quiz-${activeSession.id}`;
    const res = await teachApi.publishAssessment(
      targetAssessmentId,
      currentSessionQuestions
    );
    setSessionQuizStatusById((prev) => ({
      ...prev,
      [activeSession.id]: res.status,
    }));
    setQuizNotice(
      `Đã duyệt & xuất bản bộ đề (${currentSessionQuestions.length} câu trắc nghiệm) cho học viên Buổi ${activeSession.sessionOrder}.`
    );
    setTimeout(() => setQuizNotice(null), 4500);
  };

  // Duyệt & Xuất bản đề thi cuối khóa
  const handlePublishFinalExam = async () => {
    const targetFinalAssessmentId =
      finalExamAssessmentId || `final-exam-${selectedCohort.id}`;
    const res = await teachApi.publishAssessment(
      targetFinalAssessmentId,
      finalMcqList
    );
    setFinalExamPublishStatus(res.status);
    setFinalExamSavedNotice(
      `Đã duyệt & xuất bản đề thi tốt nghiệp cuối khóa (${finalMcqList.length} câu trắc nghiệm) cho lớp ${selectedCohort.code}.`
    );
    setTimeout(() => setFinalExamSavedNotice(null), 4500);
  };

  const openEditSessionQuestion = (idx: number) => {
    const q = currentSessionQuestions[idx];
    if (!q) return;
    setEditingQuestionIdx(idx);
    setNewQPrompt(q.prompt);
    setNewQOptA(q.options[0] || '');
    setNewQOptB(q.options[1] || '');
    setNewQOptC(q.options[2] || '');
    setNewQOptD(q.options[3] || '');
    setNewQCorrectIdx(q.correctIndex);
    setNewQExplanation(q.explanation);
    setNewQSkillCode(q.skillCode || cohortCourseSkills[0]?.code || '');
    setShowAddSessionQForm(true);
  };

  const openNewSessionQuestion = () => {
    setEditingQuestionIdx(null);
    setNewQPrompt('');
    setNewQOptA('');
    setNewQOptB('');
    setNewQOptC('');
    setNewQOptD('');
    setNewQCorrectIdx(0);
    setNewQExplanation('');
    setNewQSkillCode(cohortCourseSkills[0]?.code || currentSessionQuestions[0]?.skillCode || '');
    setShowAddSessionQForm(true);
  };

  const handleSaveSessionQuestionForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newQPrompt.trim() || !newQOptA.trim() || !newQOptB.trim()) return;

    const list = [...currentSessionQuestions];
    const isEditing = editingQuestionIdx !== null && Boolean(list[editingQuestionIdx]);
    const selectedSkill =
      cohortCourseSkills.find((s) => s.code === newQSkillCode) || cohortCourseSkills[0];
    if (editingQuestionIdx !== null && list[editingQuestionIdx]) {
      list[editingQuestionIdx] = {
        ...list[editingQuestionIdx],
        prompt: newQPrompt.trim(),
        options: [
          newQOptA.trim(),
          newQOptB.trim(),
          newQOptC.trim() || 'Phương án C',
          newQOptD.trim() || 'Phương án D',
        ],
        correctIndex: newQCorrectIdx,
        explanation:
          newQExplanation.trim() ||
          'Giải thích đáp án đúng dựa trên nội dung trọng tâm của buổi học.',
        skillId: selectedSkill?.id ?? list[editingQuestionIdx].skillId,
        skillCode: selectedSkill?.code ?? list[editingQuestionIdx].skillCode,
        skillName: selectedSkill?.name ?? list[editingQuestionIdx].skillName,
      };
    } else {
      const nextNum = list.length + 1;
      list.push({
        number: nextNum,
        scenarioTag: `Câu ${nextNum} · Buổi ${activeSession.sessionOrder}`,
        prompt: newQPrompt.trim(),
        options: [
          newQOptA.trim(),
          newQOptB.trim(),
          newQOptC.trim() || 'Phương án C',
          newQOptD.trim() || 'Phương án D',
        ],
        correctIndex: newQCorrectIdx,
        explanation:
          newQExplanation.trim() ||
          'Giải thích đáp án đúng dựa trên nội dung trọng tâm của buổi học.',
        skillId: selectedSkill?.id,
        skillCode: selectedSkill?.code || 'GENERAL',
        skillName: selectedSkill?.name || 'Kiến thức trọng tâm buổi học',
        reviewTimestampLabel: '00:10 — 00:25',
        reviewJumpSec: 10,
        slideLabel: 'Slide bài giảng',
      });
    }

    const targetSessionAssessmentId =
      sessionAssessmentIdById[activeSession.id] ||
      activeSession.assessmentId ||
      `quiz-${activeSession.id}`;
    const res = await teachApi.publishAssessment(
      targetSessionAssessmentId,
      list,
      'DRAFT'
    );
    const detail = await teachApi.getInstructorSessionDetail(
      selectedCohortId,
      activeSession.id
    );
    setSessionQuizzesById((prev) => ({
      ...prev,
      [activeSession.id]: detail.questions ?? list,
    }));
    setSessionQuizStatusById((prev) => ({
      ...prev,
      [activeSession.id]: res.status,
    }));
    setQuizNotice(
      isEditing
        ? `Đã lưu cập nhật Câu hỏi số ${(editingQuestionIdx ?? 0) + 1} của Buổi ${activeSession.sessionOrder} lên hệ thống.`
        : `Đã lưu Câu hỏi số ${list.length} vào bài kiểm tra cuối Buổi ${activeSession.sessionOrder}.`
    );
    setShowAddSessionQForm(false);
    setEditingQuestionIdx(null);
    setTimeout(() => setQuizNotice(null), 4000);
  };

  // Thêm câu hỏi mới vào Đề thi tốt nghiệp cuối khóa của lớp (Cấp 2) -> Gửi API lưu bản nháp
  const handleAddFinalExamQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newQPrompt.trim() || !newQOptA.trim() || !newQOptB.trim()) return;
    const nextNum = finalMcqList.length + 1;
    const selectedSkill =
      cohortCourseSkills.find((s) => s.code === newQSkillCode) || cohortCourseSkills[0];
    const created: McqQuestionItem = {
      number: nextNum,
      scenarioTag: `Câu ${nextNum} · Đề thi tốt nghiệp ${selectedCohort.code}`,
      prompt: newQPrompt.trim(),
      options: [
        newQOptA.trim(),
        newQOptB.trim(),
        newQOptC.trim() || 'Phương án C',
        newQOptD.trim() || 'Phương án D',
      ],
      correctIndex: newQCorrectIdx,
      explanation:
        newQExplanation.trim() ||
        'Giải thích đáp án đúng cho câu hỏi thi tốt nghiệp cuối khóa.',
      skillId: selectedSkill?.id,
      skillCode: selectedSkill?.code || 'GENERAL',
      skillName: selectedSkill?.name || 'Kiến thức tổng hợp toàn khóa',
      reviewTimestampLabel: 'Ôn tập cuối khóa',
      reviewJumpSec: 10,
      slideLabel: 'Tài liệu ôn tập',
    };
    const nextList = [...finalMcqList, created];
    const targetFinalAssessmentId =
      finalExamAssessmentId || `final-exam-${selectedCohort.id}`;
    const res = await teachApi.publishAssessment(
      targetFinalAssessmentId,
      nextList,
      'DRAFT'
    );
    const detail = await teachApi.getInstructorCohortDetail(selectedCohort.id);
    if (detail.finalExamQuestions) {
      setFinalMcqList(detail.finalExamQuestions);
    }
    setFinalExamPublishStatus(res.status);
    setShowAddFinalQForm(false);
    setNewQPrompt('');
    setNewQOptA('');
    setNewQOptB('');
    setNewQOptC('');
    setNewQOptD('');
    setNewQExplanation('');
    setFinalExamSavedNotice(
      `Đã thêm Câu hỏi số ${nextNum} (Trạng thái: Bản nháp). Hãy bấm "Duyệt & Xuất bản đề" để áp dụng cho lớp ${selectedCohort.code}.`
    );
    setTimeout(() => setFinalExamSavedNotice(null), 4500);
  };

  const handleExamDecision = async (
    reviewId: string,
    decision: 'APPROVED' | 'RETAKE_REQUIRED',
    note?: string
  ) => {
    await teachApi.reviewExamProctoring(reviewId, decision, note);
    setExamReviews((prev) =>
      prev.map((item) =>
        item.id === reviewId
          ? {
              ...item,
              decision,
              ...(note && note.trim() ? { instructorReviewNote: note.trim() } : {}),
            }
          : item
      )
    );
    await refetchSchedule();
  };

  const handleToggleVerifyThread = async (threadId: string, currentVerified: boolean) => {
    const nextVerified = !currentVerified;
    try {
      await teachApi.verifyDiscussionThread(threadId, nextVerified);
    } catch {
      // Optimistic fallback if already updated
    }
    setVerifiedThreadIds((prev) => {
      const cleaned = prev.filter((id) => id !== threadId && id !== `unverify:${threadId}`);
      return nextVerified ? [...cleaned, threadId] : [...cleaned, `unverify:${threadId}`];
    });
  };

  const combinedMaterials = (() => {
    const map = new Map<string, CohortMaterial>();
    for (const m of materials) map.set(m.id, m);
    for (const m of localMaterials) map.set(m.id, m);
    return Array.from(map.values());
  })();

  const sessionMaterials = combinedMaterials.filter(
    (m) =>
      (String(m.cohortId) === String(selectedCohort.id) &&
        m.sessionOrder === activeSession.sessionOrder) ||
      (m.sessionId && String(m.sessionId) === String(activeSession.id))
  );

  const filteredDiscussions = discussions.filter((d) => {
    if (qaCohortFilter !== 'ALL') {
      return String(d.cohortId) === String(qaCohortFilter);
    }
    return instructorCohortIds.size === 0 || instructorCohortIds.has(String(d.cohortId));
  });

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark">
      {/* ====================================================================
          LEFT SIDEBAR CỐ ĐỊNH BÊN TRÁI (6 MỤC CHỨC NĂNG — ĐỘC LẬP CỔNG GIẢNG VIÊN)
         ==================================================================== */}
      <aside className="w-full lg:w-[272px] shrink-0 lg:h-screen lg:sticky lg:top-0 bg-white dark:bg-surface-dark border-b lg:border-b-0 lg:border-r border-line dark:border-line-dark p-5 flex flex-col justify-between gap-6">
        <div className="space-y-6">
          {/* Brand + Portal Title (Khóa chặt trong Cổng Giảng Viên) */}
          <div className="pb-4 border-b border-line dark:border-line-dark flex items-center justify-between gap-3 lg:block">
            <div>
              <div className="text-lg font-bold tracking-tight text-ink dark:text-ink-dark">
                3T Academy
              </div>
              <div className="text-[11px] font-bold text-brand mt-0.5">
                Cổng Giảng Viên &amp; Trợ Giảng
              </div>
            </div>
            {/* Nút thu/mở menu — chỉ hiện trên mobile/tablet để tránh menu dọc dài tràn trang */}
            <button
              type="button"
              onClick={() => setIsMobileNavOpen((prev) => !prev)}
              aria-label={isMobileNavOpen ? 'Đóng menu' : 'Mở menu'}
              aria-expanded={isMobileNavOpen}
              className="lg:hidden shrink-0 w-9 h-9 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-center text-brand cursor-pointer"
            >
              {isMobileNavOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>

          {/* 6 Sidebar Menu Items */}
          <nav
            className={`space-y-1.5 ${isMobileNavOpen ? '' : 'hidden'} lg:block`}
            aria-label="Menu Cổng Giảng Viên và Trợ Giảng"
          >
            {sidebarItems.map((item) => {
              const Icon = item.icon;
              const active =
                instructorSidebarTab === item.id ||
                (item.id === 'MANAGE_COHORTS' && instructorSidebarTab === 'QUIZ_BUILDER');
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setInstructorSidebarTab(item.id);
                    if (item.id === 'MANAGE_COHORTS') {
                      setCohortFlowLevel('LEVEL_1_COHORTS');
                    }
                    navigate(item.path);
                    setIsMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-brand text-white shadow-card'
                      : 'text-muted dark:text-muted-dark hover:bg-canvas dark:hover:bg-canvas-dark hover:text-ink dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge && (
                    <span
                      className={`text-[10px] tabular-nums font-bold px-2 py-0.5 rounded-md ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Instructor Profile Footer & Logout */}
        <div className={`pt-4 border-t border-line dark:border-line-dark space-y-3 ${isMobileNavOpen ? '' : 'hidden'} lg:block`}>
          <div className="flex items-center gap-3">
            <AvatarWithFallback
              src={currentUser?.avatarUrl}
              name={currentUser?.fullName || 'Giảng viên'}
              className="w-10 h-10 rounded-full border border-brand shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold truncate">
                {currentUser?.fullName || 'Giảng viên'}
              </p>
              <p className="text-[11px] text-brand-hover dark:text-brand-bright font-semibold truncate">
                Giảng viên chính
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={async () => {
              await authApi.logout();
              setRole('GUEST');
              navigate('/login');
            }}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-danger text-xs font-semibold text-muted dark:text-muted-dark hover:text-danger transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Đăng xuất tài khoản giảng viên</span>
          </button>
        </div>
      </aside>

      {/* ====================================================================
          MAIN WORKSPACE AREA (KHÔNG CÓ TOP HEADER LẶP LẠI MENU)
         ==================================================================== */}
      <div className="flex-1 min-w-0 overflow-x-hidden p-6 md:p-8 pb-28 flex flex-col gap-6">
        {/* ==================================================================
            1. LỊCH DẠY HÔM NAY (/teach)
           ================================================================== */}
        {instructorSidebarTab === 'LIVE_SCHEDULE' && (
          <div className="space-y-6">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold">Lịch dạy hôm nay &amp; Trong tuần</h1>
            </div>

            {/* Thẻ Trạng thái Buổi học hôm nay (Đồng bộ trạng thái SCHEDULED/REPLAY_READY thật từ Backend) */}
            <div className="bg-white dark:bg-surface-dark rounded-2xl border-2 border-brand p-6 space-y-5 shadow-[0_1px_3px_rgba(15,23,42,0.03)]">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                  {nextScheduledSession ? (
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-bold">
                      <span className="w-2 h-2 rounded-full bg-amber-500" />
                      <span>Ca dạy sắp tới · {todaySessionCohort.code}</span>
                    </div>
                  ) : (
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright text-xs font-bold">
                      <span className="w-2 h-2 rounded-full bg-brand" />
                      <span>Đã hoàn thành các ca dạy trong lịch</span>
                    </div>
                  )}
                  <h2 className="text-lg sm:text-xl font-bold">
                    {todaySessionCohort.code ? `[${todaySessionCohort.code}] ` : ''}Buổi{' '}
                    {todaySession.sessionOrder}: {todaySession.title}
                  </h2>
                  <p className="text-xs sm:text-sm text-muted dark:text-muted-dark">
                    Lớp: <strong>{todaySessionCohort.name}</strong> · Lịch dự kiến:{' '}
                    <strong>{formatSessionDateTimeVi(todaySession.scheduledStart)}</strong> ·{' '}
                    {nextScheduledSession
                      ? 'Chuẩn bị & tải lên video bài giảng trước giờ học.'
                      : 'Các buổi trước đã có bản ghi. Mở lại để quản lý nếu cần.'}
                  </p>
                </div>

                {/* Vào quản lý buổi học để tải lên / công bố video bài giảng */}
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setInstructorSidebarTab('MANAGE_COHORTS');
                      void handleOpenSessionLevel3(todaySession.id, String(todaySession.cohortId));
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card transition-colors cursor-pointer"
                  >
                    <Film className="w-4 h-4" />
                    <span>Xem bản ghi &amp; Quản lý buổi học</span>
                  </button>
                </div>
              </div>

              {/* Các ca dạy sắp tới (đồng bộ 100% từ danh sách buổi học trạng thái SCHEDULED của giảng viên) */}
              <div className="pt-4 border-t border-line dark:border-line-dark space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-ink dark:text-ink-dark">
                    Các buổi học sắp diễn ra
                  </span>
                </div>

                {upcomingScheduledSessions.length > 0 ? (
                  <div className="relative pl-1">
                    <div className="absolute left-[27px] top-2 bottom-2 w-px bg-line dark:bg-line-dark" />
                    <div className="space-y-4">
                      {upcomingScheduledSessions.slice(0, 4).map((upcomingSess, idx) => {
                        const sessCohort =
                          effectiveCohorts.find(
                            (c) => String(c.id) === String(upcomingSess.cohortId)
                          ) ??
                          cohorts.find(
                            (c) => String(c.id) === String(upcomingSess.cohortId)
                          );
                        const rel = formatRelativeDayLabel(upcomingSess.scheduledStart);
                        const isNext = idx === 0;
                        return (
                          <div key={upcomingSess.id} className="relative flex items-start gap-4">
                            <div
                              className={`relative z-10 shrink-0 w-[54px] h-[54px] rounded-full flex flex-col items-center justify-center text-[10px] font-bold leading-tight border-2 ${
                                isNext
                                  ? 'bg-brand text-white border-brand'
                                  : 'bg-white dark:bg-surface-dark text-ink dark:text-ink-dark border-line dark:border-line-dark'
                              }`}
                            >
                              <span className="tabular-nums">{rel.chip}</span>
                              <span className="tabular-nums opacity-80">{rel.date}</span>
                            </div>
                            <div className="flex-1 min-w-0 p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center gap-3">
                              <CoverArt
                                seed={sessCohort?.code || sessCohort?.name || ''}
                                className="w-10 h-10 shrink-0"
                                iconClassName="w-5 h-5"
                                rounded="rounded-lg"
                              />
                              <div className="flex-1 min-w-0 space-y-0.5 text-xs">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="tabular-nums font-bold px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                                    {sessCohort?.code || 'LỚP HỌC'}
                                  </span>
                                  <span className="font-bold text-sm text-ink dark:text-ink-dark">
                                    Buổi {upcomingSess.sessionOrder}
                                  </span>
                                </div>
                                <div className="text-muted dark:text-muted-dark line-clamp-1">
                                  {upcomingSess.title}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setInstructorSidebarTab('MANAGE_COHORTS');
                                  void handleOpenSessionLevel3(
                                    upcomingSess.id,
                                    String(upcomingSess.cohortId)
                                  );
                                }}
                                className="px-3 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-bold text-brand-hover dark:text-brand-bright cursor-pointer shrink-0"
                              >
                                Chi tiết
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {effectiveCohorts.map((c) => {
                      const cSessions = scopedInstructorSessions.filter(
                        (s) => String(s.cohortId) === String(c.id)
                      );
                      const completedCount = cSessions.filter(
                        (s) => s.status === 'REPLAY_READY'
                      ).length;
                      return (
                        <div
                          key={c.id}
                          className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-between gap-3"
                        >
                          <div className="space-y-1 text-xs">
                            <div className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                              {c.code} · {formatScheduleSlots(c.scheduleSlots)}
                            </div>
                            <div className="font-bold text-sm">{c.name}</div>
                            <div className="text-muted dark:text-muted-dark">
                              Đã hoàn thành {completedCount}/{cSessions.length || 6} buổi học
                            </div>
                          </div>
                          <span className="px-2.5 py-1 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright text-xs font-bold shrink-0">
                            Đã có bản ghi
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Khối bên dưới: Danh sách học viên đang chậm tiến độ */}
            <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold">
                    Học viên đang chậm tiến độ
                  </h2>
                </div>

                <button
                  type="button"
                  onClick={handleRemindAllBehind}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>Gửi lời nhắc cho tất cả ({behindStudents.length})</span>
                </button>
              </div>

              {remindToast && (
                <div className="p-3 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                  ✓ {remindToast}
                </div>
              )}

              <div className="divide-y divide-line dark:divide-line-dark">
                {behindStudents.map((st) => (
                  <div
                    key={st.id}
                    className="py-4 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3">
                      <AvatarWithFallback
                        name={st.fullName}
                        className="w-10 h-10 rounded-full shrink-0"
                      />
                      <div className="space-y-0.5 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-ink dark:text-ink-dark">
                            {st.fullName}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                            {st.cohortCode}
                          </span>
                        </div>
                        <div className="text-danger font-semibold">
                          {st.missingSessionsText}
                        </div>
                        <div className="text-muted dark:text-muted-dark">
                          Email: {st.email} · Đã hoàn thành: {st.completedSessions} · Truy cập gần nhất: {st.lastActive}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      {st.reminded ? (
                        <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                          <CheckCircle2 className="w-3.5 h-3.5 text-brand" />
                          <span>Đã gửi lời nhắc</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleRemindStudent(st.id, st.fullName)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold cursor-pointer"
                        >
                          <Bell className="w-3.5 h-3.5 text-brand" />
                          <span>Gửi lời nhắc</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ==================================================================
            2. LỚP ĐANG PHỤ TRÁCH (/teach/cohorts) — LUỒNG 3 CẤP RÕ RÀNG
           ================================================================== */}
        {(instructorSidebarTab === 'MANAGE_COHORTS' ||
          instructorSidebarTab === 'QUIZ_BUILDER') && (
          <div className="space-y-6">
            {/* --------------------------------------------------------------
                CẤP 1: DANH SÁCH CÁC LỚP ĐANG DẠY HOẶC QUẢN LÝ KHÓA HỌC & ĐỀ CƯƠNG
               -------------------------------------------------------------- */}
            {cohortFlowLevel === 'LEVEL_1_COHORTS' && (
              <div className="space-y-6">
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h1 className="text-xl sm:text-2xl font-bold">
                      Quản lý Lớp học, Khóa học &amp; Chương trình Bài giảng
                    </h1>
                  </div>

                  <div className="inline-flex items-center gap-1.5 p-1.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark shrink-0">
                    <button
                      type="button"
                      onClick={() => setManageModeTab('COHORTS')}
                      className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        manageModeTab === 'COHORTS'
                          ? 'bg-brand text-white shadow-card'
                          : 'text-muted dark:text-muted-dark'
                      }`}
                    >
                      Đợt lớp đang dạy ({effectiveCohorts.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setManageModeTab('COURSES')}
                      className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        manageModeTab === 'COURSES'
                          ? 'bg-brand text-white shadow-card'
                          : 'text-muted dark:text-muted-dark'
                      }`}
                    >
                      Khóa học &amp; Đề cương
                    </button>
                  </div>
                </div>

                {manageModeTab === 'COURSES' ? (
                  <InstructorCoursesManager
                    onCohortCreated={() => {
                      void refetchInstructorCohorts();
                      void refetchSchedule();
                    }}
                  />
                ) : (

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {effectiveCohorts.map((cohort) => {
                    const cohortSessList = allInstructorSessions.filter(
                      (s) => String(s.cohortId) === String(cohort.id)
                    );
                    const countSessions = cohortSessList.length || 6;
                    const replayCount = cohortSessList.filter(
                      (s) => s.status === 'REPLAY_READY'
                    ).length;
                    const liveCount = cohortSessList.filter(
                      (s) => s.status === 'LIVE'
                    ).length;
                    const scheduledCount = cohortSessList.filter(
                      (s) => s.status === 'SCHEDULED'
                    ).length;
                    const statusDisplay =
                      liveCount > 0
                        ? `● Đang mở phòng trực tuyến (${replayCount}/${countSessions} buổi có bản ghi)`
                        : replayCount > 0 && scheduledCount > 0
                        ? `● Đang giảng dạy (${replayCount}/${countSessions} buổi có bản ghi · ${scheduledCount} buổi sắp tới)`
                        : replayCount > 0 && scheduledCount === 0
                        ? `● Đã hoàn thành (${replayCount}/${countSessions} buổi có bản ghi)`
                        : `● Sắp khai giảng (${countSessions} buổi chưa diễn ra)`;

                    return (
                      <div
                        key={cohort.id}
                        className="group bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark hover:border-brand overflow-hidden flex flex-col transition-all shadow-[0_1px_3px_rgba(15,23,42,0.03)]"
                      >
                        <div className="relative">
                          <CoverArt
                            seed={cohort.code}
                            rounded="rounded-none"
                            className="h-24 w-full"
                            iconClassName="w-20 h-20"
                          />
                          <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-black/25 backdrop-blur text-[11px] font-semibold text-white">
                            {cohort.code}
                          </span>
                          <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md bg-white/90 dark:bg-surface-dark/90 text-[11px] font-semibold text-ink dark:text-ink-dark">
                            Đề cương {cohort.curriculumVersion || 'v2026'}
                          </span>
                        </div>

                        <div className="p-6 flex flex-col justify-between gap-5 flex-1">
                        <div className="space-y-3">
                          <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                            {cohort.name}
                          </h2>

                          <div className="space-y-1.5 text-xs text-muted dark:text-muted-dark">
                            <div>
                              Lịch học cố định:{' '}
                              <strong className="text-ink dark:text-white">
                                {formatScheduleSlots(cohort.scheduleSlots)}
                              </strong>
                            </div>
                            <div>
                              Khai giảng: <strong>{cohort.startDate}</strong> · Sĩ số:{' '}
                              <strong>{cohort.enrolledCount} học viên</strong> · Thời lượng:{' '}
                              <strong>{countSessions} buổi học</strong>
                            </div>
                          </div>
                        </div>

                        <div className="pt-4 border-t border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-3">
                          <span className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                            {statusDisplay}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleOpenCohortLevel2(cohort.id)}
                            className="px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer transition-colors"
                          >
                            Vào quản lý lớp
                          </button>
                        </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}
              </div>
            )}

            {/* --------------------------------------------------------------
                CẤP 2: KHÔNG GIAN RIÊNG CỦA 1 LỚP CỤ THỂ (VD: KHÓA K01)
               -------------------------------------------------------------- */}
            {cohortFlowLevel === 'LEVEL_2_COHORT_DETAIL' && (
              <div className="space-y-6">
                {/* Thanh điều hướng quay lại Cấp 1 */}
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={() => setCohortFlowLevel('LEVEL_1_COHORTS')}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-bold cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4 text-brand" />
                    <span>Quay lại danh sách các lớp đang phụ trách</span>
                  </button>

                  <div className="flex flex-wrap items-center gap-2">
                    {effectiveCohorts.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => void handleOpenCohortLevel2(c.id)}
                        className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                          String(selectedCohort.id) === String(c.id)
                            ? 'bg-brand text-white'
                            : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card'
                        }`}
                      >
                        {c.code}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Thông tin tổng quan của Lớp đang chọn */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs tabular-nums font-bold px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                        {selectedCohort.code}
                      </span>
                      <span className="text-xs font-semibold px-2.5 py-0.5 rounded bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                        Đề cương áp dụng: {selectedCohort.curriculumVersion || 'Phiên bản 2026'}
                      </span>
                    </div>
                    <h1 className="text-xl sm:text-2xl font-bold mt-1">
                      {selectedCohort.name}
                    </h1>
                    <p className="text-xs text-muted dark:text-muted-dark">
                      Lịch học chuẩn của lớp:{' '}
                      <strong>{formatScheduleSlots(selectedCohort.scheduleSlots)}</strong> · Sĩ số:{' '}
                      <strong>
                        {Math.max(selectedCohort.enrolledCount, cohortDetailEnrollments.length)} học viên
                      </strong>
                    </p>
                  </div>
                </div>

                {/* PHẦN 1 (CẤP 2): DANH SÁCH CÁC BUỔI HỌC CỦA LỚP (BUỔI 1 -> BUỔI 6) */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-lg font-bold">
                        Danh sách buổi học ({displayCohortSessions.length} buổi)
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowNewLessonForm((prev) => !prev);
                        setNewLessonNotice(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{showNewLessonForm ? 'Đóng biểu mẫu' : 'Thêm buổi học mới'}</span>
                    </button>
                  </div>

                  {newLessonNotice && (
                    <div className="p-3.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                      ✓ {newLessonNotice}
                    </div>
                  )}

                  {showNewLessonForm && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!newLessonTitle.trim()) return;
                        setNewLessonSaving(true);
                        setNewLessonNotice(null);
                        try {
                          const res = await teachApi.createCohortSession(
                            String(selectedCohort.id),
                            {
                              title: newLessonTitle.trim(),
                              aiSummaryMd: newLessonSummary.trim() || undefined,
                              scheduledStart: newLessonScheduledStart
                                ? new Date(newLessonScheduledStart).toISOString()
                                : undefined,
                            }
                          );
                          setCohortDetailSessions((prev) => [...prev, res.session]);
                          setNewLessonTitle('');
                          setNewLessonSummary('');
                          setNewLessonScheduledStart('');
                          setShowNewLessonForm(false);
                          setNewLessonNotice(
                            `Đã thêm Buổi ${res.session.sessionOrder}: "${res.session.title}" kèm đề Quiz nháp!`
                          );
                          void refetchSchedule();
                        } catch (err) {
                          setNewLessonNotice(
                            err instanceof Error
                              ? err.message
                              : 'Không thể thêm buổi học mới (kiểm tra trùng giờ dạy).'
                          );
                        } finally {
                          setNewLessonSaving(false);
                        }
                      }}
                      className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-brand space-y-3 text-xs"
                    >
                      <div className="font-bold text-sm">
                        Thêm bài học / buổi giảng bổ trợ vào lớp {selectedCohort.code}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block font-semibold mb-1">Tiêu đề buổi học *</label>
                          <input
                            type="text"
                            required
                            value={newLessonTitle}
                            onChange={(e) => setNewLessonTitle(e.target.value)}
                            placeholder="VD: Chuyên đề mở rộng — Tối ưu hóa truy vấn Vector quy mô lớn"
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold mb-1">
                            Thời gian dự kiến (tùy chọn)
                          </label>
                          <input
                            type="datetime-local"
                            value={newLessonScheduledStart}
                            onChange={(e) => setNewLessonScheduledStart(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block font-semibold mb-1">
                          Tóm tắt nội dung &amp; mục tiêu buổi học
                        </label>
                        <textarea
                          rows={2}
                          value={newLessonSummary}
                          onChange={(e) => setNewLessonSummary(e.target.value)}
                          placeholder="Tóm tắt kiến thức trọng tâm để Trợ giảng AI và học viên nắm bắt..."
                          className="w-full p-3 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card"
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowNewLessonForm(false)}
                          className="px-3.5 py-2 rounded-xl border border-line dark:border-line-dark font-semibold cursor-pointer"
                        >
                          Hủy
                        </button>
                        <button
                          type="submit"
                          disabled={newLessonSaving}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white font-bold cursor-pointer disabled:opacity-60"
                        >
                          {newLessonSaving ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Save className="w-3.5 h-3.5" />
                          )}
                          <span>Lưu buổi học mới</span>
                        </button>
                      </div>
                    </form>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {displayCohortSessions.map((sess) => {
                      const statusBadge =
                        sess.status === 'REPLAY_READY'
                          ? {
                              label: 'Đã hoàn thành - Có bản ghi',
                              cls: 'bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright',
                            }
                          : sess.status === 'LIVE'
                          ? {
                              label: 'Đang dạy trực tuyến',
                              cls: 'bg-danger/15 text-danger',
                            }
                          : {
                              label: 'Sắp tới - Chưa có bản ghi',
                              cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
                            };

                      return (
                        <div
                          key={sess.id}
                          className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand flex flex-col justify-between gap-4 transition-all"
                        >
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="tabular-nums text-xs font-bold text-brand-hover dark:text-brand-bright">
                                Buổi {sess.sessionOrder.toString().padStart(2, '0')} ·{' '}
                                {formatSessionDateTimeVi(sess.scheduledStart)}
                              </span>
                              <span
                                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-md ${statusBadge.cls}`}
                              >
                                {statusBadge.label}
                              </span>
                            </div>

                            <h3 className="text-sm sm:text-base font-bold text-ink dark:text-ink-dark">
                              {sess.title}
                            </h3>

                            <p className="text-xs text-muted dark:text-muted-dark line-clamp-2 leading-relaxed">
                              {formatCleanSummaryText(sess.aiSummaryMd)}
                            </p>
                          </div>

                          <div className="pt-3 border-t border-line dark:border-line-dark flex items-center justify-between gap-2 text-xs">
                            <span className="text-muted dark:text-muted-dark">
                              {sess.quizQuestions && sess.quizQuestions.length > 0 ? `${sess.quizQuestions.length} câu trắc nghiệm mở khóa` : 'Bài kiểm tra trắc nghiệm mở khóa'} · {sess.attachmentsCount} tài liệu
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleOpenSessionLevel3(sess.id)}
                              className="px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white font-bold cursor-pointer transition-colors"
                            >
                              Quản lý chi tiết Buổi {sess.sessionOrder}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* PHẦN 2 (CẤP 2): ĐỀ THI TỐT NGHIỆP CUỐI KHÓA CỦA LỚP (25 CÂU TRẮC NGHIỆM A, B, C, D) */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Award className="w-5 h-5 text-brand" />
                        <h2 className="text-lg font-bold">
                          Đề thi tốt nghiệp cuối khóa ({finalMcqList.length} câu)
                        </h2>
                        <span
                          className={`text-[11px] tabular-nums font-bold px-2.5 py-0.5 rounded-md ${
                            finalExamPublishStatus === 'PUBLISHED'
                              ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                              : 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30'
                          }`}
                        >
                          {finalExamPublishStatus === 'PUBLISHED'
                            ? 'Đã xuất bản'
                            : 'Bản nháp'}
                        </span>
                      </div>
                      <p className="text-xs text-muted dark:text-muted-dark mt-1">
                        Chấm điểm tự động 100% trắc nghiệm.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setShowAddFinalQForm((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-brand text-brand-hover dark:text-brand-bright text-xs font-bold cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Thêm câu hỏi vào đề thi cuối khóa</span>
                      </button>

                      <button
                        type="button"
                        onClick={handlePublishFinalExam}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Duyệt &amp; Xuất bản đề</span>
                      </button>
                    </div>
                  </div>

                  {finalExamSavedNotice && (
                    <div className="p-3.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                      ✓ {finalExamSavedNotice}
                    </div>
                  )}

                  {showAddFinalQForm && (
                    <form
                      onSubmit={handleAddFinalExamQuestion}
                      className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-brand space-y-4"
                    >
                      <h3 className="text-sm font-bold">
                        Thêm câu hỏi trắc nghiệm mới vào Đề thi cuối khóa ({selectedCohort.code})
                      </h3>
                      <div>
                        <label className="block text-xs font-semibold mb-1">Nội dung câu hỏi</label>
                        <textarea
                          rows={2}
                          required
                          value={newQPrompt}
                          onChange={(e) => setNewQPrompt(e.target.value)}
                          placeholder="Nhập câu hỏi lý thuyết hoặc tình huống thực tế..."
                          className="w-full p-3 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="text"
                          required
                          value={newQOptA}
                          onChange={(e) => setNewQOptA(e.target.value)}
                          placeholder="Đáp án A"
                          className="px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                        <input
                          type="text"
                          required
                          value={newQOptB}
                          onChange={(e) => setNewQOptB(e.target.value)}
                          placeholder="Đáp án B"
                          className="px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                        <input
                          type="text"
                          value={newQOptC}
                          onChange={(e) => setNewQOptC(e.target.value)}
                          placeholder="Đáp án C"
                          className="px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                        <input
                          type="text"
                          value={newQOptD}
                          onChange={(e) => setNewQOptD(e.target.value)}
                          placeholder="Đáp án D"
                          className="px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold mb-1">Đáp án đúng</label>
                          <select
                            value={newQCorrectIdx}
                            onChange={(e) => setNewQCorrectIdx(Number(e.target.value))}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs font-bold"
                          >
                            <option value={0}>Đáp án A</option>
                            <option value={1}>Đáp án B</option>
                            <option value={2}>Đáp án C</option>
                            <option value={3}>Đáp án D</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold mb-1">
                            Kỹ năng đánh giá (thuộc khóa học)
                          </label>
                          <select
                            value={newQSkillCode || cohortCourseSkills[0]?.code || ''}
                            onChange={(e) => setNewQSkillCode(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs font-semibold"
                          >
                            {cohortCourseSkills.length > 0 ? (
                              cohortCourseSkills.map((sk) => (
                                <option key={sk.id} value={sk.code}>
                                  {sk.name} ({sk.code})
                                </option>
                              ))
                            ) : (
                              <option value="">Kỹ năng mặc định của khóa học</option>
                            )}
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-semibold mb-1">
                            Giải thích đáp án đúng
                          </label>
                          <input
                            type="text"
                            value={newQExplanation}
                            onChange={(e) => setNewQExplanation(e.target.value)}
                            placeholder="Giải thích ngắn gọn vì sao phương án này đúng..."
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowAddFinalQForm(false)}
                          className="px-4 py-2 rounded-xl border border-line dark:border-line-dark text-xs font-semibold cursor-pointer"
                        >
                          Hủy
                        </button>
                        <button
                          type="submit"
                          className="px-4 py-2 rounded-xl bg-brand text-white text-xs font-bold cursor-pointer"
                        >
                          Lưu câu hỏi vào đề thi
                        </button>
                      </div>
                    </form>
                  )}

                  {showFinalQuestionsPreview ? (
                    <>
                      <div className="space-y-3">
                        {(showAllFinalQuestions ? finalMcqList : finalMcqList.slice(0, 4)).map(
                          (q, idx) => (
                            <div
                              key={q.number}
                              className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2.5"
                            >
                              <div className="flex items-center justify-between text-xs">
                                <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                  Câu {idx + 1}/{finalMcqList.length}
                                </span>
                                <span className="tabular-nums text-[11px] px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold">
                                  Đáp án đúng: {['A', 'B', 'C', 'D'][q.correctIndex]}
                                </span>
                              </div>
                              <p className="text-xs sm:text-sm font-bold">{q.prompt}</p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                {q.options.map((opt, oIdx) => (
                                  <div
                                    key={oIdx}
                                    className={`p-2.5 rounded-lg border ${
                                      oIdx === q.correctIndex
                                        ? 'bg-brand-soft/60 dark:bg-brand-soft-dark border-brand font-semibold'
                                        : 'bg-white dark:bg-surface-dark border-line dark:border-line-dark'
                                    }`}
                                  >
                                    <span className="tabular-nums font-bold mr-1.5">
                                      {['A', 'B', 'C', 'D'][oIdx]}.
                                    </span>
                                    <span>{opt}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {finalMcqList.length > 4 && (
                          <button
                            type="button"
                            onClick={() => setShowAllFinalQuestions((prev) => !prev)}
                            className="flex-1 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold text-brand-hover dark:text-brand-bright cursor-pointer"
                          >
                            {showAllFinalQuestions
                              ? 'Thu gọn danh sách'
                              : `Xem thêm ${finalMcqList.length - 4} câu còn lại`}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setShowFinalQuestionsPreview(false);
                            setShowAllFinalQuestions(false);
                          }}
                          className="flex-1 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold text-muted dark:text-muted-dark cursor-pointer"
                        >
                          Ẩn đề thi
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowFinalQuestionsPreview(true)}
                      className="w-full py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold text-brand-hover dark:text-brand-bright cursor-pointer"
                    >
                      Xem đề thi ({finalMcqList.length} câu)
                    </button>
                  )}
                </div>

                {/* PHẦN 3 (CẤP 2): BẢNG TIẾN ĐỘ & ĐIỂM SỐ CỦA HỌC VIÊN TRONG LỚP */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-bold">
                        Học viên trong lớp ({selectedCohort.code})
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setStudentMgmtCohortFilter(String(selectedCohort.id));
                        setInstructorSidebarTab('STUDENT_MANAGEMENT');
                        navigate('/teach/students');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-brand text-brand-hover dark:text-brand-bright text-xs font-bold cursor-pointer hover:bg-brand-soft/40"
                    >
                      <UserCheck className="w-4 h-4" />
                      <span>Mở Quản lý học viên toàn diện</span>
                    </button>
                  </div>

                  {cohortDetailEnrollments.length === 0 ? (
                    <div className="p-6 rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-line dark:border-line-dark text-center space-y-1">
                      <div className="text-xs font-bold text-ink dark:text-ink-dark">
                        Chưa có học viên nào hoàn tất ghi danh vào lớp {selectedCohort.code}
                      </div>
                      <p className="text-[11px] text-muted dark:text-muted-dark">
                        Ngay khi học viên thanh toán học phí qua VietQR/SePay, hồ sơ học viên sẽ tự động đồng bộ vào danh sách này.
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-line dark:border-line-dark text-muted dark:text-muted-dark">
                            <th className="py-3 px-3 font-semibold">Học viên</th>
                            <th className="py-3 px-3 font-semibold">Mã đơn &amp; Ngày đăng ký</th>
                            <th className="py-3 px-3 font-semibold">Tiến độ buổi học</th>
                            <th className="py-3 px-3 font-semibold">Điểm trung bình</th>
                            <th className="py-3 px-3 font-semibold">Câu hỏi đã đặt</th>
                            <th className="py-3 px-3 font-semibold">Trạng thái</th>
                            <th className="py-3 px-3 font-semibold text-right">Hồ sơ</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line dark:divide-line-dark">
                          {cohortDetailEnrollments.map((enr) => {
                            const statusLabel =
                              enr.riskLevel === 'LOW' ? 'Đúng tiến độ' : 'Cần nhắc làm bài';
                            return (
                              <tr key={enr.id} className="hover:bg-canvas/60 dark:hover:bg-canvas-dark/60">
                                <td className="py-3 px-3">
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-ink dark:text-ink-dark">
                                      {enr.studentName}
                                    </span>
                                    {enr.isNewEnrollment && (
                                      <span className="px-2 py-0.5 rounded bg-brand/15 text-brand-hover dark:text-brand-bright tabular-nums text-[10px] font-bold">
                                        MỚI ĐĂNG KÝ
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-muted dark:text-muted-dark">
                                    {enr.studentEmail}
                                  </div>
                                </td>
                                <td className="py-3 px-3">
                                  <div className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                    {enr.orderCode || 'Đã kích hoạt'}
                                  </div>
                                  <div className="text-[11px] text-muted dark:text-muted-dark">
                                    {enr.enrolledAtFormatted || enr.lastActivityAt?.slice(0, 10)}
                                  </div>
                                </td>
                                <td className="py-3 px-3 tabular-nums font-semibold">
                                  {enr.completedSessionsCount}/{enr.totalSessionsCount} buổi
                                </td>
                                <td className="py-3 px-3 tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                  {(enr.avgScorePct / 10).toFixed(1)} / 10
                                </td>
                                <td className="py-3 px-3 tabular-nums font-semibold">
                                  {enr.questionsCount ?? 0} câu hỏi
                                </td>
                                <td className="py-3 px-3">
                                  <span
                                    className={`inline-flex px-2.5 py-1 rounded-md font-bold text-[11px] ${
                                      statusLabel === 'Đúng tiến độ'
                                        ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                                        : 'bg-warning/15 text-warning'
                                    }`}
                                  >
                                    {statusLabel}
                                  </span>
                                </td>
                                <td className="py-3 px-3 text-right">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedStudentDetail(enr)}
                                    className="px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-brand-hover dark:text-brand-bright font-bold cursor-pointer"
                                  >
                                    Xem chi tiết
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* --------------------------------------------------------------
                CẤP 3: MÀN HÌNH CHI TIẾT RỘNG RÃI DÀNH RIÊNG CHO 1 BUỔI HỌC
               -------------------------------------------------------------- */}
            {cohortFlowLevel === 'LEVEL_3_SESSION_DETAIL' && (
              <div className="space-y-6">
                {/* Thanh điều hướng quay lại Cấp 2 + Chuyển nhanh giữa các buổi trong lớp */}
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={() => setCohortFlowLevel('LEVEL_2_COHORT_DETAIL')}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-bold cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4 text-brand" />
                    <span>Quay lại {selectedCohort.name}</span>
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {displayCohortSessions.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => handleOpenSessionLevel3(s.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs tabular-nums font-bold cursor-pointer ${
                          s.id === activeSession.id
                            ? 'bg-brand text-white'
                            : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card'
                        }`}
                      >
                        Buổi {s.sessionOrder}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Thông tin cố định của Buổi học (Tên buổi học & Lịch học do Học viện thiết lập — Không cho sửa tên / đổi lịch) */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs tabular-nums font-bold px-2.5 py-1 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                        {selectedCohort.code} · Buổi {activeSession.sessionOrder}
                      </span>
                      <span className="text-xs tabular-nums text-muted dark:text-muted-dark">
                        Lịch học cố định: {formatSessionDateTimeVi(activeSession.scheduledStart)}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted dark:text-muted-dark px-2.5 py-1 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                      <Lock className="w-3.5 h-3.5 text-brand" />
                      Đề cương &amp; Lịch học chuẩn của Học viện
                    </span>
                  </div>
                  <h1 className="text-xl sm:text-2xl font-bold">
                    Buổi {activeSession.sessionOrder}: {activeSession.title}
                  </h1>
                </div>

                {/* KHỐI 1 (CẤP 3): KHU VỰC VIDEO BÀI GIẢNG / BẢN GHI BUỔI HỌC */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Video className="w-5 h-5 text-brand" />
                      <h2 className="text-lg font-bold">
                        Video bài giảng
                      </h2>
                    </div>
                    <span
                      className={`text-xs font-bold px-3 py-1 rounded-lg ${
                        activeSession.status === 'REPLAY_READY'
                          ? 'bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright'
                          : activeSession.status === 'LIVE'
                          ? 'bg-danger/15 text-danger'
                          : Boolean(
                              (
                                sessionVideoUrlById[activeSession.id] ||
                                activeSession.videoR2Key ||
                                ''
                              ).trim()
                            )
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/40'
                          : 'bg-slate-200/70 dark:bg-slate-800 text-muted dark:text-muted-dark'
                      }`}
                    >
                      {activeSession.status === 'REPLAY_READY'
                        ? 'Đã công bố & Khóa bản ghi chính thức'
                        : activeSession.status === 'LIVE'
                        ? activeSession.scheduledStart
                          ? `Đang phát trực tuyến (${formatSessionDateTimeVi(activeSession.scheduledStart)})`
                          : 'Đang phát trực tuyến'
                        : Boolean(
                            (
                              sessionVideoUrlById[activeSession.id] ||
                              activeSession.videoR2Key ||
                              ''
                            ).trim()
                          )
                        ? 'Bản nháp Video thay thế (Chưa mở cho học viên)'
                        : 'Buổi học sắp tới — Chưa có bản ghi'}
                    </span>
                  </div>

                  {draftVideoNotice && (
                    <div
                      className={`p-3.5 rounded-xl text-xs font-semibold border ${
                        draftVideoNotice.type === 'error'
                          ? 'bg-rose-500/10 border-rose-500/40 text-rose-700 dark:text-rose-300'
                          : 'bg-ink-dark dark:bg-brand-soft-dark border-brand/50 text-brand-strong dark:text-brand-bright'
                      }`}
                    >
                      {draftVideoNotice.text}
                    </div>
                  )}

                  {/* Trường hợp 2: Buổi học đã dạy xong (REPLAY_READY) -> Hiển thị Bản ghi chính thức & Khóa vĩnh viễn trạng thái */}
                  {activeSession.status === 'REPLAY_READY' && (
                    <div className="space-y-4">
                      <SessionVideoPlayer
                        src={
                          sessionVideoUrlById[activeSession.id] ||
                          (activeSession.videoR2Key?.startsWith('http') ||
                          activeSession.videoR2Key?.startsWith('/')
                            ? activeSession.videoR2Key
                            : '')
                        }
                        title={activeSession.title}
                        compact
                        emptyTitle="Bản ghi buổi học đã lưu trữ"
                        emptyDescription="Bản ghi chính thức của buổi học đã được khóa cố định (chưa gắn đường dẫn phát trực tiếp trên trình duyệt)."
                      />

                      <div className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="inline-flex items-center gap-1.5 font-bold text-brand-strong dark:text-brand-bright">
                          <Lock className="w-3.5 h-3.5 text-brand shrink-0" />
                          <span>
                            Bản ghi đã khóa · buổi học kết thúc{' '}
                            {formatSessionDateTimeVi(activeSession.scheduledStart)}
                          </span>
                        </div>
                        <span className="px-2.5 py-1 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright tabular-nums text-[11px] font-bold shrink-0">
                          Đã chốt bản ghi
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Trường hợp 3: Buổi học chưa chốt bản ghi (SCHEDULED) -> Hỗ trợ cả Dạy trực tuyến lẫn Tải Video thay thế có bước Nháp */}
                  {activeSession.status === 'SCHEDULED' &&
                    (() => {
                      const draftVideoSrc = (
                        sessionVideoUrlById[activeSession.id] ||
                        (activeSession.videoR2Key?.startsWith('http') ||
                        activeSession.videoR2Key?.startsWith('/')
                          ? activeSession.videoR2Key
                          : '')
                      ).trim();
                      const hasDraft = Boolean(
                        draftVideoSrc || (activeSession.videoR2Key || '').trim()
                      );

                      if (hasDraft) {
                        return (
                          <div className="p-5 rounded-2xl bg-amber-500/5 dark:bg-amber-950/20 border-2 border-amber-500/40 space-y-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="space-y-1 max-w-2xl">
                                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                                  <Film className="w-4 h-4 shrink-0" />
                                  <span>
                                    Xem thử Bản nháp Video bài giảng (Học viên hiện chưa nhìn thấy video này)
                                  </span>
                                </div>
                                <p className="text-xs text-muted dark:text-muted-dark leading-relaxed">
                                  Hãy tua kiểm tra hình ảnh và âm thanh ngay bên dưới. Ở bước nháp này bạn vẫn có thể{' '}
                                  <strong>Gỡ &amp; chọn lại file khác</strong>. Một khi bấm{' '}
                                  <strong>Công bố chính thức</strong>, hệ thống sẽ mở cho học viên, tự tạo phụ đề + tri thức AI và{' '}
                                  <strong>khóa cố định vĩnh viễn</strong>.
                                </p>
                              </div>
                            </div>

                            <SessionVideoPlayer
                              src={draftVideoSrc}
                              title={`[Bản nháp xem thử] ${activeSession.title}`}
                              compact
                              emptyTitle="Đã nạp đường dẫn video nháp"
                              emptyDescription="Bấm Công bố chính thức nếu đường dẫn video đã chính xác, hoặc Gỡ nháp để tải tệp khác."
                            />

                            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                              <button
                                type="button"
                                disabled={isUploadingDraftVideo || isPublishingDraftVideo}
                                onClick={() => void handleRemoveDraftVideo(activeSession.id)}
                                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white dark:bg-surface-dark border border-rose-500/40 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-bold text-rose-600 dark:text-rose-400 cursor-pointer disabled:opacity-50"
                              >
                                {isUploadingDraftVideo ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3.5 h-3.5" />
                                )}
                                <span>Gỡ bản nháp &amp; Chọn lại video khác</span>
                              </button>

                              {confirmPublishSessionId === activeSession.id ? (
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                                    Sau khi công bố sẽ khóa cố định không sửa/xóa được nữa:
                                  </span>
                                  <button
                                    type="button"
                                    disabled={isPublishingDraftVideo}
                                    onClick={() => setConfirmPublishSessionId(null)}
                                    className="px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-white dark:bg-surface-dark text-xs font-semibold cursor-pointer"
                                  >
                                    Hủy
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isPublishingDraftVideo}
                                    onClick={() => void handlePublishDraftVideo(activeSession.id)}
                                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                                  >
                                    {isPublishingDraftVideo ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Lock className="w-3.5 h-3.5" />
                                    )}
                                    <span>Xác nhận Công bố &amp; Khóa bản ghi</span>
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isUploadingDraftVideo || isPublishingDraftVideo}
                                  onClick={() => setConfirmPublishSessionId(activeSession.id)}
                                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold cursor-pointer disabled:opacity-50"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                  <span>Công bố bản ghi chính thức cho lớp</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div className="grid grid-cols-1 gap-4">
                          {/* Tải lên Video bài giảng */}
                          <div className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-col justify-between gap-3.5">
                            <div className="space-y-1.5">
                              <div className="text-xs font-bold text-prose dark:text-line-strong">
                                Tải lên Video bài giảng
                              </div>
                              <div className="text-sm font-bold">
                                Lịch dạy: {formatSessionDateTimeVi(activeSession.scheduledStart)}
                              </div>
                              <p className="text-xs text-muted dark:text-muted-dark leading-relaxed">
                                Video được nạp vào chế độ{' '}
                                <strong>Xem thử nháp</strong> trước để bạn kiểm tra, chỉ khóa cố định sau khi bấm{' '}
                                <strong>Công bố chính thức</strong>.
                              </p>
                            </div>

                            <div className="space-y-2.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-ink dark:bg-line-dark hover:opacity-90 text-white text-xs font-bold cursor-pointer">
                                  {isUploadingDraftVideo ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Upload className="w-3.5 h-3.5 text-brand-bright" />
                                  )}
                                  <span>
                                    {isUploadingDraftVideo
                                      ? 'Đang tải video nháp...'
                                      : 'Chọn tệp Video (.mp4 / .webm)'}
                                  </span>
                                  <input
                                    type="file"
                                    accept="video/mp4,video/webm,video/*"
                                    disabled={isUploadingDraftVideo}
                                    className="hidden"
                                    onChange={(e) => {
                                      const f = e.target.files?.[0];
                                      e.target.value = '';
                                      if (f) {
                                        void handleUploadDraftVideoFile(activeSession.id, f);
                                      }
                                    }}
                                  />
                                </label>
                              </div>

                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={draftVideoUrlInput}
                                  onChange={(e) => setDraftVideoUrlInput(e.target.value)}
                                  placeholder="Hoặc dán đường dẫn video .mp4 / .m3u8 có sẵn..."
                                  className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs tabular-nums"
                                />
                                {draftVideoUrlInput.trim() && (
                                  <button
                                    type="button"
                                    disabled={isUploadingDraftVideo}
                                    onClick={() =>
                                      void handleUploadDraftVideoFile(
                                        activeSession.id,
                                        undefined,
                                        draftVideoUrlInput
                                      )
                                    }
                                    className="px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer shrink-0"
                                  >
                                    Nạp xem thử
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                </div>

                {/* KHỐI 2 (CẤP 3): TÀI LIỆU, GHI CHÚ & VIDEO HƯỚNG DẪN BỔ SUNG */}
                <form
                  onSubmit={handleSaveSessionSummaryAndMaterials}
                  className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="w-5 h-5 text-brand" />
                      <h2 className="text-lg font-bold">
                        Tài liệu &amp; ghi chú bổ sung
                      </h2>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold mb-1.5">
                      Ghi chú tóm tắt kiến thức trọng tâm &amp; nội dung bổ sung sau buổi dạy
                    </label>
                    <textarea
                      rows={3}
                      value={editSessionSummary}
                      onChange={(e) => setEditSessionSummary(e.target.value)}
                      placeholder="Viết tóm tắt các ý chính, đính chính hoặc lưu ý thực hành bổ sung của buổi học này..."
                      className="w-full p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs sm:text-sm leading-relaxed"
                    />
                  </div>

                  <div className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-3">
                    <div className="text-xs font-bold text-ink dark:text-ink-dark">
                      Thêm học liệu hoặc Video hướng dẫn bổ sung cho Buổi {activeSession.sessionOrder}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold mb-1.5">
                          Tên tài liệu / Tiêu đề Video hướng dẫn bổ sung
                        </label>
                        <input
                          type="text"
                          value={newMatTitle}
                          onChange={(e) => setNewMatTitle(e.target.value)}
                          placeholder={
                            newMatType === 'VIDEO'
                              ? `VD: Video hướng dẫn bổ sung Buổi ${activeSession.sessionOrder} - Chữa bài tập thực hành.mp4`
                              : `VD: Slide bài giảng Buổi ${activeSession.sessionOrder}.pdf`
                          }
                          className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold mb-1.5">
                          Loại học liệu bổ sung
                        </label>
                        <select
                          value={newMatType}
                          onChange={(e) =>
                            setNewMatType(
                              e.target.value as
                                | 'VIDEO'
                                | 'SLIDE'
                                | 'PDF'
                                | 'REPO'
                                | 'NOTEBOOK'
                            )
                          }
                          className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs font-semibold"
                        >
                          <option value="VIDEO">Video hướng dẫn / Video bổ sung (MP4 / Link)</option>
                          <option value="SLIDE">Slide bài giảng PDF</option>
                          <option value="PDF">Tài liệu hướng dẫn / Bài tập PDF</option>
                          <option value="REPO">Source Code / GitHub Repo mẫu</option>
                          <option value="NOTEBOOK">Jupyter Notebook (.ipynb)</option>
                        </select>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="block text-xs font-semibold">
                          Tải trực tiếp tệp PDF từ máy hoặc dán Link học liệu bổ sung
                        </label>
                        <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-ink dark:bg-line-dark hover:opacity-90 text-white text-xs font-bold cursor-pointer">
                          {isUploadingPdfMaterial ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-bright" />
                          ) : (
                            <Upload className="w-3.5 h-3.5 text-brand-bright" />
                          )}
                          <span>
                            {isUploadingPdfMaterial
                              ? 'Đang đẩy PDF lên Cloud R2 & RAG...'
                              : 'Chọn tệp PDF từ máy (.pdf)'}
                          </span>
                          <input
                            type="file"
                            accept=".pdf,application/pdf"
                            disabled={isUploadingPdfMaterial}
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = '';
                              if (f) {
                                void handleUploadSessionPdfFile(activeSession.id, f);
                              }
                            }}
                          />
                        </label>
                      </div>
                      <input
                        type="text"
                        value={newMatUrl}
                        onChange={(e) => setNewMatUrl(e.target.value)}
                        placeholder={
                          newMatType === 'VIDEO'
                            ? 'VD: https://.../video-huong-dan-bo-sung.mp4'
                            : 'Hoặc dán đường dẫn ngoài (GitHub Repo / Google Colab / Link PDF có sẵn)...'
                        }
                        className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs tabular-nums"
                      />
                    </div>
                  </div>

                  {/* Danh sách tài liệu & video bổ sung hiện có của buổi học */}
                  {sessionMaterials.length > 0 && (
                    <div className="pt-2 space-y-3">
                      <div className="text-xs font-semibold text-muted dark:text-muted-dark">
                        Tài liệu &amp; Video bổ sung đã đính kèm trong Buổi {activeSession.sessionOrder} ({sessionMaterials.length}):
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {sessionMaterials.map((m) => {
                          const isVideoMat =
                            m.fileType === 'VIDEO' ||
                            m.type === 'VIDEO' ||
                            m.title.toLowerCase().endsWith('.mp4') ||
                            m.title.toLowerCase().includes('video');
                          return (
                            <div
                              key={m.id}
                              className="p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {isVideoMat ? (
                                  <Film className="w-4 h-4 text-brand shrink-0" />
                                ) : (
                                  <FileText className="w-4 h-4 text-brand shrink-0" />
                                )}
                                <div className="min-w-0">
                                  <div className="font-bold truncate">{m.title}</div>
                                  <div className="text-[11px] text-muted dark:text-muted-dark">
                                    {isVideoMat ? 'Video hướng dẫn bổ sung' : `Học liệu ${m.fileType}`} · {m.fileSize}
                                  </div>
                                </div>
                              </div>
                              {isVideoMat && m.downloadUrl && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewSuppVideoUrl((prev) =>
                                      prev === m.downloadUrl ? null : m.downloadUrl
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold text-[11px] shrink-0 cursor-pointer"
                                >
                                  {previewSuppVideoUrl === m.downloadUrl ? 'Đóng video' : 'Xem video'}
                                </button>
                              )}
                              {!isVideoMat && m.downloadUrl && (
                                <a
                                  href={m.downloadUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2.5 py-1 rounded-lg bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold text-[11px] shrink-0"
                                >
                                  Mở PDF ↗
                                </a>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {previewSuppVideoUrl && (
                        <div className="pt-2 space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-brand-hover dark:text-brand-bright">
                              Trình phát Video hướng dẫn bổ sung:
                            </span>
                            <button
                              type="button"
                              onClick={() => setPreviewSuppVideoUrl(null)}
                              className="text-xs font-semibold text-muted hover:text-danger cursor-pointer"
                            >
                              Đóng trình phát ✕
                            </button>
                          </div>
                          <SessionVideoPlayer
                            src={previewSuppVideoUrl}
                            title="Video hướng dẫn bổ sung"
                            compact
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {sessionSavedMsg && (
                    <div className="p-3 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                      ✓ {sessionSavedMsg}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Lưu tóm tắt, Tài liệu &amp; Video bổ sung</span>
                    </button>
                  </div>
                </form>

                {/* KHỐI 3 (CẤP 3): BÀI KIỂM TRA CUỐI BUỔI HỌC — TÙY CHỈNH SỐ CÂU, ĐỘ KHÓ, PROMPT RIÊNG, THU ÂM WHISPER & THÊM/SỬA/XÓA THỦ CÔNG */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h2 className="text-lg font-bold">
                          Bài kiểm tra cuối buổi ({currentSessionQuestions.length} câu)
                        </h2>
                        <span
                          className={`text-[11px] tabular-nums font-bold px-2.5 py-0.5 rounded-md ${
                            currentSessionQuizStatus === 'PUBLISHED'
                              ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                              : 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30'
                          }`}
                        >
                          {currentSessionQuizStatus === 'PUBLISHED'
                            ? 'Đã xuất bản'
                            : 'Bản nháp'}
                        </span>
                      </div>
                      <p className="text-xs text-muted dark:text-muted-dark mt-0.5">
                        Giảng viên có thể tự thêm/sửa/xóa từng câu hỏi hoặc dùng trợ lý AI sinh đề theo số lượng, độ khó và định hướng riêng (hỗ trợ thu âm giọng nói bằng Whisper).
                      </p>
                      {currentSessionQuizStatus !== 'PUBLISHED' && (
                        <p className="text-xs text-muted dark:text-muted-dark mt-0.5">
                          Rà soát rồi bấm <strong>Duyệt &amp; Xuất bản đề</strong> để mở cho học viên làm bài.
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setShowAiQuizStudio((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand-soft dark:bg-brand-soft-dark hover:bg-brand hover:text-white text-brand-strong dark:text-brand-bright text-xs font-bold transition-colors cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>{showAiQuizStudio ? 'Ẩn khung cấu hình AI ra đề' : 'Mở cấu hình AI ra đề'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={openNewSessionQuestion}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-brand text-brand-hover dark:text-brand-bright text-xs font-bold cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Thêm câu hỏi thủ công</span>
                      </button>

                      <button
                        type="button"
                        onClick={handlePublishSessionQuiz}
                        disabled={currentSessionQuestions.length === 0}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Duyệt &amp; Xuất bản đề ({currentSessionQuestions.length} câu)</span>
                      </button>
                    </div>
                  </div>

                  {/* BẢNG ĐIỀU KHIỂN AI RA ĐỀ LINH HOẠT + THU ÂM GIỌNG NÓI WHISPER */}
                  {showAiQuizStudio && (
                    <div className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-ink dark:text-ink-dark">
                          <Sparkles className="w-4 h-4 text-brand" />
                          <span>Thiết lập thông số &amp; định hướng cho AI biên soạn câu hỏi</span>
                        </div>
                        <span className="text-[11px] font-mono text-brand-hover dark:text-brand-bright">
                          Để trống ô định hướng nếu muốn sinh tự động ở chế độ mặc định
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        {/* 1. Số lượng câu hỏi */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-ink dark:text-ink-dark">
                            Số lượng câu hỏi cần sinh (1 – 25 câu)
                          </label>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {[4, 5, 8, 10, 15].map((cnt) => (
                              <button
                                key={cnt}
                                type="button"
                                onClick={() => setAiQuizQuestionCount(cnt)}
                                className={`px-2.5 py-1.5 rounded-lg font-mono text-xs font-bold border transition-colors cursor-pointer ${
                                  aiQuizQuestionCount === cnt
                                    ? 'bg-brand text-white border-brand'
                                    : 'bg-white dark:bg-surface-dark border-line dark:border-line-dark text-muted dark:text-muted-dark hover:border-brand'
                                }`}
                              >
                                {cnt}
                              </button>
                            ))}
                            <input
                              type="number"
                              min={1}
                              max={25}
                              value={aiQuizQuestionCount}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                if (Number.isFinite(val)) {
                                  setAiQuizQuestionCount(Math.min(25, Math.max(1, Math.round(val))));
                                }
                              }}
                              aria-label="Số lượng câu hỏi tùy chỉnh"
                              className="w-16 px-2.5 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark font-mono text-xs font-bold text-center"
                            />
                          </div>
                        </div>

                        {/* 2. Độ khó */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-ink dark:text-ink-dark">
                            Mức độ khó của câu hỏi
                          </label>
                          <select
                            value={aiQuizDifficulty}
                            onChange={(e) => setAiQuizDifficulty(e.target.value as QuizDifficultyLevel)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark text-xs font-semibold"
                          >
                            <option value="MIXED">Mặc định — Phân hóa cân đối (Cơ bản → Tình huống)</option>
                            <option value="EASY">Cơ bản — Nhớ &amp; hiểu khái niệm nền tảng</option>
                            <option value="MEDIUM">Trung bình — Vận dụng thực hành chuẩn</option>
                            <option value="HARD">Nâng cao — Tình huống thực chiến &amp; phân tích lỗi</option>
                          </select>
                        </div>

                        {/* 3. Chế độ cập nhật vào bộ đề */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-ink dark:text-ink-dark">
                            Cách đưa câu hỏi vào đề
                          </label>
                          <select
                            value={aiQuizMode}
                            onChange={(e) => setAiQuizMode(e.target.value as 'REPLACE' | 'APPEND')}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark text-xs font-semibold"
                          >
                            <option value="REPLACE">Tạo bộ đề mới (thay thế bản nháp hiện tại)</option>
                            <option value="APPEND">Sinh nối thêm vào các câu đang có ({currentSessionQuestions.length} câu)</option>
                          </select>
                        </div>
                      </div>

                      {/* 4. Ô nhập định hướng riêng + Thu âm giọng nói Whisper */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="text-xs font-semibold text-ink dark:text-ink-dark">
                            Định hướng ra đề riêng của Giảng viên (Prompt tùy chọn)
                          </label>

                          <div className="flex items-center gap-2">
                            {aiQuizInstructorPrompt.trim().length > 0 && (
                              <button
                                type="button"
                                onClick={() => setAiQuizInstructorPrompt('')}
                                className="text-[11px] font-semibold text-muted dark:text-muted-dark hover:text-red-500 cursor-pointer"
                              >
                                Xóa nội dung prompt
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => void handleToggleQuizVoiceDictation()}
                              disabled={isTranscribingQuizVoice}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                                isRecordingQuizVoice
                                  ? 'bg-red-600 hover:bg-red-700 text-white animate-pulse'
                                  : 'bg-white dark:bg-surface-dark border border-brand text-brand-hover dark:text-brand-bright hover:bg-brand-soft/60'
                              }`}
                            >
                              {isTranscribingQuizVoice ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  <span>Whisper đang chuyển giọng nói thành chữ...</span>
                                </>
                              ) : isRecordingQuizVoice ? (
                                <>
                                  <Square className="w-3 h-3 fill-current" />
                                  <span>
                                    Đang thu ({String(Math.floor(quizVoiceSeconds / 60)).padStart(2, '0')}:
                                    {String(quizVoiceSeconds % 60).padStart(2, '0')}) — Bấm để chèn chữ
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Mic className="w-3.5 h-3.5" />
                                  <span>Thu âm yêu cầu bằng Whisper</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        <textarea
                          rows={3}
                          value={aiQuizInstructorPrompt}
                          onChange={(e) => setAiQuizInstructorPrompt(e.target.value)}
                          placeholder="Để trống nếu dùng chế độ mặc định. Hoặc gõ / bấm thu âm yêu cầu riêng, ví dụ: 'Tập trung hỏi về quan hệ Many-to-Many và cách tách bảng trung gian trong SQL, câu hỏi ngắn gọn dễ hiểu cho sinh viên mới học...'"
                          className="w-full p-3 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark text-xs leading-relaxed focus:outline-none focus:border-brand"
                        />

                        {quizVoiceError && (
                          <div className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                            ⚠ {quizVoiceError}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <span className="text-[11px] text-muted dark:text-muted-dark">
                          {aiQuizInstructorPrompt.trim()
                            ? 'Chế độ: Ưu tiên bám sát yêu cầu riêng của Giảng viên kết hợp tài liệu buổi học.'
                            : 'Chế độ: Tự động trích xuất trọng tâm buổi học theo số lượng & mức độ khó đã chọn.'}
                        </span>

                        <button
                          type="button"
                          onClick={() => void handleAutoSuggest5QuestionsForSession()}
                          disabled={isGeneratingAiQuiz || isRecordingQuizVoice || isTranscribingQuizVoice}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-60 text-white text-xs font-bold shadow-xs cursor-pointer"
                        >
                          {isGeneratingAiQuiz ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Đang biên soạn {aiQuizQuestionCount} câu hỏi...</span>
                            </>
                          ) : (
                            <>
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>
                                {aiQuizMode === 'APPEND'
                                  ? `Sinh nối thêm ${aiQuizQuestionCount} câu hỏi bằng AI`
                                  : `Sinh ${aiQuizQuestionCount} câu hỏi gợi ý bằng AI`}
                              </span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  {quizNotice && (
                    <div className="p-3.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                      ✓ {quizNotice}
                    </div>
                  )}

                  {/* Form Thêm hoặc Sửa câu hỏi trắc nghiệm A, B, C, D của buổi học */}
                  {showAddSessionQForm && (
                    <form
                      onSubmit={handleSaveSessionQuestionForm}
                      className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-brand space-y-4"
                    >
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold">
                          {editingQuestionIdx !== null
                            ? `Chỉnh sửa Câu hỏi số ${editingQuestionIdx + 1} (Buổi ${activeSession.sessionOrder})`
                            : `Thêm câu hỏi trắc nghiệm mới (Buổi ${activeSession.sessionOrder})`}
                        </h3>
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddSessionQForm(false);
                            setEditingQuestionIdx(null);
                          }}
                          className="text-xs font-semibold text-muted cursor-pointer"
                        >
                          Đóng
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold mb-1">Nội dung câu hỏi</label>
                        <textarea
                          rows={2}
                          required
                          value={newQPrompt}
                          onChange={(e) => setNewQPrompt(e.target.value)}
                          placeholder="Nhập câu hỏi lý thuyết hoặc tình huống thực hành trong buổi học..."
                          className="w-full p-3 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold mb-1">Đáp án A</label>
                          <input
                            type="text"
                            required
                            value={newQOptA}
                            onChange={(e) => setNewQOptA(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold mb-1">Đáp án B</label>
                          <input
                            type="text"
                            required
                            value={newQOptB}
                            onChange={(e) => setNewQOptB(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold mb-1">Đáp án C</label>
                          <input
                            type="text"
                            value={newQOptC}
                            onChange={(e) => setNewQOptC(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold mb-1">Đáp án D</label>
                          <input
                            type="text"
                            value={newQOptD}
                            onChange={(e) => setNewQOptD(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold mb-1">
                            Chọn 1 đáp án đúng
                          </label>
                          <select
                            value={newQCorrectIdx}
                            onChange={(e) => setNewQCorrectIdx(Number(e.target.value))}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs font-bold"
                          >
                            <option value={0}>Đáp án A là đáp án đúng</option>
                            <option value={1}>Đáp án B là đáp án đúng</option>
                            <option value={2}>Đáp án C là đáp án đúng</option>
                            <option value={3}>Đáp án D là đáp án đúng</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold mb-1">
                            Kỹ năng đánh giá (thuộc khóa học)
                          </label>
                          <select
                            value={newQSkillCode || cohortCourseSkills[0]?.code || ''}
                            onChange={(e) => setNewQSkillCode(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs font-semibold"
                          >
                            {cohortCourseSkills.length > 0 ? (
                              cohortCourseSkills.map((sk) => (
                                <option key={sk.id} value={sk.code}>
                                  {sk.name} ({sk.code})
                                </option>
                              ))
                            ) : (
                              <option value="">Kỹ năng mặc định của khóa học</option>
                            )}
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-semibold mb-1">
                            Giải thích đáp án đúng
                          </label>
                          <input
                            type="text"
                            value={newQExplanation}
                            onChange={(e) => setNewQExplanation(e.target.value)}
                            placeholder="Giải thích ngắn gọn để học viên hiểu rõ sau khi nộp bài..."
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                          />
                        </div>
                      </div>

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddSessionQForm(false);
                            setEditingQuestionIdx(null);
                          }}
                          className="px-4 py-2 rounded-xl border border-line dark:border-line-dark text-xs font-semibold cursor-pointer"
                        >
                          Hủy
                        </button>
                        <button
                          type="submit"
                          className="px-4 py-2 rounded-xl bg-brand text-white text-xs font-bold cursor-pointer"
                        >
                          Lưu câu hỏi
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Danh sách câu hỏi trắc nghiệm của buổi học — ẩn mặc định, bấm để xem */}
                  {showSessionQuizPreview ? (
                    <>
                      <div className="space-y-3">
                        {currentSessionQuestions.map((q, idx) => (
                          <div
                            key={q.id ?? idx}
                            className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                  Câu {idx + 1}/{currentSessionQuestions.length} · Trắc nghiệm 4 đáp án (A, B, C, D)
                                </span>
                                {q.scenarioTag && (
                                  <span className="px-2 py-0.5 rounded bg-white dark:bg-surface-dark border border-line dark:border-line-dark text-[10px] font-semibold text-muted dark:text-muted-dark">
                                    {q.scenarioTag}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="tabular-nums text-[11px] px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold">
                                  Đáp án đúng: {['A', 'B', 'C', 'D'][q.correctIndex]}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openEditSessionQuestion(idx)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-[11px] font-semibold cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3 text-brand" />
                                  <span>Sửa</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteSessionQuestion(idx)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-danger hover:text-danger text-[11px] font-semibold cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3 text-danger" />
                                  <span>Xóa</span>
                                </button>
                              </div>
                            </div>

                            <p className="text-xs sm:text-sm font-bold text-ink dark:text-ink-dark">
                              {q.prompt}
                            </p>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                              {q.options.map((opt, oIdx) => {
                                const isCorrect = oIdx === q.correctIndex;
                                return (
                                  <div
                                    key={oIdx}
                                    className={`p-2.5 rounded-lg border ${
                                      isCorrect
                                        ? 'bg-brand-soft/60 dark:bg-brand-soft-dark border-brand font-semibold text-brand-strong dark:text-brand-bright'
                                        : 'bg-white dark:bg-surface-dark border-line dark:border-line-dark'
                                    }`}
                                  >
                                    <span className="tabular-nums font-bold mr-1.5">
                                      {['A', 'B', 'C', 'D'][oIdx]}.
                                    </span>
                                    <span>{opt}</span>
                                  </div>
                                );
                              })}
                            </div>

                            <div className="text-[11px] text-muted dark:text-muted-dark pt-1">
                              <strong>Giải thích:</strong> {q.explanation}
                            </div>
                          </div>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={() => setShowSessionQuizPreview(false)}
                        className="w-full py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold text-muted dark:text-muted-dark cursor-pointer"
                      >
                        Ẩn bài kiểm tra
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowSessionQuizPreview(true)}
                      className="w-full py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold text-brand-hover dark:text-brand-bright cursor-pointer"
                    >
                      Xem bài kiểm tra ({currentSessionQuestions.length} câu)
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================================================================
            3. HỎI ĐÁP HỌC VIÊN (/teach/discussions)
           ================================================================== */}
        {instructorSidebarTab === 'STUDENT_QA' && (() => {
          const isThreadVerified = (thread: (typeof filteredDiscussions)[number]) =>
            (thread.verifiedByStaff && !verifiedThreadIds.includes(`unverify:${thread.id}`)) ||
            verifiedThreadIds.includes(thread.id);

          const unansweredThreads = filteredDiscussions.filter((t) => !isThreadVerified(t));
          const answeredThreads = filteredDiscussions.filter((t) => isThreadVerified(t));
          const visibleThreads =
            qaStatusFilter === 'UNANSWERED'
              ? unansweredThreads
              : qaStatusFilter === 'ANSWERED'
                ? answeredThreads
                : filteredDiscussions;

          return (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-xl sm:text-2xl font-bold">Hỏi đáp học viên theo từng lớp</h1>
                <p className="text-xs sm:text-sm text-muted dark:text-muted-dark mt-1">
                  Câu hỏi của học viên kèm mốc thời gian trong bài giảng.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setQaCohortFilter('ALL')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                    qaCohortFilter === 'ALL'
                      ? 'bg-brand text-white'
                      : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card'
                  }`}
                >
                  Tất cả các lớp
                </button>
                {effectiveCohorts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setQaCohortFilter(c.id)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                      qaCohortFilter === c.id
                        ? 'bg-brand text-white'
                        : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card'
                    }`}
                  >
                    {c.code}
                  </button>
                ))}
              </div>
            </div>

            {/* Thanh trạng thái: Chưa trả lời / Đã xác nhận / Tất cả */}
            <div className="flex items-center gap-1 bg-white dark:bg-surface-dark p-1 rounded-xl border border-line dark:border-line-dark w-fit">
              {(
                [
                  { id: 'UNANSWERED' as const, label: 'Chưa trả lời', count: unansweredThreads.length },
                  { id: 'ANSWERED' as const, label: 'Đã xác nhận', count: answeredThreads.length },
                  { id: 'ALL' as const, label: 'Tất cả', count: filteredDiscussions.length },
                ]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setQaStatusFilter(tab.id)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer tabular-nums ${
                    qaStatusFilter === tab.id
                      ? 'bg-brand text-white'
                      : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-ink-dark'
                  }`}
                >
                  {tab.label} ({tab.count})
                </button>
              ))}
            </div>

            <div className="space-y-3">
              {visibleThreads.length === 0 ? (
                <div className="p-6 rounded-xl bg-white dark:bg-surface-dark border border-dashed border-line dark:border-line-dark text-center text-xs text-muted dark:text-muted-dark">
                  {qaStatusFilter === 'UNANSWERED'
                    ? 'Không có câu hỏi nào đang chờ trả lời — làm tốt lắm!'
                    : 'Chưa có câu hỏi thảo luận nào trong phạm vi lớp đang chọn.'}
                </div>
              ) : null}

              {visibleThreads.map((thread) => {
                const isVerified = isThreadVerified(thread);
                const realReplies = thread.replies.filter(
                  (rep) =>
                    !(
                      rep.authorName === thread.authorName &&
                      (rep.content === thread.questionBody ||
                        rep.content === thread.questionTitle)
                    )
                );

                // Thread đã xác nhận: thu gọn thành 1 dòng, bấm để mở rộng chi tiết
                if (isVerified && !expandedAnsweredThreadIds.includes(thread.id)) {
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      onClick={() =>
                        setExpandedAnsweredThreadIds((prev) => [...prev, thread.id])
                      }
                      className="w-full p-3.5 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark hover:border-brand text-left cursor-pointer flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 text-xs">
                        <CheckCircle2 className="w-4 h-4 text-brand shrink-0" />
                        <span className="px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright tabular-nums font-bold shrink-0">
                          Buổi {thread.sessionOrder}
                        </span>
                        <span className="font-bold truncate">{thread.questionTitle}</span>
                        <span className="text-muted dark:text-muted-dark shrink-0">
                          · {thread.authorName}
                        </span>
                      </div>
                      <span className="text-[11px] font-bold text-brand-hover dark:text-brand-bright shrink-0">
                        Xem chi tiết
                      </span>
                    </button>
                  );
                }

                return (
                  <div
                    key={thread.id}
                    className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright tabular-nums font-bold">
                          Buổi {thread.sessionOrder} · Mốc video {thread.timestampLabel}
                        </span>
                        <span className="font-bold">{thread.authorName}</span>
                        <span className="text-muted dark:text-muted-dark">
                          · {formatChatTimestamp(thread.createdAt)}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {isVerified && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAnsweredThreadIds((prev) =>
                                prev.filter((id) => id !== thread.id)
                              )
                            }
                            className="px-2.5 py-1 rounded-md text-[11px] font-bold text-muted dark:text-muted-dark hover:text-ink dark:hover:text-ink-dark cursor-pointer"
                          >
                            Thu gọn
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleVerifyThread(thread.id, isVerified)}
                          className={`inline-flex items-center gap-1 px-3 py-1 rounded-md font-bold cursor-pointer ${
                            isVerified
                              ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                              : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-brand" />
                          <span>
                            {isVerified
                              ? 'Đã xác nhận câu trả lời đúng'
                              : 'Xác nhận câu trả lời đúng'}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div>
                      <h3 className="text-sm font-bold">{thread.questionTitle}</h3>
                      {thread.questionBody &&
                        thread.questionBody !== thread.questionTitle && (
                          <p className="text-xs text-muted dark:text-muted-dark mt-1">
                            {thread.questionBody}
                          </p>
                        )}
                    </div>

                    {realReplies.map((rep) => (
                      <div
                        key={rep.id}
                        className="p-3.5 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-brand-hover dark:text-brand-bright">
                            {rep.authorName}
                          </span>
                          <span className="text-[11px] text-muted dark:text-muted-dark">
                            {formatChatTimestamp(rep.createdAt)}
                          </span>
                        </div>
                        <p className="text-ink dark:text-ink-dark leading-relaxed">
                          {rep.content}
                        </p>
                      </div>
                    ))}

                    {!isVerified && (
                      <div className="flex gap-2 pt-1">
                        <input
                          type="text"
                          value={replyTexts[thread.id] ?? ''}
                          onChange={(e) =>
                            setReplyTexts((prev) => ({
                              ...prev,
                              [thread.id]: e.target.value,
                            }))
                          }
                          placeholder="Nhập câu trả lời hướng dẫn cho học viên..."
                          className="flex-1 px-3.5 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const txt = replyTexts[thread.id]?.trim();
                            if (!txt) return;
                            replyToDiscussionAsStaff(thread.id, txt);
                            setReplyTexts((prev) => ({ ...prev, [thread.id]: '' }));
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Trả lời &amp; Xác nhận</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          );
        })()}

        {/* ==================================================================
            2B. QUẢN LÝ HỌC VIÊN TOÀN DIỆN (/teach/students)
           ================================================================== */}
        {instructorSidebarTab === 'STUDENT_MANAGEMENT' && (() => {
          const scopedEnrollments = enrollmentsState.filter((e) => {
            if (
              studentMgmtCohortFilter !== 'ALL' &&
              String(e.cohortId) !== String(studentMgmtCohortFilter)
            ) {
              return false;
            }
            if (studentMgmtStatusFilter === 'NEW' && !e.isNewEnrollment) {
              return false;
            }
            if (studentMgmtStatusFilter === 'ON_TRACK' && e.riskLevel !== 'LOW') {
              return false;
            }
            if (studentMgmtStatusFilter === 'BEHIND' && e.riskLevel === 'LOW') {
              return false;
            }
            if (studentMgmtSearch.trim()) {
              const q = studentMgmtSearch.trim().toLowerCase();
              const matched =
                e.studentName.toLowerCase().includes(q) ||
                e.studentEmail.toLowerCase().includes(q) ||
                (e.orderCode || '').toLowerCase().includes(q) ||
                e.cohortCode.toLowerCase().includes(q);
              if (!matched) return false;
            }
            return true;
          });

          const cohortScopedAll = enrollmentsState.filter(
            (e) =>
              studentMgmtCohortFilter === 'ALL' ||
              String(e.cohortId) === String(studentMgmtCohortFilter)
          );
          const newEnrollmentsCount = cohortScopedAll.filter((e) => e.isNewEnrollment).length;
          const onTrackCount = cohortScopedAll.filter((e) => e.riskLevel === 'LOW').length;
          const behindCount = cohortScopedAll.filter((e) => e.riskLevel !== 'LOW').length;

          return (
            <div className="space-y-6">
              {/* Header */}
              <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h1 className="text-xl sm:text-2xl font-bold">Quản lý học viên</h1>
                  </div>
                </div>

                {/* 4 Thẻ chỉ số tổng quan */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                  <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div className="text-[11px] font-semibold text-muted dark:text-muted-dark">
                      Tổng số học viên
                    </div>
                    <div className="text-xl font-bold tabular-nums text-ink dark:text-white mt-0.5">
                      {cohortScopedAll.length} HV
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-brand-soft/40 dark:bg-brand-strong/25 border border-brand/30">
                    <div className="text-[11px] font-semibold text-brand-strong dark:text-brand-bright">
                      Mới đăng ký (7 ngày)
                    </div>
                    <div className="text-xl font-bold tabular-nums text-brand mt-0.5">
                      {newEnrollmentsCount} HV
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div className="text-[11px] font-semibold text-muted dark:text-muted-dark">
                      Đúng tiến độ
                    </div>
                    <div className="text-xl font-bold tabular-nums text-brand-hover dark:text-brand-bright mt-0.5">
                      {onTrackCount} HV
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div className="text-[11px] font-semibold text-muted dark:text-muted-dark">
                      Cần nhắc nhở / hỗ trợ
                    </div>
                    <div className="text-xl font-bold tabular-nums text-warning mt-0.5">
                      {behindCount} HV
                    </div>
                  </div>
                </div>

                {/* Bộ lọc theo Lớp, Trạng thái & Tìm kiếm */}
                <div className="pt-3 border-t border-line dark:border-line-dark flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-muted dark:text-muted-dark mr-1">
                      Lớp học:
                    </span>
                    <button
                      type="button"
                      onClick={() => setStudentMgmtCohortFilter('ALL')}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                        studentMgmtCohortFilter === 'ALL'
                          ? 'bg-brand text-white'
                          : 'bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark'
                      }`}
                    >
                      Tất cả các lớp ({enrollmentsState.length})
                    </button>
                    {effectiveCohorts.map((c) => {
                      const countInCohort = enrollmentsState.filter(
                        (e) => String(e.cohortId) === String(c.id)
                      ).length;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setStudentMgmtCohortFilter(String(c.id))}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                            String(studentMgmtCohortFilter) === String(c.id)
                              ? 'bg-brand text-white'
                              : 'bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark'
                          }`}
                        >
                          {c.code} ({countInCohort})
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 bg-canvas dark:bg-canvas-dark p-1 rounded-xl border border-line dark:border-line-dark">
                      {(
                        [
                          { id: 'ALL', label: 'Tất cả' },
                          { id: 'NEW', label: 'Mới đăng ký' },
                          { id: 'ON_TRACK', label: 'Đúng tiến độ' },
                          { id: 'BEHIND', label: 'Cần hỗ trợ' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setStudentMgmtStatusFilter(tab.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                            studentMgmtStatusFilter === tab.id
                              ? 'bg-brand text-white'
                              : 'text-muted dark:text-muted-dark'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="relative min-w-[230px]">
                      <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={studentMgmtSearch}
                        onChange={(e) => setStudentMgmtSearch(e.target.value)}
                        placeholder="Tìm tên, email, mã đơn..."
                        className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {remindToast && (
                <div className="p-3.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                  ✓ {remindToast}
                </div>
              )}

              {/* Bảng danh sách học viên chi tiết */}
              <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                {scopedEnrollments.length === 0 ? (
                  <div className="p-8 rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-line dark:border-line-dark text-center space-y-1.5">
                    <div className="text-sm font-bold text-ink dark:text-ink-dark">
                      Không tìm thấy học viên nào khớp bộ lọc hiện tại
                    </div>
                    <p className="text-xs text-muted dark:text-muted-dark">
                      Khi học viên hoàn tất thanh toán học phí qua VietQR / SePay, hồ sơ ghi danh và tiến độ học tập sẽ hiển thị ngay tại đây.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-line dark:border-line-dark text-muted dark:text-muted-dark">
                          <th className="py-3 px-3 font-semibold">Học viên &amp; Liên hệ</th>
                          <th className="py-3 px-3 font-semibold">Lớp học</th>
                          <th className="py-3 px-3 font-semibold">Thời gian đăng ký</th>
                          <th className="py-3 px-3 font-semibold">Tiến độ từng buổi</th>
                          <th className="py-3 px-3 font-semibold">Điểm TB</th>
                          <th className="py-3 px-3 font-semibold">Câu hỏi đã đặt</th>
                          <th className="py-3 px-3 font-semibold">Trạng thái</th>
                          <th className="py-3 px-3 font-semibold text-right">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line dark:divide-line-dark">
                        {scopedEnrollments.map((enr) => {
                          const isReminded = Boolean(remindedEnrollmentIds[enr.id]);
                          return (
                            <tr
                              key={enr.id}
                              className="hover:bg-canvas/70 dark:hover:bg-canvas-dark/70 transition-colors"
                            >
                              <td className="py-3.5 px-3">
                                <div className="flex items-center gap-2.5">
                                  <AvatarWithFallback
                                    name={enr.studentName}
                                    className="w-9 h-9 rounded-full shrink-0"
                                  />
                                  <div className="space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-bold text-ink dark:text-ink-dark">
                                        {enr.studentName}
                                      </span>
                                      {enr.isNewEnrollment && (
                                        <span className="px-2 py-0.5 rounded bg-brand/15 text-brand-hover dark:text-brand-bright tabular-nums text-[10px] font-bold">
                                          MỚI ĐĂNG KÝ
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-muted dark:text-muted-dark">
                                      {enr.studentEmail}
                                    </div>
                                  </div>
                                </div>
                              </td>

                              <td className="py-3.5 px-3 tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                {enr.cohortCode}
                              </td>

                              <td className="py-3.5 px-3">
                                <div className="tabular-nums font-semibold text-ink dark:text-white">
                                  {enr.enrolledAtFormatted || enr.lastActivityAt?.slice(0, 10)}
                                </div>
                                <div className="text-[11px] text-muted dark:text-muted-dark">
                                  Hoạt động: {enr.lastActivityAt?.slice(0, 10)}
                                </div>
                              </td>

                              <td className="py-3.5 px-3">
                                <div className="tabular-nums font-bold">
                                  {enr.completedSessionsCount}/{enr.totalSessionsCount} buổi (
                                  {enr.progressPercent ??
                                    Math.round(
                                      (enr.completedSessionsCount /
                                        Math.max(1, enr.totalSessionsCount)) *
                                        100
                                    )}
                                  %)
                                </div>
                              </td>

                              <td className="py-3.5 px-3 tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                <div>{(enr.avgScorePct / 10).toFixed(1)} / 10</div>
                                <div className="text-[10px] font-normal text-muted dark:text-muted-dark">
                                  Thiếu {enr.missingQuizzesCount} bài quiz
                                </div>
                              </td>

                              <td className="py-3.5 px-3">
                                <span
                                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md tabular-nums font-bold text-[11px] ${
                                    (enr.questionsCount ?? 0) > 0
                                      ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                                      : 'bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark'
                                  }`}
                                >
                                  <MessageSquare className="w-3 h-3" />
                                  <span>{enr.questionsCount ?? 0} câu hỏi</span>
                                </span>
                              </td>

                              <td className="py-3.5 px-3">
                                <div className="space-y-1 max-w-[210px]">
                                  <span
                                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-bold text-[11px] ${
                                      enr.riskLevel === 'LOW'
                                        ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                                        : enr.riskLevel === 'MEDIUM'
                                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                          : 'bg-danger/15 text-danger'
                                    }`}
                                  >
                                    <span>
                                      {enr.riskLevel === 'LOW'
                                        ? 'Đúng tiến độ'
                                        : enr.riskLevel === 'MEDIUM'
                                          ? 'Cần lưu ý'
                                          : 'Cần hỗ trợ sớm'}
                                    </span>
                                  </span>
                                  {enr.riskReasons && enr.riskReasons.length > 0 && (
                                    <div
                                      title={enr.riskReasons.join(' · ')}
                                      className="text-[10px] text-muted dark:text-muted-dark truncate"
                                    >
                                      {enr.riskReasons[0]}
                                    </div>
                                  )}
                                </div>
                              </td>

                              <td className="py-3.5 px-3 text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedStudentDetail(enr)}
                                    className="px-3 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-white font-bold cursor-pointer"
                                  >
                                    Xem hồ sơ &amp; Tiến độ
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isReminded}
                                    onClick={() => handleRemindStudent(enr.id, enr.studentName)}
                                    className="px-2.5 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand font-semibold cursor-pointer disabled:opacity-50"
                                  >
                                    {isReminded ? 'Đã nhắc' : 'Nhắc học'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* ==================================================================
            3. THỐNG KÊ LỚP HỌC (/teach/analytics) — TÁCH RIÊNG 4 BIỂU ĐỒ CHUYÊN SÂU
           ================================================================== */}
        {instructorSidebarTab === 'CLASS_ANALYTICS' && (() => {
          const currentAnalyticsCohort =
            effectiveCohorts.find((c) => String(c.id) === String(analyticsCohortId)) ??
            effectiveCohorts[0] ??
            selectedCohort;

          // 1. Lấy dữ liệu enrollments theo lớp và nhóm riskLevel (LOW / MEDIUM / HIGH)
          const cohortEnrollments = enrollmentsState.filter(
            (e) => String(e.cohortId) === String(currentAnalyticsCohort.id)
          );
          const effectiveEnrollments = cohortEnrollments;
          const highRiskEnrollments = effectiveEnrollments.filter(
            (e) => e.riskLevel === 'HIGH'
          );
          const lowRiskCount = effectiveEnrollments.filter((e) => e.riskLevel === 'LOW').length;
          const mediumRiskCount = effectiveEnrollments.filter(
            (e) => e.riskLevel === 'MEDIUM'
          ).length;
          const highRiskCount = highRiskEnrollments.length;

          const analyticsSessions = allInstructorSessions
            .filter((s) => String(s.cohortId) === String(currentAnalyticsCohort.id))
            .sort((a, b) => a.sessionOrder - b.sessionOrder);
          const effectiveAnalyticsSessions =
            analyticsSessions.length > 0 ? analyticsSessions : displayCohortSessions;

          const sessionStackedProgress = effectiveAnalyticsSessions.map((sess) => ({
            label: `Buổi ${sess.sessionOrder}`,
            subLabel: `Buổi ${sess.sessionOrder}`,
            subtitle: `Buổi ${sess.sessionOrder}: ${sess.title}`,
            values: {
              lowRisk: effectiveEnrollments.filter(
                (e) => e.completedSessionsCount >= sess.sessionOrder && e.riskLevel === 'LOW'
              ).length,
              mediumRisk: effectiveEnrollments.filter(
                (e) => e.completedSessionsCount >= sess.sessionOrder && e.riskLevel === 'MEDIUM'
              ).length,
              highRisk: effectiveEnrollments.filter(
                (e) => e.completedSessionsCount >= sess.sessionOrder && e.riskLevel === 'HIGH'
              ).length,
            },
          }));

          // 2. Phổ điểm số & Hiệu quả khóa học tính từ enrollmentsState
          const totalEnr = Math.max(1, effectiveEnrollments.length);
          const below50Count = effectiveEnrollments.filter((e) => e.avgScorePct < 50).length;
          const b50to69Count = effectiveEnrollments.filter(
            (e) => e.avgScorePct >= 50 && e.avgScorePct < 70
          ).length;
          const b70to84Count = effectiveEnrollments.filter(
            (e) => e.avgScorePct >= 70 && e.avgScorePct < 85
          ).length;
          const above85Count = effectiveEnrollments.filter((e) => e.avgScorePct >= 85).length;
          const avgClassScore =
            effectiveEnrollments.length > 0
              ? (
                  effectiveEnrollments.reduce((sum, e) => sum + e.avgScorePct, 0) /
                  effectiveEnrollments.length
                ).toFixed(1)
              : '0.0';
          const eligibleCount = effectiveEnrollments.filter((e) => e.avgScorePct >= 70).length;
          const passRatePct =
            effectiveEnrollments.length > 0
              ? Math.round((eligibleCount / effectiveEnrollments.length) * 100)
              : 0;

          const scoreBuckets = [
            {
              rangeLabel: '< 50',
              bandTitle: 'Chưa đạt chuẩn',
              studentCount: below50Count,
              percentage:
                effectiveEnrollments.length > 0
                  ? Math.round((below50Count / totalEnr) * 100)
                  : 0,
              color: '#EF4444',
              sampleNote: 'Cần học viên xem lại video bài giảng và làm lại bài kiểm tra mở khóa.',
            },
            {
              rangeLabel: '50 - 69',
              bandTitle: 'Cần củng cố thêm',
              studentCount: b50to69Count,
              percentage:
                effectiveEnrollments.length > 0
                  ? Math.round((b50to69Count / totalEnr) * 100)
                  : 0,
              color: '#F59E0B',
              sampleNote: 'Đã nắm lý thuyết cơ bản nhưng còn nhầm câu hỏi tình huống thực tế.',
            },
            {
              rangeLabel: '70 - 84',
              bandTitle: 'Đạt chuẩn tốt',
              studentCount: b70to84Count,
              percentage:
                effectiveEnrollments.length > 0
                  ? Math.round((b70to84Count / totalEnr) * 100)
                  : 0,
              color: '#10B981',
              sampleNote: 'Nắm vững kiến thức trọng tâm và vượt mốc mở khóa buổi tiếp theo.',
            },
            {
              rangeLabel: '85 - 100',
              bandTitle: 'Xuất sắc',
              studentCount: above85Count,
              percentage:
                effectiveEnrollments.length > 0
                  ? Math.round((above85Count / totalEnr) * 100)
                  : 0,
              color: 'emerald-gradient',
              sampleNote: 'Hoàn thành xuất sắc cả câu hỏi kiến trúc hệ thống và tối ưu hiệu năng.',
            },
          ];

          // 3. Gom nhóm 100% từ dữ liệu thật của lớp đang chọn (discussion_threads + chat_messages + điểm kiểm tra từng buổi)
          const cohortDiscussions = discussions.filter(
            (d) => String(d.cohortId) === String(currentAnalyticsCohort.id)
          );
          const cohortStudentChatMsgs = chatMessagesState.filter(
            (m) =>
              String(m.cohortId) === String(currentAnalyticsCohort.id) &&
              m.senderRole === 'STUDENT'
          );

          const topicBottlenecks = effectiveAnalyticsSessions
            .map((sess) => {
              const sessDiscCount = cohortDiscussions.filter(
                (d) =>
                  (d.sessionId && String(d.sessionId) === String(sess.id)) ||
                  d.sessionOrder === sess.sessionOrder
              ).length;
              const sessAiCount = cohortStudentChatMsgs.filter(
                (m) => String(m.sessionId) === String(sess.id)
              ).length;

              const quizScoresForSess = effectiveEnrollments
                .map(
                  (e) =>
                    e.sessionProgressList?.find(
                      (sp) =>
                        String(sp.sessionId) === String(sess.id) ||
                        sp.sessionOrder === sess.sessionOrder
                    )?.quizScorePct ?? null
                )
                .filter((sc): sc is number => sc !== null);

              const avgQuizScore =
                quizScoresForSess.length > 0
                  ? quizScoresForSess.reduce((s, v) => s + v, 0) / quizScoresForSess.length
                  : null;
              const wrongRatePct =
                avgQuizScore !== null ? Math.max(0, Math.round(100 - avgQuizScore)) : 0;

              return {
                skillCode: `${currentAnalyticsCohort.code}-S0${sess.sessionOrder}`,
                topicName: sess.title,
                sessionLabel: `Buổi ${sess.sessionOrder}`,
                wrongAnswerRatePct: wrongRatePct,
                discussionQuestionsCount: sessDiscCount,
                aiTutorQueriesCount: sessAiCount,
                recommendationNote:
                  sessDiscCount + sessAiCount > 0
                    ? `Có ${sessDiscCount} thảo luận và ${sessAiCount} câu hỏi AI tại Buổi ${sess.sessionOrder}. Giảng viên nên giải đáp thêm hoặc đính kèm Video hướng dẫn bổ sung.`
                    : `Học viên đã làm bài kiểm tra Buổi ${sess.sessionOrder} với tỷ lệ sai trung bình ${wrongRatePct}%.`,
              };
            })
            .filter(
              (item) =>
                item.discussionQuestionsCount > 0 ||
                item.aiTutorQueriesCount > 0 ||
                item.wrongAnswerRatePct > 0
            )
            .sort(
              (a, b) =>
                b.discussionQuestionsCount +
                b.aiTutorQueriesCount +
                b.wrongAnswerRatePct -
                (a.discussionQuestionsCount + a.aiTutorQueriesCount + a.wrongAnswerRatePct)
            );

          // 4. Tính toán trực tiếp từ bảng notifications (type === 'AI_STUDY_REMINDER') của lớp đang chọn
          const aiReminders = notificationsState.filter(
            (n) =>
              n.type === 'AI_STUDY_REMINDER' &&
              (!n.cohortId || String(n.cohortId) === String(currentAnalyticsCohort.id))
          );
          const totalSentCount = aiReminders.length;
          const totalReadCount = aiReminders.filter((n) => n.isRead).length;
          const totalActedCount = aiReminders.filter((n) => n.actedAt !== null).length;
          const readOnlyNotActedCount = Math.max(0, totalReadCount - totalActedCount);
          const unreadCount = Math.max(0, totalSentCount - totalReadCount);

          const readRatePct =
            totalSentCount > 0 ? Math.round((totalReadCount / totalSentCount) * 100) : 0;
          const actedRatePct =
            totalSentCount > 0 ? Math.round((totalActedCount / totalSentCount) * 100) : 0;

          const reminderEffectivenessSegments = [
            {
              label: 'Đã vào học tiếp',
              value: totalActedCount,
              countText: `${totalActedCount}/${totalSentCount} lượt (${actedRatePct}%)`,
              color: '#10B981',
            },
            {
              label: 'Đã xem thông báo',
              value: readOnlyNotActedCount,
              countText: `${readOnlyNotActedCount}/${totalSentCount} lượt`,
              color: '#0EA5E9',
            },
            {
              label: 'Chưa mở thông báo',
              value: unreadCount,
              countText: `${unreadCount}/${totalSentCount} lượt`,
              color: '#F59E0B',
            },
          ];

          const handleSendAiReminderToHighRisk = async (enr: Enrollment) => {
            const res = await teachApi.sendAiPersonalizedReminder(enr.id);
            setRemindedEnrollmentIds((prev) => ({ ...prev, [enr.id]: true }));
            setNotificationsState((prev) => [
              {
                id: res.notificationId,
                userId: enr.userId,
                studentName: enr.studentName,
                cohortId: enr.cohortId,
                cohortCode: enr.cohortCode,
                type: 'AI_STUDY_REMINDER',
                title: res.title,
                message: `Lộ trình ôn tập 15 phút dành cho ${enr.studentName}: Còn thiếu ${enr.missingQuizzesCount} bài kiểm tra ngắn.`,
                isRead: false,
                sentAt: res.createdAt,
                readAt: null,
                actedAt: null,
              },
              ...prev,
            ]);
            setAnalyticsReminderToast(
              `Đã gửi lời nhắc ôn tập cho học viên ${enr.studentName}.`
            );
            setTimeout(() => setAnalyticsReminderToast(null), 4500);
          };

          return (
            <div className="flex flex-col gap-6 w-full min-w-0">
              {/* Header của Thống kê lớp học */}
              <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col gap-4 w-full">
                <div className="w-full flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h1 className="text-xl sm:text-2xl font-bold">Thống kê lớp học</h1>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setStudentMgmtCohortFilter(String(currentAnalyticsCohort.id));
                      setInstructorSidebarTab('STUDENT_MANAGEMENT');
                      navigate('/teach/students');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-brand text-brand-hover dark:text-brand-bright text-xs font-bold cursor-pointer"
                  >
                    <UserCheck className="w-4 h-4" />
                    <span>Xem danh sách {effectiveEnrollments.length} học viên lớp này</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 w-full pt-2 border-t border-line dark:border-line-dark">
                  <span className="text-xs font-semibold text-muted dark:text-muted-dark mr-1">
                    Chọn lớp phụ trách:
                  </span>
                  {effectiveCohorts.map((cohort) => {
                    const active = cohort.id === currentAnalyticsCohort.id;
                    return (
                      <button
                        key={cohort.id}
                        type="button"
                        onClick={() => setAnalyticsCohortId(cohort.id)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                          active
                            ? 'bg-brand text-white shadow-card'
                            : 'bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
                        }`}
                      >
                        {cohort.code} · {cohort.name.split('—')[0].trim()}
                      </button>
                    );
                  })}
                </div>
              </div>

              {analyticsReminderToast && (
                <div className="p-4 rounded-xl bg-brand-soft dark:bg-brand-strong/40 border border-brand/30 text-brand-strong dark:text-brand-bright text-xs font-bold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-brand" />
                  <span>{analyticsReminderToast}</span>
                </div>
              )}

              {/* Lưới biểu đồ 2 cột */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 w-full">
                {/* Biểu đồ 1: Tiến độ học tập & Mức độ chuyên cần */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col justify-between space-y-5 min-w-0">
                  <div className="space-y-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-bold text-ink dark:text-ink-dark">
                          Tiến độ học tập &amp; chuyên cần
                        </span>
                        <span className="text-[11px] font-semibold text-muted dark:text-muted-dark">
                          Đúng hạn: {lowRiskCount} · Cần lưu ý: {mediumRiskCount} · Cần hỗ trợ: {highRiskCount}
                        </span>
                      </div>
                    </div>

                    <StackedBarChart
                      data={sessionStackedProgress}
                      unit="HV"
                      segments={[
                        {
                          key: 'lowRisk',
                          label: 'Đúng hạn',
                          color: '#10B981',
                        },
                        {
                          key: 'mediumRisk',
                          label: 'Cần lưu ý',
                          color: '#F59E0B',
                        },
                        {
                          key: 'highRisk',
                          label: 'Cần hỗ trợ sớm',
                          color: '#EF4444',
                        },
                      ]}
                    />
                  </div>

                  {/* Danh sách học viên cần hỗ trợ */}
                  <div className="pt-4 border-t border-line dark:border-line-dark space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-danger flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Danh sách học viên cần hỗ trợ thêm: {highRiskEnrollments.length} học viên
                        </span>
                      </span>
                      <span className="text-[11px] font-medium text-muted dark:text-muted-dark">
                        Ưu tiên đồng hành
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      {highRiskEnrollments.map((enr) => {
                        const isReminded = Boolean(remindedEnrollmentIds[enr.id]);
                        return (
                          <div
                            key={enr.id}
                            className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-bold">{enr.studentName}</span>
                                <span className="px-2 py-0.5 rounded bg-danger/15 text-danger text-[11px] font-bold">
                                  Cần hỗ trợ ({Math.round(enr.dropoutRiskScore * 100)}%)
                                </span>
                                <span className="text-[11px] text-muted dark:text-muted-dark">
                                  Tiến độ: {enr.completedSessionsCount}/{enr.totalSessionsCount} buổi
                                </span>
                              </div>
                              <p className="text-[11px] text-muted dark:text-muted-dark">
                                Còn thiếu {enr.missingQuizzesCount} bài kiểm tra · Điểm TB: {enr.avgScorePct}% · Hoạt động gần nhất: {enr.lastActivityAt.slice(0, 10)}
                              </p>
                              {enr.riskReasons && enr.riskReasons.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                  {enr.riskReasons.map((reason, rIdx) => (
                                    <span
                                      key={rIdx}
                                      className="px-2 py-0.5 rounded bg-white dark:bg-surface-dark border border-danger/30 text-[10px] font-semibold text-danger"
                                    >
                                      • {reason}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => setSelectedStudentDetail(enr)}
                                className="px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-bold cursor-pointer"
                              >
                                Chi tiết
                              </button>
                              <button
                                type="button"
                                disabled={isReminded}
                                onClick={() => handleSendAiReminderToHighRisk(enr)}
                                className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                                  isReminded
                                    ? 'bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright'
                                    : 'bg-brand hover:bg-brand-hover text-white shadow-card'
                                }`}
                              >
                                {isReminded ? (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                    <span>Đã gửi lời nhắc</span>
                                  </>
                                ) : (
                                  <>
                                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                                    <span>Gửi lời nhắc ôn tập</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Biểu đồ 2: Phổ điểm số & Hiệu quả khóa học */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col justify-between space-y-5 min-w-0">
                  <div className="space-y-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-bold text-ink dark:text-ink-dark">
                          Phổ điểm số
                        </span>
                        <span className="text-[11px] font-semibold text-brand-hover dark:text-brand-bright">
                          {effectiveEnrollments.length > 0
                            ? `${passRatePct}% đạt từ 70 điểm trở lên`
                            : 'Chưa có dữ liệu điểm kiểm tra'}
                        </span>
                      </div>
                    </div>

                    <ScoreHistogramChart buckets={scoreBuckets} />
                  </div>

                  <div className="pt-4 border-t border-line dark:border-line-dark grid grid-cols-3 gap-3 text-center">
                    <div className="p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                      <div className="text-[11px] text-muted dark:text-muted-dark">
                        Điểm TB toàn lớp
                      </div>
                      <div className="text-base font-bold tabular-nums text-brand mt-0.5">
                        {avgClassScore} / 100
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                      <div className="text-[11px] text-muted dark:text-muted-dark">
                        Tỷ lệ đạt chuẩn
                      </div>
                      <div className="text-base font-bold tabular-nums text-ink dark:text-white mt-0.5">
                        {passRatePct}%
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                      <div className="text-[11px] text-muted dark:text-muted-dark">
                        Đủ điều kiện thi
                      </div>
                      <div className="text-base font-bold tabular-nums text-brand-hover dark:text-brand-bright mt-0.5">
                        {eligibleCount} / {effectiveEnrollments.length} HV
                      </div>
                    </div>
                  </div>
                </div>

                {/* Biểu đồ 3: Chủ đề kỹ thuật học viên hỏi nhiều nhất (100% Dữ liệu thật) */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col justify-between space-y-4 min-w-0">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-bold text-ink dark:text-ink-dark">
                        Chủ đề học viên hỏi nhiều nhất
                      </span>
                      <span className="text-[11px] font-semibold text-brand-hover dark:text-brand-bright">
                        {cohortDiscussions.length} thảo luận · {cohortStudentChatMsgs.length} câu hỏi AI
                      </span>
                    </div>
                  </div>

                  <HorizontalTopicBarChart items={topicBottlenecks} />
                </div>

                {/* Biểu đồ 4: Hiệu quả các Lời nhắc học tập */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col justify-between space-y-5 min-w-0">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-bold text-ink dark:text-ink-dark">
                        Hiệu quả lời nhắc ôn tập
                      </span>
                      <span className="text-[11px] font-semibold text-brand">
                        Tỷ lệ quay lại học: {actedRatePct}%
                      </span>
                    </div>
                  </div>

                  {/* Phễu 3 bước trực quan */}
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                      <div className="text-[10px] font-semibold text-muted dark:text-muted-dark">
                        Đã gửi lời nhắc
                      </div>
                      <div className="text-lg font-bold tabular-nums text-ink dark:text-white mt-0.5">
                        {totalSentCount} lượt
                      </div>
                      <div className="text-[11px] text-brand-hover dark:text-brand-bright font-semibold">
                        100% thông báo
                      </div>
                    </div>

                    <div className="p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                      <div className="text-[10px] font-semibold text-muted dark:text-muted-dark">
                        Đã xem thông báo
                      </div>
                      <div className="text-lg font-bold tabular-nums text-sky-600 dark:text-sky-400 mt-0.5">
                        {totalReadCount} HV
                      </div>
                      <div className="text-[11px] text-sky-600 dark:text-sky-400 font-semibold">
                        Đạt {readRatePct}%
                      </div>
                    </div>

                    <div className="p-3 rounded-xl bg-brand-soft/40 dark:bg-brand-strong/25 border border-brand/30">
                      <div className="text-[10px] font-semibold text-brand-strong dark:text-brand-bright">
                        Đã vào học tiếp
                      </div>
                      <div className="text-lg font-bold tabular-nums text-brand mt-0.5">
                        {totalActedCount} HV
                      </div>
                      <div className="text-[11px] text-brand-hover dark:text-brand-bright font-bold">
                        Chuyển đổi {actedRatePct}%
                      </div>
                    </div>
                  </div>

                  <DonutGaugeChart
                    segments={reminderEffectivenessSegments}
                    centerLabel="Quay lại học"
                    centerValue={`${actedRatePct}%`}
                    centerSubtext={`${totalActedCount}/${totalSentCount} lượt`}
                  />
                </div>
              </div>
            </div>
          );
        })()}

        {/* ==================================================================
            4. XEM LẠI CA THI CUỐI KHÓA (/teach/schedule) — MASTER-DETAIL WORKBENCH
           ================================================================== */}
        {instructorSidebarTab === 'AVAILABILITY' && (
          <InstructorExamProctoringWorkbench
            examReviews={examReviews}
            onDecision={handleExamDecision}
            onViewAnswers={handleViewExamAnswers}
            viewAnswersLoadingId={examAnswersLoading}
          />
        )}

        {/* ==================================================================
            MODAL XEM BÀI LÀM CHI TIẾT CỦA HỌC VIÊN (CA THI CUỐI KHÓA)
           ================================================================== */}
        {examAnswersModal && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setExamAnswersModal(null)}
          >
            <div
              className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark max-w-3xl w-full max-h-[85vh] overflow-y-auto p-6 space-y-4 shadow-overlay"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 border-b border-line dark:border-line-dark pb-3">
                <div>
                  <h3 className="text-sm sm:text-base font-bold">
                    Bài làm · {examAnswersModal.studentName}
                  </h3>
                  <p className="text-xs text-muted dark:text-muted-dark mt-0.5">
                    {examAnswersModal.examTitle} · Điểm: {examAnswersModal.scorePct}%
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setExamAnswersModal(null)}
                  className="px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer shrink-0"
                >
                  Đóng
                </button>
              </div>

              {examAnswersModal.questions.length === 0 ? (
                <div className="p-6 rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-line dark:border-line-dark text-center text-xs text-muted dark:text-muted-dark">
                  Không có dữ liệu câu hỏi cho bài thi này.
                </div>
              ) : (
                <div className="space-y-3">
                  {examAnswersModal.questions.map((q) => (
                    <div
                      key={q.id}
                      className={`p-4 rounded-xl border space-y-2 ${
                        q.isCorrect
                          ? 'bg-brand-soft/30 dark:bg-brand-strong/10 border-brand/30'
                          : 'bg-danger/5 border-danger/30'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="text-xs font-bold">
                          Câu {q.number}
                          {q.skillName ? ` · ${q.skillName}` : ''}
                        </h4>
                        {q.isCorrect ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-[11px] font-bold shrink-0">
                            <CheckCircle2 className="w-3 h-3" />
                            Đúng
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-danger/15 text-danger text-[11px] font-bold shrink-0">
                            <AlertTriangle className="w-3 h-3" />
                            Sai
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink dark:text-ink-dark">{q.prompt}</p>
                      <div className="space-y-1">
                        {q.options.map((opt, oIdx) => {
                          const isSelected = q.selectedIndex === oIdx;
                          const isCorrectOpt = q.correctIndex === oIdx;
                          return (
                            <div
                              key={oIdx}
                              className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] ${
                                isCorrectOpt
                                  ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold'
                                  : isSelected
                                    ? 'bg-danger/10 text-danger font-bold'
                                    : 'bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark'
                              }`}
                            >
                              <span>{opt}</span>
                              {isSelected && (
                                <span className="text-[10px] font-semibold opacity-80">
                                  (Học viên chọn)
                                </span>
                              )}
                              {isCorrectOpt && (
                                <span className="text-[10px] font-semibold opacity-80">
                                  (Đáp án đúng)
                                </span>
                              )}
                            </div>
                          );
                        })}
                        {q.selectedIndex === null && (
                          <p className="text-[11px] text-muted dark:text-muted-dark italic">
                            Học viên không chọn đáp án nào.
                          </p>
                        )}
                      </div>
                      {q.explanation && (
                        <p className="text-[11px] text-muted dark:text-muted-dark pt-1 border-t border-line dark:border-line-dark">
                          {q.explanation}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================================================================
            MODAL CHI TIẾT HỒ SƠ, TIẾN ĐỘ TỪNG BUỔI & CÂU HỎI CỦA HỌC VIÊN
           ================================================================== */}
        {selectedStudentDetail && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-6 shadow-overlay">
              {/* Modal Header */}
              <div className="flex items-start justify-between gap-4 pb-4 border-b border-line dark:border-line-dark">
                <div className="flex items-center gap-3.5">
                  <AvatarWithFallback
                    name={selectedStudentDetail.studentName}
                    className="w-12 h-12 rounded-full shrink-0"
                  />
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                        {selectedStudentDetail.studentName}
                      </h2>
                      <span className="px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright tabular-nums text-xs font-bold">
                        {selectedStudentDetail.cohortCode}
                      </span>
                      {selectedStudentDetail.isNewEnrollment && (
                        <span className="px-2 py-0.5 rounded bg-brand/15 text-brand-hover dark:text-brand-bright tabular-nums text-[10px] font-bold">
                          MỚI ĐĂNG KÝ
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted dark:text-muted-dark">
                      Email: <strong>{selectedStudentDetail.studentEmail}</strong>
                      {selectedStudentDetail.phone ? ` · SĐT: ${selectedStudentDetail.phone}` : ''}
                      {selectedStudentDetail.orderCode
                        ? ` · Mã đơn học phí: ${selectedStudentDetail.orderCode}`
                        : ''}
                      {selectedStudentDetail.enrolledAtFormatted
                        ? ` · Ngày đăng ký: ${selectedStudentDetail.enrolledAtFormatted}`
                        : ''}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedStudentDetail(null)}
                  className="p-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-danger text-muted hover:text-danger cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Tóm tắt nhanh chỉ số học viên */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <div className="text-muted dark:text-muted-dark">Lớp theo học</div>
                  <div className="font-bold text-sm mt-0.5 truncate">
                    {selectedStudentDetail.cohortName || selectedStudentDetail.cohortCode}
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <div className="text-muted dark:text-muted-dark">Tiến độ hoàn thành</div>
                  <div className="tabular-nums font-bold text-sm text-brand mt-0.5">
                    {selectedStudentDetail.completedSessionsCount}/
                    {selectedStudentDetail.totalSessionsCount} buổi
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <div className="text-muted dark:text-muted-dark">Điểm trung bình Quiz</div>
                  <div className="tabular-nums font-bold text-sm text-brand-hover dark:text-brand-bright mt-0.5">
                    {(selectedStudentDetail.avgScorePct / 10).toFixed(1)} / 10 (
                    {selectedStudentDetail.avgScorePct}%)
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <div className="text-muted dark:text-muted-dark">Câu hỏi đã đặt</div>
                  <div className="tabular-nums font-bold text-sm mt-0.5">
                    {selectedStudentDetail.questionsCount ?? 0} câu hỏi
                  </div>
                </div>
              </div>

              {/* Chẩn đoán sớm nguy cơ bỏ học & tín hiệu học thuật từ AI */}
              <div
                className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                  selectedStudentDetail.riskLevel === 'HIGH'
                    ? 'bg-rose-50/60 dark:bg-rose-950/20 border-rose-500/35'
                    : selectedStudentDetail.riskLevel === 'MEDIUM'
                      ? 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-500/35'
                      : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-ink dark:text-ink-dark">
                      Chẩn đoán tiến độ &amp; nguy cơ bỏ học (AI Early-Warning V1):
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded tabular-nums font-bold text-[11px] ${
                        selectedStudentDetail.riskLevel === 'HIGH'
                          ? 'bg-danger/15 text-danger'
                          : selectedStudentDetail.riskLevel === 'MEDIUM'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                      }`}
                    >
                      {selectedStudentDetail.riskLevel} ·{' '}
                      {Math.round((selectedStudentDetail.dropoutRiskScore || 0) * 100)}%
                    </span>
                    <span className="text-[11px] text-muted dark:text-muted-dark">
                      Hoạt động gần nhất: <strong>{selectedStudentDetail.lastActivityAt}</strong>
                    </span>
                  </div>
                  {selectedStudentDetail.riskReasons &&
                    selectedStudentDetail.riskReasons.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedStudentDetail.riskReasons.map((rs, idx) => (
                          <span
                            key={idx}
                            className="px-2.5 py-0.5 rounded-md bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-[11px] font-medium text-prose dark:text-line-strong"
                          >
                            {rs}
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              </div>

              {/* A. Tiến độ từng buổi học của học viên */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-brand" />
                  <span>
                    1. Tiến độ học tập &amp; Điểm kiểm tra từng buổi ({selectedStudentDetail.cohortCode})
                  </span>
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(selectedStudentDetail.sessionProgressList || []).map((sp) => (
                    <div
                      key={sp.sessionId}
                      className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                            Buổi {sp.sessionOrder}
                          </span>
                          <span className="font-bold truncate">{sp.title}</span>
                        </div>
                        <div className="text-[11px] text-muted dark:text-muted-dark">
                          {sp.isWatched ? 'Đã xem video bài giảng' : 'Chưa xem video'} ·{' '}
                          {sp.quizScorePct !== null
                            ? `Điểm bài kiểm tra: ${sp.quizScorePct}%`
                            : 'Chưa nộp bài kiểm tra'}
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-md font-bold text-[11px] shrink-0 ${
                          sp.isCompleted
                            ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                            : sp.isWatched
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : 'bg-slate-200/70 dark:bg-slate-800 text-muted dark:text-muted-dark'
                        }`}
                      >
                        {sp.isCompleted
                          ? 'Đã hoàn thành'
                          : sp.isWatched
                            ? 'Đang học'
                            : 'Chưa học'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* B. Danh sách các câu hỏi học viên đã đặt (Thảo luận & AI Tutor) */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-brand" />
                  <span>
                    2. Lịch sử câu hỏi học viên đã đặt trong Thảo luận &amp; Trợ giảng AI (
                    {selectedStudentDetail.studentQuestions?.length ?? 0})
                  </span>
                </h3>

                {!selectedStudentDetail.studentQuestions ||
                selectedStudentDetail.studentQuestions.length === 0 ? (
                  <div className="p-5 rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-line dark:border-line-dark text-center text-xs text-muted dark:text-muted-dark">
                    Học viên này chưa đặt câu hỏi nào trong mục Thảo luận buổi học hoặc Trợ giảng AI.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {selectedStudentDetail.studentQuestions.map((sq) => (
                      <div
                        key={sq.id}
                        className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-1.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded tabular-nums text-[10px] font-bold ${
                                sq.source === 'DISCUSSION'
                                  ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                                  : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                              }`}
                            >
                              {sq.source === 'DISCUSSION'
                                ? 'Thảo luận buổi học'
                                : 'Hỏi Trợ giảng AI'}
                            </span>
                            <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                              Buổi {sq.sessionOrder}: {sq.sessionTitle}
                            </span>
                          </div>
                          <span className="text-[11px] text-muted dark:text-muted-dark">
                            {new Date(sq.createdAt).toLocaleString('vi-VN')}
                          </span>
                        </div>
                        <div className="font-bold text-ink dark:text-ink-dark">
                          {sq.title}
                        </div>
                        {sq.content && sq.content !== sq.title && (
                          <p className="text-muted dark:text-muted-dark leading-relaxed">
                            {sq.content}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    handleRemindStudent(
                      selectedStudentDetail.id,
                      selectedStudentDetail.studentName
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                >
                  <Bell className="w-3.5 h-3.5" />
                  <span>Gửi lời nhắc học tập cho {selectedStudentDetail.studentName}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedStudentDetail(null)}
                  className="px-4 py-2 rounded-xl border border-line dark:border-line-dark text-xs font-bold cursor-pointer"
                >
                  Đóng hồ sơ
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================================================================
            7. HỒ SƠ CHUYÊN MÔN GIẢNG VIÊN (/teach/profile — MỤC 3.4 ĐỀ CƯƠNG)
           ================================================================== */}
        {instructorSidebarTab === 'INSTRUCTOR_PROFILE' && <InstructorProfileWorkspace />}
      </div>
    </div>
  );
};
