import React, { useState } from 'react';
import {
  LayoutDashboard,
  BookOpen,
  Compass,
  Award,
  Settings,
  Play,
  ArrowRight,
  Clock,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Mic,
  Search,
  Bell,
  ChevronDown,
  ChevronUp,
  Lock,
  Eye,
  EyeOff,
  Sun,
  Moon,
  BellRing,
  Camera,
  ShieldCheck,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { useAcademy, StudentSidebarTab } from '../context/AcademyContext';
import {
  formatTimestamp,
  formatVnd,
  formatScheduleSlots,
  evaluatePasswordStrength,
} from '../utils/academyLogic';
import { authApi } from '../services/auth.api';
import {
  StreakLeafFlameSticker,
  AvatarWithFallback,
  CompetencyVerifiedShield,
} from '../components/BotanicalStickers';
import { CoverArt } from '../components/ui';
import { StudentProfileCvWorkspace } from '../components/StudentProfileCvWorkspace';
import { FaceEnrollmentModal } from '../components/FaceEnrollmentModal';
import { StudentVoiceInterviewWorkspace } from '../components/StudentVoiceInterviewWorkspace';
import { GraduationCertificateDiploma } from '../components/GraduationCertificateDiploma';
import { PersonalizedCourseRecommendationsSection } from '../components/PersonalizedCourseRecommendationsSection';
import { PersonalizedStudyPlanSection } from '../components/PersonalizedStudyPlanSection';
import {
  RadarSkillChart,
  SmoothAreaLineChart,
  DonutGaugeChart,
} from '../components/charts';
import { studentLearningApi } from '../services/learning.api';
import { orderApi } from '../services/order.api';
import {
  profileAndInterviewApi,
  EnrolledSkillStateItem,
  ExternalCvSkillTagItem,
} from '../services/profile-interview.api';
import { useAsyncData, useAsyncQuery } from '../hooks/useAsyncData';
import { Cohort } from '../types/domain';

const DEFAULT_ENROLLED_SKILL_STATES: EnrolledSkillStateItem[] = [];
const DEFAULT_EXTERNAL_CV_SKILLS: ExternalCvSkillTagItem[] = [];

export const StudentDashboardView: React.FC = () => {
  const {
    studentSidebarTab,
    setStudentSidebarTab,
    interviewCredits,
    sessions,
    cohorts,
    courses,
    enrolledCohortIds,
    upcomingTasks,
    notifications,
    markNotificationRead,
    markNotificationActed,
    markAllNotificationsRead,
    receipts,
    certificates,
    navigate,
    theme,
    toggleTheme,
    setCommandPaletteOpen,
    currentUser,
    setCurrentUser,
    role,
  } = useAcademy();

  const [showNotifPopover, setShowNotifPopover] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    // Mặc định thu gọn; chỉ mở rộng khi người dùng đã chủ động chọn ('0')
    return window.localStorage.getItem('student_sidebar_collapsed') !== '0';
  });
  const toggleSidebar = () =>
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('student_sidebar_collapsed', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  const [expandedCertCode, setExpandedCertCode] = useState<string | null>(null);
  const [settingsFaceModalOpen, setSettingsFaceModalOpen] = useState(false);
  const [localFaceOverride, setLocalFaceOverride] = useState<{
    hasReferenceFace: boolean;
    faceReferenceUrl: string;
  } | null>(null);

  // Account Settings & Password Change states (tab SETTINGS)
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);
  const [autoPlayNextVideo, setAutoPlayNextVideo] = useState<boolean>(
    () => (currentUser?.preferences?.autoPlayNextVideo as boolean | undefined) ?? true
  );
  const [autoShowSubtitles, setAutoShowSubtitles] = useState<boolean>(
    () => (currentUser?.preferences?.autoShowSubtitles as boolean | undefined) ?? true
  );
  const [notifyBeforeLive15m, setNotifyBeforeLive15m] = useState<boolean>(
    () => (currentUser?.preferences?.notifyBeforeLive15m as boolean | undefined) ?? true
  );
  const [notifyQuizAndCert, setNotifyQuizAndCert] = useState<boolean>(
    () => (currentUser?.preferences?.notifyQuizAndCert as boolean | undefined) ?? true
  );

  const persistPreferencePatch = (patch: Record<string, boolean>) => {
    const mergedPrefs = {
      ...(currentUser?.preferences || {}),
      autoPlayNextVideo,
      autoShowSubtitles,
      notifyBeforeLive15m,
      notifyQuizAndCert,
      ...patch,
    };
    setCurrentUser((prev) => (prev ? { ...prev, preferences: mergedPrefs } : prev));
    void profileAndInterviewApi
      .updateMyProfile({
        fullName: currentUser?.fullName || 'Học viên',
        bio: currentUser?.bio || '',
        careerGoal: currentUser?.careerGoal || '',
        phone: currentUser?.phone,
        avatarUrl: currentUser?.avatarUrl,
        preferences: mergedPrefs,
      })
      .catch(() => undefined);
  };

  const passwordStrength = evaluatePasswordStrength(newPassword);

  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword.trim()) {
      setPasswordError('Vui lòng nhập mật khẩu hiện tại của bạn.');
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError('Mật khẩu mới cần có tối thiểu 6 ký tự.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Mật khẩu xác nhận không khớp với mật khẩu mới.');
      return;
    }
    if (currentPassword === newPassword) {
      setPasswordError('Mật khẩu mới phải khác với mật khẩu hiện tại.');
      return;
    }

    setIsChangingPassword(true);
    try {
      const res = await authApi.changePassword(currentPassword, newPassword);
      setPasswordSuccess(
        res.message || 'Đã đổi mật khẩu đăng nhập thành công.'
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Mật khẩu hiện tại không chính xác hoặc không thể đổi mật khẩu lúc này.';
      setPasswordError(msg);
    } finally {
      setIsChangingPassword(false);
    }
  };

  const fallbackLive = sessions.find((s) => s.status === 'LIVE') ?? null;
  const fallbackResume =
    sessions.find((s) => s.status === 'REPLAY_READY' && !s.isCompleted) ??
    sessions.find((s) => s.status === 'REPLAY_READY') ??
    null;
  const authQueryKey = `${role}:${currentUser?.id || ''}`;

  const { data: dashboardSummary } = useAsyncQuery(
    () => studentLearningApi.getDashboardSummary(),
    {
      liveSession: fallbackLive,
      resumeSession: fallbackResume,
      upcomingTasks,
      streakDays: 0,
    },
    [authQueryKey]
  );

  const { data: enrollmentsData, isLoading: isEnrollmentsLoading } = useAsyncData(
    () => studentLearningApi.getMyEnrollments(),
    [authQueryKey]
  );

  const { data: orderHistoryData } = useAsyncData(
    () => orderApi.getMyOrderHistory(),
    [authQueryKey]
  );

  const { data: profileAndSkills } = useAsyncQuery(
    () => profileAndInterviewApi.getMyProfileAndSkills(),
    {
      userProfile: {
        fullName: currentUser?.fullName || '',
        headline: currentUser?.bio || '',
        email: currentUser?.email || '',
        phone: currentUser?.phone || '',
        githubUrl: '',
        linkedinUrl: '',
        careerObjective: currentUser?.careerGoal || '',
        latestCvFileName: '',
        latestCvUpdatedAt: '',
        interviewCredits,
        cvParsedData: {
          fileName: '',
          updatedAt: '',
          fullName: currentUser?.fullName || '',
          headline: currentUser?.bio || '',
          email: currentUser?.email || '',
          phone: currentUser?.phone || '',
          githubUrl: '',
          linkedinUrl: '',
          careerObjective: currentUser?.careerGoal || '',
          projects: [],
          externalSkills: [],
        },
      },
      studentSkillStates: DEFAULT_ENROLLED_SKILL_STATES,
      externalCvSkills: DEFAULT_EXTERNAL_CV_SKILLS,
    },
    [authQueryKey]
  );

  const studentFullName =
    currentUser?.fullName || profileAndSkills.userProfile?.fullName || 'Học viên';
  const studentAvatarUrl =
    currentUser?.avatarUrl || profileAndSkills.userProfile?.avatarUrl || '';
  const studentShortName =
    studentFullName.trim().split(/\s+/).slice(-1)[0] || studentFullName;

  // RÀNG BUỘC 3.1: Xóa bỏ mục Hỏi đáp đứng rời rạc bên ngoài (gộp gọn vào trong Phòng Học Video từng buổi)
  const sidebarItems: {
    id: StudentSidebarTab;
    label: string;
    path: string;
    icon: React.FC<{ className?: string }>;
    badge?: string;
  }[] = [
    { id: 'TODAY', label: 'Hôm nay học gì', path: '/app', icon: LayoutDashboard },
    { id: 'MY_COHORTS', label: 'Lớp đang theo học', path: '/app/cohorts', icon: BookOpen },
    { id: 'PROFILE_CV', label: 'Hồ sơ của tôi', path: '/app/profile-cv', icon: FileText },
    {
      id: 'MOCK_INTERVIEW',
      label: 'Luyện phỏng vấn',
      path: '/app/mock-interview',
      icon: Mic,
      badge: `${interviewCredits} lượt`,
    },
    { id: 'SKILL_MAP', label: 'Kỹ năng & Tiến độ', path: '/app/progress', icon: Compass },
    { id: 'CERTIFICATES_ORDERS', label: 'Chứng chỉ & Học phí', path: '/app/certificates', icon: Award },
    { id: 'SETTINGS', label: 'Tài khoản', path: '/app/settings', icon: Settings },
  ];

  const liveSession =
    dashboardSummary.liveSession !== undefined
      ? dashboardSummary.liveSession?.status === 'LIVE'
        ? dashboardSummary.liveSession
        : null
      : fallbackLive;
  const rawResume =
    dashboardSummary.resumeSession !== undefined
      ? dashboardSummary.resumeSession
      : fallbackResume;
  const resumeSession =
    rawResume && rawResume.status === 'REPLAY_READY' ? rawResume : null;
  const effectiveUpcomingTasks =
    dashboardSummary.upcomingTasks !== undefined
      ? dashboardSummary.upcomingTasks
      : upcomingTasks;
  const effectiveEnrolledIds = Array.isArray(enrollmentsData?.enrolledCohortIds)
    ? enrollmentsData.enrolledCohortIds.map((id) => String(id))
    : enrolledCohortIds.map((id) => String(id));
  const effectiveEnrolledIdSet = new Set(effectiveEnrolledIds);
  const myEnrolledCohorts = (() => {
    const byId = new Map<string, Cohort>();
    if (Array.isArray(enrollmentsData?.cohorts)) {
      for (const ch of enrollmentsData.cohorts) {
        byId.set(String(ch.id), ch);
      }
    }
    for (const ch of cohorts) {
      if (effectiveEnrolledIdSet.has(String(ch.id)) && !byId.has(String(ch.id))) {
        byId.set(String(ch.id), ch);
      }
    }
    return Array.from(byId.values());
  })();
  const primaryCohort = myEnrolledCohorts[0];
  const resumeCohort =
    (resumeSession
      ? myEnrolledCohorts.find((c) => String(c.id) === String(resumeSession.cohortId))
      : undefined) || primaryCohort;
  const liveCohort =
    (liveSession
      ? myEnrolledCohorts.find((c) => String(c.id) === String(liveSession.cohortId))
      : undefined) || primaryCohort;
  const effectiveReceipts =
    orderHistoryData && orderHistoryData.length > 0
      ? orderHistoryData
      : Array.isArray(enrollmentsData?.receipts) && enrollmentsData.receipts.length > 0
      ? enrollmentsData.receipts
      : receipts;

  const currentTabInfo =
    sidebarItems.find((item) => item.id === studentSidebarTab) ?? sidebarItems[0];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark">
      {/* FULL-HEIGHT LEFT SIDEBAR */}
      <aside className={`w-full ${sidebarCollapsed ? 'lg:w-[76px] lg:px-2.5' : 'lg:w-[280px]'} shrink-0 lg:min-h-[calc(100vh-4rem)] lg:sticky lg:top-16 bg-white dark:bg-surface-dark border-b lg:border-b-0 lg:border-r border-line dark:border-line-dark p-5 flex flex-col justify-between gap-6 transition-[width] duration-200`}>
        <div className="space-y-4">
          {/* Single Navigation Menu */}
          <nav aria-label="Điều hướng góc học tập học viên" className="space-y-1">
            {sidebarItems.map((item) => {
              const Icon = item.icon;
              const active = studentSidebarTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => {
                    setStudentSidebarTab(item.id);
                    navigate(item.path);
                  }}
                  className={`w-full flex items-center ${sidebarCollapsed ? 'lg:justify-center' : 'justify-between'} gap-2 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-brand text-white shadow-card'
                      : 'text-muted dark:text-muted-dark hover:bg-canvas dark:hover:bg-white/5 hover:text-ink dark:hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-brand'}`} />
                    <span className={`truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
                  </span>
                  {item.badge && (
                    <span
                      className={`text-[10px] tabular-nums font-bold px-2 py-0.5 rounded shrink-0 ${sidebarCollapsed ? 'lg:hidden' : ''} ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Direct Jump to Active Class */}
          {primaryCohort && (
            <div className="pt-4 border-t border-line dark:border-line-dark space-y-2">
              <div className={`text-[11px] font-semibold text-muted dark:text-muted-dark ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                Vào nhanh phòng học chính:
              </div>
              <button
                type="button"
                title={primaryCohort.name}
                onClick={() => navigate(`/app/cohorts/${primaryCohort.id}`)}
                className={`w-full flex items-center ${sidebarCollapsed ? 'lg:justify-center' : 'justify-between'} gap-2 px-3 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-left text-xs font-bold text-brand-hover dark:text-brand-bright cursor-pointer`}
              >
                <span className={`leading-snug ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{primaryCohort.name}</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </button>
            </div>
          )}
        </div>

        {/* Bottom Student Account Info */}
        <div className={`pt-4 border-t border-line dark:border-line-dark flex items-center ${sidebarCollapsed ? 'lg:justify-center' : 'justify-between'} gap-3`}>
          <div className={`flex items-center gap-3 min-w-0 ${sidebarCollapsed ? 'lg:justify-center' : ''}`}>
            <AvatarWithFallback
              src={studentAvatarUrl}
              name={studentFullName}
              className="w-9 h-9 rounded-full shrink-0"
            />
            <div className={`min-w-0 ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
              <div className="text-xs font-bold text-ink dark:text-ink-dark truncate">
                {studentFullName}
              </div>
              <div className="text-[11px] text-brand-hover dark:text-brand-bright truncate">
                {myEnrolledCohorts[0]
                  ? `Học viên chính thức · ${myEnrolledCohorts[0].code}`
                  : 'Tài khoản Học viên · Chưa ghi danh lớp'}
              </div>
            </div>
          </div>
        </div>
      </aside>

      {/* RIGHT MAIN CONTENT AREA */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Slim Page Header Bar (Breadcrumb Left + Search Ctrl+K & Notification Bell Right) */}
        <div className="h-14 px-6 bg-white/80 dark:bg-surface-dark/80 backdrop-blur-md border-b border-line dark:border-line-dark flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={sidebarCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
              title={sidebarCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
              className="hidden lg:inline-flex p-2 -ml-2 rounded-lg hover:bg-canvas dark:hover:bg-white/5 text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white cursor-pointer"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
            <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
              <span className="text-muted dark:text-muted-dark">Góc Học Tập</span>
              <span className="text-muted dark:text-muted-dark">/</span>
              <span className="font-bold text-ink dark:text-ink-dark truncate">
                {currentTabInfo.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 relative">
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs text-muted dark:text-muted-dark cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-brand" />
              <span className="hidden sm:inline">Tìm nhanh bài học, tài liệu...</span>
              <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card">
                Ctrl+K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => setShowNotifPopover((prev) => !prev)}
              aria-label="Thông báo học tập"
              className="relative p-2 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand cursor-pointer"
            >
              <Bell className="w-4 h-4 text-ink dark:text-ink-dark" />
              {(notifications.some((n) => !n.isRead) || Boolean(liveSession)) && (
                <span className="w-2 h-2 rounded-full bg-brand absolute top-1.5 right-1.5" />
              )}
            </button>

            {showNotifPopover && (
              <div className="absolute right-0 top-12 w-88 max-w-[90vw] rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card shadow-overlay p-4 space-y-2.5 text-xs z-30">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-ink dark:text-ink-dark">
                    Thông báo học tập ({notifications.filter((n) => !n.isRead).length} chưa đọc)
                  </span>
                  {notifications.some((n) => !n.isRead) && (
                    <button
                      type="button"
                      onClick={() => void markAllNotificationsRead()}
                      className="text-[11px] font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
                    >
                      Đọc tất cả
                    </button>
                  )}
                </div>
                {liveSession && liveSession.status === 'LIVE' && liveCohort && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowNotifPopover(false);
                      navigate(`/live/${liveSession.id}`);
                    }}
                    className="w-full text-left p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-300 font-medium cursor-pointer"
                  >
                    • Lớp {liveCohort.code} đang diễn ra trực tuyến: {liveSession.title}
                  </button>
                )}
                {notifications.length > 0 ? (
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {notifications.slice(0, 8).map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          const customActionUrl = (n as { actionUrl?: string }).actionUrl;
                          if (customActionUrl || n.cohortId || n.type === 'AI_STUDY_REMINDER') {
                            void markNotificationActed(n.id);
                          } else if (!n.isRead) {
                            void markNotificationRead(n.id);
                          }
                          setShowNotifPopover(false);
                          if (customActionUrl) {
                            navigate(customActionUrl);
                          } else if (n.cohortId) {
                            navigate(`/app/cohorts/${n.cohortId}`);
                          }
                        }}
                        className={`w-full text-left p-2.5 rounded-lg border transition-colors cursor-pointer space-y-1 ${
                          n.isRead
                            ? 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark text-muted dark:text-muted-dark'
                            : 'bg-brand-soft/40 dark:bg-brand-soft-dark border-brand/50 text-ink dark:text-ink-dark'
                        }`}
                      >
                        <div className="font-semibold flex items-center justify-between gap-2">
                          <span className="truncate">{n.title}</span>
                          {!n.isRead && (
                            <span className="w-2 h-2 rounded-full bg-brand shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] leading-snug line-clamp-2">{n.message}</p>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="p-2.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-prose dark:text-line-strong">
                    • Chưa có thông báo mới. Bạn hiện có <strong>{interviewCredits} lượt</strong> phỏng vấn thử 1-1 cùng AI.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Main Scrollable Content */}
        <div className="p-6 sm:p-10 pb-28 max-w-[1120px] w-full mx-auto space-y-8">
          {studentSidebarTab === 'TODAY' && (
            <div className="space-y-8">
              {/* Warm Greeting Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-1">
                <div>
                  <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
                    Chào {studentShortName} 👋
                  </h1>
                  <p className="text-sm text-muted dark:text-muted-dark">
                    {myEnrolledCohorts.length > 0 && resumeSession
                      ? `Tiếp tục buổi ${resumeSession.sessionOrder} để hoàn thành hôm nay.`
                      : myEnrolledCohorts.length > 0 && primaryCohort
                      ? `Đã ghi danh ${primaryCohort.code} — xem lộ trình buổi học bên dưới.`
                      : 'Bắt đầu bằng cách chọn một khóa học để ghi danh.'}
                  </p>
                </div>
              </div>

              {/* KPI tổng quan: ẩn khỏi trang "Hôm nay" (thuộc các mục ở menu trái) */}
              {false && (
              <section
                aria-label="Chỉ số tổng quan học tập"
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5"
              >
                <div
                  onClick={() => {
                    setStudentSidebarTab('MY_COHORTS');
                    navigate('/app/cohorts');
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setStudentSidebarTab('MY_COHORTS');
                      navigate('/app/cohorts');
                    }
                  }}
                  className="p-4 rounded-xl bg-frost dark:bg-surface-muted-dark border border-line/70 dark:border-line-dark hover:border-brand transition-colors cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-muted dark:text-muted-dark">
                    <span className="font-semibold">Lớp đang theo học</span>
                    <BookOpen className="w-4 h-4 text-brand" />
                  </div>
                  <div className="text-lg tabular-nums font-bold text-ink dark:text-ink-dark ">
                    {myEnrolledCohorts.length} lớp
                  </div>
                  <div className="text-[11px] text-brand-hover dark:text-brand-bright truncate">
                    {myEnrolledCohorts[0]
                      ? `Đang học: ${myEnrolledCohorts[0].code}`
                      : 'Chưa ghi danh đợt học nào'}
                  </div>
                </div>

                <div
                  onClick={() => {
                    setStudentSidebarTab('SKILL_MAP');
                    navigate('/app/progress');
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setStudentSidebarTab('SKILL_MAP');
                      navigate('/app/progress');
                    }
                  }}
                  className="p-4 rounded-xl bg-frost dark:bg-surface-muted-dark border border-line/70 dark:border-line-dark hover:border-brand transition-colors cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-muted dark:text-muted-dark">
                    <span className="font-semibold">Tiến độ buổi học</span>
                    <Compass className="w-4 h-4 text-brand" />
                  </div>
                  <div className="text-lg tabular-nums font-bold text-ink dark:text-ink-dark ">
                    {sessions.filter((s) => s.isCompleted).length}/{sessions.length} buổi
                  </div>
                  <div className="text-[11px] text-muted dark:text-muted-dark truncate">
                    {sessions.length > 0
                      ? `${profileAndSkills.studentSkillStates.length} kỹ năng đã chấm điểm`
                      : 'Mở khóa ngay sau khi ghi danh'}
                  </div>
                </div>

                <div
                  onClick={() => {
                    setStudentSidebarTab('CERTIFICATES_ORDERS');
                    navigate('/app/certificates');
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setStudentSidebarTab('CERTIFICATES_ORDERS');
                      navigate('/app/certificates');
                    }
                  }}
                  className="p-4 rounded-xl bg-frost dark:bg-surface-muted-dark border border-line/70 dark:border-line-dark hover:border-brand transition-colors cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-muted dark:text-muted-dark">
                    <span className="font-semibold">Chứng chỉ tốt nghiệp</span>
                    <Award className="w-4 h-4 text-brand" />
                  </div>
                  <div className="text-lg tabular-nums font-bold text-ink dark:text-ink-dark ">
                    {Object.values(certificates).length} văn bằng
                  </div>
                  <div className="text-[11px] text-muted dark:text-muted-dark truncate">
                    {Object.values(certificates).length > 0
                      ? 'Đã xác thực số hiệu trên hệ thống'
                      : 'Cấp khi hoàn thành khóa học'}
                  </div>
                </div>

                <div
                  onClick={() => {
                    setStudentSidebarTab('MOCK_INTERVIEW');
                    navigate('/app/mock-interview');
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setStudentSidebarTab('MOCK_INTERVIEW');
                      navigate('/app/mock-interview');
                    }
                  }}
                  className="p-4 rounded-xl bg-frost dark:bg-surface-muted-dark border border-line/70 dark:border-line-dark hover:border-brand transition-colors cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between text-xs text-muted dark:text-muted-dark">
                    <span className="font-semibold">Luyện phỏng vấn 1-1</span>
                    <Mic className="w-4 h-4 text-brand" />
                  </div>
                  <div className="text-lg tabular-nums font-bold text-brand-hover dark:text-brand-bright ">
                    {interviewCredits} lượt
                  </div>
                  <div className="text-[11px] text-muted dark:text-muted-dark truncate">
                    Phỏng vấn giọng nói cùng AI
                  </div>
                </div>
              </section>
              )}

              {/* KHI HỌC VIÊN CHƯA GHI DANH LỚP NÀO: BẢNG ĐIỀU KHIỂN KHỞI ĐẦU & GỢI Ý KHÓA ĐANG MỞ */}
              {myEnrolledCohorts.length === 0 && (
                <div className="space-y-6">
                  <section
                    aria-label="Thông báo chưa ghi danh đợt học"
                    className="rounded-2xl bg-gradient-to-br from-canvas to-brand-wash/60 dark:from-surface-dark dark:to-brand-surface-dark/50 border border-brand/40 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-5"
                  >
                    <div className="space-y-1.5">
                      <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                        Bắt đầu: chọn một đợt học
                      </h2>
                      <p className="text-sm text-muted dark:text-muted-dark max-w-2xl leading-relaxed">
                        Ghi danh một đợt để mở phòng học và bài giảng.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => navigate('/courses')}
                        className="px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer shadow-card"
                      >
                        Khám phá các khóa học
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate('/advisor')}
                        className="px-4 py-2.5 rounded-xl bg-white dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold text-ink dark:text-ink-dark cursor-pointer"
                      >
                        Nhờ AI Tư vấn Lộ trình
                      </button>
                    </div>
                  </section>

                  {/* DANH SÁCH ĐỢT HỌC ĐANG MỞ ĐĂNG KÝ NGAY TRÊN DASHBOARD */}
                  <section
                    aria-label="Các đợt học đang mở đăng ký"
                    className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                          Các đợt học đang mở đăng ký ({cohorts.filter((c) => c.status === 'OPENING').length} lớp)
                        </h2>
                        <p className="text-xs text-muted dark:text-muted-dark">
                          Lịch học buổi tối cùng giảng viên và trợ giảng.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate('/courses')}
                        className="text-xs font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
                      >
                        Xem tất cả khóa học
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {cohorts
                        .filter((c) => c.status === 'OPENING')
                        .slice(0, 4)
                        .map((ch) => {
                          const course = courses.find((cr) => String(cr.id) === String(ch.courseId));
                          return (
                            <div
                              key={ch.id}
                              className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand transition-colors flex flex-col justify-between space-y-3"
                            >
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2 text-xs">
                                  <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                    {ch.code}
                                  </span>
                                  <span className="tabular-nums font-bold text-ink dark:text-ink-dark">
                                    {formatVnd(ch.tuitionVnd)}
                                  </span>
                                </div>
                                <div className="text-sm font-bold text-ink dark:text-ink-dark">
                                  {course?.title ?? ch.name}
                                </div>
                                <div className="text-xs text-muted dark:text-muted-dark">
                                  Khai giảng: {ch.startDate} · Lịch học: {formatScheduleSlots(ch.scheduleSlots)}
                                </div>
                              </div>

                              <div className="pt-2.5 border-t border-line dark:border-line-dark flex items-center justify-between gap-2">
                                <span className="text-[11px] text-muted dark:text-muted-dark truncate">
                                  GV: {ch.staff[0]?.fullName || 'Giảng viên 3T Academy'}
                                </span>
                                <div className="flex items-center gap-2 shrink-0">
                                  {course?.slug && (
                                    <button
                                      type="button"
                                      onClick={() => navigate(`/courses/${course.slug}`)}
                                      className="px-3 py-1.5 rounded-lg border border-line dark:border-line-dark hover:border-brand text-xs font-semibold text-ink dark:text-ink-dark cursor-pointer"
                                    >
                                      Chi tiết
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/checkout/${ch.code}`)}
                                    className="px-3 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold cursor-pointer"
                                  >
                                    Ghi danh ngay
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </section>
                </div>
              )}

              {/* BLOCK 1: LIVE EVENT BANNER (CHỈ HIỂN THỊ KHI GIẢNG VIÊN ĐANG BẬT LIVE) */}
              {liveSession && liveSession.status === 'LIVE' && liveCohort && (
                <section
                  aria-label="Sự kiện lớp học trực tiếp hôm nay"
                  className="rounded-xl bg-ink text-white border border-slate-800 p-6 space-y-5 shadow-card"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-red-500/20 border border-danger/50 text-danger tabular-nums text-xs font-bold">
                      <span className="w-2.5 h-2.5 rounded-full bg-danger animate-pulse" />
                      <span>ĐANG HỌC TRỰC TUYẾN · {liveCohort.name.toUpperCase()}</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-xl sm:text-2xl font-bold text-white leading-snug">
                      ĐANG LIVE — Buổi {liveSession.sessionOrder}: {liveSession.title}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-3xl">
                      Cùng {liveCohort.staff[0]?.fullName || liveSession.hostInstructorName} thực hành và hỏi đáp trực tiếp.
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-3 border-t border-slate-800">
                    <div className="flex flex-wrap items-center gap-4">
                      {liveCohort.staff.map((st) => (
                        <div key={st.id} className="flex items-center gap-2.5">
                          <AvatarWithFallback
                            src={st.avatarUrl}
                            name={st.fullName}
                            className="w-8 h-8 rounded-full"
                          />
                          <div className="text-xs">
                            <div className="font-semibold text-white">{st.fullName}</div>
                            <div className="text-[11px] text-slate-400">
                              Giảng viên phụ trách chính
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => navigate(`/live/${liveSession.id}`)}
                        className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Play className="w-4 h-4 fill-current" />
                        <span>Vào Phòng Học Live Ngay</span>
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {/* BLOCK 2: CONTINUE LEARNING & 7-DAY STREAK */}
              {resumeSession && resumeCohort && (
                <section
                  aria-label="Tiếp tục bài học gần nhất và chuỗi ngày học tập"
                  className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
                >
                  <div className="lg:col-span-8 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-raised overflow-hidden flex flex-col sm:flex-row">
                    {/* Ảnh bìa chủ đề + nút play */}
                    <button
                      type="button"
                      onClick={() =>
                        navigate(`/app/cohorts/${resumeSession.cohortId}/sessions/${resumeSession.id}`)
                      }
                      aria-label="Tiếp tục xem bài giảng"
                      className="relative shrink-0 sm:w-56 lg:w-64 group cursor-pointer"
                    >
                      <CoverArt
                        seed={`${resumeCohort.name} ${resumeSession.title}`}
                        rounded="rounded-none"
                        className="w-full h-40 sm:h-full min-h-[11rem]"
                        iconClassName="w-28 h-28"
                      >
                        <span className="w-16 h-16 rounded-full bg-white/95 flex items-center justify-center shadow-raised group-hover:scale-105 transition-transform">
                          <Play className="w-7 h-7 text-brand-strong fill-current ml-0.5" />
                        </span>
                      </CoverArt>
                    </button>

                    {/* Nội dung */}
                    <div className="flex-1 p-6 sm:p-7 flex flex-col justify-between gap-5 min-w-0">
                      <div className="space-y-2">
                        <span className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                          Đang học
                        </span>
                        <h2 className="text-xl font-bold text-ink dark:text-ink-dark leading-snug">
                          Buổi {resumeSession.sessionOrder}:{' '}
                          {(resumeSession.title || '')
                            .replace(/^Buổi\s+\d+\s*(?:\([^)]*\))?\s*:\s*/i, '')
                            .trim() || resumeSession.title}
                        </h2>
                        <p className="text-sm text-muted dark:text-muted-dark leading-relaxed line-clamp-2">
                          {resumeSession.aiSummaryMd}
                        </p>
                      </div>

                      <div className="space-y-4">
                        <div className="flex items-center gap-3">
                          <div className="flex-1 h-2 rounded-full bg-line dark:bg-line-dark overflow-hidden">
                            <div
                              className="h-full bg-brand rounded-full"
                              style={{
                                width: `${Math.round(
                                  (resumeSession.lastPositionSec / Math.max(1, resumeSession.durationSeconds)) * 100
                                )}%`,
                              }}
                            />
                          </div>
                          <span className="text-xs font-semibold text-muted dark:text-muted-dark shrink-0 tabular-nums">
                            {Math.round(
                              (resumeSession.lastPositionSec / Math.max(1, resumeSession.durationSeconds)) * 100
                            )}
                            %
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-4">
                          <button
                            type="button"
                            onClick={() =>
                              navigate(
                                `/app/cohorts/${resumeSession.cohortId}/sessions/${resumeSession.id}`
                              )
                            }
                            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand hover:bg-brand-hover text-white text-sm font-bold cursor-pointer whitespace-nowrap shadow-card"
                          >
                            <Play className="w-4 h-4 fill-current" />
                            <span>Tiếp tục học</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate(`/app/cohorts/${resumeCohort.id}`)}
                            className="text-sm font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer whitespace-nowrap"
                          >
                            Xem lộ trình
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="lg:col-span-4 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-7 flex flex-col justify-between gap-5">
                    <div className="flex items-center gap-3.5">
                      <StreakLeafFlameSticker className="w-14 h-14 shrink-0" />
                      <div>
                        <div className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                          Chuỗi ngày học
                        </div>
                        <div className="text-2xl font-bold text-ink dark:text-ink-dark">
                          {dashboardSummary.streakDays} ngày
                        </div>
                      </div>
                    </div>

                    <p className="text-xs text-muted dark:text-muted-dark leading-relaxed">
                      {dashboardSummary.streakDays > 0
                        ? `Học xong Buổi ${resumeSession.sessionOrder} hôm nay để nối chuỗi lên ${dashboardSummary.streakDays + 1} ngày.`
                        : `Học xong Buổi ${resumeSession.sessionOrder} hôm nay để bắt đầu chuỗi ngày học.`}
                    </p>

                    <div className="grid grid-cols-7 gap-1.5 pt-2 border-t border-line dark:border-line-dark text-center tabular-nums text-[11px]">
                      {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((day, idx) => {
                        const isActiveDay = idx < Math.min(7, dashboardSummary.streakDays);
                        return (
                          <div
                            key={day}
                            className={
                              isActiveDay
                                ? 'py-1.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold'
                                : 'py-1.5 rounded bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-muted-dark font-medium'
                            }
                          >
                            {day}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>
              )}

              {!resumeSession && primaryCohort && (
                <section
                  aria-label="Thông tin đợt học sắp khai giảng"
                  className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                      ĐỢT HỌC ĐÃ GHI DANH · {primaryCohort.code}
                    </div>
                    <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                      {primaryCohort.name} — Khai giảng dự kiến: {primaryCohort.startDate}
                    </h2>
                    <p className="text-xs text-muted dark:text-muted-dark">
                      Chưa tới giờ mở lớp. Bài giảng mở tự động sau từng buổi.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate(`/app/cohorts/${primaryCohort.id}`)}
                    className="px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Xem lộ trình lớp học
                  </button>
                </section>
              )}

              {/* BLOCK 2A: LỘ TRÌNH ÔN TẬP LỖ HỔNG & HOẠT ĐỘNG HỌC TẬP CÁ NHÂN HÓA */}
              <PersonalizedStudyPlanSection
                variant="TODAY_SECTION"
                fallbackCohortId={primaryCohort?.id}
              />

              {/* Gợi ý khóa học tiếp theo: không thuộc trang "Hôm nay" — xem ở Danh mục/Tư vấn */}

              {/* BLOCK 3: UPCOMING QUIZZES & ASSIGNMENTS */}
              <section
                aria-label="Bài tập ngắn và dự án sắp tới hạn"
                className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                      Bài tập &amp; kỳ thi
                    </h2>
                  </div>
                  {primaryCohort && (
                    <button
                      type="button"
                      onClick={() => navigate(`/app/cohorts/${primaryCohort.id}`)}
                      className="text-xs font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
                    >
                      Xem toàn bộ bài tập
                    </button>
                  )}
                </div>

                {effectiveUpcomingTasks.length === 0 ? (
                  <div className="p-6 rounded-xl bg-frost dark:bg-canvas-dark border border-dashed border-line-strong dark:border-line-dark text-center space-y-1.5">
                    <div className="text-sm font-bold text-ink dark:text-ink-dark">
                      Chưa có bài tập hoặc kỳ thi nào cần làm ngay
                    </div>
                    <p className="text-xs text-muted dark:text-muted-dark max-w-md mx-auto">
                      {myEnrolledCohorts.length === 0
                        ? 'Ghi danh một lớp để thấy bài tập và kỳ thi tại đây.'
                        : 'Bài tập mở khóa sau mỗi buổi học.'}
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-line dark:divide-line-dark">
                    {effectiveUpcomingTasks.slice(0, 4).map((task) => {
                      const urgencyStyles =
                        task.urgency === 'SAFE'
                          ? {
                              text: 'text-brand',
                              bg: 'bg-brand-soft/70 dark:bg-brand-soft-dark',
                              icon: CheckCircle2,
                            }
                          : task.urgency === 'WARNING'
                          ? {
                              text: 'text-warning',
                              bg: 'bg-amber-500/10',
                              icon: Clock,
                            }
                          : {
                              text: 'text-danger',
                              bg: 'bg-red-500/10',
                              icon: AlertTriangle,
                            };
                      const StatusIcon = urgencyStyles.icon;

                      return (
                        <div
                          key={task.id}
                          className="py-3.5 first:pt-1 last:pb-1 flex items-center gap-4"
                        >
                          <div
                            className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${urgencyStyles.bg} ${urgencyStyles.text}`}
                          >
                            <StatusIcon className="w-5 h-5" />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold text-ink dark:text-ink-dark truncate">
                              {task.title}
                            </div>
                            <div className="text-xs text-muted dark:text-muted-dark truncate">
                              {task.statusLabel} · {task.dueText}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              navigate(
                                task.type === 'PROJECT_MILESTONE'
                                  ? `/app/exams/${task.id}/proctored`
                                  : `/app/assessments/${task.id || task.sessionId}`
                              )
                            }
                            className="px-4 py-2 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold text-ink dark:text-ink-dark cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {task.urgency === 'SAFE'
                              ? 'Xem lại'
                              : task.urgency === 'WARNING'
                                ? 'Làm lại'
                                : 'Làm bài'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 1: HỒ SƠ CỦA TÔI */}
          {studentSidebarTab === 'PROFILE_CV' && <StudentProfileCvWorkspace />}

          {/* TAB 2: LUYỆN PHỎNG VẤN (2 VÒNG) */}
          {studentSidebarTab === 'MOCK_INTERVIEW' && <StudentVoiceInterviewWorkspace />}

          {/* SIDEBAR SUB-VIEW: MY_COHORTS */}
          {studentSidebarTab === 'MY_COHORTS' && (
            <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-xl font-bold text-ink dark:text-ink-dark">
                    Lớp Đang Theo Học ({myEnrolledCohorts.length} Lớp)
                  </h1>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/courses')}
                  className="px-4 py-2 rounded-lg bg-brand text-white text-xs font-semibold cursor-pointer"
                >
                  Tìm thêm khóa học mới
                </button>
              </div>

              {isEnrollmentsLoading && myEnrolledCohorts.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted dark:text-muted-dark">
                  Đang tải danh sách lớp đang theo học...
                </div>
              ) : myEnrolledCohorts.length === 0 ? (
                <div className="rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-brand/60 p-8 text-center space-y-3">
                  <div className="text-sm font-bold text-ink dark:text-ink-dark">
                    Bạn chưa có lớp học nào đang theo học
                  </div>
                  <p className="text-xs text-muted dark:text-muted-dark max-w-md mx-auto">
                    Ghi danh một đợt khai giảng để bắt đầu.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate('/courses')}
                    className="px-4 py-2 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold cursor-pointer"
                  >
                    Khám phá khóa học ngay
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {myEnrolledCohorts.map((ch) => {
                    const course = courses.find((cr) => String(cr.id) === String(ch.courseId));
                    const courseTitleText =
                      course?.title ||
                      (ch as Cohort & { courseTitle?: string }).courseTitle ||
                      ch.name;
                    return (
                      <div
                        key={ch.id}
                        onClick={() => navigate(`/app/cohorts/${ch.id}`)}
                        className="group rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:shadow-raised hover:border-brand overflow-hidden flex flex-col cursor-pointer transition-all"
                      >
                        <div className="relative">
                          <CoverArt
                            seed={ch.code}
                            rounded="rounded-none"
                            className="h-28 w-full"
                            iconClassName="w-24 h-24"
                          />
                          <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-black/25 backdrop-blur text-[11px] font-semibold text-white">
                            {ch.code}
                          </span>
                        </div>

                        <div className="p-5 flex flex-col flex-1 gap-3">
                          <div className="space-y-1">
                            <div className="text-base font-bold text-ink dark:text-ink-dark leading-snug group-hover:text-brand-hover dark:group-hover:text-brand-bright transition-colors">
                              {ch.name}
                            </div>
                            <div className="text-xs text-muted dark:text-muted-dark">
                              Lịch học: {formatScheduleSlots(ch.scheduleSlots)}
                            </div>
                          </div>

                          <span className="mt-auto inline-flex items-center gap-1.5 text-sm font-semibold text-brand-hover dark:text-brand-bright">
                            Vào lớp học
                            <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* SIDEBAR SUB-VIEW: SKILL_MAP (/app/progress) — HỆ THỐNG BIỂU ĐỒ PHÂN TÍCH KỸ NĂNG & TIẾN ĐỘ HỌC VIÊN */}
          {studentSidebarTab === 'SKILL_MAP' && (() => {
            const skillStates = profileAndSkills.studentSkillStates;
            const hasEnrolled = myEnrolledCohorts.length > 0;
            const hasSkills = skillStates.length > 0;

            const lowestSkill = hasSkills
              ? [...skillStates].sort(
                  (a, b) => (a.masteryScore ?? a.score) - (b.masteryScore ?? b.score)
                )[0]
              : undefined;
            const lowestScore = lowestSkill ? lowestSkill.masteryScore ?? lowestSkill.score : 0;
            const lowestEvidence = lowestSkill ? lowestSkill.evidenceCount ?? 1 : 0;

            const scoredSessions = sessions.filter(
              (s) => typeof s.quizScore === 'number' && s.quizScore > 0
            );

            const sessionAttemptTrend =
              dashboardSummary.attemptTrend && dashboardSummary.attemptTrend.length > 0
                ? dashboardSummary.attemptTrend
                : scoredSessions.map((s) => {
                    const val = s.quizScore ?? 0;
                    return {
                      label: `Buổi ${s.sessionOrder}`,
                      subLabel: s.title.slice(0, 18),
                      value: val,
                      detailText: `Đạt ${(val / 10).toFixed(1)}/10 · ${s.title}`,
                    };
                  });

            const hasQuizTrend = sessionAttemptTrend.length > 0;
            const passedTrendCount = sessionAttemptTrend.filter((d) => d.value >= 70).length;
            const highestTrendItem = hasQuizTrend
              ? [...sessionAttemptTrend].sort((a, b) => b.value - a.value)[0]
              : undefined;

            const avgSkillScore = hasSkills
              ? Math.round(
                  skillStates.reduce((acc, s) => acc + (s.masteryScore ?? s.score ?? 0), 0) /
                    skillStates.length
                )
              : null;

            const avgQuizPct = hasQuizTrend
              ? Math.round(
                  sessionAttemptTrend.reduce((acc, item) => acc + item.value, 0) /
                    sessionAttemptTrend.length
                )
              : avgSkillScore;

            const totalSessionsCount = sessions.length;
            const completedSessionsCount = sessions.filter((s) => s.isCompleted).length;
            const liveSessionsCount = sessions.filter(
              (s) => s.status === 'LIVE' && !s.isCompleted
            ).length;
            const remainingSessionsCount = Math.max(
              0,
              totalSessionsCount - completedSessionsCount - liveSessionsCount
            );
            const completionRatioPct =
              totalSessionsCount > 0
                ? Math.round((completedSessionsCount / totalSessionsCount) * 100)
                : 0;

            const completionSegments =
              totalSessionsCount > 0
                ? [
                    {
                      label: 'Đã hoàn thành buổi học & Bài tập',
                      value: completedSessionsCount,
                      countText: `${completedSessionsCount}/${totalSessionsCount} buổi học`,
                      color: '#10B981',
                      description: 'Đã xem video bài giảng và vượt qua bài kiểm tra cuối buổi.',
                    },
                    {
                      label: 'Đang diễn ra trực tuyến',
                      value: liveSessionsCount,
                      countText: `${liveSessionsCount}/${totalSessionsCount} buổi học`,
                      color: '#0EA5E9',
                      description: 'Đang tham gia ca học trực tuyến cùng giảng viên.',
                    },
                    {
                      label: 'Chưa hoàn thành / Sắp mở lớp',
                      value: remainingSessionsCount,
                      countText: `${remainingSessionsCount}/${totalSessionsCount} buổi học`,
                      color: '#F59E0B',
                      description: 'Các buổi học tiếp theo trong lộ trình lớp học của bạn.',
                    },
                  ]
                : [];

            return (
              <div className="space-y-6">
                {/* Header */}
                <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
                      Kỹ Năng &amp; Tiến Độ Học Tập Của Bạn
                    </h1>
                    <p className="text-xs sm:text-sm text-muted dark:text-muted-dark">
                      Mức độ thành thạo kỹ năng và điểm kiểm tra qua từng buổi.
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-center">
                      <div className="text-xl font-bold text-brand tabular-nums leading-none">
                        {avgQuizPct !== null ? `${avgQuizPct}%` : '—'}
                      </div>
                      <div className="text-[11px] text-muted dark:text-muted-dark mt-1">
                        Điểm TB kiểm tra
                      </div>
                    </div>
                    <div className="px-4 py-2.5 rounded-xl bg-brand-soft/70 dark:bg-brand-soft-dark text-center">
                      <div className="text-xl font-bold text-brand-strong dark:text-brand-bright tabular-nums leading-none">
                        {skillStates.length}
                      </div>
                      <div className="text-[11px] text-brand-strong/80 dark:text-brand-bright/80 mt-1">
                        Kỹ năng đã chấm
                      </div>
                    </div>
                  </div>
                </div>

                {/* HÀNG 1 (2 CỘT CÂN ĐỐI): RADAR SKILL CHART & SMOOTH AREA LINE CHART */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                  {/* Cột 1: Biểu đồ Đa giác Năng lực (RadarSkillChart) */}
                  <div className="lg:col-span-6 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 flex flex-col justify-between space-y-4">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                          BIỂU ĐỒ NĂNG LỰC CHUYÊN MÔN
                        </span>
                        {hasSkills && (
                          <span className="text-[11px] tabular-nums text-muted dark:text-muted-dark">
                            Di chuột vào đỉnh để xem chi tiết
                          </span>
                        )}
                      </div>
                      <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                        Điểm thành thạo kỹ năng thuộc khóa đang học
                      </h2>
                      <p className="text-xs text-muted dark:text-muted-dark">
                        Tổng hợp từ điểm kiểm tra cuối buổi và cuối khóa.
                      </p>
                    </div>

                    <RadarSkillChart
                      skills={skillStates.slice(0, 6).map((sk) => ({
                        code: sk.code,
                        name: sk.name,
                        masteryScore: sk.masteryScore ?? sk.score,
                        evidenceCount: sk.evidenceCount ?? 1,
                      }))}
                    />
                  </div>

                  {/* Cột 2: Biểu đồ Đường Xu hướng Điểm kiểm tra qua từng Buổi học (SmoothAreaLineChart) */}
                  <div className="lg:col-span-6 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 flex flex-col justify-between space-y-4">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                          XU HƯỚNG ĐIỂM KIỂM TRA QUA TỪNG BUỔI
                        </span>
                        <span className="text-[11px] tabular-nums text-warning-deep dark:text-amber-300 font-semibold">
                          Mốc đạt chuẩn: 70%
                        </span>
                      </div>
                      <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                        Biểu đồ điểm số qua các buổi học
                      </h2>
                      <p className="text-xs text-muted dark:text-muted-dark">
                        Điểm kiểm tra cuối mỗi buổi học.
                      </p>
                    </div>

                    {!hasQuizTrend ? (
                      <div className="w-full py-10 px-4 rounded-xl bg-frost dark:bg-canvas-dark border border-dashed border-line-strong dark:border-line-dark flex flex-col items-center justify-center text-center space-y-2.5 my-auto">
                        <div className="w-11 h-11 rounded-full bg-brand-wash dark:bg-brand-surface-dark flex items-center justify-center text-brand-hover dark:text-brand-bright">
                          <CheckCircle2 className="w-5 h-5" />
                        </div>
                        <div className="text-sm font-bold text-ink dark:text-ink-dark">
                          Chưa có lịch sử làm bài kiểm tra
                        </div>
                        <p className="text-xs text-muted dark:text-muted-dark max-w-sm leading-relaxed">
                          Khi bạn hoàn thành bài kiểm tra trắc nghiệm cuối mỗi buổi học, biểu đồ xu hướng điểm số sẽ được cập nhật tại đây.
                        </p>
                      </div>
                    ) : (
                      <>
                        <SmoothAreaLineChart
                          data={sessionAttemptTrend}
                          thresholdValue={70}
                          thresholdLabel="Mốc đạt chuẩn 70%"
                          unit="%"
                          primarySeriesLabel="Điểm bài kiểm tra"
                        />

                        <div className="pt-2 border-t border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-2 text-xs text-muted dark:text-muted-dark">
                          <span>
                            Đã vượt mốc chuẩn 70%: <strong>{passedTrendCount}/{sessionAttemptTrend.length}</strong> bài kiểm tra.
                          </span>
                          {highestTrendItem && (
                            <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright ">
                              Cao nhất: {highestTrendItem.value}% ({highestTrendItem.label})
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* HÀNG 2: BIỂU ĐỒ VÒNG TRÒN TỶ LỆ HOÀN THÀNH + THẺ KHUYẾN NGHỊ ÔN TẬP TỪ AI */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                  {/* Biểu đồ Vòng tròn Tỷ lệ Hoàn thành Buổi học */}
                  <div className="lg:col-span-7 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 flex flex-col justify-between space-y-5">
                    <div className="space-y-1">
                      <div className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                        TỶ LỆ HOÀN THÀNH LỘ TRÌNH LỚP HỌC
                      </div>
                      <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                        {primaryCohort
                          ? `Tiến độ hoàn thành lộ trình ${primaryCohort.code}`
                          : 'Tiến độ hoàn thành các buổi học'}
                      </h2>
                      <p className="text-xs text-muted dark:text-muted-dark">
                        Số buổi đã hoàn thành theo tiến độ xem video và làm bài.
                      </p>
                    </div>

                    {!hasEnrolled || totalSessionsCount === 0 ? (
                      <div className="w-full py-10 px-4 rounded-xl bg-frost dark:bg-canvas-dark border border-dashed border-line-strong dark:border-line-dark flex flex-col items-center justify-center text-center space-y-3 my-auto">
                        <div className="text-sm font-bold text-ink dark:text-ink-dark">
                          Bạn chưa ghi danh vào đợt học nào
                        </div>
                        <p className="text-xs text-muted dark:text-muted-dark max-w-md leading-relaxed">
                          Ghi danh và bắt đầu học để xem tỷ lệ hoàn thành.
                        </p>
                        <button
                          type="button"
                          onClick={() => navigate('/courses')}
                          className="px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                        >
                          Xem các khóa học đang mở
                        </button>
                      </div>
                    ) : (
                      <DonutGaugeChart
                        segments={completionSegments}
                        centerLabel="Hoàn thành"
                        centerValue={`${completionRatioPct}%`}
                        centerSubtext={`${completedSessionsCount}/${totalSessionsCount} buổi học`}
                      />
                    )}
                  </div>

                  {/* Thẻ Chẩn đoán & Đề xuất Ôn tập Cá nhân hóa gắn mốc giây Video & Slide */}
                  <PersonalizedStudyPlanSection
                    variant="SKILL_MAP_CARD"
                    fallbackCohortId={primaryCohort?.id}
                  />
                </div>

                {/* DANH SÁCH CHI TIẾT KỸ NĂNG ĐÀO TẠO & THẺ KỸ NĂNG TỪ CV */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                  {/* Cột trái: Danh sách kỹ năng khóa học (0-100) */}
                  <div className="lg:col-span-12 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
                    <div className="space-y-1">
                      <h2 className="text-base font-bold text-ink dark:text-ink-dark">
                        Bảng điểm kỹ năng đào tạo tại Học viện ({skillStates.length} kỹ năng)
                      </h2>
                    </div>

                    {skillStates.length === 0 ? (
                      <div className="p-6 rounded-xl bg-frost dark:bg-canvas-dark border border-dashed border-line-strong dark:border-line-dark text-center space-y-2">
                        <div className="text-sm font-bold text-ink dark:text-ink-dark">
                          Chưa có kỹ năng nào được chấm điểm
                        </div>
                        <p className="text-xs text-muted dark:text-muted-dark max-w-md mx-auto leading-relaxed">
                          Điểm kỹ năng xuất hiện sau khi bạn làm bài kiểm tra.
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                        {skillStates.map((sk) => {
                          const sc = sk.masteryScore ?? sk.score;
                          return (
                            <div
                              key={sk.code}
                              className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs sm:text-sm font-bold text-ink dark:text-ink-dark">
                                  {sk.name}
                                </span>
                                <span className="tabular-nums text-xs font-bold  text-brand-hover dark:text-brand-bright">
                                  {sc}/100
                                </span>
                              </div>
                              <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                                <div
                                  className="h-full bg-brand rounded-full"
                                  style={{ width: `${sc}%` }}
                                />
                              </div>
                              <div className="text-[11px] text-muted dark:text-muted-dark">
                                {sk.sourceLabel}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                </div>
              </div>
            );
          })()}

          {/* SIDEBAR SUB-VIEW: CERTIFICATES_ORDERS */}
          {studentSidebarTab === 'CERTIFICATES_ORDERS' && (
            <div className="space-y-6">
              {/* Danh sách Khóa học đã tốt nghiệp & Bằng khen dạng Accordion */}
              <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5">
                <div>
                  <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                    Khóa học đã tốt nghiệp &amp; Bằng chứng nhận
                  </h2>
                </div>

                {Object.values(certificates).length === 0 ? (
                  <div className="p-6 rounded-xl bg-frost dark:bg-canvas-dark border border-dashed border-line-strong dark:border-line-dark text-center space-y-2">
                    <div className="text-sm font-bold text-ink dark:text-ink-dark">
                      Chưa có bằng chứng nhận tốt nghiệp nào
                    </div>
                    <p className="text-xs text-muted dark:text-muted-dark max-w-md mx-auto">
                      Bằng tốt nghiệp được cấp sau khi bạn hoàn thành khóa học.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {Object.values(certificates).map((c) => {
                      const isExpanded = expandedCertCode === c.certificateCode;
                      return (
                        <div
                          key={c.certificateCode}
                          data-testid={`certificate-item-${c.certificateCode}`}
                          className={`rounded-xl border transition-all overflow-hidden ${
                            isExpanded
                              ? 'bg-canvas dark:bg-canvas-dark border-brand shadow-card'
                              : 'bg-white dark:bg-surface-dark border-line dark:border-line-dark hover:border-brand'
                          }`}
                        >
                          {/* Header dạng FAQ Accordion: Bấm vào để mở hoặc thu lại */}
                          <div
                            onClick={() =>
                              setExpandedCertCode(isExpanded ? null : c.certificateCode)
                            }
                            role="button"
                            tabIndex={0}
                            aria-expanded={isExpanded}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setExpandedCertCode(isExpanded ? null : c.certificateCode);
                              }
                            }}
                            className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer select-none"
                          >
                            <div className="flex items-center gap-3.5">
                              <CompetencyVerifiedShield className="w-12 h-12 shrink-0" />
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="tabular-nums text-xs font-bold text-brand-hover dark:text-brand-bright">
                                    {c.cohortCode}
                                  </span>
                                  <span className="text-[11px] px-2 py-0.5 rounded bg-brand-soft text-brand-strong dark:bg-brand-soft-dark dark:text-brand-bright font-bold">
                                    Đã tốt nghiệp
                                  </span>
                                  <span className="text-xs tabular-nums text-slate-500">
                                    Số hiệu: {c.certificateCode}
                                  </span>
                                </div>
                                <h3 className="text-base font-bold text-ink dark:text-ink-dark mt-1">
                                  {c.courseTitle}
                                </h3>
                                <p className="text-xs text-muted dark:text-muted-dark mt-0.5">
                                  Điểm: <strong className="text-brand-strong dark:text-brand-bright tabular-nums font-bold">{c.finalScore}/100</strong> · Ngày cấp: {c.issuedAt}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                              <span className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                                {isExpanded ? 'Thu gọn bằng' : 'Xem bằng chứng nhận'}
                              </span>
                              <div className="w-8 h-8 rounded-lg bg-brand-soft dark:bg-brand-soft-dark border border-brand/40 dark:border-brand/40 flex items-center justify-center text-brand-strong dark:text-brand-bright">
                                {isExpanded ? (
                                  <ChevronUp className="w-4 h-4" />
                                ) : (
                                  <ChevronDown className="w-4 h-4" />
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Nội dung Bằng khen được mở ra khi học viên bấm vào */}
                          {isExpanded && (
                            <div className="px-5 pb-5 pt-2 border-t border-line dark:border-line-dark space-y-4">
                              <div className="flex justify-end">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const certCohort =
                                      myEnrolledCohorts.find((ch) => ch.code === c.cohortCode) ??
                                      cohorts.find((ch) => ch.code === c.cohortCode) ??
                                      primaryCohort;
                                    navigate(
                                      certCohort ? `/app/cohorts/${certCohort.id}` : '/courses'
                                    );
                                  }}
                                  className="text-xs font-semibold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
                                >
                                  Mở lại nội dung lớp học
                                </button>
                              </div>

                              <GraduationCertificateDiploma
                                certificate={c}
                                showActionHeader={true}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Lịch sử đóng học phí */}
              <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
                <h2 className="text-lg font-bold text-ink dark:text-ink-dark">
                  Lịch sử đóng học phí
                </h2>
                {effectiveReceipts.length === 0 ? (
                  <div className="p-6 rounded-xl bg-frost dark:bg-canvas-dark border border-dashed border-line-strong dark:border-line-dark text-center space-y-2">
                    <div className="text-sm font-bold text-ink dark:text-ink-dark">
                      Chưa có biên lai đóng học phí nào
                    </div>
                    <p className="text-xs text-muted dark:text-muted-dark max-w-md mx-auto">
                      Biên lai học phí sẽ hiển thị sau khi thanh toán.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3 text-xs">
                    {effectiveReceipts.map((r) => (
                      <div
                        key={r.orderCode}
                        className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center gap-4"
                      >
                        <div className="w-11 h-11 shrink-0 rounded-xl bg-brand-soft dark:bg-brand-soft-dark flex items-center justify-center text-brand">
                          <CheckCircle2 className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-sm text-ink dark:text-ink-dark truncate">
                            {r.courseTitle}
                          </div>
                          <div className="text-muted dark:text-muted-dark truncate">
                            Lớp {r.cohortCode} · {r.bankName} · {r.paidAt}
                          </div>
                          <div className="text-[11px] text-faint dark:text-muted-dark tabular-nums">
                            Mã đăng ký {r.orderCode}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-sm font-bold text-ink dark:text-ink-dark tabular-nums">
                            {formatVnd(r.amountVnd)}
                          </div>
                          <span className="inline-flex items-center gap-1 mt-1 text-[11px] font-semibold text-brand">
                            <CheckCircle2 className="w-3 h-3" /> Đã thanh toán
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SIDEBAR SUB-VIEW: SETTINGS (CÀI ĐẶT TÀI KHOẢN & BẢO MẬT) */}
          {studentSidebarTab === 'SETTINGS' && (
            <div className="space-y-6">
              {/* Header + Liên kết sang Hồ sơ của tôi */}
              <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h1 className="text-xl font-bold text-ink dark:text-ink-dark">
                    Cài Đặt Tài Khoản &amp; Bảo Mật
                  </h1>
                  <p className="text-xs sm:text-sm text-muted dark:text-muted-dark">
                    Quản lý mật khẩu, giao diện và thông báo.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStudentSidebarTab('PROFILE_CV');
                    navigate('/app/profile-cv');
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold text-brand-hover dark:text-brand-bright cursor-pointer shrink-0"
                >
                  <FileText className="w-3.5 h-3.5 text-brand" />
                  <span>Chỉnh sửa Hồ sơ &amp; CV</span>
                </button>
              </div>

              {/* Khối Định danh Khuôn mặt Dự thi ngay đầu trang Cài đặt */}
              {(() => {
                const effectiveHasFace =
                  localFaceOverride?.hasReferenceFace ??
                  Boolean(profileAndSkills.userProfile?.hasReferenceFace);
                const effectiveFaceUrl =
                  localFaceOverride?.faceReferenceUrl ||
                  profileAndSkills.userProfile?.faceReferenceUrl ||
                  '';
                return (
                  <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5">
                      {effectiveHasFace && effectiveFaceUrl ? (
                        <img
                          src={effectiveFaceUrl}
                          alt="Ảnh khuôn mặt mẫu"
                          className="w-12 h-12 rounded-xl object-cover ring-2 ring-brand shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
                          <ShieldCheck className="w-5 h-5" />
                        </div>
                      )}
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm sm:text-base font-bold text-ink dark:text-ink-dark">
                            Định danh Khuôn mặt Dự thi Tốt nghiệp
                          </h2>
                          {effectiveHasFace ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-[11px] font-bold">
                              <CheckCircle2 className="w-3 h-3 text-brand" />
                              <span>Đã đăng ký</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold">
                              <span>Chưa cập nhật</span>
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted dark:text-muted-dark">
                          Bắt buộc xác thực khuôn mặt chính chủ trước khi bước vào Phòng thi cuối khóa.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSettingsFaceModalOpen(true)}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer shrink-0 transition-colors"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>
                        {effectiveHasFace ? 'Cập nhật lại khuôn mặt' : 'Đăng ký khuôn mặt mẫu'}
                      </span>
                    </button>
                    <FaceEnrollmentModal
                      open={settingsFaceModalOpen}
                      onClose={() => setSettingsFaceModalOpen(false)}
                      currentFaceUrl={effectiveFaceUrl}
                      hasReferenceFace={effectiveHasFace}
                      onEnrolled={(res) => {
                        setLocalFaceOverride({
                          hasReferenceFace: true,
                          faceReferenceUrl: res.faceReferenceUrl,
                        });
                      }}
                    />
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* CỘT TRÁI: ĐỔI MẬT KHẨU ĐĂNG NHẬP */}
                <section
                  aria-label="Đổi mật khẩu đăng nhập"
                  className="lg:col-span-7 rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5"
                >
                  <div className="flex items-start justify-between gap-3 border-b border-line dark:border-line-dark pb-4">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-hover dark:text-brand-bright flex items-center justify-center shrink-0">
                        <Lock className="w-4 h-4" />
                      </div>
                      <div>
                        <h2 className="text-base font-bold text-ink dark:text-ink-dark">
                          Đổi mật khẩu đăng nhập
                        </h2>
                        <p className="text-xs text-muted dark:text-muted-dark">
                          Tài khoản đăng nhập:{' '}
                          <span className="tabular-nums font-semibold text-brand-hover dark:text-brand-bright">
                            {currentUser?.email ||
                              profileAndSkills.userProfile?.email ||
                              'hocvien@3t.edu.vn'}
                          </span>
                        </p>
                      </div>
                    </div>
                  </div>

                  {passwordError && (
                    <div
                      role="alert"
                      className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs font-semibold text-red-600 dark:text-red-300 flex items-center gap-2"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{passwordError}</span>
                    </div>
                  )}

                  {passwordSuccess && (
                    <div
                      role="status"
                      className="p-3.5 rounded-xl bg-brand-soft/70 dark:bg-brand-soft-dark border border-brand/40 text-xs font-semibold text-brand-strong dark:text-brand-bright flex items-center gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4 text-brand shrink-0" />
                      <span>{passwordSuccess}</span>
                    </div>
                  )}

                  <form onSubmit={handleChangePasswordSubmit} className="space-y-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="settings-current-password"
                        className="block text-xs font-bold text-prose dark:text-line-strong"
                      >
                        Mật khẩu hiện tại
                      </label>
                      <div className="relative">
                        <input
                          id="settings-current-password"
                          type={showPassword ? 'text' : 'password'}
                          value={currentPassword}
                          onChange={(e) => setCurrentPassword(e.target.value)}
                          placeholder="Nhập mật khẩu đang sử dụng..."
                          autoComplete="current-password"
                          className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark focus:border-brand focus:outline-hidden text-sm text-ink dark:text-ink-dark"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-faint hover:text-ink dark:hover:text-ink-dark cursor-pointer"
                        >
                          {showPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="settings-new-password"
                          className="block text-xs font-bold text-prose dark:text-line-strong"
                        >
                          Mật khẩu mới
                        </label>
                        <input
                          id="settings-new-password"
                          type={showPassword ? 'text' : 'password'}
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Tối thiểu 6 ký tự..."
                          autoComplete="new-password"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark focus:border-brand focus:outline-hidden text-sm text-ink dark:text-ink-dark"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="settings-confirm-password"
                          className="block text-xs font-bold text-prose dark:text-line-strong"
                        >
                          Xác nhận mật khẩu mới
                        </label>
                        <input
                          id="settings-confirm-password"
                          type={showPassword ? 'text' : 'password'}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          placeholder="Nhập lại mật khẩu mới..."
                          autoComplete="new-password"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark focus:border-brand focus:outline-hidden text-sm text-ink dark:text-ink-dark"
                        />
                      </div>
                    </div>

                    {newPassword.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted dark:text-muted-dark">
                            Độ mạnh mật khẩu mới:
                          </span>
                          <span className="font-bold text-brand-hover dark:text-brand-bright">
                            {passwordStrength.label}
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-1.5">
                          {[1, 2, 3, 4].map((lvl) => (
                            <div
                              key={lvl}
                              className={`h-1.5 rounded-full transition-colors ${
                                passwordStrength.score >= lvl
                                  ? 'bg-brand'
                                  : 'bg-line dark:bg-line-dark'
                              }`}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="pt-2 flex items-center justify-end">
                      <button
                        type="submit"
                        disabled={isChangingPassword}
                        className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-50 text-white text-xs font-bold cursor-pointer transition-colors"
                      >
                        {isChangingPassword ? 'Đang cập nhật...' : 'Lưu mật khẩu mới'}
                      </button>
                    </div>
                  </form>
                </section>

                {/* CỘT PHẢI: TÙY CHỌN GIAO DIỆN & THÔNG BÁO HỌC TẬP */}
                <div className="lg:col-span-5 space-y-6">
                  {/* Khối Giao diện & Trình phát video */}
                  <section
                    aria-label="Giao diện và trải nghiệm học tập"
                    className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4"
                  >
                    <div className="flex items-center gap-2.5 border-b border-line dark:border-line-dark pb-3.5">
                      <div className="w-8 h-8 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-center text-brand">
                        {theme === 'light' ? (
                          <Sun className="w-4 h-4" />
                        ) : (
                          <Moon className="w-4 h-4" />
                        )}
                      </div>
                      <div>
                        <h2 className="text-sm font-bold text-ink dark:text-ink-dark">
                          Giao diện &amp; Trình phát bài giảng
                        </h2>
                      </div>
                    </div>

                    <div className="space-y-3 text-xs">
                      <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                        <div>
                          <div className="font-bold text-ink dark:text-ink-dark">
                            Chế độ màn hình Sáng / Tối
                          </div>
                          <div className="text-[11px] text-muted dark:text-muted-dark mt-0.5">
                            Đang dùng: {theme === 'light' ? 'Giao diện Sáng' : 'Giao diện Tối'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={toggleTheme}
                          className="px-3 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer shrink-0"
                        >
                          Đổi sang {theme === 'light' ? 'Tối' : 'Sáng'}
                        </button>
                      </div>

                      <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark cursor-pointer">
                        <div>
                          <div className="font-bold text-ink dark:text-ink-dark">
                            Tự động phát tiếp tại mốc đang xem
                          </div>
                          <div className="text-[11px] text-muted dark:text-muted-dark mt-0.5">
                            Khôi phục đúng giây video gần nhất khi mở lại bài giảng
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={autoPlayNextVideo}
                          onChange={(e) => {
                            const val = e.target.checked;
                            setAutoPlayNextVideo(val);
                            persistPreferencePatch({ autoPlayNextVideo: val });
                          }}
                          className="w-4 h-4 accent-brand rounded cursor-pointer"
                        />
                      </label>

                      <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark cursor-pointer">
                        <div>
                          <div className="font-bold text-ink dark:text-ink-dark">
                            Mặc định bật phụ đề tiếng Việt (CC)
                          </div>
                          <div className="text-[11px] text-muted dark:text-muted-dark mt-0.5">
                            Bật phụ đề khi xem bài giảng
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={autoShowSubtitles}
                          onChange={(e) => {
                            const val = e.target.checked;
                            setAutoShowSubtitles(val);
                            persistPreferencePatch({ autoShowSubtitles: val });
                          }}
                          className="w-4 h-4 accent-brand rounded cursor-pointer"
                        />
                      </label>
                    </div>
                  </section>

                  {/* Khối Thông báo học tập */}
                  <section
                    aria-label="Tùy chọn thông báo học tập"
                    className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4"
                  >
                    <div className="flex items-center gap-2.5 border-b border-line dark:border-line-dark pb-3.5">
                      <div className="w-8 h-8 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-center text-brand">
                        <BellRing className="w-4 h-4" />
                      </div>
                      <div>
                        <h2 className="text-sm font-bold text-ink dark:text-ink-dark">
                          Thông báo nhắc lịch học
                        </h2>
                      </div>
                    </div>

                    <div className="space-y-3 text-xs">
                      <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark cursor-pointer">
                        <div>
                          <div className="font-bold text-ink dark:text-ink-dark">
                            Nhắc trước giờ học Live 15 phút
                          </div>
                          <div className="text-[11px] text-muted dark:text-muted-dark mt-0.5">
                            Hiển thị thông báo khi giảng viên mở phòng học trực tuyến
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={notifyBeforeLive15m}
                          onChange={(e) => {
                            const val = e.target.checked;
                            setNotifyBeforeLive15m(val);
                            persistPreferencePatch({ notifyBeforeLive15m: val });
                          }}
                          className="w-4 h-4 accent-brand rounded cursor-pointer"
                        />
                      </label>

                      <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark cursor-pointer">
                        <div>
                          <div className="font-bold text-ink dark:text-ink-dark">
                            Thông báo kết quả bài tập &amp; chứng chỉ
                          </div>
                          <div className="text-[11px] text-muted dark:text-muted-dark mt-0.5">
                            Cập nhật khi hoàn thành bài kiểm tra hoặc được cấp chứng chỉ
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={notifyQuizAndCert}
                          onChange={(e) => {
                            const val = e.target.checked;
                            setNotifyQuizAndCert(val);
                            persistPreferencePatch({ notifyQuizAndCert: val });
                          }}
                          className="w-4 h-4 accent-brand rounded cursor-pointer"
                        />
                      </label>
                    </div>
                  </section>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
