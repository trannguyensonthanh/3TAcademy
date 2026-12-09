import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BellRing,
  BookOpen,
  Building2,
  CheckCircle2,
  CreditCard,
  GraduationCap,
  HelpCircle,
  Loader2,
  Mic,
  Plus,
  QrCode,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  adminApi,
  AcademicCompletionPolicyDto,
  AcademyFaqItemDto,
  ProctoringRiskWeightsDto,
  ProctoringViolationKeyDto,
} from '../services/admin.api';

export const DEFAULT_PROCTORING_WEIGHTS_UI: ProctoringRiskWeightsDto = {
  FACE_MISMATCH: 50,
  PHONE_DETECTED: 45,
  MULTI_FACE: 40,
  EARPHONE_DETECTED: 35,
  BOOK_DETECTED: 25,
  AUDIO_SPEECH_DETECTED: 20,
  TAB_HIDDEN: 20,
  FULLSCREEN_EXIT: 15,
  NO_FACE: 15,
  WINDOW_FOCUS_LOST: 10,
};

export const DEFAULT_FAQS_UI: AcademyFaqItemDto[] = [
  {
    id: 'faq-1',
    question: 'Hình thức học tại 3T Academy là học trực tiếp cùng giảng viên hay xem video thu sẵn?',
    answer:
      'Tại 3T Academy, bạn học trực tuyến tương tác trực tiếp (Live) cùng giảng viên vào các buổi cố định trong tuần (2 buổi/tuần). Sau mỗi buổi học, bản ghi MP4 chất lượng cao kèm phụ đề và tài liệu được cập nhật để bạn chủ động ôn tập lại bất cứ lúc nào.',
  },
  {
    id: 'faq-2',
    question: 'Nếu hôm đó mình bận việc đột xuất không vào lớp kịp thì có bị mất bài không?',
    answer:
      'Hoàn toàn không. Ngay sau khi ca học kết thúc, bạn có thể xem lại toàn bộ video bài giảng, tải slide và hỏi trực tiếp Trợ giảng AI ngay cạnh khung video để được giải thích theo đúng mốc thời gian giảng viên đã giảng.',
  },
  {
    id: 'faq-3',
    question: 'Mình mới bắt đầu hoặc trái ngành thì nên chọn khóa học nào trước?',
    answer:
      'Nếu bạn mới làm quen với lập trình hoặc muốn củng cố nền tảng, bạn nên bắt đầu từ khóa Lập trình Python & SQL Thực chiến cho Kỹ sư Dữ liệu & AI, sau đó tiến lên các khóa chuyên sâu Kỹ sư AI Thực chiến, Kiến trúc Backend Chuyên sâu hoặc Kỹ sư Dữ liệu Hiện đại.',
  },
  {
    id: 'faq-4',
    question: 'Điều kiện để hoàn thành mỗi buổi học và nhận chứng chỉ tốt nghiệp là gì?',
    answer:
      'Mỗi buổi học được đánh dấu hoàn thành khi bạn làm đạt tối thiểu 70% bài Quiz kiểm tra năng lực cuối buổi. Khi hoàn thành trọn vẹn 6/6 buổi học của đợt học và vượt qua Kỳ thi sát hạch cuối khóa (từ 70% trở lên, tuân thủ quy chế giám sát AI Proctoring), hệ thống tự động cấp Chứng chỉ tốt nghiệp xác thực chữ ký số HMAC và QR trực tuyến.',
  },
  {
    id: 'faq-5',
    question: 'Tính năng Hồ sơ năng lực (CV) và Luyện phỏng vấn 1-1 cùng AI hoạt động như thế nào?',
    answer:
      'Tài khoản mới đăng ký có mặc định 0 lượt phỏng vấn AI. Ngay khi bạn đăng ký thành công một đợt học chính thức, hệ thống cấp ngay 4 lượt Luyện phỏng vấn giọng nói 1-1 hai vòng (Vòng 1 rà soát CV theo JD, Vòng 2 phỏng vấn chuyên môn cùng AI) và đồng bộ kỹ năng/chứng chỉ đạt được vào Hồ sơ năng lực.',
  },
  {
    id: 'faq-6',
    question: 'Mình đăng ký lớp học và thanh toán học phí như thế nào?',
    answer:
      'Bạn chọn đợt học phù hợp và quét mã VietQR trên ứng dụng ngân hàng để hoàn tất học phí. Ngay sau khi SePay xác nhận giao dịch khớp mã đơn, phòng học và 4 lượt phỏng vấn AI được mở khóa tự động.',
  },
];

export const DEFAULT_POLICY_FORM_STATE: AcademicCompletionPolicyDto & {
  syncExistingAssessments: boolean;
} = {
  sessionQuizPassPct: 70,
  minVideoWatchPct: 0,
  requiredSessionCompletionPct: 100,
  finalExamPassPct: 70,
  finalExamMaxAttempts: 3,
  autoIssueCertificate: true,
  defaultSessionQuizDurationMinutes: 15,
  defaultSessionQuizMaxAttempts: 5,
  defaultFinalExamDurationMinutes: 45,
  defaultCohortMaxSeats: 35,
  proctoringFlagRiskThreshold: 60,
  proctoringRiskWeights: { ...DEFAULT_PROCTORING_WEIGHTS_UI },
  sepayBankName: 'MBBank',
  sepayAccountNumber: '0389998888',
  sepayAccountHolder: 'HOC VIEN CONG NGHE 3T',
  orderExpirationMinutes: 15,
  signupFreeInterviewCredits: 0,
  enrollmentBonusInterviewCredits: 4,
  interviewSessionCreditCost: 1,
  reminderEnabled: true,
  reminderCooldownHours: 48,
  quietHoursStart: '21:30',
  quietHoursEnd: '07:30',
  branding: {
    academyName: 'Học viện Công nghệ 3T Academy',
    tagline: 'Triết lý đào tạo tử tế & thực chất',
    hotline: '1900 636 809',
    supportEmail: 'academic@3t.edu.vn',
  },
  faqs: DEFAULT_FAQS_UI.map((f) => ({ ...f })),
  syncExistingAssessments: true,
};

type PolicySubTab = 'ACADEMIC' | 'PROCTORING' | 'OPERATIONS' | 'BRANDING_FAQ';

const PROCTORING_VIOLATION_META: Array<{
  key: ProctoringViolationKeyDto;
  title: string;
  detectorTag: string;
  desc: string;
}> = [
  {
    key: 'FACE_MISMATCH',
    title: 'Sai khớp khuôn mặt thí sinh',
    detectorTag: 'ArcFace / eKYC',
    desc: 'Khuôn mặt trong ca thi không trùng khớp với ảnh căn cước/chân dung xác thực đầu giờ.',
  },
  {
    key: 'PHONE_DETECTED',
    title: 'Phát hiện điện thoại / màn hình phụ',
    detectorTag: 'YOLO11 + VLM',
    desc: 'Xuất hiện điện thoại di động hoặc thiết bị thu phát hình ảnh trong vùng quan sát camera.',
  },
  {
    key: 'MULTI_FACE',
    title: 'Xuất hiện từ 2 người trở lên',
    detectorTag: 'MediaPipe / YuNet',
    desc: 'Phát hiện nhiều khuôn mặt cùng xuất hiện trong khung hình phòng thi.',
  },
  {
    key: 'EARPHONE_DETECTED',
    title: 'Đeo tai nghe trong giờ thi',
    detectorTag: 'YOLO11 4-Class',
    desc: 'Phát hiện tai nghe nhét tai (earbuds) hoặc tai nghe chụp tai truyền âm thanh.',
  },
  {
    key: 'BOOK_DETECTED',
    title: 'Mở sách / tài liệu giấy (Cheat-sheet)',
    detectorTag: 'YOLO11 + VLM',
    desc: 'Đặt về 0 điểm nếu kỳ thi cho phép Mở tài liệu (Open-Book Exam).',
  },
  {
    key: 'AUDIO_SPEECH_DETECTED',
    title: 'Tiếng nói chuyện / nhắc bài',
    detectorTag: 'WebAudio VAD',
    desc: 'Phát hiện hội thoại hoặc giọng nói bất thường kéo dài quanh vị trí dự thi.',
  },
  {
    key: 'TAB_HIDDEN',
    title: 'Chuyển sang Tab trình duyệt khác',
    detectorTag: 'Browser Visibility',
    desc: 'Thí sinh rời tab bài thi sang tab tra cứu khác trên trình duyệt.',
  },
  {
    key: 'FULLSCREEN_EXIT',
    title: 'Thoát chế độ Toàn màn hình',
    detectorTag: 'Fullscreen Guard',
    desc: 'Thí sinh nhấn Esc hoặc thu nhỏ cửa sổ toàn màn hình bắt buộc của phòng thi.',
  },
  {
    key: 'NO_FACE',
    title: 'Rời khỏi khung hình / Quay mặt đi lâu',
    detectorTag: 'SolvePnP Pose',
    desc: 'Không thấy khuôn mặt thí sinh hoặc góc quay đầu lệch khỏi màn hình quá ngưỡng an toàn.',
  },
  {
    key: 'WINDOW_FOCUS_LOST',
    title: 'Mất tiêu điểm cửa sổ (Alt+Tab / App nổi)',
    detectorTag: 'Window Blur',
    desc: 'Cửa sổ trình duyệt mất tiêu điểm do mở ứng dụng chồng lên màn hình thi.',
  },
];

const POPULAR_VIETQR_BANKS = [
  'MBBank',
  'VCB',
  'ACB',
  'BIDV',
  'VietinBank',
  'Techcombank',
  'TPBank',
  'VPBank',
  'Sacombank',
];

function hydratePolicyState(
  incoming?: AcademicCompletionPolicyDto | null
): AcademicCompletionPolicyDto & { syncExistingAssessments: boolean } {
  if (!incoming) {
    return {
      ...DEFAULT_POLICY_FORM_STATE,
      proctoringRiskWeights: { ...DEFAULT_PROCTORING_WEIGHTS_UI },
      branding: { ...DEFAULT_POLICY_FORM_STATE.branding },
      faqs: DEFAULT_FAQS_UI.map((f) => ({ ...f })),
    };
  }
  return {
    ...DEFAULT_POLICY_FORM_STATE,
    ...incoming,
    proctoringRiskWeights: {
      ...DEFAULT_PROCTORING_WEIGHTS_UI,
      ...(incoming.proctoringRiskWeights || {}),
    },
    branding: {
      ...DEFAULT_POLICY_FORM_STATE.branding,
      ...(incoming.branding || {}),
    },
    faqs:
      Array.isArray(incoming.faqs) && incoming.faqs.length > 0
        ? incoming.faqs.map((f) => ({ ...f }))
        : DEFAULT_FAQS_UI.map((f) => ({ ...f })),
    syncExistingAssessments: true,
  };
}

interface AdminSystemPolicyPanelProps {
  initialPolicy?: AcademicCompletionPolicyDto | null;
  onPolicySaved?: (savedPolicy: AcademicCompletionPolicyDto) => Promise<void> | void;
}

export const AdminSystemPolicyPanel: React.FC<AdminSystemPolicyPanelProps> = ({
  initialPolicy,
  onPolicySaved,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<PolicySubTab>('ACADEMIC');
  const [form, setForm] = useState(() => hydratePolicyState(initialPolicy));
  const [baselineJson, setBaselineJson] = useState(() =>
    JSON.stringify(hydratePolicyState(initialPolicy))
  );
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!initialPolicy) return;
    const next = hydratePolicyState(initialPolicy);
    setForm(next);
    setBaselineJson(JSON.stringify(next));
  }, [initialPolicy]);

  const isDirty = useMemo(() => JSON.stringify(form) !== baselineJson, [form, baselineJson]);

  const previewQrUrl = useMemo(() => {
    const bank = (form.sepayBankName || 'MBBank').trim();
    const acc = (form.sepayAccountNumber || '0389998888').trim();
    return `https://qr.sepay.vn/img?bank=${encodeURIComponent(bank)}&acc=${encodeURIComponent(acc)}&template=compact&amount=10000&des=${encodeURIComponent('3TDEMO10K')}`;
  }, [form.sepayBankName, form.sepayAccountNumber]);

  const applyProctoringPreset = (preset: 'STANDARD' | 'OPEN_BOOK' | 'STRICT') => {
    if (preset === 'STANDARD') {
      setForm((prev) => ({
        ...prev,
        proctoringFlagRiskThreshold: 60,
        proctoringRiskWeights: { ...DEFAULT_PROCTORING_WEIGHTS_UI },
      }));
    } else if (preset === 'OPEN_BOOK') {
      setForm((prev) => ({
        ...prev,
        proctoringFlagRiskThreshold: 60,
        proctoringRiskWeights: {
          ...DEFAULT_PROCTORING_WEIGHTS_UI,
          BOOK_DETECTED: 0,
          NO_FACE: 10,
        },
      }));
    } else {
      setForm((prev) => ({
        ...prev,
        proctoringFlagRiskThreshold: 50,
        proctoringRiskWeights: {
          FACE_MISMATCH: 60,
          PHONE_DETECTED: 60,
          MULTI_FACE: 50,
          EARPHONE_DETECTED: 50,
          BOOK_DETECTED: 35,
          AUDIO_SPEECH_DETECTED: 25,
          TAB_HIDDEN: 25,
          FULLSCREEN_EXIT: 20,
          NO_FACE: 20,
          WINDOW_FOCUS_LOST: 15,
        },
      }));
    }
  };

  const handleSyncFaqNumbersWithCurrentPolicy = () => {
    const requiredSix = Math.max(
      1,
      Math.min(6, Math.ceil((6 * form.requiredSessionCompletionPct) / 100))
    );
    const videoClause =
      form.minVideoWatchPct > 0
        ? ` (kèm xem tối thiểu ${form.minVideoWatchPct}% thời lượng video bài giảng)`
        : '';
    const certClause = form.autoIssueCertificate
      ? 'hệ thống tự động ký cấp Chứng chỉ tốt nghiệp xác thực chữ ký số HMAC-SHA256 và QR trực tuyến'
      : 'hồ sơ của bạn được chuyển sang danh sách đủ điều kiện để Hội đồng Học viện duyệt cấp Chứng chỉ ký số HMAC-SHA256';

    setForm((prev) => {
      const updatedFaqs = prev.faqs.map((faq) => {
        const qLower = faq.question.toLowerCase();
        if (qLower.includes('điều kiện') && qLower.includes('chứng chỉ')) {
          return {
            ...faq,
            answer: `Mỗi buổi học được đánh dấu hoàn thành khi bạn đạt tối thiểu ${prev.sessionQuizPassPct}% bài Quiz cuối buổi${videoClause}. Khi hoàn thành tối thiểu ${requiredSix}/6 buổi học (${prev.requiredSessionCompletionPct}%) và vượt qua Kỳ thi sát hạch cuối khóa (đạt từ ${prev.finalExamPassPct}%, tối đa ${prev.finalExamMaxAttempts} lượt thi, tuân thủ giám sát AI Proctoring), ${certClause}.`,
          };
        }
        if (qLower.includes('phỏng vấn') && qLower.includes('cv')) {
          return {
            ...faq,
            answer: `Tài khoản mới đăng ký có mặc định ${prev.signupFreeInterviewCredits} lượt phỏng vấn AI. Ngay khi bạn ghi danh thành công một đợt học chính thức, hệ thống cấp ngay +${prev.enrollmentBonusInterviewCredits} lượt Luyện phỏng vấn giọng nói 1-1 hai vòng (mỗi ca hoàn thành trừ ${prev.interviewSessionCreditCost} lượt) và đồng bộ kỹ năng vào Hồ sơ năng lực.`,
          };
        }
        if (qLower.includes('thanh toán') || qLower.includes('vietqr')) {
          return {
            ...faq,
            answer: `Bạn chọn đợt học phù hợp và quét mã VietQR (${prev.sepayBankName} — ${prev.sepayAccountHolder}, mã QR có hiệu lực giữ chỗ ${prev.orderExpirationMinutes} phút). Ngay sau khi SePay xác nhận giao dịch khớp mã đơn, phòng học và +${prev.enrollmentBonusInterviewCredits} lượt phỏng vấn AI được mở khóa tự động.`,
          };
        }
        return faq;
      });
      return { ...prev, faqs: updatedFaqs };
    });

    setNotice({
      type: 'success',
      text: 'Đã tự động cập nhật các con số điểm chuẩn, lượt phỏng vấn AI & VietQR vào nội dung FAQ! Nhấn "Lưu & Áp dụng" để xuất bản.',
    });
  };

  const handleAddFaq = () => {
    setForm((prev) => ({
      ...prev,
      faqs: [
        ...prev.faqs,
        {
          id: `faq-${Date.now()}`,
          question: 'Câu hỏi mới dành cho học viên?',
          answer: 'Nhập câu trả lời chi tiết tại đây...',
        },
      ],
    }));
  };

  const handleUpdateFaq = (index: number, patch: Partial<AcademyFaqItemDto>) => {
    setForm((prev) => ({
      ...prev,
      faqs: prev.faqs.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    }));
  };

  const handleMoveFaq = (index: number, dir: 'UP' | 'DOWN') => {
    const targetIdx = dir === 'UP' ? index - 1 : index + 1;
    setForm((prev) => {
      if (targetIdx < 0 || targetIdx >= prev.faqs.length) return prev;
      const copy = [...prev.faqs];
      const tmp = copy[index]!;
      copy[index] = copy[targetIdx]!;
      copy[targetIdx] = tmp;
      return { ...prev, faqs: copy };
    });
  };

  const handleDeleteFaq = (index: number) => {
    setForm((prev) => {
      if (prev.faqs.length <= 1) return prev;
      return {
        ...prev,
        faqs: prev.faqs.filter((_, idx) => idx !== index),
      };
    });
  };

  const handleSave = async (restoreDefault = false) => {
    setNotice(null);
    setIsSaving(true);
    try {
      const payload = restoreDefault
        ? {
            ...DEFAULT_POLICY_FORM_STATE,
            proctoringRiskWeights: { ...DEFAULT_PROCTORING_WEIGHTS_UI },
            branding: { ...DEFAULT_POLICY_FORM_STATE.branding },
            faqs: DEFAULT_FAQS_UI.map((f) => ({ ...f })),
            syncExistingAssessments: true,
          }
        : form;

      const cleanedFaqs = payload.faqs
        .map((f, i) => ({
          id: f.id?.trim() || `faq-${i + 1}`,
          question: f.question.trim(),
          answer: f.answer.trim(),
        }))
        .filter((f) => f.question.length >= 3 && f.answer.length >= 3);

      const res = await adminApi.updateAcademicPolicy({
        ...payload,
        faqs: cleanedFaqs.length > 0 ? cleanedFaqs : DEFAULT_FAQS_UI,
      });

      const nextHydrated = {
        ...hydratePolicyState(res.policy),
        syncExistingAssessments: payload.syncExistingAssessments,
      };
      setForm(nextHydrated);
      setBaselineJson(JSON.stringify(nextHydrated));
      await onPolicySaved?.(res.policy);

      setNotice({
        type: 'success',
        text: restoreDefault
          ? 'Đã khôi phục toàn bộ Quy chế Đào tạo, AI Proctoring, VietQR, Phỏng vấn AI & FAQ về chuẩn mặc định.'
          : 'Đã lưu cấu hình vận hành và đồng bộ trực tiếp xuống CSDL PostgreSQL & kho tri thức AI Career Advisor.',
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể lưu cấu hình hệ thống lúc này, vui lòng kiểm tra lại dữ liệu nhập.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const subTabs: Array<{
    id: PolicySubTab;
    label: string;
    badge: string;
    icon: React.FC<{ className?: string }>;
  }> = [
    {
      id: 'ACADEMIC',
      label: 'Đào tạo & Đề thi',
      badge: `${form.sessionQuizPassPct}% · ${form.finalExamPassPct}%`,
      icon: GraduationCap,
    },
    {
      id: 'PROCTORING',
      label: 'AI Proctoring',
      badge: `Cờ ${form.proctoringFlagRiskThreshold}đ`,
      icon: ShieldCheck,
    },
    {
      id: 'OPERATIONS',
      label: 'VietQR, Phỏng vấn & Nhắc học',
      badge: `${form.sepayBankName} · +${form.enrollmentBonusInterviewCredits} lượt`,
      icon: CreditCard,
    },
    {
      id: 'BRANDING_FAQ',
      label: 'Thương hiệu & FAQ',
      badge: `${form.faqs.length} câu hỏi`,
      icon: Building2,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Thanh tiêu đề & Nút hành động cố định góc trên */}
      <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#ECFDF5]">
              Quy chế Đào tạo &amp; Cấu hình Vận hành Động
            </h1>
            {isDirty ? (
              <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-bold">
                Có thay đổi chưa lưu
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-[#34D399] text-[11px] font-bold">
                Đang đồng bộ trực tuyến
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8]">
            Mọi điều chỉnh tại đây được lưu vào bảng <code className="font-mono">system_settings</code> và áp dụng tức thì cho toàn bộ Phòng học, Phòng thi AI Proctoring, Cổng VietQR SePay và Cố vấn AI.
          </p>
          {form.updatedAt && (
            <p className="text-[11px] font-mono text-[#64748B] dark:text-[#6EE7B7]/70">
              Cập nhật gần nhất: {new Date(form.updatedAt).toLocaleString('vi-VN')}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSave(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] hover:border-[#10B981] text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[#10B981]" />
            <span>Khôi phục mặc định</span>
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSave(false)}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer disabled:opacity-50 shadow-xs"
          >
            {isSaving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            <span>Lưu &amp; Áp dụng Cấu hình</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-4 rounded-xl text-xs font-bold flex items-center gap-2.5 border ${
            notice.type === 'success'
              ? 'bg-[#D1FAE5] dark:bg-[#065F46]/40 border-[#10B981] text-[#065F46] dark:text-[#34D399]'
              : 'bg-rose-500/10 border-rose-500/40 text-rose-600 dark:text-rose-300'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Thanh chuyển 4 Phân hệ cấu hình */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
        {subTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id)}
              className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                active
                  ? 'bg-[#10B981]/12 dark:bg-[#10B981]/20 border-[#10B981] shadow-2xs'
                  : 'bg-white dark:bg-[#111A15] border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981]/60'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    active
                      ? 'bg-[#10B981] text-white'
                      : 'bg-[#F7FBF9] dark:bg-[#090F0C] text-[#059669] dark:text-[#34D399]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5] truncate">
                    {tab.label}
                  </div>
                  <div className="text-[11px] font-mono text-[#475569] dark:text-[#94A3B8] truncate">
                    {tab.badge}
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* =====================================================================
          PHÂN HỆ 1: ĐÀO TẠO, NGƯỠNG ĐẠT & THÔNG SỐ ĐỀ THI / LỚP HỌC MẶC ĐỊNH
         ===================================================================== */}
      {activeSubTab === 'ACADEMIC' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Khối 1A: Hoàn thành buổi học & Mở khóa thi */}
            <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center">
                  <BookOpen className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold">
                    1. Điều kiện Hoàn thành Buổi học &amp; Mở khóa Thi
                  </h2>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    Kiểm soát chuẩn đầu ra từng buổi học trước khi cho phép dự thi tốt nghiệp
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-xs font-bold">
                      Điểm chuẩn vượt bài Quiz mỗi buổi học (%)
                    </label>
                    <span className="font-mono text-sm font-bold text-[#10B981]">
                      {form.sessionQuizPassPct}% ({(form.sessionQuizPassPct / 10).toFixed(1)}/10)
                    </span>
                  </div>
                  <input
                    type="range"
                    min={40}
                    max={100}
                    step={5}
                    value={form.sessionQuizPassPct}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        sessionQuizPassPct: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#10B981] cursor-pointer"
                  />
                  <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
                    Học viên đạt từ mức này trở lên ở Quiz cuối buổi sẽ được đánh dấu hoàn thành buổi học.
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-xs font-bold">
                      Thời lượng xem Video tối thiểu trước khi nộp Quiz (%)
                    </label>
                    <span className="font-mono text-sm font-bold text-[#10B981]">
                      {form.minVideoWatchPct === 0
                        ? '0% (Không bắt buộc)'
                        : `${form.minVideoWatchPct}% thời lượng`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={95}
                    step={5}
                    value={form.minVideoWatchPct}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        minVideoWatchPct: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#10B981] cursor-pointer"
                  />
                  <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
                    Đặt 0% nếu cho phép học viên làm Quiz ngay; tăng lên (VD 70%–80%) nếu bắt buộc xem đủ bài giảng.
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-xs font-bold">
                      Tỷ lệ số buổi bắt buộc hoàn thành để mở thi cuối khóa (%)
                    </label>
                    <span className="font-mono text-sm font-bold text-[#10B981]">
                      {form.requiredSessionCompletionPct}% (
                      {Math.max(1, Math.ceil((6 * form.requiredSessionCompletionPct) / 100))}/6 buổi)
                    </span>
                  </div>
                  <input
                    type="range"
                    min={50}
                    max={100}
                    step={5}
                    value={form.requiredSessionCompletionPct}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        requiredSessionCompletionPct: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#10B981] cursor-pointer"
                  />
                  <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
                    Mặc định 100% yêu cầu đủ 6/6 buổi; giảm xuống 80% (5/6 buổi) nếu cho phép vắng có phép 1 buổi.
                  </p>
                </div>
              </div>
            </div>

            {/* Khối 1B: Sát hạch cuối khóa & Chính sách Cấp Bằng */}
            <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center">
                  <GraduationCap className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold">
                    2. Ngưỡng Sát hạch Tốt nghiệp &amp; Cấp Chứng chỉ Số
                  </h2>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    Chuẩn đầu ra trước khi ký số Chứng chỉ HMAC-SHA256 lên sổ cái công khai
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label className="text-xs font-bold">
                      Điểm chuẩn đạt Kỳ thi Sát hạch Tốt nghiệp (%)
                    </label>
                    <span className="font-mono text-sm font-bold text-[#10B981]">
                      {form.finalExamPassPct}% ({(form.finalExamPassPct / 10).toFixed(1)}/10)
                    </span>
                  </div>
                  <input
                    type="range"
                    min={40}
                    max={100}
                    step={5}
                    value={form.finalExamPassPct}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        finalExamPassPct: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-[#10B981] cursor-pointer"
                  />
                </div>

                <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-3">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.autoIssueCertificate}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          autoIssueCertificate: e.target.checked,
                        }))
                      }
                      className="mt-0.5 accent-[#10B981] w-4 h-4 cursor-pointer"
                    />
                    <span className="text-xs leading-relaxed">
                      <strong className="block text-[#0F172A] dark:text-white">
                        Tự động ký cấp Chứng chỉ HMAC-SHA256 ngay khi thi đạt &amp; sạch vi phạm
                      </strong>
                      <span className="text-[#475569] dark:text-[#94A3B8]">
                        Khi tắt, học viên thi đậu vẫn hoàn tất khóa học nhưng chờ Admin duyệt cấp bằng thủ công tại mục Học phí &amp; Chứng chỉ.
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-3 cursor-pointer pt-2.5 border-t border-[#E2ECE7] dark:border-[#1E2D24]">
                    <input
                      type="checkbox"
                      checked={form.syncExistingAssessments}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          syncExistingAssessments: e.target.checked,
                        }))
                      }
                      className="mt-0.5 accent-[#10B981] w-4 h-4 cursor-pointer"
                    />
                    <span className="text-xs leading-relaxed">
                      <strong className="block text-[#0F172A] dark:text-white">
                        Đồng bộ áp dụng ngay cho toàn bộ các đợt học &amp; đề thi hiện hành
                      </strong>
                      <span className="text-[#475569] dark:text-[#94A3B8]">
                        Tự động cập nhật <code className="font-mono">pass_score_pct</code>, <code className="font-mono">duration_minutes</code> và <code className="font-mono">max_attempts</code> trên các bài Quiz &amp; Kỳ thi đang mở.
                      </span>
                    </span>
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* Khối 1C: Thông số Mặc định cho Đề kiểm tra & Mở lớp khai giảng */}
          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
            <div>
              <h2 className="text-base font-bold">
                3. Thông số Khởi tạo Mặc định cho Đề kiểm tra &amp; Đợt khai giảng mới
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                Áp dụng tự động khi Admin mở lớp mới hoặc khi Giảng viên khởi tạo đề Quiz bằng AI
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5">
                <label className="text-xs font-bold block">Thời lượng Quiz buổi (phút)</label>
                <input
                  type="number"
                  min={5}
                  max={120}
                  value={form.defaultSessionQuizDurationMinutes}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      defaultSessionQuizDurationMinutes: Math.max(
                        5,
                        Math.min(120, Number(e.target.value) || 15)
                      ),
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                />
                <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">Mặc định: 15 phút</p>
              </div>

              <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5">
                <label className="text-xs font-bold block">Số lượt làm Quiz buổi tối đa</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={form.defaultSessionQuizMaxAttempts}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      defaultSessionQuizMaxAttempts: Math.max(
                        1,
                        Math.min(20, Number(e.target.value) || 5)
                      ),
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                />
                <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">Mặc định: 5 lượt</p>
              </div>

              <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5">
                <label className="text-xs font-bold block">Thời lượng Thi cuối khóa (phút)</label>
                <input
                  type="number"
                  min={15}
                  max={180}
                  value={form.defaultFinalExamDurationMinutes}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      defaultFinalExamDurationMinutes: Math.max(
                        15,
                        Math.min(180, Number(e.target.value) || 45)
                      ),
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                />
                <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">Mặc định: 45 phút</p>
              </div>

              <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5">
                <label className="text-xs font-bold block">Số lượt Thi cuối khóa tối đa</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={form.finalExamMaxAttempts}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      finalExamMaxAttempts: Math.max(
                        1,
                        Math.min(10, Number(e.target.value) || 3)
                      ),
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                />
                <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">Mặc định: 3 lượt</p>
              </div>

              <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5">
                <label className="text-xs font-bold block">Sĩ số lớp tối đa mặc định</label>
                <input
                  type="number"
                  min={5}
                  max={500}
                  value={form.defaultCohortMaxSeats}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      defaultCohortMaxSeats: Math.max(
                        5,
                        Math.min(500, Number(e.target.value) || 35)
                      ),
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                />
                <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">Mặc định: 35 HV/lớp</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          PHÂN HỆ 2: MA TRẬN TRỌNG SỐ RỦI RO AI PROCTORING (10 HÀNH VI VI PHẠM)
         ===================================================================== */}
      {activeSubTab === 'PROCTORING' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold">
                    Ngưỡng Gắn Cờ Hậu Kiểm &amp; Chế Độ Giám Sát Mẫu (Presets)
                  </h2>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    Khi tổng điểm rủi ro cộng dồn của ca thi chạm ngưỡng này, bài thi tự động chuyển sang trạng thái <code className="font-mono">FLAGGED</code> để Giảng viên xem lại ảnh bằng chứng. Đặt trọng số <code className="font-mono">0đ</code> để cho phép hành vi đó (ví dụ: Thi mở tài liệu).
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => applyProctoringPreset('STANDARD')}
                  className="px-3 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] hover:border-[#10B981] text-xs font-bold cursor-pointer"
                >
                  Tiêu chuẩn (60đ)
                </button>
                <button
                  type="button"
                  onClick={() => applyProctoringPreset('OPEN_BOOK')}
                  className="px-3 py-2 rounded-xl border border-[#10B981]/50 bg-[#D1FAE5]/40 dark:bg-emerald-950/50 text-[#065F46] dark:text-[#34D399] hover:border-[#10B981] text-xs font-bold cursor-pointer"
                >
                  Thi Mở Tài Liệu (Sách = 0đ)
                </button>
                <button
                  type="button"
                  onClick={() => applyProctoringPreset('STRICT')}
                  className="px-3 py-2 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:border-rose-500 text-xs font-bold cursor-pointer"
                >
                  Sát hạch Nghiêm ngặt (50đ)
                </button>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold">
                    Ngưỡng tổng điểm rủi ro tự động gắn cờ Hậu kiểm (FLAGGED)
                  </label>
                  <span className="font-mono text-sm font-bold text-[#10B981]">
                    {form.proctoringFlagRiskThreshold} điểm
                  </span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={200}
                  step={5}
                  value={form.proctoringFlagRiskThreshold}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      proctoringFlagRiskThreshold: Number(e.target.value),
                    }))
                  }
                  className="w-full accent-[#10B981] cursor-pointer"
                />
              </div>
              <input
                type="number"
                min={20}
                max={200}
                step={5}
                value={form.proctoringFlagRiskThreshold}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    proctoringFlagRiskThreshold: Math.max(
                      20,
                      Math.min(200, Number(e.target.value) || 60)
                    ),
                  }))
                }
                className="w-28 px-3 py-2 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-sm font-bold text-center"
              />
            </div>

            {/* Lưới 10 hành vi vi phạm */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {PROCTORING_VIOLATION_META.map((item) => {
                const weight = form.proctoringRiskWeights[item.key] ?? 0;
                const strikesToFlag =
                  weight > 0 ? Math.ceil(form.proctoringFlagRiskThreshold / weight) : 0;

                return (
                  <div
                    key={item.key}
                    className={`p-4 rounded-xl border space-y-2.5 transition-colors ${
                      weight === 0
                        ? 'bg-emerald-500/5 border-emerald-500/30'
                        : weight >= form.proctoringFlagRiskThreshold
                          ? 'bg-rose-500/5 border-rose-500/30'
                          : 'bg-[#F7FBF9] dark:bg-[#090F0C] border-[#E2ECE7] dark:border-[#1E2D24]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs sm:text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                            {item.title}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-[10px] font-mono font-semibold text-[#475569] dark:text-[#94A3B8]">
                            {item.detectorTag}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#475569] dark:text-[#94A3B8] mt-0.5">
                          {item.desc}
                        </p>
                      </div>

                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-bold shrink-0 ${
                          weight === 0
                            ? 'bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-[#34D399]'
                            : weight >= form.proctoringFlagRiskThreshold
                              ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {weight === 0
                          ? 'Cho phép (0đ)'
                          : strikesToFlag <= 1
                            ? `+${weight}đ · Gắn cờ ngay`
                            : `+${weight}đ · ${strikesToFlag} lần gắn cờ`}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={weight}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            proctoringRiskWeights: {
                              ...prev.proctoringRiskWeights,
                              [item.key]: Number(e.target.value),
                            },
                          }))
                        }
                        className="flex-1 accent-[#10B981] cursor-pointer"
                      />
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={weight}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            proctoringRiskWeights: {
                              ...prev.proctoringRiskWeights,
                              [item.key]: Math.max(
                                0,
                                Math.min(100, Number(e.target.value) || 0)
                              ),
                            },
                          }))
                        }
                        className="w-16 px-2 py-1 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold text-center"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          PHÂN HỆ 3: VIETQR SEPAY, CHÍNH SÁCH PHỎNG VẤN AI & NHẮC HỌC TỰ ĐỘNG
         ===================================================================== */}
      {activeSubTab === 'OPERATIONS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Cột trái (7/12): VietQR SePay + Live QR Preview */}
          <div className="lg:col-span-7 bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center">
                <QrCode className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-bold">
                  Cổng Thanh toán Học phí VietQR SePay &amp; Thời hạn Đơn
                </h2>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                  Tài khoản thụ hưởng sinh mã QR tự động khi học viên đăng ký lớp học mới
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-start">
              <div className="sm:col-span-7 space-y-3.5">
                <div>
                  <label className="block text-xs font-bold mb-1">
                    Mã Ngân hàng thụ hưởng (Chuẩn VietQR / SePay)
                  </label>
                  <input
                    type="text"
                    list="vietqr-banks-list"
                    value={form.sepayBankName}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, sepayBankName: e.target.value }))
                    }
                    placeholder="VD: MBBank, VCB, ACB..."
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm font-mono font-bold"
                  />
                  <datalist id="vietqr-banks-list">
                    {POPULAR_VIETQR_BANKS.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-bold mb-1">Số tài khoản nhận học phí</label>
                  <input
                    type="text"
                    value={form.sepayAccountNumber}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, sepayAccountNumber: e.target.value }))
                    }
                    placeholder="VD: 0389998888"
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm font-mono font-bold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold mb-1">
                    Tên chủ tài khoản hiển thị đối chiếu
                  </label>
                  <input
                    type="text"
                    value={form.sepayAccountHolder}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, sepayAccountHolder: e.target.value }))
                    }
                    placeholder="VD: HOC VIEN CONG NGHE 3T"
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm font-mono uppercase"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold">
                      Thời hạn hiệu lực mã QR giữ chỗ đơn hàng (phút)
                    </label>
                    <span className="font-mono text-xs font-bold text-[#10B981]">
                      {form.orderExpirationMinutes} phút
                    </span>
                  </div>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    value={form.orderExpirationMinutes}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        orderExpirationMinutes: Math.max(
                          5,
                          Math.min(1440, Number(e.target.value) || 15)
                        ),
                      }))
                    }
                    className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm font-mono font-bold"
                  />
                </div>
              </div>

              {/* Khung xem trước mã VietQR trực tiếp */}
              <div className="sm:col-span-5 p-4 rounded-2xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#10B981]/40 flex flex-col items-center text-center space-y-2.5">
                <span className="text-[11px] font-bold text-[#059669] dark:text-[#34D399]">
                  Xem trước mã VietQR (Mẫu 10.000đ)
                </span>
                <div className="bg-white p-2.5 rounded-xl border border-[#E2ECE7] shadow-2xs">
                  <img
                    src={previewQrUrl}
                    alt="Xem trước VietQR SePay"
                    className="w-40 h-40 object-contain"
                  />
                </div>
                <div className="space-y-0.5 text-[11px]">
                  <div className="font-mono font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                    {form.sepayBankName || '—'} · {form.sepayAccountNumber || '—'}
                  </div>
                  <div className="text-[#475569] dark:text-[#94A3B8] truncate max-w-[200px]">
                    {form.sepayAccountHolder || '—'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Cột phải (5/12): Lượt Phỏng vấn AI + AI Nhắc học tự động */}
          <div className="lg:col-span-5 space-y-6">
            {/* Khối Phỏng vấn AI */}
            <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center">
                  <Mic className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold">Chính sách Lượt Phỏng vấn 1-1 cùng AI</h2>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    Điều chỉnh số lượt cấp miễn phí, thưởng ghi danh và chi phí mỗi phiên
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1">
                  <label className="text-[11px] font-bold block">Tặng đăng ký mới</label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={form.signupFreeInterviewCredits}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        signupFreeInterviewCredits: Math.max(
                          0,
                          Math.min(50, Number(e.target.value) || 0)
                        ),
                      }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-sm font-bold"
                  />
                  <span className="text-[10px] text-[#475569] dark:text-[#94A3B8] block">
                    lượt miễn phí
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1">
                  <label className="text-[11px] font-bold block">Thưởng mua khóa</label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={form.enrollmentBonusInterviewCredits}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        enrollmentBonusInterviewCredits: Math.max(
                          0,
                          Math.min(50, Number(e.target.value) || 0)
                        ),
                      }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-sm font-bold text-[#10B981]"
                  />
                  <span className="text-[10px] text-[#475569] dark:text-[#94A3B8] block">
                    +lượt / đợt học
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1">
                  <label className="text-[11px] font-bold block">Phí mỗi ca hoàn tất</label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={form.interviewSessionCreditCost}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        interviewSessionCreditCost: Math.max(
                          0,
                          Math.min(10, Number(e.target.value) || 0)
                        ),
                      }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-sm font-bold"
                  />
                  <span className="text-[10px] text-[#475569] dark:text-[#94A3B8] block">
                    0 = miễn phí
                  </span>
                </div>
              </div>
            </div>

            {/* Khối AI Nhắc học tự động */}
            <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center">
                    <BellRing className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-base font-bold">Vận hành AI Nhắc học Tự động</h2>
                    <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                      Chuông Web &amp; Email nhắc lịch học, video xem dở (UTC+7)
                    </p>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.reminderEnabled}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, reminderEnabled: e.target.checked }))
                    }
                    className="accent-[#10B981] w-4 h-4 cursor-pointer"
                  />
                  <span className="text-xs font-bold text-[#059669] dark:text-[#34D399]">
                    {form.reminderEnabled ? 'Đang bật' : 'Tạm tắt'}
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1">
                  <label className="text-[11px] font-bold block">Giãn cách nhắc (giờ)</label>
                  <input
                    type="number"
                    min={1}
                    max={336}
                    value={form.reminderCooldownHours}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        reminderCooldownHours: Math.max(
                          1,
                          Math.min(336, Number(e.target.value) || 48)
                        ),
                      }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                  />
                </div>

                <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1">
                  <label className="text-[11px] font-bold block">Giờ nghỉ tối (Từ)</label>
                  <input
                    type="time"
                    value={form.quietHoursStart}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, quietHoursStart: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                  />
                </div>

                <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1">
                  <label className="text-[11px] font-bold block">Giờ nghỉ sáng (Đến)</label>
                  <input
                    type="time"
                    value={form.quietHoursEnd}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, quietHoursEnd: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E2ECE7] dark:border-[#1E2D24] bg-white dark:bg-[#111A15] font-mono text-xs font-bold"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          PHÂN HỆ 4: THƯƠNG HIỆU HỌC VIỆN & BỘ CÂU HỎI FAQ (ĐỒNG BỘ RAG CỐ VẤN AI)
         ===================================================================== */}
      {activeSubTab === 'BRANDING_FAQ' && (
        <div className="space-y-6">
          {/* Thông tin thương hiệu & Liên hệ */}
          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center">
                <Building2 className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-bold">
                  Định danh Thương hiệu Học viện &amp; Kênh Hỗ trợ Học vụ
                </h2>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                  Hiển thị trên trang Giới thiệu Học viện (/about), Email nhắc học và tri thức phản hồi của Cố vấn AI
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-bold mb-1">Tên chính thức Học viện</label>
                <input
                  type="text"
                  value={form.branding.academyName}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      branding: { ...prev.branding, academyName: e.target.value },
                    }))
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm font-semibold"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Khẩu hiệu đào tạo (Tagline)</label>
                <input
                  type="text"
                  value={form.branding.tagline}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      branding: { ...prev.branding, tagline: e.target.value },
                    }))
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Hotline tư vấn tuyển sinh</label>
                <input
                  type="text"
                  value={form.branding.hotline}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      branding: { ...prev.branding, hotline: e.target.value },
                    }))
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm font-mono font-bold"
                />
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">Email Phòng Học vụ</label>
                <input
                  type="email"
                  value={form.branding.supportEmail}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      branding: { ...prev.branding, supportEmail: e.target.value },
                    }))
                  }
                  className="w-full px-3.5 py-2 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] bg-[#F7FBF9] dark:bg-[#090F0C] text-sm font-mono"
                />
              </div>
            </div>
          </div>

          {/* Quản trị bộ câu hỏi thường gặp FAQ */}
          <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#D1FAE5] dark:bg-emerald-950 text-[#059669] dark:text-[#34D399] flex items-center justify-center shrink-0">
                  <HelpCircle className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold">
                    Câu hỏi thường gặp công khai ({form.faqs.length} mục · Đồng bộ Vector RAG 1024-dim)
                  </h2>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    Khi bấm Lưu, toàn bộ câu hỏi tại đây tự động hiển thị trên trang <code className="font-mono">/about</code> và được tái nhúng vào kho tri thức <code className="font-mono">PUBLIC FAQ</code> của Cố vấn Nghề nghiệp AI.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleSyncFaqNumbersWithCurrentPolicy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#10B981]/60 bg-[#D1FAE5]/40 dark:bg-emerald-950/50 text-[#065F46] dark:text-[#34D399] hover:border-[#10B981] text-xs font-bold cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Đồng bộ số liệu FAQ theo Quy chế hiện tại</span>
                </button>
                <button
                  type="button"
                  onClick={handleAddFaq}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Thêm câu hỏi</span>
                </button>
              </div>
            </div>

            <div className="space-y-3.5">
              {form.faqs.map((faq, idx) => (
                <div
                  key={faq.id || idx}
                  className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2 py-0.5 rounded bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-[#34D399] text-[11px] font-mono font-bold">
                      FAQ #{idx + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveFaq(idx, 'UP')}
                        title="Đẩy câu hỏi lên"
                        className="p-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] disabled:opacity-40 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === form.faqs.length - 1}
                        onClick={() => handleMoveFaq(idx, 'DOWN')}
                        title="Hạ câu hỏi xuống"
                        className="p-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] disabled:opacity-40 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={form.faqs.length <= 1}
                        onClick={() => handleDeleteFaq(idx)}
                        title="Xóa câu hỏi này"
                        className="p-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-rose-500 text-rose-500 disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <input
                    type="text"
                    value={faq.question}
                    onChange={(e) => handleUpdateFaq(idx, { question: e.target.value })}
                    placeholder="Nhập câu hỏi thường gặp..."
                    className="w-full px-3.5 py-2 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs sm:text-sm font-bold"
                  />

                  <textarea
                    rows={3}
                    value={faq.answer}
                    onChange={(e) => handleUpdateFaq(idx, { answer: e.target.value })}
                    placeholder="Nhập nội dung giải đáp chi tiết..."
                    className="w-full px-3.5 py-2 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs sm:text-sm leading-relaxed"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
