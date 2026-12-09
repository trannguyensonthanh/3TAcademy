/**
 * ============================================================================
 * TỆP: apps/api/src/config/academicPolicy.ts
 * VAI TRÒ:
 *   - Quản lý tập trung toàn bộ Quy chế Đào tạo & Cấu hình Vận hành Động (Nhóm 1)
 *     lưu trữ trên bảng `system_settings` (PostgreSQL) với bộ nhớ đệm TTL 5 giây:
 *     1. Ngưỡng hoàn thành buổi học, mở khóa thi cuối khóa, cấp chứng chỉ & thông số mặc định đề thi/lớp học.
 *     2. Trọng số rủi ro chi tiết cho từng hành vi vi phạm AI Proctoring (`0..100`, `0` = cho phép như Thi mở tài liệu).
 *     3. Cấu hình tài khoản ngân hàng VietQR SePay & thời hạn hết hạn mã QR đơn hàng.
 *     4. Chính sách cấp/khấu trừ lượt Phỏng vấn thử 1-1 cùng AI.
 *     5. Cấu hình vận hành AI Nhắc học tự động (Bật/Tắt, chu kỳ giãn cách Cooldown, khung giờ yên tĩnh ban đêm).
 *     6. Thông tin Thương hiệu Học viện & Quản trị danh sách Câu hỏi thường gặp (`ACADEMY_FAQS`),
 *        tự động đồng bộ sang kho vector `knowledge_chunks` (`PUBLIC` / `FAQ`) cho AI Career Advisor.
 * ============================================================================
 */
import crypto from 'node:crypto';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../db/index.js';
import { assessments, knowledgeChunks, systemSettings } from '../db/schema/index.js';
import { computeSemanticEmbedding1024 } from '../db/seedHelpers.js';
import { env } from './env.js';

export const ACADEMIC_POLICY_SETTING_KEY = 'academic_completion_policy';
export const ACADEMY_FAQS_SETTING_KEY = 'ACADEMY_FAQS';
export const ACADEMY_BRANDING_SETTING_KEY = 'academy_branding';

export type ProctoringViolationKey =
  | 'FACE_MISMATCH'
  | 'PHONE_DETECTED'
  | 'MULTI_FACE'
  | 'EARPHONE_DETECTED'
  | 'BOOK_DETECTED'
  | 'AUDIO_SPEECH_DETECTED'
  | 'TAB_HIDDEN'
  | 'FULLSCREEN_EXIT'
  | 'NO_FACE'
  | 'WINDOW_FOCUS_LOST';

export type ProctoringRiskWeights = Record<ProctoringViolationKey, number>;

export interface AcademyBrandingConfig {
  academyName: string;
  tagline: string;
  hotline: string;
  supportEmail: string;
}

export interface AcademyFaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface AcademicCompletionPolicy {
  // --- 1. Quy chế Đào tạo, Đề thi & Mở lớp mặc định ---
  /** Điểm chuẩn vượt bài Quiz cuối mỗi buổi học (%) — mặc định 70% */
  sessionQuizPassPct: number;
  /** Thời lượng xem Video tối thiểu của buổi học trước khi nộp Quiz (%) — mặc định 0% */
  minVideoWatchPct: number;
  /** Tỷ lệ số buổi học tối thiểu phải hoàn thành để mở khóa Kỳ thi Cuối khóa (%) — mặc định 100% */
  requiredSessionCompletionPct: number;
  /** Điểm chuẩn đạt Kỳ thi Sát hạch Tốt nghiệp cuối khóa (%) — mặc định 70% */
  finalExamPassPct: number;
  /** Số lượt làm bài tối đa cho Kỳ thi Cuối khóa — mặc định 3 lượt */
  finalExamMaxAttempts: number;
  /** Tự động ký cấp Chứng chỉ HMAC-SHA256 ngay khi thi đạt & sạch vi phạm (`true`) hoặc duyệt tay (`false`) */
  autoIssueCertificate: boolean;
  /** Thời lượng làm bài mặc định cho Quiz cuối buổi (phút) — mặc định 15 phút */
  defaultSessionQuizDurationMinutes: number;
  /** Số lượt làm lại tối đa mặc định cho Quiz cuối buổi — mặc định 5 lượt */
  defaultSessionQuizMaxAttempts: number;
  /** Thời lượng làm bài mặc định cho Kỳ thi Cuối khóa (phút) — mặc định 45 phút */
  defaultFinalExamDurationMinutes: number;
  /** Chỉ tiêu sĩ số tối đa mặc định khi tạo đợt khai giảng mới — mặc định 35 học viên */
  defaultCohortMaxSeats: number;

  // --- 2. Giám sát Thi AI Proctoring ---
  /** Ngưỡng điểm rủi ro tích lũy AI Proctoring tự động gắn cờ hậu kiểm (`FLAGGED`) — mặc định 60 điểm */
  proctoringFlagRiskThreshold: number;
  /** Bảng trọng số điểm rủi ro cho 10 hành vi vi phạm chuẩn hóa (`0` = cho phép / không cộng điểm rủi ro) */
  proctoringRiskWeights: ProctoringRiskWeights;

  // --- 3. Thanh toán Học phí VietQR SePay & Đơn hàng ---
  /** Mã/Tên ngân hàng thụ hưởng VietQR SePay (VD: `MBBank`, `VCB`, `ACB`...) */
  sepayBankName: string;
  /** Số tài khoản ngân hàng thụ hưởng nhận học phí */
  sepayAccountNumber: string;
  /** Tên chủ tài khoản hiển thị đối chiếu */
  sepayAccountHolder: string;
  /** Thời gian hiệu lực mã QR đơn hàng chờ thanh toán (phút) — mặc định 15 phút */
  orderExpirationMinutes: number;

  // --- 4. Chính sách Lượt Phỏng vấn thử 1-1 cùng AI ---
  /** Số lượt phỏng vấn AI miễn phí tặng ngay khi tạo tài khoản mới — mặc định 0 lượt */
  signupFreeInterviewCredits: number;
  /** Số lượt phỏng vấn AI cộng thưởng khi ghi danh khóa học thành công — mặc định 4 lượt */
  enrollmentBonusInterviewCredits: number;
  /** Chi phí khấu trừ cho mỗi ca hoàn thành phỏng vấn 1-1 cùng AI — mặc định 1 lượt (`0` = miễn phí không trừ) */
  interviewSessionCreditCost: number;

  // --- 5. Vận hành AI Nhắc học Tự động (Study Reminder) ---
  /** Bật/tắt quét tự động gửi thông báo & email nhắc học tập — mặc định `true` */
  reminderEnabled: boolean;
  /** Thời gian giãn cách tối thiểu giữa 2 lần nhắc tự động cho cùng học viên (giờ) — mặc định 48 giờ */
  reminderCooldownHours: number;
  /** Giờ bắt đầu khung yên tĩnh ban đêm theo giờ Việt Nam (`HH:MM`) — mặc định `'21:30'` */
  quietHoursStart: string;
  /** Giờ kết thúc khung yên tĩnh buổi sáng theo giờ Việt Nam (`HH:MM`) — mặc định `'07:30'` */
  quietHoursEnd: string;

  // --- 6. Thương hiệu Học viện & Câu hỏi thường gặp (FAQ) ---
  branding: AcademyBrandingConfig;
  faqs: AcademyFaqItem[];

  /** Thời điểm cập nhật gần nhất */
  updatedAt?: string;
}

export const DEFAULT_PROCTORING_RISK_WEIGHTS: ProctoringRiskWeights = {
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

export const DEFAULT_ACADEMY_BRANDING: AcademyBrandingConfig = {
  academyName: 'Học viện Công nghệ 3T Academy',
  tagline: 'Triết lý đào tạo tử tế & thực chất',
  hotline: '1900 636 809',
  supportEmail: 'academic@3t.edu.vn',
};

export const DEFAULT_ACADEMY_FAQS: AcademyFaqItem[] = [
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

export const DEFAULT_ACADEMIC_COMPLETION_POLICY: AcademicCompletionPolicy = {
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
  proctoringRiskWeights: { ...DEFAULT_PROCTORING_RISK_WEIGHTS },
  sepayBankName: env.SEPAY_BANK_NAME || 'MBBank',
  sepayAccountNumber: env.SEPAY_ACCOUNT_NUMBER || '0389998888',
  sepayAccountHolder: env.SEPAY_ACCOUNT_HOLDER || 'HOC VIEN CONG NGHE 3T',
  orderExpirationMinutes: 15,
  signupFreeInterviewCredits: 0,
  enrollmentBonusInterviewCredits: 4,
  interviewSessionCreditCost: 1,
  reminderEnabled: true,
  reminderCooldownHours: 48,
  quietHoursStart: '21:30',
  quietHoursEnd: '07:30',
  branding: { ...DEFAULT_ACADEMY_BRANDING },
  faqs: DEFAULT_ACADEMY_FAQS.map((item) => ({ ...item })),
};

let cachedPolicy: AcademicCompletionPolicy | null = null;
let cachedAtMs = 0;
const POLICY_CACHE_TTL_MS = 5_000;

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function cleanString(val: unknown, fallback: string, maxLen = 160): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : fallback;
}

function sanitizeHhMm(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (!m) return fallback;
  return `${m[1]!.padStart(2, '0')}:${m[2]!}`;
}

export function sanitizeProctoringRiskWeights(
  raw: unknown,
  base: ProctoringRiskWeights = DEFAULT_PROCTORING_RISK_WEIGHTS
): ProctoringRiskWeights {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const keys: ProctoringViolationKey[] = [
    'FACE_MISMATCH',
    'PHONE_DETECTED',
    'MULTI_FACE',
    'EARPHONE_DETECTED',
    'BOOK_DETECTED',
    'AUDIO_SPEECH_DETECTED',
    'TAB_HIDDEN',
    'FULLSCREEN_EXIT',
    'NO_FACE',
    'WINDOW_FOCUS_LOST',
  ];
  const out = { ...base };
  for (const key of keys) {
    out[key] = clampInt(src[key], base[key], 0, 100);
  }
  return out;
}

export function sanitizeAcademyBranding(
  raw: unknown,
  base: AcademyBrandingConfig = DEFAULT_ACADEMY_BRANDING
): AcademyBrandingConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    academyName: cleanString(src.academyName, base.academyName, 120),
    tagline: cleanString(src.tagline, base.tagline, 200),
    hotline: cleanString(src.hotline, base.hotline, 50),
    supportEmail: cleanString(src.supportEmail, base.supportEmail, 120),
  };
}

export function sanitizeAcademyFaqs(
  raw: unknown,
  base: AcademyFaqItem[] = DEFAULT_ACADEMY_FAQS
): AcademyFaqItem[] {
  if (!Array.isArray(raw)) {
    return base.map((f) => ({ ...f }));
  }
  const cleaned: AcademyFaqItem[] = [];
  for (let i = 0; i < raw.length && cleaned.length < 30; i++) {
    const item = raw[i] as Record<string, unknown> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const question = typeof item.question === 'string' ? item.question.trim().slice(0, 400) : '';
    const answer = typeof item.answer === 'string' ? item.answer.trim().slice(0, 2000) : '';
    if (!question || !answer) continue;
    const id =
      typeof item.id === 'string' && item.id.trim().length > 0
        ? item.id.trim().slice(0, 64)
        : `faq-${i + 1}`;
    cleaned.push({ id, question, answer });
  }
  return cleaned.length > 0 ? cleaned : base.map((f) => ({ ...f }));
}

export function sanitizeAcademicPolicy(
  raw: Partial<AcademicCompletionPolicy> | Record<string, unknown> | null | undefined,
  base: AcademicCompletionPolicy = DEFAULT_ACADEMIC_COMPLETION_POLICY
): AcademicCompletionPolicy {
  const src = (raw || {}) as Record<string, unknown>;
  return {
    sessionQuizPassPct: clampInt(src.sessionQuizPassPct, base.sessionQuizPassPct, 40, 100),
    minVideoWatchPct: clampInt(src.minVideoWatchPct, base.minVideoWatchPct, 0, 100),
    requiredSessionCompletionPct: clampInt(
      src.requiredSessionCompletionPct,
      base.requiredSessionCompletionPct,
      50,
      100
    ),
    finalExamPassPct: clampInt(src.finalExamPassPct, base.finalExamPassPct, 40, 100),
    finalExamMaxAttempts: clampInt(src.finalExamMaxAttempts, base.finalExamMaxAttempts, 1, 10),
    autoIssueCertificate:
      typeof src.autoIssueCertificate === 'boolean'
        ? src.autoIssueCertificate
        : base.autoIssueCertificate,
    defaultSessionQuizDurationMinutes: clampInt(
      src.defaultSessionQuizDurationMinutes,
      base.defaultSessionQuizDurationMinutes,
      5,
      120
    ),
    defaultSessionQuizMaxAttempts: clampInt(
      src.defaultSessionQuizMaxAttempts,
      base.defaultSessionQuizMaxAttempts,
      1,
      20
    ),
    defaultFinalExamDurationMinutes: clampInt(
      src.defaultFinalExamDurationMinutes,
      base.defaultFinalExamDurationMinutes,
      15,
      180
    ),
    defaultCohortMaxSeats: clampInt(
      src.defaultCohortMaxSeats,
      base.defaultCohortMaxSeats,
      5,
      500
    ),
    proctoringFlagRiskThreshold: clampInt(
      src.proctoringFlagRiskThreshold,
      base.proctoringFlagRiskThreshold,
      20,
      200
    ),
    proctoringRiskWeights: sanitizeProctoringRiskWeights(
      src.proctoringRiskWeights,
      base.proctoringRiskWeights
    ),
    sepayBankName: cleanString(src.sepayBankName, base.sepayBankName, 60),
    sepayAccountNumber: cleanString(src.sepayAccountNumber, base.sepayAccountNumber, 40),
    sepayAccountHolder: cleanString(src.sepayAccountHolder, base.sepayAccountHolder, 120),
    orderExpirationMinutes: clampInt(
      src.orderExpirationMinutes,
      base.orderExpirationMinutes,
      5,
      1440
    ),
    signupFreeInterviewCredits: clampInt(
      src.signupFreeInterviewCredits,
      base.signupFreeInterviewCredits,
      0,
      50
    ),
    enrollmentBonusInterviewCredits: clampInt(
      src.enrollmentBonusInterviewCredits,
      base.enrollmentBonusInterviewCredits,
      0,
      50
    ),
    interviewSessionCreditCost: clampInt(
      src.interviewSessionCreditCost,
      base.interviewSessionCreditCost,
      0,
      10
    ),
    reminderEnabled:
      typeof src.reminderEnabled === 'boolean' ? src.reminderEnabled : base.reminderEnabled,
    reminderCooldownHours: clampInt(
      src.reminderCooldownHours,
      base.reminderCooldownHours,
      1,
      336
    ),
    quietHoursStart: sanitizeHhMm(src.quietHoursStart, base.quietHoursStart),
    quietHoursEnd: sanitizeHhMm(src.quietHoursEnd, base.quietHoursEnd),
    branding: sanitizeAcademyBranding(src.branding, base.branding),
    faqs: sanitizeAcademyFaqs(src.faqs, base.faqs),
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : base.updatedAt,
  };
}

/**
 * Quy đổi tỷ lệ phần trăm số buổi bắt buộc (`requiredSessionCompletionPct`) sang số buổi nguyên cần hoàn thành.
 * Ví dụ với khóa 6 buổi: `100% -> 6 buổi`, `80% -> 5 buổi`, `65% -> 4 buổi`.
 */
export function computeRequiredSessionsCount(
  totalSessionsCount: number,
  requiredSessionCompletionPct: number
): number {
  if (totalSessionsCount <= 0) return 0;
  const pct = clampInt(requiredSessionCompletionPct, 100, 50, 100);
  return Math.max(1, Math.min(totalSessionsCount, Math.ceil((totalSessionsCount * pct) / 100)));
}

export function invalidateAcademicPolicyCache(): void {
  cachedPolicy = null;
  cachedAtMs = 0;
}

export async function getAcademicCompletionPolicy(): Promise<AcademicCompletionPolicy> {
  const now = Date.now();
  if (cachedPolicy && now - cachedAtMs < POLICY_CACHE_TTL_MS) {
    return cachedPolicy;
  }

  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(
        inArray(systemSettings.key, [
          ACADEMIC_POLICY_SETTING_KEY,
          ACADEMY_FAQS_SETTING_KEY,
          ACADEMY_BRANDING_SETTING_KEY,
          'sepay_bank_name',
          'sepay_account_number',
        ])
      );

    const byKey = new Map(rows.map((r) => [r.key, r]));
    const policyRow = byKey.get(ACADEMIC_POLICY_SETTING_KEY);
    const faqsRow = byKey.get(ACADEMY_FAQS_SETTING_KEY);
    const brandingRow = byKey.get(ACADEMY_BRANDING_SETTING_KEY);
    const legacyBankRow = byKey.get('sepay_bank_name');
    const legacyAccRow = byKey.get('sepay_account_number');

    let parsedPolicy: Record<string, unknown> = {};
    if (policyRow?.value) {
      try {
        parsedPolicy = JSON.parse(policyRow.value) as Record<string, unknown>;
      } catch {
        parsedPolicy = {};
      }
    }

    if (!parsedPolicy.faqs && faqsRow?.value) {
      try {
        parsedPolicy.faqs = JSON.parse(faqsRow.value);
      } catch {
        // ignore invalid legacy JSON
      }
    }

    if (!parsedPolicy.branding && brandingRow?.value) {
      try {
        parsedPolicy.branding = JSON.parse(brandingRow.value);
      } catch {
        // ignore invalid legacy JSON
      }
    }

    if (!parsedPolicy.sepayBankName && legacyBankRow?.value) {
      parsedPolicy.sepayBankName = legacyBankRow.value;
    }
    if (!parsedPolicy.sepayAccountNumber && legacyAccRow?.value) {
      parsedPolicy.sepayAccountNumber = legacyAccRow.value;
    }

    if (rows.length > 0) {
      const resolved = sanitizeAcademicPolicy({
        ...parsedPolicy,
        updatedAt:
          (typeof parsedPolicy.updatedAt === 'string' && parsedPolicy.updatedAt) ||
          policyRow?.updatedAt?.toISOString(),
      });
      cachedPolicy = resolved;
      cachedAtMs = now;
      return resolved;
    }
  } catch {
    // Fallback an toàn về cấu hình mặc định nếu bảng chưa sẵn sàng trong môi trường mock test
  }

  cachedPolicy = sanitizeAcademicPolicy(DEFAULT_ACADEMIC_COMPLETION_POLICY);
  cachedAtMs = now;
  return cachedPolicy;
}

async function syncPublicFaqRagChunks(policy: AcademicCompletionPolicy): Promise<void> {
  try {
    const requiredSix = computeRequiredSessionsCount(6, policy.requiredSessionCompletionPct);
    const summaryContent = [
      `Thông tin chính thức ${policy.branding.academyName} (${policy.branding.tagline}):`,
      `- Tổng đài tư vấn / Hotline: ${policy.branding.hotline} | Email học vụ: ${policy.branding.supportEmail}.`,
      `- Quy chế hoàn thành khóa học: Đạt tối thiểu ${policy.sessionQuizPassPct}% bài Quiz cuối mỗi buổi (${policy.defaultSessionQuizDurationMinutes} phút, tối đa ${policy.defaultSessionQuizMaxAttempts} lượt)${policy.minVideoWatchPct > 0 ? `, xem tối thiểu ${policy.minVideoWatchPct}% thời lượng video bài giảng` : ''}.`,
      `- Điều kiện tốt nghiệp: Hoàn thành tối thiểu ${policy.requiredSessionCompletionPct}% số buổi học (tương đương ${requiredSix}/6 buổi) để mở khóa Kỳ thi sát hạch cuối khóa (${policy.defaultFinalExamDurationMinutes} phút, đạt từ ${policy.finalExamPassPct}%, tối đa ${policy.finalExamMaxAttempts} lượt, ngưỡng gắn cờ AI Proctoring ${policy.proctoringFlagRiskThreshold} điểm).`,
      `- Quyền lợi Luyện phỏng vấn AI 1-1: Đăng ký tài khoản mới có ${policy.signupFreeInterviewCredits} lượt miễn phí; ghi danh khóa học được tặng +${policy.enrollmentBonusInterviewCredits} lượt phỏng vấn AI (mỗi ca hoàn thành trừ ${policy.interviewSessionCreditCost} lượt).`,
      `- Thanh toán học phí qua VietQR SePay: Ngân hàng ${policy.sepayBankName} — STK ${policy.sepayAccountNumber} (${policy.sepayAccountHolder}), mã QR giữ chỗ trong ${policy.orderExpirationMinutes} phút.`,
    ].join('\n');

    const docs = [
      summaryContent,
      ...policy.faqs.map(
        (faq, idx) =>
          `Câu hỏi thường gặp #${idx + 1} tại ${policy.branding.academyName}: ${faq.question}\nTrả lời: ${faq.answer}`
      ),
    ];

    await db.transaction(async (tx) => {
      await tx
        .delete(knowledgeChunks)
        .where(
          and(
            eq(knowledgeChunks.visibility, 'PUBLIC'),
            eq(knowledgeChunks.sourceType, 'FAQ')
          )
        );

      await tx.insert(knowledgeChunks).values(
        docs.map((content, idx) => ({
          visibility: 'PUBLIC' as const,
          courseId: null,
          cohortId: null,
          sessionId: null,
          attachmentId: null,
          sourceType: 'FAQ',
          chunkIndex: idx,
          content,
          contentHash: crypto.createHash('sha256').update(`public-faq:${idx}:${content}`).digest('hex'),
          startSec: null,
          endSec: null,
          pageNumber: null,
          embedding: computeSemanticEmbedding1024(content),
        }))
      );
    });
  } catch {
    // Không chặn lưu cấu hình nếu môi trường kiểm thử unit không bật pgvector
  }
}

export async function updateAcademicCompletionPolicy(
  patch: Partial<AcademicCompletionPolicy>,
  options: { syncExistingAssessments?: boolean } = {}
): Promise<{
  policy: AcademicCompletionPolicy;
  syncedAssessments: boolean;
}> {
  const current = await getAcademicCompletionPolicy();
  const nowIso = new Date().toISOString();

  const mergedProctoringWeights = patch.proctoringRiskWeights
    ? { ...current.proctoringRiskWeights, ...patch.proctoringRiskWeights }
    : current.proctoringRiskWeights;
  const mergedBranding = patch.branding
    ? { ...current.branding, ...patch.branding }
    : current.branding;

  const nextPolicy = sanitizeAcademicPolicy(
    {
      ...current,
      ...patch,
      proctoringRiskWeights: mergedProctoringWeights,
      branding: mergedBranding,
      faqs: patch.faqs ?? current.faqs,
      updatedAt: nowIso,
    },
    current
  );

  const serializedPolicy = JSON.stringify(nextPolicy);
  const serializedFaqs = JSON.stringify(nextPolicy.faqs);
  const serializedBranding = JSON.stringify(nextPolicy.branding);
  const syncExisting = options.syncExistingAssessments !== false;

  const upsertSetting = async (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    key: string,
    value: string,
    description: string,
    isPublic = true
  ) => {
    await tx
      .insert(systemSettings)
      .values({
        key,
        value,
        description,
        isPublic,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.key,
        set: {
          value,
          isPublic,
          updatedAt: new Date(),
        },
      });
  };

  await db.transaction(async (tx) => {
    await upsertSetting(
      tx,
      ACADEMIC_POLICY_SETTING_KEY,
      serializedPolicy,
      'Quy chế đào tạo & cấu hình vận hành động hợp nhất (Đào tạo, Proctoring, VietQR, Phỏng vấn AI, Nhắc học, Thương hiệu & FAQ)',
      true
    );
    await upsertSetting(
      tx,
      ACADEMY_FAQS_SETTING_KEY,
      serializedFaqs,
      'Danh sách Câu hỏi thường gặp công khai tại trang Về học viện & RAG Cố vấn AI',
      true
    );
    await upsertSetting(
      tx,
      ACADEMY_BRANDING_SETTING_KEY,
      serializedBranding,
      'Thông tin thương hiệu, khẩu hiệu, tổng đài và email hỗ trợ học vụ',
      true
    );
    await upsertSetting(
      tx,
      'platform_name',
      nextPolicy.branding.academyName,
      'Tên chính thức của Học viện hiển thị công khai',
      true
    );
    await upsertSetting(
      tx,
      'sepay_bank_name',
      nextPolicy.sepayBankName,
      'Ngân hàng thụ hưởng VietQR SePay',
      false
    );
    await upsertSetting(
      tx,
      'sepay_account_number',
      nextPolicy.sepayAccountNumber,
      'Số tài khoản thụ hưởng VietQR SePay',
      false
    );

    if (syncExisting) {
      // Đồng bộ ngưỡng đạt, thời lượng & số lượt làm tối đa cho tất cả bài Quiz buổi học
      await tx
        .update(assessments)
        .set({
          passScorePct: nextPolicy.sessionQuizPassPct,
          durationMinutes: nextPolicy.defaultSessionQuizDurationMinutes,
          maxAttempts: nextPolicy.defaultSessionQuizMaxAttempts,
          updatedAt: new Date(),
        })
        .where(ne(assessments.purpose, 'FINAL_EXAM'));

      // Đồng bộ ngưỡng đạt, thời lượng & số lượt thi tối đa cho tất cả Kỳ thi Cuối khóa
      await tx
        .update(assessments)
        .set({
          passScorePct: nextPolicy.finalExamPassPct,
          durationMinutes: nextPolicy.defaultFinalExamDurationMinutes,
          maxAttempts: nextPolicy.finalExamMaxAttempts,
          updatedAt: new Date(),
        })
        .where(eq(assessments.purpose, 'FINAL_EXAM'));
    }
  });

  await syncPublicFaqRagChunks(nextPolicy);

  cachedPolicy = nextPolicy;
  cachedAtMs = Date.now();
  return {
    policy: nextPolicy,
    syncedAssessments: syncExisting,
  };
}
