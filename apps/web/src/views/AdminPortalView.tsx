import React, { useState } from 'react';
import {
  BarChart3,
  BookOpen,
  CalendarPlus,
  Users,
  Receipt,
  Award,
  Plus,
  CheckCircle2,
  Search,
  ShieldCheck,
  Edit3,
  Lock,
  Unlock,
  Check,
  ArrowUp,
  ArrowDown,
  GitBranch,
  Layers,
  Trash2,
  Clock,
  LogOut,
  UserPlus,
  AlertCircle,
  Shield,
  GraduationCap,
  RotateCcw,
  Video,
  Loader2,
} from 'lucide-react';
import { useAcademy, AdminSidebarTab } from '../context/AcademyContext';
import {
  formatCurrencyVnd,
  formatScheduleSlots,
  getDayOfWeekLabel,
} from '../utils/academyLogic';
import {
  Course,
  CourseCategory,
  CohortScheduleSlot,
  SyllabusTemplateItem,
} from '../types/domain';
import {
  adminApi,
  AdminUserAccountItem,
  EligibleGraduateItem,
} from '../services/admin.api';
import { authApi } from '../services/auth.api';
import { catalogApi } from '../services/catalog.api';
import { useAsyncData } from '../hooks/useAsyncData';
import {
  ComboBarLineChart,
  StackedBarChart,
  SmoothAreaLineChart,
  CourseRatingDistributionChart,
} from '../components/charts';
import { AdminSystemPolicyPanel } from '../components/AdminSystemPolicyPanel';
import { AdminCourseAndAiAnalyticsPanel } from '../components/AdminCourseAndAiAnalyticsPanel';

interface CurriculumVersionItem {
  versionId: string;
  versionLabel: string;
  yearTag: string;
  appliedCohortsText: string;
  isLockedHistorical: boolean;
  sessions: SyllabusTemplateItem[];
}

export const AdminPortalView: React.FC = () => {
  const {
    adminSidebarTab,
    setAdminSidebarTab,
    courses,
    cohorts: contextCohorts,
    receipts,
    certificates: contextCertificates,
    toggleCertificateRevoke,
    currentUser,
    setRole,
    navigate,
    updateSessionDetails,
  } = useAcademy();

  const { data: overviewData, refetch: refetchAdminOverview } = useAsyncData(
    () => adminApi.getAdminOverview(),
    []
  );
  const { data: sepayTransactionsData } = useAsyncData(
    () => adminApi.getSepayTransactions(),
    []
  );

  const cohorts = overviewData?.cohorts ?? contextCohorts;
  const certificates = overviewData?.certificates ?? contextCertificates;
  const enrollmentsList = overviewData?.enrollments ?? [];
  const chatMessagesList = overviewData?.chatMessages ?? [];
  const notificationsList = overviewData?.notifications ?? [];

  // 3 Sub-tabs cho mục Tổng quan học viện (/admin — bao phủ đủ 9/9 chỉ tiêu Mục 3.6)
  const [overviewSubTab, setOverviewSubTab] = useState<
    'GROWTH_TUITION' | 'COURSE_EFFECTIVENESS' | 'TRAINING_AI_ANALYTICS'
  >('GROWTH_TUITION');

  const { data: apiCourses, refetch: refetchCourses } = useAsyncData(
    () => catalogApi.getCourses(),
    []
  );
  const courseCatalog = apiCourses && apiCourses.length > 0 ? apiCourses : courses;
  const [selectedCourseForVersionId, setSelectedCourseForVersionId] = useState<string>(
    courseCatalog[0]?.id ?? ''
  );
  const [courseVersionsMap, setCourseVersionsMap] = useState<
    Record<string, CurriculumVersionItem[]>
  >({});
  const [activeVersionId, setActiveVersionId] = useState<string>('v2026');
  const [newSessionTitleInput, setNewSessionTitleInput] = useState<string>('');
  const [newSessionSummaryInput, setNewSessionSummaryInput] = useState<string>('');
  const [editingSessionOrder, setEditingSessionOrder] = useState<number | null>(null);
  const [editingSessionTitleVal, setEditingSessionTitleVal] = useState<string>('');

  const [showCreateCourseForm, setShowCreateCourseForm] = useState(false);
  const [showCurriculumEditor, setShowCurriculumEditor] = useState(false);
  const [courseFormTitle, setCourseFormTitle] = useState('');
  const [courseFormCategory, setCourseFormCategory] = useState<CourseCategory>('Trí tuệ nhân tạo & AI');
  const [courseFormDesc, setCourseFormDesc] = useState('');
  const [courseFormSkills, setCourseFormSkills] = useState(
    'Xây dựng ứng dụng AI, Thiết kế cơ sở dữ liệu tìm kiếm, Triển khai thực tế'
  );
  const [courseSavedNotice, setCourseSavedNotice] = useState<string | null>(null);

  // Tab 3: Mở lớp khai giảng (Chọn Phiên bản đề cương v2025 vs v2026)
  const [newCohortCourseId, setNewCohortCourseId] = useState(
    courseCatalog[0]?.id ?? ''
  );
  const [newCohortCurriculumVersion, setNewCohortCurriculumVersion] = useState<string>(
    'v2026'
  );
  const [newCohortCode, setNewCohortCode] = useState('AI-ENG-2026-K03');
  const [newCohortName, setNewCohortName] = useState('Khóa K03 — Khai giảng Năm 2026');
  const [newCohortTuition, setNewCohortTuition] = useState(10000);
  const [newCohortMaxSeats, setNewCohortMaxSeats] = useState(35);
  const [newCohortOpenRegDate, setNewCohortOpenRegDate] = useState('2026-11-20');
  const [newCohortStart, setNewCohortStart] = useState('2026-12-15');
  const [newCohortScheduleSlots, setNewCohortScheduleSlots] = useState<CohortScheduleSlot[]>([
    { dayOfWeek: 1, startTime: '19:30', endTime: '21:30' },
    { dayOfWeek: 5, startTime: '16:30', endTime: '18:30' },
  ]);
  const [editingCohortScheduleId, setEditingCohortScheduleId] = useState<string | null>(null);
  const [showCohortForm, setShowCohortForm] = useState(false);
  const [showRecordingTool, setShowRecordingTool] = useState(false);
  const [newCohortInstructor, setNewCohortInstructor] = useState('TS. Lê Minh Khoa');
  const [cohortCreatedNotice, setCohortCreatedNotice] = useState<string | null>(null);
  const [selectedRecordingCohortId, setSelectedRecordingCohortId] = useState<string>('');
  const [confirmResetSessionId, setConfirmResetSessionId] = useState<string | null>(null);
  const [resettingSessionId, setResettingSessionId] = useState<string | null>(null);
  const [recordingResetNotice, setRecordingResetNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const allAdminCohortSessions = overviewData?.cohortSessions ?? [];
  const activeRecordingCohortId =
    selectedRecordingCohortId || cohorts[0]?.id || allAdminCohortSessions[0]?.cohortId || '';
  const filteredRecordingSessions = allAdminCohortSessions.filter(
    (s) => String(s.cohortId) === String(activeRecordingCohortId)
  );

  const handleAdminResetSessionRecording = async (sessionId: string) => {
    setRecordingResetNotice(null);
    setResettingSessionId(sessionId);
    try {
      const res = await adminApi.resetSessionRecording(sessionId);
      setConfirmResetSessionId(null);
      updateSessionDetails(sessionId, { status: 'SCHEDULED', videoR2Key: '' });
      setRecordingResetNotice({
        type: 'success',
        text: res.message || 'Đã thu hồi bản ghi và mở khóa buổi học thành công.',
      });
      await refetchAdminOverview();
    } catch (err) {
      setRecordingResetNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể đặt lại bản ghi lúc này.',
      });
    } finally {
      setResettingSessionId(null);
    }
  };

  // Tab 4: Học viên, Giảng viên & Quản trị viên
  const accounts: AdminUserAccountItem[] = overviewData?.accounts ?? [];
  const instructorAccounts = accounts.filter(
    (a) => a.roleCategory === 'Giảng viên' && !a.locked
  );
  const [roleFilter, setRoleFilter] = useState<
    'ALL' | 'Học viên' | 'Giảng viên' | 'Quản trị viên'
  >('ALL');
  const [userSearch, setUserSearch] = useState('');
  const [showAddAccountModal, setShowAddAccountModal] = useState(false);

  // Form State cho Tạo tài khoản mới (Khớp lược đồ database: accounts, user_profiles, instructor_profiles)
  const [formRole, setFormRole] = useState<'STUDENT' | 'INSTRUCTOR' | 'ADMIN'>('STUDENT');
  // NOT NULL fields
  const [formEmail, setFormEmail] = useState('');
  const [formPassword, setFormPassword] = useState('3T@Pass2026');
  const [formFullName, setFormFullName] = useState('');
  const [formHeadline, setFormHeadline] = useState('');
  // Nullable fields
  const [formAvatarUrl, setFormAvatarUrl] = useState('');
  const [formBio, setFormBio] = useState('');
  const [formCareerGoal, setFormCareerGoal] = useState('');
  const [formInterviewCredits, setFormInterviewCredits] = useState<number>(0);
  const [formOrganization, setFormOrganization] = useState('');
  const [formYearsOfExp, setFormYearsOfExp] = useState<string>('');
  const [formExpertiseSummary, setFormExpertiseSummary] = useState('');
  const [formLinkedin, setFormLinkedin] = useState('');
  const [formGithub, setFormGithub] = useState('');
  const [formValidationError, setFormValidationError] = useState<string | null>(null);
  const [isSubmittingAccount, setIsSubmittingAccount] = useState(false);
  const [accountNotice, setAccountNotice] = useState<string | null>(null);

  // Tab 5: Học phí & Chứng chỉ
  const [financeSubTab, setFinanceSubTab] = useState<'TUITION' | 'CERTIFICATES'>('TUITION');
  const [receiptSearch, setReceiptSearch] = useState('');
  const eligibleGraduates: EligibleGraduateItem[] = overviewData?.eligibleGraduates ?? [];
  const [certIssuedToast, setCertIssuedToast] = useState<string | null>(null);

  // Đồng bộ chỉ tiêu sĩ số mặc định & lượt phỏng vấn mặc định từ cấu hình hệ thống động
  React.useEffect(() => {
    const p = overviewData?.academicPolicy;
    if (!p) return;
    if (!editingCohortScheduleId && typeof p.defaultCohortMaxSeats === 'number') {
      setNewCohortMaxSeats(p.defaultCohortMaxSeats);
    }
    if (typeof p.signupFreeInterviewCredits === 'number') {
      setFormInterviewCredits(p.signupFreeInterviewCredits);
    }
  }, [
    overviewData?.academicPolicy?.defaultCohortMaxSeats,
    overviewData?.academicPolicy?.signupFreeInterviewCredits,
    editingCohortScheduleId,
  ]);

  // Sidebar items (6 mục của Cổng Quản Trị Học Viện)
  const sidebarItems: {
    id: AdminSidebarTab;
    path: string;
    label: string;
    icon: React.FC<{ className?: string }>;
  }[] = [
    { id: 'OVERVIEW', path: '/admin', label: 'Tổng quan học viện', icon: BarChart3 },
    { id: 'CURRICULUM', path: '/admin/courses', label: 'Chương trình đào tạo', icon: BookOpen },
    { id: 'COHORTS', path: '/admin/cohorts', label: 'Mở lớp khai giảng', icon: CalendarPlus },
    { id: 'USERS_STAFF', path: '/admin/users', label: 'Học viên & Giảng viên', icon: Users },
    {
      id: 'TUITION_RECONCILIATION',
      path: '/admin/finance',
      label: 'Học phí & Chứng chỉ',
      icon: Receipt,
    },
    {
      id: 'ACADEMIC_POLICY',
      path: '/admin/policy',
      label: 'Quy chế & Cấu hình',
      icon: ShieldCheck,
    },
  ];

  // Lấy danh sách phiên bản đề cương của khóa học đang chọn
  const currentCourseobj =
    courseCatalog.find((c) => c.id === selectedCourseForVersionId) ??
    courseCatalog[0] ?? {
      id: selectedCourseForVersionId,
      slug: '',
      title: 'Chưa có khóa học',
      category: 'Trí tuệ nhân tạo & AI' as const,
      shortDescription: '',
      descriptionMd: '',
      difficultyLevel: 3 as const,
      ratingAvg: 0,
      reviewCount: 0,
      skills: [],
      syllabusTemplate: [],
    };
  const currentVersionsList: CurriculumVersionItem[] = courseVersionsMap[
    selectedCourseForVersionId
  ] ?? [
    {
      versionId: 'v2025',
      versionLabel: 'Phiên bản 2025 (v2025 — Chuẩn khóa cũ)',
      yearTag: 'Năm học 2025',
      appliedCohortsText: 'Đang áp dụng cho: Đợt K01 (Giữ nguyên lịch sử học tập)',
      isLockedHistorical: true,
      sessions: currentCourseobj.syllabusTemplate ?? [],
    },
    {
      versionId: 'v2026',
      versionLabel: 'Phiên bản 2026 mới (v2026 — Cập nhật mới)',
      yearTag: 'Năm học 2026',
      appliedCohortsText: 'Đang áp dụng cho: Đợt K02, K03 (Cho phép chỉnh sửa độc lập)',
      isLockedHistorical: false,
      sessions: currentCourseobj.syllabusTemplate ?? [],
    },
  ];

  const activeVersionObj =
    currentVersionsList.find((v) => v.versionId === activeVersionId) ??
    currentVersionsList[currentVersionsList.length - 1];

  const updateActiveVersionSessions = (newSessions: SyllabusTemplateItem[]) => {
    const reordered = newSessions.map((s, idx) => ({
      ...s,
      order: idx + 1,
    }));
    setCourseVersionsMap((prev) => {
      const list = prev[selectedCourseForVersionId] ?? currentVersionsList;
      return {
        ...prev,
        [selectedCourseForVersionId]: list.map((v) =>
          v.versionId === activeVersionObj.versionId ? { ...v, sessions: reordered } : v
        ),
      };
    });
  };

  // Đổi thứ tự buổi học trong Phiên bản đề cương đang mở (Admin độc quyền)
  const handleMoveSessionOrder = async (index: number, direction: 'UP' | 'DOWN') => {
    if (activeVersionObj.isLockedHistorical) return;
    const targetIdx = direction === 'UP' ? index - 1 : index + 1;
    const list = [...activeVersionObj.sessions];
    if (targetIdx < 0 || targetIdx >= list.length) return;
    const temp = list[index];
    list[index] = list[targetIdx];
    list[targetIdx] = temp;
    updateActiveVersionSessions(list);
    await adminApi.manageCourses({
      id: selectedCourseForVersionId,
      versionId: activeVersionObj.versionId,
      syllabusTemplate: list,
    });
    setCourseSavedNotice(
      `Đã cập nhật thứ tự buổi học trong ${activeVersionObj.versionLabel} (Không ảnh hưởng tới Phiên bản 2025 của khóa cũ).`
    );
    setTimeout(() => setCourseSavedNotice(null), 4000);
  };

  // Lưu tên buổi học chỉnh sửa trong Phiên bản đề cương 2026
  const handleSaveEditedSessionTitle = async (order: number) => {
    if (!editingSessionTitleVal.trim() || activeVersionObj.isLockedHistorical) return;
    const updated = activeVersionObj.sessions.map((s) =>
      s.order === order ? { ...s, title: editingSessionTitleVal.trim() } : s
    );
    updateActiveVersionSessions(updated);
    setEditingSessionOrder(null);
    await adminApi.manageCourses({
      id: selectedCourseForVersionId,
      versionId: activeVersionObj.versionId,
      syllabusTemplate: updated,
    });
    setCourseSavedNotice(
      `Đã cập nhật tên Buổi ${order} trong ${activeVersionObj.versionLabel}.`
    );
    setTimeout(() => setCourseSavedNotice(null), 4000);
  };

  // Thêm buổi học mới vào Phiên bản đề cương 2026
  const handleAddSessionToVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSessionTitleInput.trim() || activeVersionObj.isLockedHistorical) return;
    const nextOrder = activeVersionObj.sessions.length + 1;
    const nextList: SyllabusTemplateItem[] = [
      ...activeVersionObj.sessions,
      {
        order: nextOrder,
        title: newSessionTitleInput.trim(),
        summary:
          newSessionSummaryInput.trim() ||
          'Chủ đề mới cập nhật riêng cho đợt mở lớp năm nay.',
        activityTags: ['THEORY', 'LIVE_CODING'],
      },
    ];
    updateActiveVersionSessions(nextList);
    setNewSessionTitleInput('');
    setNewSessionSummaryInput('');
    await adminApi.manageCourses({
      id: selectedCourseForVersionId,
      versionId: activeVersionObj.versionId,
      syllabusTemplate: nextList,
    });
    setCourseSavedNotice(
      `Đã thêm Buổi ${nextOrder} vào ${activeVersionObj.versionLabel} (Đợt K01 năm 2025 vẫn giữ nguyên 6 buổi cũ).`
    );
    setTimeout(() => setCourseSavedNotice(null), 4000);
  };

  // Tạo nhánh phiên bản đề cương mới (VD: Phiên bản 2027)
  const handleCloneNewVersion = async () => {
    const newVerId = `v${2025 + currentVersionsList.length}`;
    const newVer: CurriculumVersionItem = {
      versionId: newVerId,
      versionLabel: `Phiên bản ${2025 + currentVersionsList.length} mới (${newVerId})`,
      yearTag: `Năm học ${2025 + currentVersionsList.length}`,
      appliedCohortsText: `Dành cho các đợt mở lớp mới từ Khóa K0${currentVersionsList.length + 1} trở đi`,
      isLockedHistorical: false,
      sessions: activeVersionObj.sessions.map((s) => ({ ...s })),
    };
    setCourseVersionsMap((prev) => ({
      ...prev,
      [selectedCourseForVersionId]: [...currentVersionsList, newVer],
    }));
    setActiveVersionId(newVerId);
    await adminApi.manageCourses({
      id: selectedCourseForVersionId,
      versionId: newVerId,
      syllabusTemplate: newVer.sessions,
    });
    setCourseSavedNotice(
      `Đã tạo nhánh đề cương "${newVer.versionLabel}" độc lập để chỉnh sửa cho đợt khai giảng mới.`
    );
    setTimeout(() => setCourseSavedNotice(null), 4000);
  };

  const handleSaveNewCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!courseFormTitle.trim()) return;
    const parsedSkills = courseFormSkills
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .map((name, idx) => ({
        type: 'LEARNING_OUTCOME' as const,
        code: `SKILL_${idx + 1}`,
        name,
      }));

    const newCourse: Course = {
      id: `course-${Date.now()}`,
      slug: `khoa-hoc-${Date.now()}`,
      title: courseFormTitle.trim(),
      category: courseFormCategory,
      shortDescription:
        courseFormDesc.trim() || 'Chương trình đào tạo thực hành cùng giảng viên doanh nghiệp.',
      descriptionMd:
        courseFormDesc.trim() || 'Chương trình đào tạo thực hành cùng giảng viên doanh nghiệp.',
      difficultyLevel: 3,
      ratingAvg: 0,
      reviewCount: 0,
      skills:
        parsedSkills.length > 0
          ? parsedSkills
          : [
              {
                type: 'LEARNING_OUTCOME',
                code: 'SKILL_CORE',
                name: 'Thực hành dự án thực tế',
              },
            ],
      syllabusTemplate: [
        {
          order: 1,
          title: 'Buổi 1: Kiến trúc tổng thể và thiết lập môi trường thực hành',
          summary: 'Lý thuyết trọng tâm và thực hành.',
          activityTags: ['THEORY', 'LIVE_CODING'],
        },
        {
          order: 2,
          title: 'Buổi 2: Xử lý dữ liệu và tích hợp mô hình ngôn ngữ',
          summary: 'Thực hành trên bộ dữ liệu mẫu.',
          activityTags: ['LIVE_CODING'],
        },
      ],
    };
    const res = await adminApi.manageCourses(newCourse);
    await refetchCourses();
    setSelectedCourseForVersionId(res.courseId || newCourse.id);
    setShowCreateCourseForm(false);
    setCourseSavedNotice(`Đã tạo chương trình đào tạo mới "${newCourse.title}".`);
    setTimeout(() => setCourseSavedNotice(null), 4000);
  };

  // Handler for Tab 3: Mở lớp khai giảng (Schedule Slots Builder)
  const handleAddScheduleSlot = () => {
    const usedDays = new Set(newCohortScheduleSlots.map((s) => s.dayOfWeek));
    const candidateDays: CohortScheduleSlot['dayOfWeek'][] = [1, 2, 3, 4, 5, 6, 0];
    const nextDay = candidateDays.find((d) => !usedDays.has(d)) ?? 6;
    setNewCohortScheduleSlots((prev) => [
      ...prev,
      { dayOfWeek: nextDay, startTime: '19:30', endTime: '21:30' },
    ]);
  };

  const handleRemoveScheduleSlot = (index: number) => {
    if (newCohortScheduleSlots.length <= 1) return;
    setNewCohortScheduleSlots((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleUpdateScheduleSlot = (
    index: number,
    updates: Partial<CohortScheduleSlot>
  ) => {
    setNewCohortScheduleSlots((prev) =>
      prev.map((slot, idx) => (idx === index ? { ...slot, ...updates } : slot))
    );
  };

  const handleCreateCohort = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCohortCode.trim() || !newCohortName.trim() || newCohortScheduleSlots.length === 0) {
      return;
    }
    const formattedSchedule = formatScheduleSlots(newCohortScheduleSlots);
    const matchedInstructorAcc = instructorAccounts.find(
      (a) => a.fullName === newCohortInstructor || a.id === newCohortInstructor
    );
    const matchedCohortStaff = cohorts.find(
      (c) => c.staff[0]?.fullName === newCohortInstructor
    );
    const instructorId =
      matchedInstructorAcc?.id ||
      matchedCohortStaff?.instructorId ||
      (newCohortInstructor.includes('Hà') ? 'usr-inst-ha' : 'usr-inst-khoa');
    const resolvedInstructorName =
      matchedInstructorAcc?.fullName || newCohortInstructor;

    await adminApi.manageCohorts({
      cohortId: editingCohortScheduleId ?? undefined,
      courseId: newCohortCourseId || courseCatalog[0]?.id || '',
      instructorId,
      curriculumVersion: newCohortCurriculumVersion.slice(0, 120),
      code: newCohortCode.trim(),
      name: newCohortName.trim(),
      tuitionVnd: Math.max(0, Number(newCohortTuition) || 10000),
      maxSeats: Math.max(1, Number(newCohortMaxSeats) || 35),
      startDate: newCohortStart,
      scheduleSlots: newCohortScheduleSlots,
      instructorName: resolvedInstructorName,
    });

    await refetchAdminOverview();

    if (editingCohortScheduleId) {
      setCohortCreatedNotice(
        `Đã cập nhật lịch học "${formattedSchedule}" cho lớp ${newCohortCode}!`
      );
      setEditingCohortScheduleId(null);
    } else {
      setCohortCreatedNotice(
        `Đã mở lớp "${newCohortName}" (${newCohortCode}) · Lịch học: "${formattedSchedule}"!`
      );
    }
    setTimeout(() => setCohortCreatedNotice(null), 4500);
  };

  // Handlers for Tab 4: Học viên, Giảng viên & Quản trị viên
  const handleResetAddAccountForm = () => {
    setFormEmail('');
    setFormPassword('3T@Pass2026');
    setFormFullName('');
    setFormHeadline('');
    setFormAvatarUrl('');
    setFormBio('');
    setFormCareerGoal('');
    setFormInterviewCredits(overviewData?.academicPolicy?.signupFreeInterviewCredits ?? 0);
    setFormOrganization('');
    setFormYearsOfExp('');
    setFormExpertiseSummary('');
    setFormLinkedin('');
    setFormGithub('');
    setFormValidationError(null);
    setShowAddAccountModal(false);
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormValidationError(null);

    const trimmedEmail = formEmail.trim();
    const trimmedPassword = formPassword.trim();
    const trimmedFullName = formFullName.trim();
    const trimmedHeadline = formHeadline.trim();

    // 1. Kiểm tra các trường bắt buộc
    if (!trimmedEmail) {
      setFormValidationError('Vui lòng nhập Email tài khoản.');
      return;
    }
    if (!trimmedPassword) {
      setFormValidationError('Vui lòng nhập Mật khẩu khởi tạo.');
      return;
    }
    if (!trimmedFullName) {
      setFormValidationError('Vui lòng nhập Họ và tên.');
      return;
    }
    if (formRole === 'INSTRUCTOR' && !trimmedHeadline) {
      setFormValidationError(
        'Vui lòng nhập Tiêu đề / Chức danh chuyên môn của Giảng viên.'
      );
      return;
    }

    try {
      setIsSubmittingAccount(true);
      const res = await adminApi.createAccount({
        email: trimmedEmail,
        password: trimmedPassword,
        role: formRole,
        fullName: trimmedFullName,
        avatarUrl: formAvatarUrl.trim() || undefined,
        bio: formBio.trim() || undefined,
        careerGoal: formCareerGoal.trim() || undefined,
        interviewCredits:
          typeof formInterviewCredits === 'number'
            ? formInterviewCredits
            : formRole === 'STUDENT'
            ? 0
            : 99,
        instructorHeadline: formRole === 'INSTRUCTOR' ? trimmedHeadline : undefined,
        instructorOrganization:
          formRole === 'INSTRUCTOR' && formOrganization.trim()
            ? formOrganization.trim()
            : undefined,
        instructorYearsOfExperience:
          formRole === 'INSTRUCTOR' && formYearsOfExp
            ? Number(formYearsOfExp)
            : undefined,
        instructorExpertiseSummaryMd:
          formRole === 'INSTRUCTOR' && formExpertiseSummary.trim()
            ? formExpertiseSummary.trim()
            : undefined,
        instructorSocialLinks:
          formRole === 'INSTRUCTOR' && (formLinkedin.trim() || formGithub.trim())
            ? {
                linkedin: formLinkedin.trim() || undefined,
                github: formGithub.trim() || undefined,
              }
            : undefined,
      });

      const newAcc = res.account;
      await refetchAdminOverview();
      const roleText =
        formRole === 'ADMIN'
          ? 'Quản trị viên'
          : formRole === 'INSTRUCTOR'
          ? 'Giảng viên'
          : 'Học viên';
      setAccountNotice(
        `Đã tạo tài khoản ${roleText} thành công cho ${newAcc.fullName} (${newAcc.email}).`
      );
      handleResetAddAccountForm();
      setTimeout(() => setAccountNotice(null), 4500);
    } catch (err: any) {
      setFormValidationError(err.message || 'Lỗi khi tạo tài khoản, vui lòng thử lại.');
    } finally {
      setIsSubmittingAccount(false);
    }
  };

  const handleToggleLockAccount = async (id: string) => {
    const targetAcc = accounts.find((a) => a.id === id);
    if (!targetAcc) return;
    const nextLocked = !targetAcc.locked;
    const apiRole =
      targetAcc.roleCategory === 'Quản trị viên'
        ? 'ADMIN'
        : targetAcc.roleCategory === 'Giảng viên'
        ? 'INSTRUCTOR'
        : 'STUDENT';
    await adminApi.manageUsers({
      userId: id,
      role: apiRole,
      isActive: !nextLocked,
    });
    await refetchAdminOverview();
    setAccountNotice(
      nextLocked
        ? `Đã khóa tài khoản của ${targetAcc.fullName}.`
        : `Đã mở khóa tài khoản của ${targetAcc.fullName}.`
    );
    setTimeout(() => setAccountNotice(null), 3500);
  };

  // Handlers for Tab 6: Học phí & Chứng chỉ
  const handleIssueSingleCertificate = async (grad: EligibleGraduateItem) => {
    if (grad.issuedCertCode) return;
    const res = await adminApi.issueCertificatesBatch([grad.id]);
    const code = res.certificateCodes[0] || `CERT-3T-2026-8899`;
    await refetchAdminOverview();
    setCertIssuedToast(`Đã cấp chứng chỉ mã ${code} cho học viên ${grad.studentName}.`);
    setTimeout(() => setCertIssuedToast(null), 4000);
  };

  const handleBatchIssueCertificates = async () => {
    const pending = eligibleGraduates.filter((g) => !g.issuedCertCode);
    if (pending.length === 0) return;

    const enrollmentIds = pending.map((g) => g.id);
    await adminApi.issueCertificatesBatch(enrollmentIds);
    await refetchAdminOverview();
    setCertIssuedToast(
      `Đã duyệt và cấp chứng chỉ tốt nghiệp cho toàn bộ ${pending.length} học viên đủ điều kiện.`
    );
    setTimeout(() => setCertIssuedToast(null), 4000);
  };

  const filteredAccounts = accounts.filter((acc) => {
    const matchRole = roleFilter === 'ALL' || acc.roleCategory === roleFilter;
    const matchQuery =
      !userSearch.trim() ||
      acc.fullName.toLowerCase().includes(userSearch.toLowerCase()) ||
      acc.email.toLowerCase().includes(userSearch.toLowerCase()) ||
      acc.cohortAssigned.toLowerCase().includes(userSearch.toLowerCase());
    return matchRole && matchQuery;
  });

  const combinedReceipts =
    (sepayTransactionsData && sepayTransactionsData.length > 0
      ? sepayTransactionsData.map((tx) => ({
          orderCode: tx.orderCode ?? 'Chưa khớp mã đơn',
          cohortCode: tx.cohortCode || 'Chưa gắn mã lớp',
          courseTitle:
            tx.courseTitle ||
            (tx.studentName
              ? `Học viên: ${tx.studentName}`
              : tx.transferContent || 'Đối soát chuyển khoản SePay'),
          amountVnd: tx.amountVnd,
          paidAt: tx.processedAt,
          bankName: tx.bankName || 'VietQR / SePay',
          transactionRef: tx.referenceNumber,
          matchStatus: tx.matchStatus,
        }))
      : receipts.map((r) => ({
          ...r,
          matchStatus: 'MATCHED' as const,
        })));

  const filteredReceipts = combinedReceipts.filter(
    (r) =>
      r.orderCode.toLowerCase().includes(receiptSearch.toLowerCase()) ||
      r.cohortCode.toLowerCase().includes(receiptSearch.toLowerCase()) ||
      r.courseTitle.toLowerCase().includes(receiptSearch.toLowerCase())
  );

  const pendingGraduateCount = eligibleGraduates.filter((g) => !g.issuedCertCode).length;

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark">
      {/* FIXED LEFT SIDEBAR ONLY — KHÓA CHẶT TRONG CỔNG QUẢN TRỊ (/admin) */}
      <aside className="w-full lg:w-[272px] shrink-0 lg:h-screen lg:sticky lg:top-0 bg-white dark:bg-surface-dark border-b lg:border-b-0 lg:border-r border-line dark:border-line-dark p-5 flex flex-col justify-between gap-6">
        <div className="space-y-6">
          {/* Brand (Không có nút Trang chủ dẫn sang giao diện Học viên) */}
          <div className="pb-4 border-b border-line dark:border-line-dark">
            <div className="text-lg font-bold tracking-tight text-ink dark:text-ink-dark">
              3T Academy
            </div>
            <div className="text-[11px] font-bold text-brand mt-0.5">
              Cổng Quản Trị Học Viện
            </div>
          </div>

          {/* 6 Sidebar Items */}
          <nav className="space-y-1.5" aria-label="Menu Quản Trị Học Viện">
            {sidebarItems.map((item) => {
              const Icon = item.icon;
              const active =
                adminSidebarTab === item.id ||
                (item.id === 'TUITION_RECONCILIATION' &&
                  adminSidebarTab === 'ISSUE_CERTIFICATES');
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setAdminSidebarTab(item.id);
                    navigate(item.path);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                    active
                      ? 'bg-brand text-white shadow-card'
                      : 'text-muted dark:text-muted-dark hover:bg-canvas dark:hover:bg-canvas-dark hover:text-ink dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Admin Info & Logout */}
        <div className="pt-4 border-t border-line dark:border-line-dark space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold truncate">
                {currentUser?.fullName || 'Quản trị viên'}
              </p>
              <p className="text-[11px] text-brand-hover dark:text-brand-bright font-semibold truncate">
                Quản lý Đào tạo &amp; Giáo vụ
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
            <span>Đăng xuất quyền quản trị</span>
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT AREA */}
      <main className="flex-1 min-w-0 overflow-x-hidden p-6 md:p-8 pb-24 flex flex-col gap-6">
        {/* =========================================================
            1. TỔNG QUAN HỌC VIỆN (/admin) — 2 CHẾ ĐỘ XEM (SUB-TABS TÁCH BIỆT)
           ========================================================= */}
        {adminSidebarTab === 'OVERVIEW' && (() => {
          const allTx = sepayTransactionsData ?? [];
          const now = new Date();
          const recentMonths = Array.from({ length: 6 }, (_, idx) => {
            const d = new Date(now.getFullYear(), now.getMonth() - (5 - idx), 1);
            return {
              year: d.getFullYear(),
              monthIdx: d.getMonth(),
              label: `Tháng ${d.getMonth() + 1}`,
            };
          });

          const monthlyComboData = recentMonths.map((m) => {
            const txInMonth = allTx.filter((tx) => {
              const dt = new Date(tx.processedAtIso || tx.processedAt);
              return (
                !Number.isNaN(dt.getTime()) &&
                dt.getFullYear() === m.year &&
                dt.getMonth() === m.monthIdx
              );
            });
            const matchedInMonth = txInMonth.filter((tx) => tx.matchStatus === 'MATCHED');
            const sumVnd = matchedInMonth.reduce((sum, tx) => sum + (tx.amountVnd || 0), 0);
            const enrInMonth = enrollmentsList.filter((enr) => {
              const raw = enr.enrolledAt || enr.lastActivityAt;
              const dt = raw ? new Date(raw) : null;
              return (
                dt !== null &&
                !Number.isNaN(dt.getTime()) &&
                dt.getFullYear() === m.year &&
                dt.getMonth() === m.monthIdx
              );
            });
            const matchedPct =
              txInMonth.length > 0
                ? Number(((matchedInMonth.length / txInMonth.length) * 100).toFixed(1))
                : 100;
            return {
              month: m.label,
              revenueMillionVnd: Number((sumVnd / 1_000_000).toFixed(3)),
              newEnrollments: enrInMonth.length,
              sepayMatchedRatePct: matchedPct,
            };
          });

          const cohortRetentionData = cohorts.map((c) => {
            const cEnrs = enrollmentsList.filter((e) => String(e.cohortId) === String(c.id));
            const active = cEnrs.filter((e) => e.status === 'ACTIVE').length;
            const completed = cEnrs.filter((e) => e.status === 'COMPLETED').length;
            const revoked = cEnrs.filter((e) => e.status === 'REVOKED').length;
            return {
              label: c.code,
              subLabel: `${c.curriculumVersion || 'v2026'} · ${cEnrs.length || c.enrolledCount} HV`,
              subtitle: c.name,
              values: { active, completed, revoked },
            };
          });

          const totalTrackedEnr = enrollmentsList.length;
          const retainedEnr = enrollmentsList.filter((e) => e.status !== 'REVOKED').length;
          const retentionRatePct =
            totalTrackedEnr > 0
              ? Number(((retainedEnr / totalTrackedEnr) * 100).toFixed(1))
              : 100;

          const studentMsgs = chatMessagesList.filter((m) => m.senderRole === 'STUDENT');
          const aiTutorMsgs = chatMessagesList.filter(
            (m) => m.senderRole === 'AI_TUTOR' && typeof m.latencyMs === 'number'
          );
          const avgLatencyMs =
            aiTutorMsgs.length > 0
              ? Math.round(
                  aiTutorMsgs.reduce((s, m) => s + (m.latencyMs || 0), 0) / aiTutorMsgs.length
                )
              : 0;
          const fastLatencyPct =
            aiTutorMsgs.length > 0
              ? Number(
                  (
                    (aiTutorMsgs.filter((m) => (m.latencyMs || 0) < 800).length /
                      aiTutorMsgs.length) *
                    100
                  ).toFixed(1)
                )
              : 100;

          const aiSystemWeeklyData = Array.from({ length: 6 }, (_, idx) => {
            const weekStart = new Date(now.getTime() - (6 - idx) * 7 * 86_400_000);
            const weekEnd = new Date(now.getTime() - (5 - idx) * 7 * 86_400_000);
            const msgsInWeek = chatMessagesList.filter((m) => {
              const dt = new Date(m.createdAt);
              return !Number.isNaN(dt.getTime()) && dt >= weekStart && dt < weekEnd;
            });
            const studentQuestionsInWeek = msgsInWeek.filter(
              (m) => m.senderRole === 'STUDENT'
            ).length;
            const aiRepliesWithLat = msgsInWeek.filter(
              (m) => m.senderRole === 'AI_TUTOR' && typeof m.latencyMs === 'number'
            );
            const weekLat =
              aiRepliesWithLat.length > 0
                ? Math.round(
                    aiRepliesWithLat.reduce((s, m) => s + (m.latencyMs || 0), 0) /
                      aiRepliesWithLat.length
                  )
                : avgLatencyMs;
            return {
              label: `Tuần ${idx + 1}`,
              subLabel: `${studentQuestionsInWeek} câu hỏi`,
              value: studentQuestionsInWeek,
              secondaryValue: weekLat,
              detailText: `${studentQuestionsInWeek} câu hỏi học viên · Độ trễ TB ${weekLat}ms`,
            };
          });

          const maxWeeklyQuestions = Math.max(10, ...aiSystemWeeklyData.map((w) => w.value));

          const topicCounts = new Map<string, number>();
          for (const msg of chatMessagesList) {
            if (msg.detectedTopic) {
              topicCounts.set(msg.detectedTopic, (topicCounts.get(msg.detectedTopic) || 0) + 1);
            }
          }
          const topDetectedTopicsText =
            topicCounts.size > 0
              ? Array.from(topicCounts.entries())
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 2)
                  .map(([topic]) => topic)
                  .join(', ')
              : 'Chưa ghi nhận câu hỏi phân loại chủ đề';

          const revSummary = overviewData?.reviewSummary;
          const recentReviews = revSummary?.recentReviews ?? [];
          const totalReviewsCount = revSummary?.totalReviews ?? 0;
          const avgCourseRating =
            revSummary?.avgRating ?? revSummary?.averageRating ?? 0;

          const ratingDistribution = [5, 4, 3, 2, 1].map((stars) => {
            const matchedReviews = recentReviews.filter((r) => Math.round(r.rating) === stars);
            const distEntry = revSummary?.ratingDistribution?.find((d) => d.stars === stars);
            const count =
              distEntry !== undefined
                ? distEntry.count
                : stars === 5 && typeof revSummary?.fiveStarCount === 'number'
                ? Math.max(revSummary.fiveStarCount, matchedReviews.length)
                : matchedReviews.length;
            const pct =
              distEntry !== undefined
                ? distEntry.percent
                : totalReviewsCount > 0
                ? Math.round((count / totalReviewsCount) * 100)
                : 0;
            return {
              stars: stars as 1 | 2 | 3 | 4 | 5,
              count,
              percentage: pct,
              highlightQuote:
                matchedReviews[0]?.comment ||
                (count > 0
                  ? `Ghi nhận ${count} đánh giá ${stars} sao từ học viên thực tế.`
                  : `Chưa ghi nhận đánh giá ${stars} sao.`),
            };
          });

          const highRatingPct =
            totalReviewsCount > 0
              ? Math.min(
                  100,
                  Math.round(
                    ((ratingDistribution[0].count + ratingDistribution[1].count) /
                      totalReviewsCount) *
                      100
                  )
                )
              : 0;

          const todaySessionsList = overviewData?.todaySessions ?? [];

          return (
            <div className="space-y-6">
              {/* Header + 2 Sub-tabs chuyển đổi chế độ xem */}
              <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-bold tracking-tight">Tổng quan học viện</h1>
                  <p className="text-xs sm:text-sm text-muted dark:text-muted-dark mt-1">
                    Thống kê vận hành học viện.
                  </p>
                </div>

                {/* 3 Sub-tabs tách biệt bao phủ toàn diện 9/9 chỉ tiêu thống kê Mục 3.6 */}
                <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark shrink-0">
                  <button
                    type="button"
                    onClick={() => setOverviewSubTab('GROWTH_TUITION')}
                    className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                      overviewSubTab === 'GROWTH_TUITION'
                        ? 'bg-brand text-white shadow-card'
                        : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
                    }`}
                  >
                    Tăng trưởng &amp; học phí
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverviewSubTab('COURSE_EFFECTIVENESS')}
                    className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                      overviewSubTab === 'COURSE_EFFECTIVENESS'
                        ? 'bg-brand text-white shadow-card'
                        : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
                    }`}
                  >
                    Chất lượng &amp; hiệu quả khóa học
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverviewSubTab('TRAINING_AI_ANALYTICS')}
                    className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                      overviewSubTab === 'TRAINING_AI_ANALYTICS'
                        ? 'bg-brand text-white shadow-card'
                        : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
                    }`}
                  >
                    Trợ lý AI &amp; nhắc học
                  </button>
                </div>
              </div>

              {/* CHẾ ĐỘ XEM 1: TĂNG TRƯỞNG & HỌC PHÍ */}
              {overviewSubTab === 'GROWTH_TUITION' && (
                <div className="space-y-6">
                  {/* 4 thẻ chỉ số KPI chính */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5">
                      <div className="flex items-center gap-3 mb-3">
                        <span className="w-10 h-10 rounded-xl bg-brand-soft dark:bg-brand-soft-dark flex items-center justify-center shrink-0">
                          <Users className="w-5 h-5 text-brand" />
                        </span>
                        <p className="text-xs text-muted dark:text-muted-dark font-medium">
                          Tổng số học viên đang học
                        </p>
                      </div>
                      <p className="text-2xl font-bold tabular-nums text-ink dark:text-white">
                        {(overviewData?.totalStudentsCount ?? 0).toLocaleString('vi-VN')} học viên
                      </p>
                    </div>

                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5">
                      <div className="flex items-center gap-3 mb-3">
                        <span className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/40 flex items-center justify-center shrink-0">
                          <Receipt className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                        </span>
                        <p className="text-xs text-muted dark:text-muted-dark font-medium">
                          Học phí VietQR thu trong tháng
                        </p>
                      </div>
                      <p className="text-2xl font-bold tabular-nums text-brand">
                        {formatCurrencyVnd(overviewData?.totalRevenueVnd ?? 0)}
                      </p>
                      <p className="text-xs text-muted dark:text-muted-dark mt-1">
                        Đối soát tự động qua SePay Webhook
                      </p>
                    </div>

                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5">
                      <div className="flex items-center gap-3 mb-3">
                        <span className="w-10 h-10 rounded-xl bg-sky-100 dark:bg-sky-950/40 flex items-center justify-center shrink-0">
                          <GraduationCap className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                        </span>
                        <p className="text-xs text-muted dark:text-muted-dark font-medium">
                          Số lớp đang vận hành
                        </p>
                      </div>
                      <p className="text-2xl font-bold tabular-nums text-ink dark:text-white">
                        {overviewData?.activeCohortsCount ?? cohorts.length} lớp học
                      </p>
                    </div>

                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5">
                      <div className="flex items-center gap-3 mb-3">
                        <span className="w-10 h-10 rounded-xl bg-violet-100 dark:bg-violet-950/40 flex items-center justify-center shrink-0">
                          <Award className="w-5 h-5 text-violet-600 dark:text-violet-400" />
                        </span>
                        <p className="text-xs text-muted dark:text-muted-dark font-medium">
                          Số chứng chỉ số đã cấp
                        </p>
                      </div>
                      <p className="text-2xl font-bold tabular-nums text-ink dark:text-white">
                        {(overviewData?.issuedCertificatesCount ?? Object.keys(certificates).length).toLocaleString('vi-VN')} chứng chỉ
                      </p>
                    </div>
                  </div>

                  {/* Biểu đồ Tăng trưởng Doanh thu & Ghi danh mới */}
                  <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base sm:text-lg font-bold">
                          Doanh thu học phí VietQR &amp; Học viên ghi danh mới theo tháng
                        </h2>
                      </div>
                      <span className="text-xs tabular-nums font-semibold text-brand-hover dark:text-brand-bright">
                        6 tháng gần nhất · Năm 2026
                      </span>
                    </div>

                    <ComboBarLineChart data={monthlyComboData} />
                  </div>

                  {/* Danh sách các lớp có buổi học trực tuyến trong ngày */}
                  <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-bold">
                          Các lớp có buổi học trực tuyến hôm nay
                        </h2>
                      </div>
                      <span className="text-xs tabular-nums font-semibold text-brand">
                        {todaySessionsList.length} ca học hôm nay
                      </span>
                    </div>

                    {todaySessionsList.length === 0 ? (
                      <div className="p-5 rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-line dark:border-line-dark text-center text-xs text-muted dark:text-muted-dark">
                        Hôm nay không có ca dạy trực tuyến nào đang mở hoặc lên lịch diễn ra.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {todaySessionsList.map((sess) => {
                          const sessCohort = cohorts.find(
                            (c) => String(c.id) === String(sess.cohortId)
                          );
                          return (
                            <div
                              key={sess.id}
                              className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-4"
                            >
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                    {sessCohort?.code || 'LỚP HỌC'}
                                  </span>
                                  <span className="text-xs text-muted dark:text-muted-dark">·</span>
                                  <span className="text-sm font-bold">
                                    {sessCohort?.name || 'Đợt học đang vận hành'}
                                  </span>
                                </div>
                                <p className="text-xs font-semibold text-ink dark:text-ink-dark">
                                  Buổi {sess.sessionOrder}: {sess.title}
                                </p>
                                <p className="text-xs text-muted dark:text-muted-dark">
                                  Giảng viên: {sess.hostInstructorName} · Sĩ số:{' '}
                                  {sessCohort?.enrolledCount ?? 0} học viên
                                </p>
                              </div>

                              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright text-xs font-bold">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {sess.status === 'LIVE'
                                  ? 'Đang phát trực tuyến (LIVE)'
                                  : 'Đã lên lịch hôm nay'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* CHẾ ĐỘ XEM 2: CHẤT LƯỢNG & HIỆU QUẢ KHÓA HỌC (MỤC 3.6 — CHỈ TIÊU #1..#6) */}
              {overviewSubTab === 'COURSE_EFFECTIVENESS' && (
                <AdminCourseAndAiAnalyticsPanel
                  mode="COURSE_EFFECTIVENESS"
                  report={overviewData?.analyticsReport}
                  ratingDistribution={ratingDistribution}
                  avgCourseRating={avgCourseRating}
                  totalReviewsCount={totalReviewsCount}
                  highRatingPct={highRatingPct}
                />
              )}

              {/* CHẾ ĐỘ XEM 3: PHÂN TÍCH TRỢ LÝ AI & NHẮC HỌC (MỤC 3.6 — CHỈ TIÊU #7, #8, #9) */}
              {overviewSubTab === 'TRAINING_AI_ANALYTICS' && overviewData?.analyticsReport && (
                <AdminCourseAndAiAnalyticsPanel
                  mode="AI_REMINDER_ANALYTICS"
                  report={overviewData.analyticsReport}
                  ratingDistribution={ratingDistribution}
                  avgCourseRating={avgCourseRating}
                  totalReviewsCount={totalReviewsCount}
                  highRatingPct={highRatingPct}
                />
              )}

              {overviewSubTab === 'TRAINING_AI_ANALYTICS' && !overviewData?.analyticsReport && (
                <div className="space-y-6">
                  {/* 3 Thẻ thống kê nhanh */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5 space-y-1">
                      <span className="text-[11px] tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                        MỨC ĐỘ CHUYÊN CẦN CỦA HỌC VIÊN
                      </span>
                      <div className="text-lg font-bold tabular-nums">
                        Đúng hạn: {enrollmentsList.filter((e) => e.riskLevel === 'LOW').length} · Lưu ý:{' '}
                        {enrollmentsList.filter((e) => e.riskLevel === 'MEDIUM').length} · Cần hỗ trợ:{' '}
                        {enrollmentsList.filter((e) => e.riskLevel === 'HIGH').length}
                      </div>
                    </div>

                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5 space-y-1">
                      <span className="text-[11px] tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                        CHỦ ĐỀ THẮC MẮC NHIỀU NHẤT
                      </span>
                      <div className="text-lg font-bold">
                        {topDetectedTopicsText}
                      </div>
                      <p className="text-xs text-muted dark:text-muted-dark">
                        {chatMessagesList.filter((m) => m.detectedTopic !== null).length} lượt câu hỏi được gắn nhãn chủ đề kỹ thuật từ cơ sở dữ liệu.
                      </p>
                    </div>

                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5 space-y-1">
                      <span className="text-[11px] tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                        HIỆU QUẢ LỜI NHẮC ÔN TẬP
                      </span>
                      <div className="text-lg font-bold tabular-nums text-brand">
                        {notificationsList.filter((n) => n.actedAt !== null).length}/
                        {notificationsList.length} HV quay lại học (
                        {notificationsList.length > 0
                          ? Math.round(
                              (notificationsList.filter((n) => n.actedAt !== null).length /
                                notificationsList.length) *
                                100
                            )
                          : 0}
                        %)
                      </div>
                      <p className="text-xs text-muted dark:text-muted-dark">
                        Đã xem thông báo: {notificationsList.filter((n) => n.isRead).length}/
                        {notificationsList.length} lượt nhắc.
                      </p>
                    </div>
                  </div>

                  {/* Hàng 1: Biểu đồ 1 (Cohort Retention & Dropout) & Biểu đồ 2 (AI Token, Questions & Latency) */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
                    {/* Biểu đồ 1: Tỷ lệ Hoàn thành, Giữ chân & Tỷ lệ Bỏ học giữa các Đợt khai giảng */}
                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col justify-between space-y-4">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                            1. TỶ LỆ GIỮ CHÂN &amp; TỐT NGHIỆP GIỮA CÁC ĐỢT KHAI GIẢNG
                          </span>
                          <span className="text-[11px] tabular-nums text-brand-hover dark:text-brand-bright font-bold">
                            Tỷ lệ giữ chân: {retentionRatePct}%
                          </span>
                        </div>
                        <h2 className="text-base sm:text-lg font-bold">
                          So sánh Đang theo học, Đã tốt nghiệp &amp; Bảo lưu / Rút hồ sơ
                        </h2>
                        <p className="text-xs text-muted dark:text-muted-dark">
                          Đối chiếu chất lượng hoàn thành khóa học giữa các đợt mở lớp K01, K02, K04.
                        </p>
                      </div>

                      <StackedBarChart
                        data={cohortRetentionData}
                        unit="HV"
                        segments={[
                          {
                            key: 'active',
                            label: 'Đang theo học',
                            color: '#0EA5E9',
                          },
                          {
                            key: 'completed',
                            label: 'Đã tốt nghiệp',
                            color: '#10B981',
                          },
                          {
                            key: 'revoked',
                            label: 'Bảo lưu / Rút hồ sơ',
                            color: '#EF4444',
                          },
                        ]}
                      />
                    </div>

                    {/* Biểu đồ 2: Hoạt động & Hiệu năng Hệ thống AI */}
                    <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 flex flex-col justify-between space-y-4">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                            2. HOẠT ĐỘNG &amp; HIỆU NĂNG HỆ THỐNG AI THEO TUẦN
                          </span>
                          <span className="text-[11px] tabular-nums text-sky-600 dark:text-sky-400 font-bold">
                            Độ trễ TB: {avgLatencyMs} ms
                          </span>
                        </div>
                        <h2 className="text-base sm:text-lg font-bold">
                          Số câu hỏi giải đáp &amp; Tốc độ phản hồi Trợ giảng AI
                        </h2>
                      </div>

                      <SmoothAreaLineChart
                        data={aiSystemWeeklyData}
                        thresholdValue={undefined}
                        minY={0}
                        maxY={maxWeeklyQuestions}
                        unit=" câu"
                        secondaryUnit="ms"
                        primarySeriesLabel="Câu hỏi giải đáp"
                        secondarySeriesLabel="Độ trễ phản hồi (ms)"
                      />

                      <div className="pt-2 border-t border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-2 text-xs text-muted dark:text-muted-dark">
                        <span>Tổng cộng {studentMsgs.length} câu hỏi học viên đã được Trợ giảng AI giải đáp.</span>
                        <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright ">
                          {fastLatencyPct}% phản hồi &lt; 800ms
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Hàng 2: Biểu đồ 3 — Đánh giá Khóa học */}
                  <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                          3. PHÂN BỔ ĐÁNH GIÁ KHÓA HỌC (1 – 5 SAO)
                        </div>
                        <h2 className="text-base sm:text-lg font-bold mt-0.5">
                          Mức độ hài lòng của học viên thực tế trên hệ thống
                        </h2>
                      </div>
                      <span className="text-xs tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                        {totalReviewsCount > 0
                          ? `${highRatingPct}% đánh giá 4 – 5 sao (${totalReviewsCount} đánh giá)`
                          : 'Chưa có đánh giá'}
                      </span>
                    </div>

                    <CourseRatingDistributionChart
                      items={ratingDistribution}
                      averageRating={avgCourseRating}
                      totalReviews={totalReviewsCount}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* =========================================================
            2. CHƯƠNG TRÌNH ĐÀO TẠO & PHIÊN BẢN ĐỀ CƯƠNG THEO NĂM HỌC (/admin/courses)
           ========================================================= */}
        {adminSidebarTab === 'CURRICULUM' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">
                  Chương trình đào tạo &amp; Phiên bản Đề cương theo Năm học
                </h1>
                <p className="text-sm text-muted dark:text-muted-dark mt-1">
                  Quản lý đề cương theo phiên bản năm học cho từng đợt mở lớp.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateCourseForm((prev) => !prev)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Tạo chương trình đào tạo gốc mới
              </button>
            </div>

            {courseSavedNotice && (
              <div className="p-4 rounded-xl bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright text-xs font-bold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{courseSavedNotice}</span>
              </div>
            )}

            {/* Form tạo mới chương trình gốc */}
            {showCreateCourseForm && (
              <form
                onSubmit={handleSaveNewCourse}
                className="bg-white dark:bg-surface-dark rounded-2xl border border-brand p-6 space-y-4"
              >
                <h2 className="text-base font-bold">Tạo chương trình đào tạo gốc mới</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold mb-1">Tên khóa học gốc</label>
                    <input
                      type="text"
                      required
                      value={courseFormTitle}
                      onChange={(e) => setCourseFormTitle(e.target.value)}
                      placeholder="VD: Kỹ Sư Dữ Liệu Lớn & Tự Động Hóa"
                      className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold mb-1">Danh mục đào tạo</label>
                    <select
                      value={courseFormCategory}
                      onChange={(e) => setCourseFormCategory(e.target.value as CourseCategory)}
                      className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                    >
                      <option value="Trí tuệ nhân tạo & AI">Trí tuệ nhân tạo &amp; AI</option>
                      <option value="Lập trình Backend & Hệ thống">
                        Lập trình Backend &amp; Hệ thống
                      </option>
                      <option value="Kỹ thuật Dữ liệu">Kỹ thuật Dữ liệu</option>
                      <option value="Lập trình Nền tảng">Lập trình Nền tảng</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Mô tả ngắn</label>
                  <input
                    type="text"
                    value={courseFormDesc}
                    onChange={(e) => setCourseFormDesc(e.target.value)}
                    placeholder="Tóm tắt mục tiêu đào tạo..."
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    Nhóm kỹ năng đầu ra (phân cách bằng dấu phẩy)
                  </label>
                  <input
                    type="text"
                    value={courseFormSkills}
                    onChange={(e) => setCourseFormSkills(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateCourseForm(false)}
                    className="px-4 py-2 rounded-xl border border-line dark:border-line-dark text-xs font-semibold cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 rounded-xl bg-brand text-white text-xs font-bold cursor-pointer"
                  >
                    Lưu khóa học gốc
                  </button>
                </div>
              </form>
            )}

            {/* Chọn Khóa học gốc */}
            <div className="flex flex-wrap items-center gap-2">
              {courseCatalog.map((course) => (
                <button
                  key={course.id}
                  type="button"
                  onClick={() => {
                    setSelectedCourseForVersionId(course.id);
                    setActiveVersionId('v2026');
                  }}
                  className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    selectedCourseForVersionId === course.id
                      ? 'bg-brand text-white shadow-card'
                      : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card'
                  }`}
                >
                  {course.title}
                </button>
              ))}
            </div>

            {/* Khung Quản lý Phiên bản Đề cương theo Năm học (Phiên bản 2025 vs Phiên bản 2026 mới) */}
            <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-line dark:border-line-dark">
                <div className="space-y-1">
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                    {currentCourseobj.category}
                  </span>
                  <h2 className="text-xl font-bold mt-1">{currentCourseobj.title}</h2>
                  <p className="text-xs text-muted dark:text-muted-dark">
                    {currentCourseobj.shortDescription}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleCloneNewVersion}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-brand text-brand-hover dark:text-brand-bright hover:bg-brand-soft/30 text-xs font-bold cursor-pointer"
                >
                  <GitBranch className="w-4 h-4" />
                  <span>Nhân bản tạo Phiên bản Đề cương năm mới</span>
                </button>
              </div>

              {/* Bộ chuyển đổi giữa Phiên bản 2025 (Đợt K01) và Phiên bản 2026 mới (Đợt K02, K03) */}
              <div className="space-y-3">
                <label className="block text-xs font-bold text-muted dark:text-muted-dark">
                  Chọn Phiên bản Đề cương theo Đợt mở lớp / Năm học:
                </label>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {currentVersionsList.map((ver) => {
                    const isSelected = ver.versionId === activeVersionObj.versionId;
                    return (
                      <button
                        key={ver.versionId}
                        type="button"
                        onClick={() => {
                          setActiveVersionId(ver.versionId);
                          setEditingSessionOrder(null);
                        }}
                        className={`text-left p-4 rounded-2xl border transition-all cursor-pointer space-y-1.5 ${
                          isSelected
                            ? 'bg-brand-soft/50 dark:bg-brand-soft-dark border-2 border-brand'
                            : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark hover:border-brand'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="tabular-nums text-xs font-bold text-brand-hover dark:text-brand-bright">
                            {ver.yearTag} · {ver.sessions.length} buổi học
                          </span>
                          {ver.isLockedHistorical ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-muted dark:text-muted-dark">
                              <Lock className="w-3 h-3" />
                              Bảo toàn cho Khóa K01 cũ
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-brand text-white">
                              <Edit3 className="w-3 h-3" />
                              Cho phép sửa &amp; thêm buổi mới
                            </span>
                          )}
                        </div>
                        <div className="text-sm font-bold text-ink dark:text-ink-dark">
                          {ver.versionLabel}
                        </div>
                        <div className="text-xs text-muted dark:text-muted-dark">
                          {ver.appliedCohortsText}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Danh sách các Buổi học trong Phiên bản Đề cương đang chọn */}
              <div className="space-y-4 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCurriculumEditor((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <h3 className="text-base font-bold">
                    Đề cương ({activeVersionObj.sessions.length} buổi)
                  </h3>
                  <span className="text-xs font-bold text-brand-hover dark:text-brand-bright shrink-0">
                    {showCurriculumEditor ? 'Thu gọn' : 'Xem & chỉnh sửa'}
                  </span>
                </button>

                {showCurriculumEditor && (
                <>
                {!activeVersionObj.isLockedHistorical && (
                  <p className="text-xs text-muted dark:text-muted-dark -mt-2">
                    Có thể sửa tên buổi học, đổi thứ tự hoặc thêm buổi mới, độc lập với Đợt K01.
                  </p>
                )}

                <div className="space-y-2.5">
                  {activeVersionObj.sessions.map((item, idx) => (
                    <div
                      key={item.order}
                      className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs tabular-nums font-bold px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                            Buổi {item.order}
                          </span>
                          {editingSessionOrder === item.order ? (
                            <div className="flex-1 flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                value={editingSessionTitleVal}
                                onChange={(e) => setEditingSessionTitleVal(e.target.value)}
                                className="flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-brand text-xs sm:text-sm font-bold"
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveEditedSessionTitle(item.order)}
                                className="px-3 py-1.5 rounded-lg bg-brand text-white text-xs font-bold cursor-pointer"
                              >
                                Lưu tên buổi
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingSessionOrder(null)}
                                className="px-2.5 py-1.5 rounded-lg border border-line dark:border-line-dark text-xs cursor-pointer"
                              >
                                Hủy
                              </button>
                            </div>
                          ) : (
                            <span className="text-sm font-bold text-ink dark:text-ink-dark">
                              {item.title}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted dark:text-muted-dark">
                          {item.summary}
                        </p>
                      </div>

                      {!activeVersionObj.isLockedHistorical && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSessionOrder(item.order);
                              setEditingSessionTitleVal(item.title);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-semibold cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-brand" />
                            <span>Sửa tên buổi</span>
                          </button>

                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveSessionOrder(idx, 'UP')}
                            title="Đẩy thứ tự buổi học lên"
                            className="p-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand disabled:opacity-40 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={idx === activeVersionObj.sessions.length - 1}
                            onClick={() => handleMoveSessionOrder(idx, 'DOWN')}
                            title="Hạ thứ tự buổi học xuống"
                            className="p-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand disabled:opacity-40 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Form Thêm buổi học mới riêng cho Phiên bản 2026 */}
                {!activeVersionObj.isLockedHistorical && (
                  <form
                    onSubmit={handleAddSessionToVersion}
                    className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-brand/60 space-y-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-brand-hover dark:text-brand-bright">
                      <Plus className="w-4 h-4" />
                      <span>
                        Thêm buổi học mới vào {activeVersionObj.versionLabel} (Độc lập với Đợt K01 năm 2025)
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        required
                        value={newSessionTitleInput}
                        onChange={(e) => setNewSessionTitleInput(e.target.value)}
                        placeholder={`Tên Buổi ${activeVersionObj.sessions.length + 1} mới (VD: Tích hợp công cụ tự động hóa mới 2026)...`}
                        className="sm:col-span-2 px-3.5 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                      />
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={newSessionSummaryInput}
                          onChange={(e) => setNewSessionSummaryInput(e.target.value)}
                          placeholder="Tóm tắt trọng tâm buổi học..."
                          className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs"
                        />
                        <button
                          type="submit"
                          className="px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold shrink-0 cursor-pointer"
                        >
                          Thêm buổi học
                        </button>
                      </div>
                    </div>
                  </form>
                )}
                </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
            3. MỞ LỚP KHAI GIẢNG (/admin/cohorts) — GÁN PHIÊN BẢN ĐỀ CƯƠNG THEO ĐỢT
           ========================================================= */}
        {adminSidebarTab === 'COHORTS' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h1 className="text-2xl font-bold tracking-tight">Mở lớp khai giảng</h1>
              {!showCohortForm && !editingCohortScheduleId && (
                <button
                  type="button"
                  onClick={() => setShowCohortForm(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Mở lớp mới
                </button>
              )}
            </div>

            {(showCohortForm || editingCohortScheduleId) && (
            <form
              onSubmit={handleCreateCohort}
              className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4"
            >
              <div className="flex items-center gap-2">
                <Layers className="w-5 h-5 text-brand" />
                <h2 className="text-base font-bold">
                  Tạo đợt mở lớp mới &amp; Chọn Phiên bản Đề cương áp dụng
                </h2>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    Chương trình đào tạo gốc
                  </label>
                  <select
                    value={newCohortCourseId}
                    onChange={(e) => setNewCohortCourseId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                  >
                    {courseCatalog.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">
                    Phiên bản Đề cương năm học áp dụng
                  </label>
                  <select
                    value={newCohortCurriculumVersion}
                    onChange={(e) => setNewCohortCurriculumVersion(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-brand bg-brand-soft/30 dark:bg-brand-soft-dark text-xs sm:text-sm font-bold text-brand-strong dark:text-brand-bright"
                  >
                    <option value="v2026">
                      Phiên bản 2026 mới (v2026 — Cập nhật công nghệ mới)
                    </option>
                    <option value="v2025">
                      Phiên bản 2025 (v2025 — Giữ nguyên chuẩn khóa cũ)
                    </option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Mã lớp học</label>
                  <input
                    type="text"
                    value={newCohortCode}
                    onChange={(e) => setNewCohortCode(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Tên đợt mở lớp</label>
                  <input
                    type="text"
                    value={newCohortName}
                    onChange={(e) => setNewCohortName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Mức học phí (VNĐ)</label>
                  <input
                    type="number"
                    min={0}
                    value={newCohortTuition}
                    onChange={(e) => setNewCohortTuition(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Chỉ tiêu sĩ số tối đa</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={newCohortMaxSeats}
                    onChange={(e) => setNewCohortMaxSeats(Math.max(1, Number(e.target.value) || 35))}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Ngày mở đăng ký</label>
                  <input
                    type="date"
                    value={newCohortOpenRegDate}
                    onChange={(e) => setNewCohortOpenRegDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Ngày khai giảng</label>
                  <input
                    type="date"
                    value={newCohortStart}
                    onChange={(e) => setNewCohortStart(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold mb-1">Giảng viên phụ trách chính</label>
                  <select
                    value={newCohortInstructor}
                    onChange={(e) => setNewCohortInstructor(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                  >
                    {instructorAccounts.length > 0 ? (
                      instructorAccounts.map((inst) => (
                        <option key={inst.id} value={inst.fullName}>
                          {inst.fullName}
                        </option>
                      ))
                    ) : (
                      <>
                        <option value="TS. Lê Minh Khoa">TS. Lê Minh Khoa</option>
                        <option value="ThS. Nguyễn Thu Hà">ThS. Nguyễn Thu Hà</option>
                      </>
                    )}
                  </select>
                </div>
              </div>

              {/* BỘ THIẾT LẬP CA HỌC TRONG TUẦN (SCHEDULE SLOTS BUILDER — POSTGRESQL JSONB) */}
              <div className="p-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-brand/40 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm sm:text-base font-bold">
                      Thiết lập các Ca học trong tuần (Hỗ trợ khung giờ khác nhau cho từng Thứ)
                    </h3>
                  </div>

                  <button
                    type="button"
                    onClick={handleAddScheduleSlot}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Thêm buổi học trong tuần</span>
                  </button>
                </div>

                {/* Các mẫu chọn nhanh (Presets) */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold text-muted dark:text-muted-dark">
                    Mẫu nhanh:
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setNewCohortScheduleSlots([
                        { dayOfWeek: 1, startTime: '19:30', endTime: '21:30' },
                        { dayOfWeek: 5, startTime: '16:30', endTime: '18:30' },
                      ])
                    }
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-[11px] font-semibold cursor-pointer"
                  >
                    Khác giờ: Thứ 2 (19:30 - 21:30) · Thứ 6 (16:30 - 18:30)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNewCohortScheduleSlots([
                        { dayOfWeek: 2, startTime: '19:30', endTime: '21:30' },
                        { dayOfWeek: 6, startTime: '19:30', endTime: '21:30' },
                      ])
                    }
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-[11px] font-semibold cursor-pointer"
                  >
                    Cùng giờ: Thứ 3 &amp; Thứ 7 (19:30 - 21:30)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNewCohortScheduleSlots([
                        { dayOfWeek: 3, startTime: '19:30', endTime: '21:30' },
                        { dayOfWeek: 0, startTime: '15:00', endTime: '17:00' },
                      ])
                    }
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-[11px] font-semibold cursor-pointer"
                  >
                    Cuối tuần: Thứ 4 (19:30 - 21:30) · Chủ Nhật (15:00 - 17:00)
                  </button>
                </div>

                {/* Danh sách từng dòng ca học trong tuần */}
                <div className="space-y-2.5">
                  {newCohortScheduleSlots.map((slot, idx) => (
                    <div
                      key={`${slot.dayOfWeek}-${idx}`}
                      className="p-3 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card grid grid-cols-1 sm:grid-cols-12 gap-3 items-center"
                    >
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-semibold text-muted dark:text-muted-dark mb-1">
                          Buổi {idx + 1} · Thứ trong tuần
                        </label>
                        <select
                          aria-label={`Chọn thứ cho buổi ${idx + 1}`}
                          value={slot.dayOfWeek}
                          onChange={(e) =>
                            handleUpdateScheduleSlot(idx, {
                              dayOfWeek: Number(
                                e.target.value
                              ) as CohortScheduleSlot['dayOfWeek'],
                            })
                          }
                          className="w-full px-3 py-2 rounded-lg border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs font-bold"
                        >
                          <option value={1}>Thứ 2</option>
                          <option value={2}>Thứ 3</option>
                          <option value={3}>Thứ 4</option>
                          <option value={4}>Thứ 5</option>
                          <option value={5}>Thứ 6</option>
                          <option value={6}>Thứ 7</option>
                          <option value={0}>Chủ Nhật</option>
                        </select>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-muted dark:text-muted-dark mb-1">
                          Giờ bắt đầu
                        </label>
                        <input
                          type="time"
                          aria-label={`Giờ bắt đầu buổi ${idx + 1}`}
                          value={slot.startTime}
                          onChange={(e) =>
                            handleUpdateScheduleSlot(idx, { startTime: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-lg border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs font-mono font-bold"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-muted dark:text-muted-dark mb-1">
                          Giờ kết thúc
                        </label>
                        <input
                          type="time"
                          aria-label={`Giờ kết thúc buổi ${idx + 1}`}
                          value={slot.endTime}
                          onChange={(e) =>
                            handleUpdateScheduleSlot(idx, { endTime: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-lg border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs font-mono font-bold"
                        />
                      </div>

                      <div className="sm:col-span-2 flex sm:justify-end pt-2 sm:pt-4">
                        <button
                          type="button"
                          disabled={newCohortScheduleSlots.length <= 1}
                          onClick={() => handleRemoveScheduleSlot(idx)}
                          className={`inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-bold transition-colors ${
                            newCohortScheduleSlots.length <= 1
                              ? 'opacity-40 cursor-not-allowed text-muted'
                              : 'bg-danger/10 hover:bg-danger/20 text-danger cursor-pointer'
                          }`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Xóa</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Dòng xem trước kết quả từ formatScheduleSlots(scheduleSlots) */}
                <div className="p-3.5 rounded-xl bg-brand-soft/40 dark:bg-brand-soft-dark border border-brand/40 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <Clock className="w-4 h-4 text-brand-hover dark:text-brand-bright shrink-0" />
                    <span className="text-muted dark:text-muted-dark">
                      Xem trước lịch học hiển thị:
                    </span>
                    <strong className="text-brand-strong dark:text-brand-bright font-bold">
                      {formatScheduleSlots(newCohortScheduleSlots)}
                    </strong>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {newCohortScheduleSlots.map((s, i) => (
                      <span
                        key={`${s.dayOfWeek}-${i}`}
                        className="px-2 py-0.5 rounded bg-white dark:bg-surface-dark border border-brand/40 text-[11px] tabular-nums font-semibold text-brand-strong dark:text-brand-bright"
                      >
                        {getDayOfWeekLabel(s.dayOfWeek)}: {s.startTime} - {s.endTime}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                {cohortCreatedNotice ? (
                  <p className="text-xs font-bold text-brand-hover dark:text-brand-bright">
                    ✓ {cohortCreatedNotice}
                  </p>
                ) : (
                  <span className="text-xs text-muted dark:text-muted-dark">
                    {editingCohortScheduleId
                      ? `Đang chỉnh sửa lịch học cho lớp ${newCohortCode}.`
                      : 'Hệ thống tự động kiểm tra trùng lịch giảng viên và khởi tạo danh sách buổi học.'}
                  </span>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCohortScheduleId(null);
                      setShowCohortForm(false);
                    }}
                    className="px-4 py-2.5 rounded-xl border border-line dark:border-line-dark text-xs font-bold cursor-pointer"
                  >
                    {editingCohortScheduleId ? 'Hủy chỉnh sửa' : 'Hủy'}
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                  >
                    {editingCohortScheduleId
                      ? 'Lưu cập nhật lịch học'
                      : 'Tạo đợt mở lớp'}
                  </button>
                </div>
              </div>
            </form>
            )}

            {/* Danh sách các đợt mở lớp kèm Phiên bản Đề cương & Thẻ Ca Học */}
            <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-3">
              <h2 className="text-base font-bold">
                Danh sách các đợt mở lớp &amp; Lịch học trong tuần ({cohorts.length} lớp)
              </h2>

              <div className="space-y-3">
                {cohorts.map((c) => {
                  const mainInstructor =
                    c.staff.find((s) => s.role === 'INSTRUCTOR')?.fullName ?? 'TS. Lê Minh Khoa';
                  const versionBadge = c.curriculumVersion || 'v2026';
                  const toIsoDateInput = (raw: string) => {
                    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim());
                    return m ? `${m[3]}-${m[2]}-${m[1]}` : raw.slice(0, 10);
                  };

                  return (
                    <div
                      key={c.id}
                      className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-4"
                    >
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs tabular-nums font-bold px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                            {c.code}
                          </span>
                          <span className="text-sm font-bold">{c.name}</span>
                          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded bg-white dark:bg-surface-dark border border-brand/50 text-brand-hover dark:text-brand-bright">
                            Đề cương: {versionBadge}
                          </span>
                        </div>

                        {/* Các thẻ ca học trực quan từ cohort.scheduleSlots */}
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs text-muted dark:text-muted-dark">
                            Ca học trong tuần:
                          </span>
                          {c.scheduleSlots?.map((slot, sIdx) => (
                            <span
                              key={`${c.id}-slot-${sIdx}`}
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-white dark:bg-surface-dark border border-brand/40 text-xs tabular-nums font-semibold text-brand-strong dark:text-brand-bright"
                            >
                              <Clock className="w-3 h-3 text-brand" />
                              <span>
                                {getDayOfWeekLabel(slot.dayOfWeek)} ({slot.startTime} - {slot.endTime})
                              </span>
                            </span>
                          ))}
                        </div>

                        <p className="text-xs text-muted dark:text-muted-dark">
                          Khai giảng: <strong>{c.startDate}</strong> · Giảng viên phụ trách:{' '}
                          <strong>{mainInstructor}</strong> · Sĩ số:{' '}
                          <strong>
                            {c.enrolledCount}/{c.maxSeats ?? 35} học viên
                          </strong>
                        </p>
                      </div>

                      <div className="text-right space-y-1.5">
                        <p className="tabular-nums text-sm font-bold text-brand">
                          {formatCurrencyVnd(c.tuitionVnd)}
                        </p>
                        <div className="flex flex-col items-end gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCohortScheduleId(c.id);
                              setNewCohortCourseId(c.courseId);
                              setNewCohortCurriculumVersion(
                                c.curriculumVersion?.includes('2025') ? 'v2025' : 'v2026'
                              );
                              setNewCohortCode(c.code);
                              setNewCohortName(c.name);
                              setNewCohortTuition(c.tuitionVnd);
                              setNewCohortMaxSeats(c.maxSeats ?? 35);
                              setNewCohortStart(toIsoDateInput(c.startDate));
                              setNewCohortInstructor(mainInstructor);
                              setNewCohortScheduleSlots(
                                c.scheduleSlots && c.scheduleSlots.length > 0
                                  ? c.scheduleSlots.map((s) => ({ ...s }))
                                  : [
                                      { dayOfWeek: 2, startTime: '19:30', endTime: '21:30' },
                                      { dayOfWeek: 6, startTime: '19:30', endTime: '21:30' },
                                    ]
                              );
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-hover dark:text-brand-bright hover:underline cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Chỉnh sửa lịch học</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAdminSidebarTab('CURRICULUM');
                              setSelectedCourseForVersionId(c.courseId);
                              setActiveVersionId(
                                c.curriculumVersion?.includes('2025') ? 'v2025' : 'v2026'
                              );
                              navigate('/admin/courses');
                            }}
                            className="text-[11px] font-bold text-muted dark:text-muted-dark hover:text-brand-hover dark:hover:text-brand-bright hover:underline cursor-pointer"
                          >
                            Xem / Chỉnh sửa phiên bản đề cương
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* QUẢN LÝ BẢN GHI BUỔI HỌC (QUYỀN RIÊNG CỦA ADMIN: THU HỒI / ĐẶT LẠI BẢN GHI KHI CẦN KIỂM TRA HOẶC XỬ LÝ SỰ CỐ) */}
            <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
              <button
                type="button"
                onClick={() => setShowRecordingTool((v) => !v)}
                className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Video className="w-5 h-5 text-brand" />
                  <h2 className="text-base font-bold">Quản lý bản ghi buổi học</h2>
                </div>
                <span className="text-xs font-bold text-brand-hover dark:text-brand-bright">
                  {showRecordingTool ? 'Thu gọn' : 'Mở công cụ'}
                </span>
              </button>

              {showRecordingTool && (
              <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs text-muted dark:text-muted-dark">
                    Thu hồi &amp; đặt lại một buổi học về trạng thái chưa diễn ra khi cần kiểm tra hoặc xử lý sự cố (giữ nguyên Slide và bài kiểm tra).
                  </p>
                </div>

                <div className="w-full sm:w-72">
                  <select
                    value={activeRecordingCohortId}
                    onChange={(e) => {
                      setSelectedRecordingCohortId(e.target.value);
                      setConfirmResetSessionId(null);
                      setRecordingResetNotice(null);
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs font-bold"
                  >
                    {cohorts.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.code} — {ch.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {recordingResetNotice && (
                <div
                  className={`p-3 rounded-xl text-xs font-semibold border ${
                    recordingResetNotice.type === 'error'
                      ? 'bg-rose-500/10 border-rose-500/40 text-rose-700 dark:text-rose-300'
                      : 'bg-ink-dark dark:bg-brand-soft-dark border-brand/50 text-brand-strong dark:text-brand-bright'
                  }`}
                >
                  {recordingResetNotice.text}
                </div>
              )}

              <div className="space-y-2.5">
                {filteredRecordingSessions.length === 0 ? (
                  <p className="text-xs text-muted dark:text-muted-dark py-2">
                    Lớp học đang chọn hiện chưa có danh sách buổi học.
                  </p>
                ) : (
                  filteredRecordingSessions.map((sess) => {
                    const canReset =
                      sess.isLockedReplay || sess.hasDraftVideo || sess.status === 'LIVE';
                    return (
                      <div
                        key={sess.id}
                        className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                              Buổi {sess.sessionOrder}
                            </span>
                            <span className="font-bold text-sm truncate">{sess.title}</span>
                            {sess.isLockedReplay ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-semibold text-[11px]">
                                <Lock className="w-3 h-3" />
                                <span>Đã công bố &amp; khóa bản ghi</span>
                              </span>
                            ) : sess.hasDraftVideo ? (
                              <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold text-[11px]">
                                Đang lưu bản nháp video
                              </span>
                            ) : sess.status === 'LIVE' ? (
                              <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-600 font-semibold text-[11px]">
                                Đang phát trực tuyến
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 text-muted dark:text-muted-dark font-medium text-[11px]">
                                Chưa có bản ghi
                              </span>
                            )}
                          </div>
                          {sess.videoR2Key && (
                            <p className="tabular-nums text-[11px] text-faint truncate max-w-xl">
                              Nguồn video: {sess.videoR2Key}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {canReset ? (
                            confirmResetSessionId === sess.id ? (
                              <div className="flex items-center gap-2">
                                <span className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                                  Xác nhận gỡ bản ghi?
                                </span>
                                <button
                                  type="button"
                                  disabled={resettingSessionId === sess.id}
                                  onClick={() => setConfirmResetSessionId(null)}
                                  className="px-2.5 py-1.5 rounded-lg border border-line dark:border-line-dark bg-white dark:bg-surface-dark font-semibold cursor-pointer"
                                >
                                  Hủy
                                </button>
                                <button
                                  type="button"
                                  disabled={resettingSessionId === sess.id}
                                  onClick={() => void handleAdminResetSessionRecording(sess.id)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer disabled:opacity-50"
                                >
                                  {resettingSessionId === sess.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <RotateCcw className="w-3 h-3" />
                                  )}
                                  <span>Đồng ý đặt lại</span>
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmResetSessionId(sess.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-rose-500/40 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 font-bold cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Đặt lại bản ghi</span>
                              </button>
                            )
                          ) : (
                            <span className="text-[11px] text-muted-dark">Sẵn sàng dạy / tải mới</span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              </>
              )}
            </div>
          </div>
        )}

        {/* =========================================================
            5. HỌC VIÊN, GIẢNG VIÊN & QUẢN TRỊ VIÊN (/admin/users)
           ========================================================= */}
        {adminSidebarTab === 'USERS_STAFF' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">Học viên, Giảng viên &amp; Quản trị viên</h1>
                <p className="text-sm text-muted dark:text-muted-dark mt-1">
                  Quản lý tài khoản và quyền truy cập.
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowAddAccountModal((prev) => !prev);
                  setFormValidationError(null);
                }}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer transition-colors shadow-card"
              >
                <UserPlus className="w-4 h-4" />
                <span>Thêm tài khoản mới</span>
              </button>
            </div>

            {accountNotice && (
              <div className="p-3.5 rounded-xl bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright text-xs font-bold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{accountNotice}</span>
              </div>
            )}

            {/* Form thêm tài khoản mới (Học viên, Giảng viên, Quản trị viên) */}
            {showAddAccountModal && (
              <form
                onSubmit={handleCreateAccount}
                className="bg-white dark:bg-surface-dark rounded-2xl border-2 border-brand p-6 space-y-6 shadow-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line dark:border-line-dark pb-3">
                  <div>
                    <h2 className="text-base font-bold text-ink dark:text-ink-dark">
                      Khởi tạo tài khoản hệ thống mới
                    </h2>
                    <p className="text-xs text-muted dark:text-muted-dark mt-0.5">
                      Các trường có dấu (<span className="text-red-500 font-bold">*</span>) là bắt buộc.
                    </p>
                  </div>

                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-md bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-muted dark:text-muted-dark">
                    Tài khoản nội bộ
                  </span>
                </div>

                {/* Chọn vai trò (STUDENT, INSTRUCTOR, ADMIN) */}
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-ink dark:text-ink-dark">
                    Chọn vai trò tài khoản <span className="text-red-500">*</span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setFormRole('STUDENT');
                        if (formInterviewCredits === 99) setFormInterviewCredits(0);
                      }}
                      className={`p-3 rounded-xl border text-left cursor-pointer transition-all ${
                        formRole === 'STUDENT'
                          ? 'border-brand bg-brand/10 text-brand-strong dark:text-brand-bright ring-1 ring-brand'
                          : 'border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark hover:border-brand/50'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold text-xs sm:text-sm">
                        <GraduationCap className="w-4 h-4 text-brand" />
                        <span>Học viên</span>
                      </div>
                      <p className="text-[11px] mt-1 text-faint dark:text-muted-dark">
                        Tài khoản người học, nhận lượt phỏng vấn và nộp bài tập.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setFormRole('INSTRUCTOR');
                        setFormInterviewCredits(99);
                      }}
                      className={`p-3 rounded-xl border text-left cursor-pointer transition-all ${
                        formRole === 'INSTRUCTOR'
                          ? 'border-blue-500 bg-blue-500/10 text-blue-700 dark:text-blue-300 ring-1 ring-blue-500'
                          : 'border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark hover:border-blue-400'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold text-xs sm:text-sm">
                        <Users className="w-4 h-4 text-blue-500" />
                        <span>Giảng viên</span>
                      </div>
                      <p className="text-[11px] mt-1 text-faint dark:text-muted-dark">
                        Giảng dạy trực tuyến, quản lý lớp và tạo bài kiểm tra.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setFormRole('ADMIN');
                        setFormInterviewCredits(99);
                      }}
                      className={`p-3 rounded-xl border text-left cursor-pointer transition-all ${
                        formRole === 'ADMIN'
                          ? 'border-purple-500 bg-purple-500/10 text-purple-700 dark:text-purple-300 ring-1 ring-purple-500'
                          : 'border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark hover:border-purple-400'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold text-xs sm:text-sm">
                        <Shield className="w-4 h-4 text-purple-500" />
                        <span>Quản trị viên</span>
                      </div>
                      <p className="text-[11px] mt-1 text-faint dark:text-muted-dark">
                        Quản lý toàn bộ học viện, duyệt chứng chỉ và tài chính.
                      </p>
                    </button>
                  </div>
                </div>

                {/* 1. Thông tin đăng nhập */}
                <div className="space-y-3">
                  <div className="text-xs font-bold text-brand-hover dark:text-brand-bright">
                    1. Thông tin đăng nhập
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        Email đăng nhập <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="email"
                        required
                        value={formEmail}
                        onChange={(e) => setFormEmail(e.target.value)}
                        placeholder="VD: hocvien.ai@3tacademy.vn"
                        className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm focus:outline-none focus:border-brand"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        Mật khẩu khởi tạo <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={formPassword}
                        onChange={(e) => setFormPassword(e.target.value)}
                        placeholder="Mật khẩu đăng nhập ban đầu"
                        className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm font-mono focus:outline-none focus:border-brand"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        Họ và tên <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={formFullName}
                        onChange={(e) => setFormFullName(e.target.value)}
                        placeholder="VD: Nguyễn Văn An / TS. Lê Minh Khoa"
                        className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm focus:outline-none focus:border-brand"
                      />
                    </div>
                  </div>
                </div>

                {/* 2. Thông tin cá nhân (Tùy chọn) */}
                <div className="space-y-3">
                  <div className="text-xs font-bold text-muted dark:text-muted-dark">
                    2. Thông tin cá nhân (Tùy chọn)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div className={formRole === 'STUDENT' ? '' : 'sm:col-span-2'}>
                      <label className="block text-xs font-semibold mb-1">
                        Ảnh đại diện URL
                      </label>
                      <input
                        type="url"
                        value={formAvatarUrl}
                        onChange={(e) => setFormAvatarUrl(e.target.value)}
                        placeholder="https://example.com/avatar.jpg"
                        className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                      />
                    </div>

                    {/* Chỉ học viên mới có Mục tiêu nghề nghiệp & Số lượt phỏng vấn AI */}
                    {formRole === 'STUDENT' && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold mb-1">
                            Mục tiêu nghề nghiệp
                          </label>
                          <input
                            type="text"
                            value={formCareerGoal}
                            onChange={(e) => setFormCareerGoal(e.target.value)}
                            placeholder="VD: Kỹ sư AI Thực chiến, Backend Python..."
                            className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-semibold mb-1">
                            Lượt phỏng vấn AI khởi tạo
                          </label>
                          <input
                            type="number"
                            min="0"
                            value={formInterviewCredits}
                            onChange={(e) =>
                              setFormInterviewCredits(
                                Math.max(0, parseInt(e.target.value) || 0)
                              )
                            }
                            className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm"
                          />
                        </div>
                      </>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold mb-1">
                      Giới thiệu bản thân
                    </label>
                    <textarea
                      rows={2}
                      value={formBio}
                      onChange={(e) => setFormBio(e.target.value)}
                      placeholder="Mô tả tóm tắt kinh nghiệm hoặc định hướng..."
                      className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-sm resize-none"
                    />
                  </div>
                </div>

                {/* 3. Thông tin chuyên môn Giảng viên (Chỉ hiển thị khi chọn Giảng viên) */}
                {formRole === 'INSTRUCTOR' && (
                  <div className="space-y-3 p-4 rounded-xl bg-blue-500/5 border border-blue-500/30">
                    <div className="flex items-center gap-2 text-xs font-bold text-blue-700 dark:text-blue-300">
                      <Users className="w-4 h-4 text-blue-500" />
                      <span>3. Thông tin chuyên môn Giảng viên</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-semibold mb-1">
                          Tiêu đề / Chức danh chuyên môn <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="text"
                          required
                          value={formHeadline}
                          onChange={(e) => setFormHeadline(e.target.value)}
                          placeholder="VD: Kỹ sư Trưởng AI &amp; Xử lý ngôn ngữ tự nhiên"
                          className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-white dark:bg-canvas-dark text-sm focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold mb-1">
                          Số năm kinh nghiệm
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={formYearsOfExp}
                          onChange={(e) => setFormYearsOfExp(e.target.value)}
                          placeholder="VD: 8"
                          className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-white dark:bg-canvas-dark text-sm"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold mb-1">
                          Đơn vị công tác
                        </label>
                        <input
                          type="text"
                          value={formOrganization}
                          onChange={(e) => setFormOrganization(e.target.value)}
                          placeholder="VD: 3T Academy, Viện Công nghệ AI..."
                          className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-white dark:bg-canvas-dark text-sm"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold mb-1">
                          Liên kết LinkedIn
                        </label>
                        <input
                          type="text"
                          value={formLinkedin}
                          onChange={(e) => setFormLinkedin(e.target.value)}
                          placeholder="linkedin.com/in/giangvien"
                          className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-white dark:bg-canvas-dark text-sm"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold mb-1">
                          Liên kết GitHub
                        </label>
                        <input
                          type="text"
                          value={formGithub}
                          onChange={(e) => setFormGithub(e.target.value)}
                          placeholder="github.com/giangvien"
                          className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-white dark:bg-canvas-dark text-sm"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold mb-1">
                        Tóm tắt chuyên môn
                      </label>
                      <textarea
                        rows={2}
                        value={formExpertiseSummary}
                        onChange={(e) => setFormExpertiseSummary(e.target.value)}
                        placeholder="Tóm tắt công trình nghiên cứu, kinh nghiệm đào tạo thực tế..."
                        className="w-full px-3 py-2 rounded-xl border border-line dark:border-line-dark bg-white dark:bg-canvas-dark text-sm resize-none"
                      />
                    </div>
                  </div>
                )}

                {/* Ghi chú về quy trình phân công lớp */}
                <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs text-muted dark:text-muted-dark leading-relaxed">
                  <span className="font-bold text-ink dark:text-ink-dark">
                    Lưu ý:
                  </span>{' '}
                  Tài khoản mới sẽ có trạng thái <em>&quot;Chưa phân công lớp&quot;</em>. Bạn có thể phân công giảng dạy hoặc xếp lớp cho học viên sau tại mục <strong>&quot;Mở lớp khai giảng&quot;</strong>.
                </div>

                {formValidationError && (
                  <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs font-semibold flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{formValidationError}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleResetAddAccountForm}
                    className="px-4 py-2.5 rounded-xl border border-line dark:border-line-dark text-xs font-semibold text-muted dark:text-muted-dark hover:bg-canvas dark:hover:bg-canvas-dark cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingAccount}
                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors shadow-card"
                  >
                    <Check className="w-4 h-4" />
                    <span>{isSubmittingAccount ? 'Đang tạo...' : 'Tạo tài khoản'}</span>
                  </button>
                </div>
              </form>
            )}

            {/* Bộ lọc vai trò + Tìm kiếm */}
            <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: 'ALL', label: 'Tất cả vai trò' },
                      { id: 'Học viên', label: 'Học viên' },
                      { id: 'Giảng viên', label: 'Giảng viên' },
                      { id: 'Quản trị viên', label: 'Quản trị viên' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setRoleFilter(tab.id)}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer transition-colors ${
                        roleFilter === tab.id
                          ? 'bg-brand text-white'
                          : 'bg-canvas dark:bg-canvas-dark text-muted dark:text-muted-dark border border-line dark:border-line-dark hover:border-brand'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Tìm theo tên, email, lớp..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs focus:outline-none focus:border-brand"
                  />
                </div>
              </div>

              <div className="space-y-3">
                {filteredAccounts.map((acc) => {
                  const isTeacher = acc.roleCategory === 'Giảng viên';
                  const isAdmin = acc.roleCategory === 'Quản trị viên';
                  const badgeColor = isAdmin
                    ? 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20'
                    : isTeacher
                    ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20'
                    : 'bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright border-brand/20';

                  return (
                    <div
                      key={acc.id}
                      className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center gap-4 transition-colors"
                    >
                      <div
                        className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 text-sm font-bold border ${badgeColor}`}
                      >
                        {(acc.fullName || '?').trim().charAt(0).toUpperCase()}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-ink dark:text-ink-dark">
                            {acc.fullName}
                          </span>
                          <span className="text-xs text-muted dark:text-muted-dark tabular-nums">
                            ({acc.email})
                          </span>
                          <span
                            className={`text-[11px] font-bold px-2.5 py-0.5 rounded-md border ${badgeColor}`}
                          >
                            {acc.roleCategory}
                          </span>
                          {acc.locked && (
                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-md bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
                              Đang bị khóa
                            </span>
                          )}
                        </div>

                        {/* Chi tiết chức danh chuyên môn hoặc mục tiêu */}
                        {isTeacher && acc.instructorHeadline ? (
                          <p className="text-xs text-muted dark:text-muted-dark">
                            {acc.instructorHeadline}
                            {acc.instructorOrganization ? ` · ${acc.instructorOrganization}` : ''}
                            {acc.instructorYearsOfExperience ? ` (${acc.instructorYearsOfExperience} năm KN)` : ''}
                          </p>
                        ) : (
                          acc.roleDetail && (
                            <p className="text-xs text-muted dark:text-muted-dark line-clamp-1">
                              {acc.roleDetail}
                            </p>
                          )
                        )}

                        <p className="text-xs text-faint dark:text-muted-dark">
                          Lớp phụ trách / theo học: <span className="font-semibold">{acc.cohortAssigned}</span>
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleToggleLockAccount(acc.id)}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer transition-colors shrink-0 ${
                          acc.locked
                            ? 'bg-brand hover:bg-brand-hover text-white shadow-card'
                            : 'border border-line dark:border-line-dark bg-white dark:bg-surface-dark text-muted dark:text-muted-dark hover:border-red-400 hover:text-red-600'
                        }`}
                      >
                        {acc.locked ? (
                          <>
                            <Unlock className="w-3.5 h-3.5" />
                            <span>Mở khóa tài khoản</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3.5 h-3.5" />
                            <span>Khóa tài khoản</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* =========================================================
            6. HỌC PHÍ & CHỨNG CHỈ (/admin/finance)
           ========================================================= */}
        {(adminSidebarTab === 'TUITION_RECONCILIATION' ||
          adminSidebarTab === 'ISSUE_CERTIFICATES') && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight">Học phí &amp; Chứng chỉ</h1>
                <p className="text-sm text-muted dark:text-muted-dark mt-1">
                  Đối soát học phí và cấp chứng chỉ.
                </p>
              </div>

              {/* 2 Sub-tabs */}
              <div className="inline-flex p-1 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card">
                <button
                  type="button"
                  onClick={() => setFinanceSubTab('TUITION')}
                  className={`px-4 py-2 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                    financeSubTab === 'TUITION'
                      ? 'bg-brand text-white'
                      : 'text-muted dark:text-muted-dark'
                  }`}
                >
                  Quản lý Học phí
                </button>
                <button
                  type="button"
                  onClick={() => setFinanceSubTab('CERTIFICATES')}
                  className={`px-4 py-2 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                    financeSubTab === 'CERTIFICATES'
                      ? 'bg-brand text-white'
                      : 'text-muted dark:text-muted-dark'
                  }`}
                >
                  Cấp Chứng chỉ tốt nghiệp
                </button>
              </div>
            </div>

            {/* SUB-TAB 1: QUẢN LÝ HỌC PHÍ */}
            {financeSubTab === 'TUITION' && (
              <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-bold">
                      Danh sách đơn đăng ký khóa học &amp; Lịch sử đóng học phí qua mã QR
                    </h2>
                  </div>

                  <div className="relative w-full sm:w-72">
                    <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={receiptSearch}
                      onChange={(e) => setReceiptSearch(e.target.value)}
                      placeholder="Tìm theo mã đơn, mã lớp..."
                      className="w-full pl-9 pr-3 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  {filteredReceipts.length === 0 ? (
                    <div className="p-6 rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-line dark:border-line-dark text-center text-xs text-muted dark:text-muted-dark">
                      Chưa ghi nhận giao dịch chuyển khoản học phí nào khớp bộ lọc hiện tại.
                    </div>
                  ) : null}
                  {filteredReceipts.map((r, rIdx) => (
                    <div
                      key={`${r.orderCode}-${r.transactionRef}-${rIdx}`}
                      className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-4"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs tabular-nums font-bold px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                            Mã đơn: {r.orderCode}
                          </span>
                          <span className="text-xs tabular-nums text-muted dark:text-muted-dark">
                            Mã GD ngân hàng: {r.transactionRef}
                          </span>
                        </div>
                        <p className="text-sm font-bold mt-1">
                          {r.courseTitle} ({r.cohortCode})
                        </p>
                        <p className="text-xs text-muted dark:text-muted-dark">
                          {r.bankName} · Thanh toán lúc: {r.paidAt}
                        </p>
                      </div>

                      <div className="text-right">
                        <p className="tabular-nums text-base font-bold text-brand">
                          {formatCurrencyVnd(r.amountVnd)}
                        </p>
                        <span
                          className={`text-xs font-semibold ${
                            r.matchStatus === 'MATCHED'
                              ? 'text-brand-hover dark:text-brand-bright'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {r.matchStatus === 'MATCHED'
                            ? '✓ Đã xác nhận & mở lớp học'
                            : r.matchStatus === 'AMOUNT_MISMATCH'
                            ? 'Chưa đủ học phí (Chờ đối soát)'
                            : 'Không khớp mã đơn'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SUB-TAB 2: CẤP CHỨNG CHỈ TỐT NGHIỆP */}
            {financeSubTab === 'CERTIFICATES' && (
              <div className="space-y-6">
                {certIssuedToast && (
                  <div className="p-4 rounded-xl bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright text-xs font-bold flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{certIssuedToast}</span>
                  </div>
                )}

                {/* Danh sách học viên đủ điều kiện tốt nghiệp chờ cấp chứng chỉ */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <h2 className="text-base font-bold">
                        Danh sách học viên đủ điều kiện cấp Chứng chỉ tốt nghiệp
                      </h2>
                      <p className="text-xs text-muted dark:text-muted-dark">
                        Đã hoàn thành khóa học và đạt bài thi cuối khóa.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setAdminSidebarTab('ACADEMIC_POLICY');
                          navigate('/admin/policy');
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-brand/50 bg-canvas dark:bg-canvas-dark text-brand-hover dark:text-brand-bright hover:bg-brand-soft/40 text-xs font-bold cursor-pointer"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        <span>Quy chế &amp; Ngưỡng đạt</span>
                      </button>

                      <button
                        type="button"
                        disabled={pendingGraduateCount === 0}
                        onClick={handleBatchIssueCertificates}
                        className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer ${
                          pendingGraduateCount > 0
                            ? 'bg-brand hover:bg-brand-hover text-white'
                            : 'bg-line dark:bg-line-dark text-muted-dark cursor-not-allowed'
                        }`}
                      >
                        <Award className="w-4 h-4" />
                        Duyệt cấp chứng chỉ hàng loạt ({pendingGraduateCount})
                      </button>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {eligibleGraduates.map((grad) => (
                      <div
                        key={grad.id}
                        className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-4"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold">{grad.studentName}</span>
                            <span className="text-xs text-muted dark:text-muted-dark">
                              ({grad.studentEmail})
                            </span>
                            <span className="text-xs tabular-nums font-bold px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                              {grad.cohortCode}
                            </span>
                          </div>
                          <p className="text-xs text-muted dark:text-muted-dark">
                            {grad.courseTitle} · Tiến độ: <strong>{grad.completedSessionsText}</strong> · Điểm thi cuối khóa:{' '}
                            <strong className="text-brand">{grad.finalExamScore}/100</strong>
                          </p>
                        </div>

                        <div>
                          {grad.issuedCertCode ? (
                            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright text-xs font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Đã cấp ({grad.issuedCertCode})
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleIssueSingleCertificate(grad)}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                            >
                              <Award className="w-3.5 h-3.5" />
                              Cấp chứng chỉ
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Danh sách chứng chỉ đã cấp */}
                <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-6 space-y-3">
                  <h2 className="text-base font-bold">
                    Chứng chỉ tốt nghiệp đã cấp ({Object.keys(certificates).length})
                  </h2>
                  {Object.values(certificates).map((cert) => (
                    <div
                      key={cert.certificateCode}
                      className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-4"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs tabular-nums font-bold px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-strong/40 text-brand-strong dark:text-brand-bright">
                            {cert.certificateCode}
                          </span>
                          <span className="text-sm font-bold">{cert.studentName}</span>
                          <span className="text-xs tabular-nums font-bold text-brand">
                            Điểm tổng kết: {cert.finalScore}/100
                          </span>
                        </div>
                        <p className="text-xs text-muted dark:text-muted-dark mt-1">
                          {cert.courseTitle} ({cert.cohortCode}) · Ngày cấp: {cert.issuedAt}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="px-3 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs tabular-nums font-semibold text-brand-hover dark:text-brand-bright">
                          {cert.isRevoked ? 'Đang tạm thu hồi' : 'Hiệu lực hợp lệ'}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await toggleCertificateRevoke(cert.certificateCode);
                            await refetchAdminOverview();
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                            cert.isRevoked
                              ? 'bg-brand text-white'
                              : 'bg-danger/10 text-danger'
                          }`}
                        >
                          {cert.isRevoked ? 'Khôi phục hiệu lực' : 'Tạm thu hồi'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* =========================================================
            7. QUY CHẾ ĐÀO TẠO & CẤU HÌNH VẬN HÀNH ĐỘNG (/admin/policy)
           ========================================================= */}
        {adminSidebarTab === 'ACADEMIC_POLICY' && (
          <AdminSystemPolicyPanel
            initialPolicy={overviewData?.academicPolicy}
            onPolicySaved={async (savedPolicy) => {
              if (!editingCohortScheduleId) {
                setNewCohortMaxSeats(savedPolicy.defaultCohortMaxSeats);
              }
              await refetchAdminOverview();
            }}
          />
        )}
      </main>
    </div>
  );
};
