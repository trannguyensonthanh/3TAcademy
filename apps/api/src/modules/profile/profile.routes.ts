/**
 * ============================================================================
 * TỆP: apps/api/src/modules/profile/profile.routes.ts
 * VAI TRÒ TRONG KIẾN TRÚC 3 TẦNG:
 *   - Tầng Backend (`apps/api`) — Module Hồ sơ Năng lực (CV Builder & Parser)
 *     và Luyện Phỏng vấn Kỹ thuật 1-1 hai vòng cùng AI (AI Mock Interview).
 *   - Đảm nhiệm:
 *     1. Tổng hợp Hồ sơ năng lực tự động (`GET /me/profile-skills`): hợp nhất kỹ năng học được
 *        (`student_skill_states`), chứng chỉ HMAC (`certificates`), khóa đã tham gia (`enrollments`)
 *        và dữ liệu CV cá nhân (`user_profiles.cv_parsed_data`).
 *     2. Tải lên & bóc tách CV từ file PDF (`multipart/form-data`) hoặc JSON (`POST /me/cv/upload`, `/me/cv`):
 *        gọi `aiServiceClient.parseCvPdf()` (`apps/ai-service/src/api/routes/career_ai.py`) kèm bộ trích xuất
 *        tín hiệu cục bộ dự phòng (từ khóa kỹ thuật, SĐT, GitHub, LinkedIn).
 *     3. Luồng **Phỏng vấn AI 2 vòng kèm quản lý lượt (`interview_credits`)**:
 *        - **Vòng 1 (`POST /interviews/screen-cv`) — MIỄN PHÍ (0 credit):** Đối chiếu CV + kỹ năng học viện
 *          với JD mục tiêu bằng `aiServiceClient.screenCv()` (fallback đối soát từ khóa cục bộ).
 *        - **Vòng 2 (`POST /interviews/:id/start` -> `/turn` -> `/complete`):**
 *          + `/start`: Kiểm tra quyền sở hữu & bắt buộc `interviewCredits > 0` (HTTP 402 nếu hết lượt),
 *            sinh bộ 3 câu hỏi thích ứng theo vai trò (AI/RAG, Backend, Data, Python/SQL) — CHƯA trừ lượt.
 *          + `/turn`: Chấm từng lượt trả lời ứng viên theo cấu trúc, từ khóa JD & số liệu định lượng.
 *          + `/complete`: Tổng hợp báo cáo + nhận xét Gemini (`generateGeminiText`) và **chỉ trừ đúng 1 credit
 *            trong Transaction ACID tại thời điểm hoàn tất** (Idempotent: gọi lại không trừ thêm).
 *          + `DELETE /interviews/:id`: Cho phép hủy phiên dở dang mà không mất lượt.
 *
 * LIÊN KẾT CHÉO (CROSS-LAYER):
 *   - Nhận gọi từ Frontend `apps/web/src/services/profile-interview.api.ts`:
 *     + `getMyProfileAndSkills()` -> `GET /api/v1/me/profile-skills` (alias `/me/profile`)
 *     + `updateMyProfile()`       -> `PUT /api/v1/me/profile`
 *     + `uploadAndParseCv()`      -> `POST /api/v1/me/cv/upload` (alias `/me/cv`)
 *     + `screenCvAgainstJd()`     -> `POST /api/v1/interviews/screen-cv`
 *     + `startVoiceInterview()`   -> `POST /api/v1/interviews/:interviewId/start`
 *     + `sendVoiceTurn()`         -> `POST /api/v1/interviews/:interviewId/turn`
 *     + `completeInterview()`     -> `POST /api/v1/interviews/:interviewId/complete`
 *     + `cancelDraftInterview()`  -> `DELETE /api/v1/interviews/:interviewId`
 *   - Đọc/Ghi bảng DB: `accounts`, `user_profiles`, `student_skill_states`, `skills`,
 *     `mock_interviews`, `enrollments`, `cohorts`, `courses`, `certificates`.
 *   - Gọi AI Service (`aiServiceClient`):
 *     + `parseCvPdf` -> `POST /api/v1/ai/cv/parse` (`apps/ai-service/src/api/routes/career_ai.py`)
 *     + `screenCv`   -> `POST /api/v1/ai/mock-interviews/round1-cv-defense` (`apps/ai-service/src/api/routes/career_ai.py`)
 *     + `generateGeminiText` (`apps/api/src/integrations/ragAi.service.ts`) sinh nhận xét tổng kết phỏng vấn.
 * ============================================================================
 */
import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import { eq, desc, sql, and } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.js';
import {
  accounts,
  userProfiles,
  studentSkillStates,
  skills,
  mockInterviews,
  enrollments,
  cohorts,
  courses,
  certificates,
} from '../../db/schema/index.js';
import { requireAuth } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { aiServiceClient } from '../../integrations/aiService.client.js';
import { generateGeminiText } from '../../integrations/ragAi.service.js';
import {
  saveProctoringJpegBuffer,
  stripBase64ImagePrefix,
} from '../../integrations/proctoringStorage.service.js';
import { normalizeMasteryScore } from '../../db/helpers.js';

export const profileRouter = Router();

const KNOWN_TECH_KEYWORDS = [
  'Python',
  'AsyncIO',
  'FastAPI',
  'Pydantic',
  'Pytest',
  'TypeScript',
  'JavaScript',
  'Node.js',
  'Express',
  'Drizzle ORM',
  'React',
  'PostgreSQL',
  'pgvector',
  'SQL',
  'Redis',
  'BullMQ',
  'Docker',
  'Kubernetes',
  'CI/CD',
  'GitHub Actions',
  'Git',
  'Linux',
  'Hybrid RAG',
  'LangGraph',
  'Function Calling',
  'LLMOps',
  'Ragas',
  'Apache Spark',
  'PySpark',
  'Apache Kafka',
  'dbt',
  'Lakehouse',
];

/** Trích xuất văn bản đọc được từ nhị phân PDF (fallback nhẹ không phụ thuộc thư viện native khi đọc CV PDF tải lên). */
function extractReadableTextFromPdfBuffer(buf: Buffer): string {
  const latin = buf.toString('latin1');
  const textChunks: string[] = [];

  // Extract parenthesized PDF text literals (...) and UTF-8 runs
  const parenRegex = /\(([^()]{2,200})\)/g;
  let m: RegExpExecArray | null;
  while ((m = parenRegex.exec(latin)) !== null) {
    const cleaned = (m[1] || '').replace(/\\[nrtbf()\\]/g, ' ').trim();
    if (/[A-Za-z0-9@]/.test(cleaned)) {
      textChunks.push(cleaned);
    }
  }

  const utf8Fallback = buf
    .toString('utf8')
    .replace(/[^\p{L}\p{N}\s@._:/+-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return `${textChunks.join(' ')} ${utf8Fallback}`.slice(0, 30000);
}

/** Quét nhanh các tín hiệu cấu trúc cục bộ từ văn bản CV (kỹ năng công nghệ chuẩn, số điện thoại VN, link GitHub/LinkedIn) dùng làm nền và fallback cho AI Service. */
function extractStructuredSignalsFromCvText(rawText: string) {
  const text = rawText || '';
  const lower = text.toLowerCase();

  const detectedSkills = KNOWN_TECH_KEYWORDS.filter((kw) =>
    lower.includes(kw.toLowerCase())
  );

  const phoneMatch = text.match(/(?:\+84|0)(?:[\s.-]*\d){8,9}/);
  const githubMatch = text.match(/https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+/i);
  const linkedinMatch = text.match(
    /https?:\/\/(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9_.-]+/i
  );

  return {
    skills: detectedSkills,
    phone: phoneMatch ? phoneMatch[0].replace(/\s+/g, '') : undefined,
    githubUrl: githubMatch ? githubMatch[0] : undefined,
    linkedinUrl: linkedinMatch ? linkedinMatch[0] : undefined,
  };
}

/** Bộ phân giải request linh hoạt hỗ trợ cả `multipart/form-data` (file PDF thật bóc qua PyMuPDF 2D / Gemini PDF Vision) lẫn `application/json` (trình tạo CV trực tuyến). */
async function parseMultipartOrJsonCvRequest(req: Request): Promise<{
  fileName: string;
  rawText: string;
  pdfBase64?: string;
  mode?: 'PARSE_PDF' | 'SAVE_RESUME';
  overwriteProfile: boolean;
  previewOnly: boolean;
  resumeData?: Record<string, unknown>;
}> {
  const contentType = String(req.headers['content-type'] || '');
  if (contentType.toLowerCase().includes('multipart/form-data')) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks);
    const webReq = new Response(rawBody, {
      headers: { 'content-type': contentType },
    });
    const formData = await webReq.formData();

    let fileName = String(formData.get('fileName') || '');
    let rawText = String(formData.get('rawText') || '');
    let pdfBase64: string | undefined;
    const modeRaw = String(formData.get('mode') || 'PARSE_PDF');
    const overwriteProfile =
      String(formData.get('overwriteProfile') || 'false').toLowerCase() === 'true';
    const previewOnly =
      String(formData.get('previewOnly') || 'false').toLowerCase() === 'true';

    const fileEntry =
      formData.get('file') || formData.get('cv') || formData.get('pdf');
    if (fileEntry && typeof fileEntry === 'object' && 'arrayBuffer' in fileEntry) {
      const f = fileEntry as File;
      if (f.name && !fileName) fileName = f.name;
      const fileBuf = Buffer.from(await f.arrayBuffer());
      const isPdf =
        fileName.toLowerCase().endsWith('.pdf') ||
        String(f.type || '').toLowerCase().includes('pdf') ||
        fileBuf.subarray(0, 5).toString('ascii') === '%PDF-';

      if (isPdf) {
        pdfBase64 = fileBuf.toString('base64');
        const extractedFallback = extractReadableTextFromPdfBuffer(fileBuf);
        if (!rawText.trim()) {
          rawText = extractedFallback;
        }
      } else {
        rawText = `${rawText} ${fileBuf.toString('utf8')}`.trim();
      }
    }

    let resumeData: Record<string, unknown> | undefined;
    const resumeStr = formData.get('resumeData');
    if (typeof resumeStr === 'string' && resumeStr.trim()) {
      try {
        resumeData = JSON.parse(resumeStr) as Record<string, unknown>;
      } catch {
        // ignore invalid json
      }
    }

    return {
      fileName: fileName || 'CV_Ung_Vien.pdf',
      rawText,
      pdfBase64,
      mode: modeRaw === 'SAVE_RESUME' ? 'SAVE_RESUME' : 'PARSE_PDF',
      overwriteProfile,
      previewOnly,
      resumeData,
    };
  }

  const body = (req.body || {}) as Record<string, unknown>;
  return {
    fileName: String(body.fileName || 'CV_Ung_Vien.pdf'),
    rawText: typeof body.rawText === 'string' ? body.rawText : '',
    pdfBase64: typeof body.pdfBase64 === 'string' ? body.pdfBase64 : undefined,
    mode: body.mode as 'PARSE_PDF' | 'SAVE_RESUME' | undefined,
    overwriteProfile: Boolean(body.overwriteProfile),
    previewOnly: Boolean(body.previewOnly),
    resumeData: body.resumeData as Record<string, unknown> | undefined,
  };
}

/** Chuẩn hóa cấu trúc JSON hồ sơ CV (`cvParsedData`), lấp đầy các trường rỗng từ bảng `user_profiles` và `accounts.email`. */
function normalizeCvData(
  rawCv: Record<string, unknown>,
  profile?: {
    fullName?: string;
    phone?: string | null;
    githubUrl?: string | null;
    linkedinUrl?: string | null;
    avatarUrl?: string | null;
    bio?: string | null;
    careerGoal?: string | null;
    updatedAt?: Date;
  },
  email?: string
) {
  const projectsRaw = Array.isArray(rawCv.projects) ? rawCv.projects : [];
  const normalizedProjects = projectsRaw.map((p: Record<string, unknown>, idx: number) => {
    const list = Array.isArray(p.highlights)
      ? (p.highlights as string[])
      : typeof p.highlights === 'string' && p.highlights.trim()
        ? [p.highlights.trim()]
        : Array.isArray(p.bullets)
          ? (p.bullets as string[])
          : [];
    const techStackStr = Array.isArray(p.techStack)
      ? p.techStack.join(', ')
      : String(p.techStack || '');
    const titleStr = String(p.name || p.title || '');
    return {
      id: String(p.id || `proj-${idx + 1}`),
      name: titleStr,
      title: titleStr,
      role: String(p.role || ''),
      period: String(p.period || ''),
      techStack: techStackStr,
      highlights: list,
      bullets: list,
    };
  });

  const workRaw = Array.isArray(rawCv.workExperience)
    ? rawCv.workExperience
    : Array.isArray(rawCv.workExperiences)
      ? rawCv.workExperiences
      : [];

  const normalizedWork = workRaw.map((w: Record<string, unknown>, idx: number) => {
    const summaryStr =
      typeof w.summary === 'string'
        ? w.summary
        : Array.isArray(w.highlights)
          ? w.highlights.join(' ')
          : '';
    return {
      id: String(w.id || `work-${idx + 1}`),
      company: String(w.company || ''),
      position: String(w.position || w.role || ''),
      role: String(w.role || w.position || ''),
      period: String(w.period || ''),
      summary: summaryStr,
      highlights: Array.isArray(w.highlights) ? w.highlights : summaryStr ? [summaryStr] : [],
    };
  });

  const educationRaw = Array.isArray(rawCv.education) ? rawCv.education : [];
  const normalizedEducation = educationRaw.map((ed: Record<string, unknown>, idx: number) => ({
    id: String(ed.id || `edu-${idx + 1}`),
    school: String(ed.school || ed.institution || ''),
    institution: String(ed.institution || ed.school || ''),
    degree: String(ed.degree || ''),
    period: String(ed.period || ed.graduationYear || ''),
    graduationYear: String(ed.graduationYear || ed.period || ''),
    gpaOrHonors: String(ed.gpaOrHonors || ''),
  }));

  const awardsRaw = Array.isArray(rawCv.awardsAndCerts)
    ? rawCv.awardsAndCerts
    : Array.isArray(rawCv.certificationsAndAwards)
      ? rawCv.certificationsAndAwards
      : [];

  const normalizedAwards = awardsRaw.map((aw: unknown, idx: number) => {
    if (typeof aw === 'string') {
      return {
        id: `cert-${idx + 1}`,
        title: aw,
        issuer: '3T AI Academy',
        dateOrCode: '',
      };
    }
    const obj = (aw || {}) as Record<string, unknown>;
    return {
      id: String(obj.id || `cert-${idx + 1}`),
      title: String(obj.title || ''),
      issuer: String(obj.issuer || '3T AI Academy'),
      dateOrCode: String(obj.dateOrCode || ''),
      detail: obj.detail ? String(obj.detail) : undefined,
    };
  });

  const skillsList = Array.isArray(rawCv.skills)
    ? (rawCv.skills as string[]).map((s) => String(s))
    : [];

  const externalSkillsRaw = Array.isArray(rawCv.externalSkills) ? rawCv.externalSkills : [];
  const externalSkills =
    externalSkillsRaw.length > 0
      ? externalSkillsRaw.map((item: unknown) => {
          if (typeof item === 'string') {
            return { name: item, note: 'Trích xuất từ CV cá nhân' };
          }
          const obj = (item || {}) as Record<string, unknown>;
          return {
            name: String(obj.name || ''),
            note: String(obj.note || 'Trích xuất từ CV cá nhân'),
          };
        })
      : skillsList.map((name) => ({ name, note: 'Trích xuất từ CV cá nhân' }));

  const fileName = String(rawCv.fileName || '');
  const updatedAt = String(
    rawCv.updatedAt ||
      rawCv.extractedAt ||
      (profile?.updatedAt ? profile.updatedAt.toISOString() : '')
  );

  return {
    fileName,
    updatedAt,
    extractedAt: String(rawCv.extractedAt || updatedAt),
    fullName: String(rawCv.fullName || profile?.fullName || ''),
    candidateName: String(rawCv.candidateName || rawCv.fullName || profile?.fullName || ''),
    headline: String(rawCv.headline || profile?.bio || ''),
    targetRole: String(rawCv.targetRole || rawCv.headline || profile?.bio || ''),
    summaryBio: String(rawCv.summaryBio || rawCv.careerObjective || profile?.careerGoal || ''),
    email: String(rawCv.email || email || ''),
    phone: String(rawCv.phone || profile?.phone || ''),
    location: String(rawCv.location || ''),
    avatarUrl: String(rawCv.avatarUrl || profile?.avatarUrl || ''),
    githubUrl: String(rawCv.githubUrl || profile?.githubUrl || ''),
    linkedinUrl: String(rawCv.linkedinUrl || profile?.linkedinUrl || ''),
    careerObjective: String(rawCv.careerObjective || profile?.careerGoal || ''),
    skills: skillsList,
    externalSkills,
    projects: normalizedProjects,
    workExperience: normalizedWork,
    workExperiences: normalizedWork,
    education: normalizedEducation,
    awardsAndCerts: normalizedAwards,
    certificationsAndAwards: normalizedAwards,
  };
}

/**
 * Routes `GET /api/v1/me/profile-skills` & `GET /api/v1/me/profile` — Tải Hồ sơ năng lực toàn diện,
 * ma trận điểm kỹ năng Elo-IRT, chứng chỉ HMAC, lịch sử phỏng vấn AI và số lượt phỏng vấn còn lại.
 * - **Liên kết luồng:** Frontend gọi từ `profileInterviewApi.getMyProfileAndSkills()`.
 *   Đọc DB: `accounts`, `user_profiles`, `student_skill_states`, `skills`, `mock_interviews`, `enrollments`, `cohorts`, `courses`, `certificates`.
 */
// 5.1 GET /me/profile-skills & /me/profile
async function handleGetProfileSkills(req: Request, res: any, next: any) {
  try {
    const accountId = req.user!.id;

    const [
      [profile],
      [account],
      skillStates,
      interviews,
      myEnrollments,
      allCohorts,
      allCourses,
      myCerts,
    ] = await Promise.all([
      db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
      db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1),
      db
        .select({
          skillId: studentSkillStates.skillId,
          code: skills.code,
          name: skills.name,
          masteryScore: studentSkillStates.masteryScore,
          evidenceCount: studentSkillStates.evidenceCount,
          trend: studentSkillStates.trend,
          updatedAt: studentSkillStates.updatedAt,
        })
        .from(studentSkillStates)
        .innerJoin(skills, eq(studentSkillStates.skillId, skills.id))
        .where(eq(studentSkillStates.accountId, accountId)),
      db
        .select()
        .from(mockInterviews)
        .where(eq(mockInterviews.accountId, accountId))
        .orderBy(desc(mockInterviews.createdAt)),
      db.select().from(enrollments).where(eq(enrollments.accountId, accountId)),
      db.select().from(cohorts),
      db.select().from(courses),
      db.select().from(certificates).where(eq(certificates.accountId, accountId)),
    ]);

    const rawCv = (profile?.cvParsedData ?? {}) as Record<string, unknown>;
    const cvParsedData = normalizeCvData(rawCv, profile, account?.email);

    // Sync earned non-revoked 3T certificates into awardsAndCerts view if not yet listed
    for (const cert of myCerts.filter((c) => !c.revokedAt)) {
      const certId = `3t-cert-${cert.id}`;
      const alreadyListed = cvParsedData.awardsAndCerts.some(
        (a) => a.id === certId || a.dateOrCode.includes(cert.certificateCode)
      );
      if (!alreadyListed) {
        const enr = myEnrollments.find((e) => e.id === cert.enrollmentId);
        const ch = enr ? allCohorts.find((c) => c.id === enr.cohortId) : undefined;
        const cr = ch ? allCourses.find((c) => c.id === ch.courseId) : undefined;
        const certEntry = {
          id: certId,
          title: `Chứng chỉ Tốt nghiệp: ${cr?.title || ch?.name || '3T Academy'}`,
          issuer: '3T AI Academy',
          dateOrCode: `${cert.issuedAt.toLocaleDateString('vi-VN')} · ${cert.certificateCode}`,
        };
        cvParsedData.awardsAndCerts.push(certEntry);
        if (cvParsedData.certificationsAndAwards !== cvParsedData.awardsAndCerts) {
          cvParsedData.certificationsAndAwards.push(certEntry);
        }
      }
    }

    const primaryEnrollment = myEnrollments[0];
    const primaryCohort = primaryEnrollment
      ? allCohorts.find((c) => c.id === primaryEnrollment.cohortId)
      : undefined;
    const primaryCourse = primaryCohort
      ? allCourses.find((c) => c.id === primaryCohort.courseId)
      : undefined;

    const userProfileDto = {
      userId: String(accountId),
      id: String(accountId),
      fullName: profile?.fullName || cvParsedData.fullName,
      avatarUrl: profile?.avatarUrl || cvParsedData.avatarUrl || undefined,
      headline: cvParsedData.headline,
      bio: profile?.bio || cvParsedData.headline,
      email: account?.email || req.user!.email,
      phone: profile?.phone || cvParsedData.phone,
      githubUrl: profile?.githubUrl || cvParsedData.githubUrl,
      linkedinUrl: profile?.linkedinUrl || cvParsedData.linkedinUrl,
      preferences: profile?.preferences || {},
      careerObjective: cvParsedData.careerObjective,
      careerGoal: profile?.careerGoal || cvParsedData.careerObjective,
      latestCvFileName: cvParsedData.fileName,
      latestCvUpdatedAt: cvParsedData.updatedAt,
      interviewCredits: profile?.interviewCredits ?? 0,
      hasReferenceFace: Boolean(
        Array.isArray(profile?.faceEmbedding) && profile.faceEmbedding.length === 512
      ),
      faceReferenceUrl: profile?.faceReferenceR2Key || '',
      faceUpdatedAt: profile?.updatedAt ? profile.updatedAt.toISOString() : '',
      cvParsedData,
    };

    res.json({
      userProfile: userProfileDto,
      profile: userProfileDto,
      cvParsedData,
      studentSkillStates: skillStates.map((s) => {
        const score = normalizeMasteryScore(s.masteryScore);
        const rawTrend = Number(s.trend || 0);
        const pctDelta = Math.abs(rawTrend) <= 1 && rawTrend !== 0
          ? Math.round(rawTrend * 100)
          : Math.round(rawTrend);
        return {
          userId: String(accountId),
          skillId: String(s.skillId),
          code: s.code,
          name: s.name,
          skillName: s.name,
          score,
          masteryScore: score,
          evidenceCount: s.evidenceCount,
          cohortId: primaryCohort ? String(primaryCohort.id) : '',
          cohortCode: primaryCohort?.code || '',
          courseTitle: primaryCourse?.title || '',
          sourceLabel: `${s.evidenceCount} bài kiểm tra thực chiến`,
          trend: pctDelta > 0 ? `+${pctDelta}%` : pctDelta < 0 ? `${pctDelta}%` : 'Ổn định',
          updatedAt: s.updatedAt.toLocaleDateString('vi-VN'),
          lastUpdated: s.updatedAt.toLocaleDateString('vi-VN'),
        };
      }),
      externalCvSkills: cvParsedData.externalSkills,
      mockInterviews: interviews.map((iv) => ({
        ...iv,
        id: String(iv.id),
        accountId: String(iv.accountId),
      })),
    });
  } catch (err) {
    next(err);
  }
}

profileRouter.get('/me/profile-skills', requireAuth, handleGetProfileSkills);
profileRouter.get('/me/profile', requireAuth, handleGetProfileSkills);

/**
 * Routes `GET /api/v1/me/face-reference` & `POST /api/v1/me/face-reference` — Quản lý Khuôn mặt mẫu dự thi
 * trong Hồ sơ cá nhân của Học viên (lưu ảnh chân dung chuẩn + vector ArcFace 512 chiều chống thi hộ).
 */
profileRouter.get('/me/face-reference', requireAuth, async (req, res, next) => {
  try {
    const [profile] = await db
      .select({
        faceReferenceR2Key: userProfiles.faceReferenceR2Key,
        faceEmbedding: userProfiles.faceEmbedding,
        updatedAt: userProfiles.updatedAt,
      })
      .from(userProfiles)
      .where(eq(userProfiles.accountId, req.user!.id))
      .limit(1);

    const hasReferenceFace = Boolean(
      Array.isArray(profile?.faceEmbedding) && profile.faceEmbedding.length === 512
    );

    res.json({
      hasReferenceFace,
      faceReferenceUrl: profile?.faceReferenceR2Key || '',
      updatedAt: profile?.updatedAt ? profile.updatedAt.toISOString() : '',
    });
  } catch (err) {
    next(err);
  }
});

const enrollFaceSchema = z.object({
  imageBase64: z.string().min(64),
});

profileRouter.post(
  '/me/face-reference',
  requireAuth,
  validate(enrollFaceSchema),
  async (req, res, next) => {
    try {
      const accountId = req.user!.id;
      const { imageBase64 } = req.body;

      const aiRes = await aiServiceClient.enrollReferenceFace(imageBase64, true, req.correlationId);
      if (!aiRes.ok || !Array.isArray(aiRes.embedding512) || aiRes.embedding512.length !== 512) {
        res.status(400).json({
          success: false,
          status: 400,
          code: aiRes.reasonCode || 'FACE_QUALITY_REJECTED',
          message:
            aiRes.messageVi ||
            'Ảnh khuôn mặt chưa đạt chuẩn rõ nét. Vui lòng ngồi chính diện ở nơi đủ ánh sáng và thử lại.',
          error: {
            code: aiRes.reasonCode || 'FACE_QUALITY_REJECTED',
            message:
              aiRes.messageVi ||
              'Ảnh khuôn mặt chưa đạt chuẩn rõ nét. Vui lòng ngồi chính diện ở nơi đủ ánh sáng và thử lại.',
          },
        });
        return;
      }

      const jpegBuf = stripBase64ImagePrefix(imageBase64);
      const savedFaceUrl = await saveProctoringJpegBuffer({
        category: 'faces',
        ownerKey: `acc-${accountId}`,
        jpegBuffer: jpegBuf,
      });

      const [existing] = await db
        .select({ accountId: userProfiles.accountId })
        .from(userProfiles)
        .where(eq(userProfiles.accountId, accountId))
        .limit(1);

      const now = new Date();
      if (existing) {
        await db
          .update(userProfiles)
          .set({
            faceReferenceR2Key: savedFaceUrl,
            faceEmbedding: aiRes.embedding512,
            updatedAt: now,
          })
          .where(eq(userProfiles.accountId, accountId));
      } else {
        await db.insert(userProfiles).values({
          accountId,
          fullName: req.user!.email.split('@')[0] || 'Học viên',
          faceReferenceR2Key: savedFaceUrl,
          faceEmbedding: aiRes.embedding512,
          updatedAt: now,
        });
      }

      res.status(201).json({
        enrolled: true,
        hasReferenceFace: true,
        faceReferenceUrl: savedFaceUrl,
        qualityScore: aiRes.qualityScore ?? 92,
        headPose: aiRes.headPose,
        updatedAt: now.toISOString(),
        message: aiRes.messageVi || 'Đã cập nhật khuôn mặt mẫu dự thi thành công.',
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Route `PUT /api/v1/me/profile` — Cập nhật thông tin cá nhân và đồng bộ ngược vào `user_profiles.cv_parsed_data`.
 * - **Liên kết luồng:** Frontend gọi từ `profileInterviewApi.updateMyProfile()`. Đọc/Ghi DB: `user_profiles`, `accounts`.
 */
// 5.1B PUT /me/profile
const updateProfileSchema = z.object({
  fullName: z.string().min(2).optional(),
  avatarUrl: z.string().optional(),
  phone: z.string().optional(),
  githubUrl: z.string().optional(),
  linkedinUrl: z.string().optional(),
  bio: z.string().optional(),
  careerGoal: z.string().optional(),
  preferences: z
    .object({
      emailReminders: z.boolean().optional(),
      liveSessionAlerts: z.boolean().optional(),
      aiStudyNudges: z.boolean().optional(),
      marketingUpdates: z.boolean().optional(),
    })
    .optional(),
});

profileRouter.put(
  '/me/profile',
  requireAuth,
  validate(updateProfileSchema),
  async (req, res, next) => {
    try {
      const accountId = req.user!.id;
      const {
        fullName,
        avatarUrl,
        phone,
        githubUrl,
        linkedinUrl,
        bio,
        careerGoal,
        preferences,
      } = req.body;

      const [[existingProfile], [account]] = await Promise.all([
        db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
        db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1),
      ]);

      const resolvedFullName = fullName?.trim() || existingProfile?.fullName || '';
      const resolvedPhone = phone !== undefined ? phone.trim() : existingProfile?.phone ?? '';
      const resolvedGithub =
        githubUrl !== undefined ? githubUrl.trim() : existingProfile?.githubUrl ?? '';
      const resolvedLinkedin =
        linkedinUrl !== undefined ? linkedinUrl.trim() : existingProfile?.linkedinUrl ?? '';
      const resolvedPrefs = preferences
        ? { ...(existingProfile?.preferences || {}), ...preferences }
        : existingProfile?.preferences || {};

      const currentCv = normalizeCvData(
        (existingProfile?.cvParsedData ?? {}) as Record<string, unknown>,
        existingProfile,
        account?.email
      );

      const updatedCv = {
        ...currentCv,
        fullName: resolvedFullName || currentCv.fullName,
        avatarUrl: avatarUrl ?? existingProfile?.avatarUrl ?? currentCv.avatarUrl,
        phone: resolvedPhone || currentCv.phone,
        githubUrl: resolvedGithub || currentCv.githubUrl,
        linkedinUrl: resolvedLinkedin || currentCv.linkedinUrl,
        headline: bio ?? existingProfile?.bio ?? currentCv.headline,
        careerObjective: careerGoal ?? existingProfile?.careerGoal ?? currentCv.careerObjective,
      };

      const [updated] = await db
        .update(userProfiles)
        .set({
          fullName: resolvedFullName,
          phone: resolvedPhone || null,
          githubUrl: resolvedGithub || null,
          linkedinUrl: resolvedLinkedin || null,
          avatarUrl: avatarUrl ?? existingProfile?.avatarUrl,
          bio: bio ?? existingProfile?.bio,
          careerGoal: careerGoal ?? existingProfile?.careerGoal,
          preferences: resolvedPrefs,
          cvParsedData: updatedCv,
          updatedAt: new Date(),
        })
        .where(eq(userProfiles.accountId, accountId))
        .returning();

      const userProfileDto = {
        userId: String(accountId),
        id: String(accountId),
        email: account?.email || req.user!.email,
        role: account?.role || req.user!.role,
        fullName: updated?.fullName || resolvedFullName,
        avatarUrl: updated?.avatarUrl || updatedCv.avatarUrl,
        headline: updated?.bio || updatedCv.headline,
        phone: updated?.phone || updatedCv.phone,
        githubUrl: updated?.githubUrl || updatedCv.githubUrl,
        linkedinUrl: updated?.linkedinUrl || updatedCv.linkedinUrl,
        preferences: updated?.preferences || resolvedPrefs,
        careerObjective: updated?.careerGoal || updatedCv.careerObjective,
        bio: updated?.bio || updatedCv.headline,
        careerGoal: updated?.careerGoal || updatedCv.careerObjective,
        latestCvFileName: updatedCv.fileName,
        latestCvUpdatedAt: updatedCv.updatedAt,
        interviewCredits: updated?.interviewCredits ?? 0,
        cvParsedData: updatedCv,
      };

      res.json({
        success: true,
        profile: updated,
        userProfile: userProfileDto,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Routes `POST /api/v1/me/cv/upload` & `POST /api/v1/me/cv` — Tải lên CV PDF để AI bóc tách (`PARSE_PDF`) hoặc lưu CV soạn tay (`SAVE_RESUME`).
 *
 * - **Quy trình chế độ `PARSE_PDF`:**
 *   + Bước 1: Đọc văn bản PDF / JSON và chạy trích xuất cục bộ (`extractStructuredSignalsFromCvText`).
 *   + Bước 2: Gọi `aiServiceClient.parseCvPdf()` sang `apps/ai-service` (`POST /api/v1/ai/cv/parse`) để làm giàu kỹ năng, dự án, liên hệ (có fallback cục bộ nếu lỗi).
 *   + Bước 3: Hợp nhất dữ liệu theo cờ `overwriteProfile` và lưu vào `user_profiles` (bỏ qua ghi DB nếu `previewOnly = true`).
 * - **Liên kết luồng:** Frontend gọi từ `profileInterviewApi.uploadAndParseCv()`. Đọc/Ghi DB: `user_profiles`, `accounts`.
 */
// 5.2 POST /me/cv/upload & POST /me/cv (Supports BOTH multipart/form-data PDF & JSON!)
async function handleUploadCv(req: Request, res: any, next: any) {
  try {
    const accountId = req.user!.id;
    const parsedReq = await parseMultipartOrJsonCvRequest(req);
    const { fileName, rawText, pdfBase64, mode, overwriteProfile, previewOnly, resumeData } =
      parsedReq;

    const [[existingProfile], [account]] = await Promise.all([
      db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
      db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1),
    ]);

    const currentCv = normalizeCvData(
      (existingProfile?.cvParsedData ?? {}) as Record<string, unknown>,
      existingProfile,
      account?.email
    );

    if (mode === 'PARSE_PDF' || (!resumeData && mode !== 'SAVE_RESUME')) {
      const localSignals = extractStructuredSignalsFromCvText(`${rawText} ${fileName}`);
      let aiSkills = [...localSignals.skills];
      let aiProjects: unknown[] = [];
      let aiWorkExp: unknown[] = [];
      let aiEducation: unknown[] = [];
      let aiAwards: unknown[] = [];
      let extractedFullName: string | undefined;
      let extractedHeadline: string | undefined;
      let extractedObjective: string | undefined;
      let extractedEmail: string | undefined;
      let extractedPhone = localSignals.phone;
      let extractedGithub = localSignals.githubUrl;
      let extractedLinkedin = localSignals.linkedinUrl;
      let parseEngineUsed = 'LOCAL_FALLBACK';

      try {
        const parsed = await aiServiceClient.parseCvPdf(
          {
            rawText: rawText || fileName,
            pdfBase64,
            strictVerbatim: true,
          },
          req.correlationId
        );
        parseEngineUsed = parsed.analysisEngine || 'GEMINI_STRUCTURED_JSON';
        if (Array.isArray(parsed.skills)) {
          // Sử dụng trực tiếp danh sách kỹ năng đã qua bộ lọc Zero-Fabrication của AI Service
          aiSkills = parsed.skills;
        }
        if (Array.isArray(parsed.projects)) {
          aiProjects = parsed.projects;
        }
        if (Array.isArray(parsed.workExperience)) {
          aiWorkExp = parsed.workExperience;
        }
        if (Array.isArray(parsed.education)) {
          aiEducation = parsed.education;
        }
        if (Array.isArray(parsed.awardsAndCerts)) {
          aiAwards = parsed.awardsAndCerts;
        }
        if (parsed.fullName) extractedFullName = parsed.fullName;
        if (parsed.headline) extractedHeadline = parsed.headline;
        if (parsed.careerObjective) extractedObjective = parsed.careerObjective;
        if (parsed.email) extractedEmail = parsed.email;
        if (parsed.phone) extractedPhone = parsed.phone;
        if (parsed.githubUrl) extractedGithub = parsed.githubUrl;
        if (parsed.linkedinUrl) extractedLinkedin = parsed.linkedinUrl;
      } catch {
        // Local extraction already captured tech keywords & contact links
      }

      const nowIso = new Date().toISOString();

      // Khi previewOnly = true (Hộp thoại Đối soát thông minh): trả về NGUYÊN BẢN dữ liệu bóc tách từ tệp PDF vừa tải lên,
      // TUYỆT ĐỐI KHÔNG trộn lẫn hay lấy dữ liệu hồ sơ cũ (như Nguyễn Văn An) đè lên kết quả của tệp PDF mới!
      if (previewOnly) {
        const purePreviewSkills = Array.from(new Set(aiSkills));
        const purePreviewCvData = normalizeCvData(
          {
            fileName,
            updatedAt: nowIso,
            extractedAt: nowIso,
            fullName: extractedFullName || '',
            candidateName: extractedFullName || '',
            headline: extractedHeadline || '',
            targetRole: extractedHeadline || '',
            careerObjective: extractedObjective || '',
            summaryBio: extractedObjective || '',
            email: extractedEmail || '',
            phone: extractedPhone || '',
            githubUrl: extractedGithub || '',
            linkedinUrl: extractedLinkedin || '',
            skills: purePreviewSkills,
            externalSkills: purePreviewSkills.map((name) => ({
              name,
              note: `Trích xuất xác thực từ ${fileName}`,
            })),
            projects: aiProjects,
            workExperience: aiWorkExp,
            education: aiEducation,
            awardsAndCerts: aiAwards,
          },
          undefined,
          extractedEmail || ''
        );

        res.json({
          fileName,
          mode: 'PARSE_PDF',
          analysisEngine: parseEngineUsed,
          persisted: false,
          overwriteProfile: false,
          updatedAt: nowIso,
          cvParsedData: purePreviewCvData,
        });
        return;
      }

      const mergedSkills = overwriteProfile
        ? Array.from(new Set(aiSkills))
        : Array.from(new Set([...currentCv.skills, ...aiSkills]));

      const extractedCvData = normalizeCvData(
        {
          ...currentCv,
          fileName,
          updatedAt: nowIso,
          extractedAt: nowIso,
          fullName: overwriteProfile
            ? extractedFullName || currentCv.fullName
            : currentCv.fullName || extractedFullName || '',
          headline: overwriteProfile
            ? extractedHeadline || currentCv.headline
            : currentCv.headline || extractedHeadline || '',
          careerObjective: overwriteProfile
            ? extractedObjective || currentCv.careerObjective
            : currentCv.careerObjective || extractedObjective || '',
          email: extractedEmail || currentCv.email,
          phone: overwriteProfile
            ? extractedPhone || currentCv.phone
            : currentCv.phone || extractedPhone || '',
          githubUrl: overwriteProfile
            ? extractedGithub || currentCv.githubUrl
            : currentCv.githubUrl || extractedGithub || '',
          linkedinUrl: overwriteProfile
            ? extractedLinkedin || currentCv.linkedinUrl
            : currentCv.linkedinUrl || extractedLinkedin || '',
          skills: mergedSkills,
          externalSkills: mergedSkills.map((name) => ({
            name,
            note: `Trích xuất xác thực từ ${fileName}`,
          })),
          projects: aiProjects.length > 0 ? aiProjects : currentCv.projects,
          workExperience: aiWorkExp.length > 0 ? aiWorkExp : currentCv.workExperience,
          education: aiEducation.length > 0 ? aiEducation : currentCv.education,
          awardsAndCerts: aiAwards.length > 0 ? aiAwards : currentCv.awardsAndCerts,
        },
        overwriteProfile ? undefined : existingProfile,
        account?.email
      );

      if (!previewOnly) {
        await db
          .update(userProfiles)
          .set({
            fullName: overwriteProfile
              ? extractedCvData.fullName || existingProfile?.fullName || ''
              : existingProfile?.fullName || extractedCvData.fullName || '',
            bio: overwriteProfile
              ? extractedCvData.headline || existingProfile?.bio || null
              : existingProfile?.bio || extractedCvData.headline || null,
            careerGoal: overwriteProfile
              ? extractedCvData.careerObjective || existingProfile?.careerGoal || null
              : existingProfile?.careerGoal || extractedCvData.careerObjective || null,
            phone: overwriteProfile
              ? extractedCvData.phone || existingProfile?.phone || null
              : existingProfile?.phone || extractedCvData.phone || null,
            githubUrl: overwriteProfile
              ? extractedCvData.githubUrl || existingProfile?.githubUrl || null
              : existingProfile?.githubUrl || extractedCvData.githubUrl || null,
            linkedinUrl: overwriteProfile
              ? extractedCvData.linkedinUrl || existingProfile?.linkedinUrl || null
              : existingProfile?.linkedinUrl || extractedCvData.linkedinUrl || null,
            cvParsedData: extractedCvData,
            updatedAt: new Date(),
          })
          .where(eq(userProfiles.accountId, accountId));
      }

      res.json({
        fileName,
        mode: 'PARSE_PDF',
        analysisEngine: parseEngineUsed,
        persisted: !previewOnly,
        overwriteProfile,
        updatedAt: nowIso,
        cvParsedData: extractedCvData,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const mergedCv = normalizeCvData(
      {
        ...currentCv,
        ...(resumeData || {}),
        fileName: (resumeData?.fileName as string) || fileName || currentCv.fileName,
        updatedAt: nowIso,
      },
      overwriteProfile ? undefined : existingProfile,
      account?.email
    );

    await db
      .update(userProfiles)
      .set({
        fullName:
          overwriteProfile || !existingProfile?.fullName
            ? mergedCv.fullName || existingProfile?.fullName || ''
            : existingProfile.fullName,
        phone:
          overwriteProfile || !existingProfile?.phone
            ? mergedCv.phone || existingProfile?.phone || null
            : existingProfile.phone,
        githubUrl:
          overwriteProfile || !existingProfile?.githubUrl
            ? mergedCv.githubUrl || existingProfile?.githubUrl || null
            : existingProfile.githubUrl,
        linkedinUrl:
          overwriteProfile || !existingProfile?.linkedinUrl
            ? mergedCv.linkedinUrl || existingProfile?.linkedinUrl || null
            : existingProfile.linkedinUrl,
        bio: mergedCv.headline || existingProfile?.bio,
        careerGoal: mergedCv.careerObjective || existingProfile?.careerGoal,
        cvParsedData: mergedCv,
        updatedAt: new Date(),
      })
      .where(eq(userProfiles.accountId, accountId));

    res.json({
      fileName: mergedCv.fileName,
      mode: 'SAVE_RESUME',
      overwriteProfile,
      updatedAt: nowIso,
      cvParsedData: mergedCv,
    });
  } catch (err) {
    next(err);
  }
}

profileRouter.post('/me/cv/upload', requireAuth, handleUploadCv);
profileRouter.post('/me/cv', requireAuth, handleUploadCv);

/**
 * Route `POST /api/v1/interviews/screen-cv` — Vòng 1 Phỏng vấn AI: Rà soát mức độ khớp giữa CV và JD (MIỄN PHÍ — 0 credit).
 *
 * - **Mục tiêu:** Hợp nhất kỹ năng tự khai trên CV với kỹ năng đã được học viện xác thực (`student_skill_states`),
 *   gọi `aiServiceClient.screenCv()` (`apps/ai-service/src/api/routes/career_ai.py` -> `POST /api/v1/ai/mock-interviews/round1-cv-defense`)
 *   để chấm điểm khớp `matchPercent`, chỉ ra lỗ hổng kỹ năng (`missingKeywordsOrGaps`) và tạo bản ghi `mock_interviews (status = 'CV_SCREENING')`.
 * - **Fallback:** Đã tính sẵn điểm so khớp từ khóa JD vs CV cục bộ nên vẫn chạy trơn tru nếu AI Service tạm ngắt.
 * - **Liên kết luồng:** Frontend gọi từ `profileInterviewApi.screenCvAgainstJd()`. Đọc `user_profiles`, `student_skill_states`, `skills`; ghi `mock_interviews`.
 */
// Bộ đệm SHA-256 kết quả rà soát Vòng 1 CV-JD & giới hạn tần suất chống lạm dụng API miễn phí
const _cvScreeningCache = new Map<
  string,
  { cachedAtMs: number; cvScreeningResult: Record<string, unknown> }
>();
const _cvScreeningRateTracker = new Map<number, number[]>();

function checkAndRecordUncachedScreening(accountId: number): boolean {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const recent = (_cvScreeningRateTracker.get(accountId) || []).filter(
    (ts) => now - ts < windowMs
  );
  if (recent.length >= 10) {
    _cvScreeningRateTracker.set(accountId, recent);
    return false;
  }
  recent.push(now);
  _cvScreeningRateTracker.set(accountId, recent);
  return true;
}

/** Route `POST /api/v1/interviews/extract-jd` — Bóc tách văn bản JD từ tệp `.pdf`, `.txt`, `.md` qua PyMuPDF 2D / Gemini PDF Vision. */
profileRouter.post('/interviews/extract-jd', requireAuth, async (req, res, next) => {
  try {
    const contentType = String(req.headers['content-type'] || '');
    let fileName = 'JD_Tuyen_Dung.pdf';
    let rawText = '';
    let pdfBase64: string | undefined;

    if (contentType.toLowerCase().includes('multipart/form-data')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const webReq = new Response(Buffer.concat(chunks), {
        headers: { 'content-type': contentType },
      });
      const formData = await webReq.formData();
      const fileEntry = formData.get('file') || formData.get('jd') || formData.get('pdf');
      if (fileEntry && typeof fileEntry === 'object' && 'arrayBuffer' in fileEntry) {
        const f = fileEntry as File;
        if (f.name) fileName = f.name;
        const buf = Buffer.from(await f.arrayBuffer());
        const isPdf =
          fileName.toLowerCase().endsWith('.pdf') ||
          String(f.type || '').toLowerCase().includes('pdf') ||
          buf.subarray(0, 5).toString('ascii') === '%PDF-';
        if (isPdf) {
          pdfBase64 = buf.toString('base64');
          rawText = extractReadableTextFromPdfBuffer(buf);
        } else {
          rawText = buf.toString('utf8').trim();
        }
      }
    } else {
      const body = (req.body || {}) as Record<string, unknown>;
      fileName = String(body.fileName || fileName);
      rawText = typeof body.rawText === 'string' ? body.rawText : '';
      pdfBase64 = typeof body.pdfBase64 === 'string' ? body.pdfBase64 : undefined;
    }

    try {
      const aiJd = await aiServiceClient.extractJdPdf(
        { pdfBase64, rawText, fileName },
        req.correlationId
      );
      res.json({
        fileName,
        jdText: aiJd.jdText || rawText.slice(0, 10000),
        companyName: aiJd.companyName,
        roleTitle: aiJd.roleTitle,
        detectedLevel: aiJd.detectedLevel,
        interviewerPersona: aiJd.interviewerPersona,
        extractionEngine: aiJd.extractionEngine,
        pageCount: aiJd.pageCount,
      });
      return;
    } catch {
      res.json({
        fileName,
        jdText: rawText.slice(0, 10000),
        extractionEngine: pdfBase64 ? 'LOCAL_PDF_FALLBACK' : 'DIRECT_UTF8_TEXT',
        pageCount: rawText ? 1 : 0,
      });
    }
  } catch (err) {
    next(err);
  }
});

// 5.3 POST /interviews/screen-cv (Stage 1 Gate — SHA-256 cached + rate-limited)
const screenCvSchema = z.object({
  targetLevel: z.enum(['INTERN', 'FRESHER', 'JUNIOR', 'SENIOR']),
  targetRole: z.string().min(2),
  targetCompany: z.string().optional(),
  jdRawText: z.string().min(10),
});

interface PlannedInterviewQuestion {
  turnIndex: number;
  stageTag: string;
  focusSkill: string;
  text: string;
  questionText: string;
  expectedMechanisms: string[];
}

/** Sinh bộ 4 lượt câu hỏi phỏng vấn chuẩn Hội đồng Kỹ thuật người thật (dự phòng khi AI Service ngoại tuyến). */
function buildRoleAdaptiveInterviewQuestions(params: {
  candidateName: string;
  targetRole: string;
  targetLevel: string;
  jdRawText: string;
  projectTitle?: string;
}): PlannedInterviewQuestion[] {
  const combined = `${params.targetRole} ${params.jdRawText}`.toLowerCase();
  const shortName = (params.candidateName || 'bạn').trim().split(/\s+/).pop() || 'bạn';
  const projectRef = params.projectTitle
    ? `dự án "${params.projectTitle}"`
    : 'dự án kỹ thuật chính trong CV';

  const q1: PlannedInterviewQuestion = {
    turnIndex: 0,
    stageTag: 'Lượt 1/4 · Xác minh Đồ án thực tế trong CV',
    focusSkill: 'Architecture',
    text: `Chào ${shortName}, mình đi thẳng vào hồ sơ nhé. Trong ${projectRef}, bạn trực tiếp thiết kế luồng xử lý cốt lõi nào và điểm nghẽn kỹ thuật khó nhất bạn đã giải quyết là gì?`,
    questionText: `Chào ${shortName}, mình đi thẳng vào hồ sơ nhé. Trong ${projectRef}, bạn trực tiếp thiết kế luồng xử lý cốt lõi nào và điểm nghẽn kỹ thuật khó nhất bạn đã giải quyết là gì?`,
    expectedMechanisms: ['luồng dữ liệu / kiến trúc thành phần', 'điểm nghẽn thực tế', 'cơ chế khắc phục'],
  };

  const q2: PlannedInterviewQuestion = {
    turnIndex: 1,
    stageTag: 'Lượt 2/4 · Hỏi vặn sâu từ câu trả lời Lượt 1',
    focusSkill: 'Scalability & Reliability',
    text: `Từ thiết kế của ${projectRef} bạn vừa nêu, nếu lưu lượng truy cập tăng đột biến gấp 10 lần hoặc một dịch vụ phụ thuộc bị chậm, thành phần nào sẽ nghẽn trước và bạn bảo vệ nó thế nào?`,
    questionText: `Từ thiết kế của ${projectRef} bạn vừa nêu, nếu lưu lượng truy cập tăng đột biến gấp 10 lần hoặc một dịch vụ phụ thuộc bị chậm, thành phần nào sẽ nghẽn trước và bạn bảo vệ nó thế nào?`,
    expectedMechanisms: ['connection pool / lock / memory bottleneck', 'cache / queue / timeout / circuit breaker'],
  };

  if (combined.includes('kafka') || combined.includes('spark') || combined.includes('data')) {
    return [
      q1,
      q2,
      {
        turnIndex: 2,
        stageTag: `Lượt 3/4 · Kỹ thuật Cốt lõi theo JD (${params.targetLevel})`,
        focusSkill: 'Kafka / PySpark Streaming',
        text: 'Sang yêu cầu chính của JD nhé: khi luồng sự kiện từ Kafka vào PySpark gặp bản tin gửi trùng và đến trễ vài phút, bạn kết hợp Watermark với cơ chế chống ghi đúp xuống tầng Silver như thế nào?',
        questionText: 'Sang yêu cầu chính của JD nhé: khi luồng sự kiện từ Kafka vào PySpark gặp bản tin gửi trùng và đến trễ vài phút, bạn kết hợp Watermark với cơ chế chống ghi đúp xuống tầng Silver như thế nào?',
        expectedMechanisms: ['withWatermark', 'idempotent deduplication theo event_id', 'state cleanup'],
      },
      {
        turnIndex: 3,
        stageTag: 'Lượt 4/4 · Chẩn đoán Sự cố Production',
        focusSkill: 'Data Skew & Spark Tuning',
        text: 'Câu cuối: một job tổng hợp dữ liệu ban đêm bình thường chạy 15 phút nay treo ở 99% suốt 2 tiếng do lệch phân vùng (Data Skew). Bước đầu tiên bạn kiểm tra và xử lý là gì?',
        questionText: 'Câu cuối: một job tổng hợp dữ liệu ban đêm bình thường chạy 15 phút nay treo ở 99% suốt 2 tiếng do lệch phân vùng (Data Skew). Bước đầu tiên bạn kiểm tra và xử lý là gì?',
        expectedMechanisms: ['Spark UI / hot key distribution', 'Broadcast Join hoặc Salting key'],
      },
    ];
  }

  if (
    combined.includes('backend') ||
    combined.includes('typescript') ||
    combined.includes('node') ||
    combined.includes('distributed')
  ) {
    return [
      q1,
      q2,
      {
        turnIndex: 2,
        stageTag: `Lượt 3/4 · Giao dịch ACID & Concurrency (${params.targetLevel})`,
        focusSkill: 'PostgreSQL Transaction & Idempotency',
        text: 'Giả sử cổng thanh toán bắn đồng thời 3 webhook trùng nhau cho cùng một đơn hàng do mạng chập chờn. Ở tầng PostgreSQL, bạn khóa và kiểm tra ràng buộc thế nào để không cộng tiền hai lần?',
        questionText: 'Giả sử cổng thanh toán bắn đồng thời 3 webhook trùng nhau cho cùng một đơn hàng do mạng chập chờn. Ở tầng PostgreSQL, bạn khóa và kiểm tra ràng buộc thế nào để không cộng tiền hai lần?',
        expectedMechanisms: ['UNIQUE constraint / idempotency key', 'SELECT FOR UPDATE hoặc ON CONFLICT', 'ACID transaction'],
      },
      {
        turnIndex: 3,
        stageTag: 'Lượt 4/4 · Chẩn đoán Sự cố Độ trễ P95',
        focusSkill: 'PostgreSQL Indexing & Redis Cache',
        text: 'Câu cuối: trên môi trường Production, độ trễ P95 của API danh sách chính bỗng vọt từ 80ms lên 4 giây và CPU PostgreSQL chạm 95%. Bạn khoanh vùng nguyên nhân và hạ nhiệt theo thứ tự nào?',
        questionText: 'Câu cuối: trên môi trường Production, độ trễ P95 của API danh sách chính bỗng vọt từ 80ms lên 4 giây và CPU PostgreSQL chạm 95%. Bạn khoanh vùng nguyên nhân và hạ nhiệt theo thứ tự nào?',
        expectedMechanisms: ['EXPLAIN ANALYZE / pg_stat_activity', 'missing index / lock contention', 'connection pool / cache'],
      },
    ];
  }

  return [
    q1,
    q2,
    {
      turnIndex: 2,
      stageTag: `Lượt 3/4 · Kiến trúc Hybrid RAG & Vector DB (${params.targetLevel})`,
      focusSkill: 'Hybrid RAG & pgvector',
      text: 'Sang mảng hệ thống AI theo JD nhé: vì sao tìm kiếm thuần Vector dễ trượt các mã lỗi hoặc tên hàm chính xác, và khi lọc quyền truy cập tài liệu theo phòng ban trên PostgreSQL bạn đặt điều kiện lọc ở bước nào?',
      questionText: 'Sang mảng hệ thống AI theo JD nhé: vì sao tìm kiếm thuần Vector dễ trượt các mã lỗi hoặc tên hàm chính xác, và khi lọc quyền truy cập tài liệu theo phòng ban trên PostgreSQL bạn đặt điều kiện lọc ở bước nào?',
      expectedMechanisms: ['kết hợp BM25 / tsvector với Dense Vector (RRF)', 'pre-filtering RBAC trong WHERE SQL'],
    },
    {
      turnIndex: 3,
      stageTag: 'Lượt 4/4 · Kiểm soát Ảo giác & Chịu lỗi Production',
      focusSkill: 'LLMOps & Guardrails',
      text: 'Câu cuối: nếu tài liệu nội bộ không có thông tin cho câu hỏi của người dùng hoặc API mô hình chính bị lỗi 429 quá tải, bạn thiết kế rào chắn từ chối và cơ chế dự phòng ra sao để hệ thống không bịa câu trả lời?',
      questionText: 'Câu cuối: nếu tài liệu nội bộ không có thông tin cho câu hỏi của người dùng hoặc API mô hình chính bị lỗi 429 quá tải, bạn thiết kế rào chắn từ chối và cơ chế dự phòng ra sao để hệ thống không bịa câu trả lời?',
      expectedMechanisms: ['ngưỡng điểm tin cậy / trích dẫn xác thực', 'circuit breaker / fallback model'],
    },
  ];
}

/** Chấm điểm cục bộ dự phòng theo Thực chất Kỹ thuật & Trung thực (KHÔNG thưởng điểm đếm chữ, KHÔNG phạt từ ngập ngừng). */
function evaluateCandidateAnswerQuality(
  answer: string,
  jdRawText: string,
  questionText: string,
  cvSkills: string[] = [],
  focusSkill = ''
) {
  const clean = answer.trim();
  const lower = clean.toLowerCase();
  const wordCount = clean.split(/\s+/).filter(Boolean).length;

  const isHonestUnfamiliar =
    wordCount <= 55 &&
    /\b((em|mình|tôi)\s+(chưa|không)\s+(biết|rõ|nắm rõ|chắc|từng làm|đụng tới|có kinh nghiệm)|xin phép bỏ qua|i don't know)\b/i.test(
      lower
    );

  if (isHonestUnfamiliar) {
    const cvBlob = cvSkills.join(' ').toLowerCase();
    const probeTokens = `${focusSkill} ${questionText}`
      .toLowerCase()
      .split(/[^a-z0-9+#._-]+/)
      .filter((t) => t.length >= 3 && !['khi', 'bạn', 'làm', 'sao', 'câu', 'tầng'].includes(t));
    const claimedInCv = probeTokens.some((tk) => cvBlob.includes(tk));
    return {
      score: claimedInCv ? 34 : 48,
      wordCount,
      hasMetrics: false,
      keywordHits: 0,
      answerCategory: claimedInCv ? 'HONEST_UNFAMILIAR_CV_MISMATCH' : 'HONEST_UNFAMILIAR',
      cvClaimMismatch: claimedInCv,
      feedback: claimedInCv
        ? 'Ứng viên thừa nhận chưa nắm rõ nội dung này, nhưng kỹ năng tương ứng đang được ghi trong CV. Cần rà soát lại tính nhất quán của CV.'
        : 'Ứng viên trả lời thẳng thắn là chưa từng làm/chưa nắm rõ thay vì đoán mò. Ghi nhận thái độ trung thực kỹ thuật; cần ôn bổ sung theo JD.',
    };
  }

  const refTokens = new Set(
    `${jdRawText} ${questionText}`
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 4)
  );
  const ansTokens = lower
    .replace(/[^\p{L}\p{N}\s_]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 4);

  let keywordHits = 0;
  const matchedSet = new Set<string>();
  for (const tk of ansTokens) {
    if (refTokens.has(tk) && !matchedSet.has(tk)) {
      matchedSet.add(tk);
      keywordHits += 1;
    }
  }

  const hasMetrics = /\b(\d+%|\d+\s*(ms|s|giây|mb|gb|rps|fps|px|pixel|x)|o\(1\)|o\(n|p95|p99|f1)\b/i.test(clean);
  const hasMechanism =
    /\b(select for update|unique|index|transaction|acid|redis|cache|ttl|queue|kafka|watermark|spark|pgvector|hnsw|tsvector|rrf|where|timeout|circuit breaker|explain analyze|pytorch|tensorflow|opencv|yolo|cnn|resnet|transformer|attention|ocr|ctc|loss|epoch|batch|onnx|tensorrt|drift|lora|fastapi|docker|asyncio|kotlin|swift|tiền xử lý|trích xuất đặc trưng|huấn luyện|suy luận|bất đồng bộ|hàng đợi|chỉ mục|khóa giao dịch)\b/i.test(
      lower
    );
  const hasFluff =
    /\b(công nghệ hiện đại|code sạch|làm việc nhóm|best practice|tối ưu hóa toàn diện|hiệu năng vượt trội)\b/i.test(
      lower
    );

  if (keywordHits === 0 && !hasMechanism && !hasMetrics && hasFluff) {
    return {
      score: 20,
      wordCount,
      hasMetrics: false,
      keywordHits,
      answerCategory: 'OFF_TOPIC_OR_EVASIVE',
      cvClaimMismatch: false,
      feedback:
        'Câu trả lời mang tính chung chung hoặc lệch trọng tâm câu hỏi, chưa chỉ ra được cơ chế kỹ thuật cụ thể.',
    };
  }

  const mechanismScore = hasMechanism ? 28 : 8;
  const relevanceScore = Math.min(42, keywordHits * 8);
  const metricBonus = hasMetrics ? 12 : 4;
  const rawScore = 18 + mechanismScore + relevanceScore + metricBonus;
  const score = Math.min(95, Math.max(36, rawScore));

  return {
    score,
    wordCount,
    hasMetrics,
    keywordHits,
    answerCategory: score >= 75 ? 'STRONG_TECHNICAL' : 'PARTIAL_TECHNICAL',
    cvClaimMismatch: false,
    feedback:
      score >= 75
        ? 'Câu trả lời đi đúng cơ chế kỹ thuật trọng tâm của bài toán.'
        : 'Đã nêu được hướng tiếp cận ban đầu nhưng cần đi sâu hơn vào cơ chế ràng buộc và kịch bản lỗi biên.',
  };
}

profileRouter.post(
  '/interviews/screen-cv',
  requireAuth,
  validate(screenCvSchema),
  async (req, res, next) => {
    try {
      const accountId = req.user!.id;
      const { targetLevel, targetRole, targetCompany, jdRawText } = req.body;

      const [[profile], userSkillStates, allSkills] = await Promise.all([
        db
          .select()
          .from(userProfiles)
          .where(eq(userProfiles.accountId, accountId))
          .limit(1),
        db
          .select()
          .from(studentSkillStates)
          .where(eq(studentSkillStates.accountId, accountId)),
        db.select().from(skills),
      ]);

      const skillMap = new Map(allSkills.map((s) => [s.id, s]));
      const rawCv = (profile?.cvParsedData ?? {}) as Record<string, unknown>;
      const cvSkills = Array.isArray(rawCv.skills)
        ? (rawCv.skills as string[]).map((s) => String(s))
        : [];
      const cvProjects = Array.isArray(rawCv.projects) ? rawCv.projects : [];
      const cvWork = Array.isArray(rawCv.workExperience) ? rawCv.workExperience : [];
      const learnedSkillNames = userSkillStates
        .map((ss) => skillMap.get(ss.skillId)?.name || '')
        .filter(Boolean);

      const allCandidateSkills = Array.from(new Set([...cvSkills, ...learnedSkillNames]));
      const hasMinimumCvContent =
        allCandidateSkills.length > 0 || cvProjects.length > 0 || cvWork.length > 0;

      const cacheDigest = createHash('sha256')
        .update(
          JSON.stringify({
            accountId,
            cvSkills,
            projCount: cvProjects.length,
            workCount: cvWork.length,
            learnedSkillNames,
            targetLevel,
            targetRole: targetRole.trim(),
            jdRawText: jdRawText.trim(),
          })
        )
        .digest('hex');

      const cachedEntry = _cvScreeningCache.get(cacheDigest);
      const cacheFresh = cachedEntry && Date.now() - cachedEntry.cachedAtMs < 30 * 60 * 1000;

      let cvScreeningResult: {
        matchPercent: number;
        matchScore: number;
        passedGate: boolean;
        canProceedStretch?: boolean;
        gateStatus?: string;
        hasMinimumCvContent: boolean;
        detectedCompanyName?: string;
        detectedRoleTitle?: string;
        detectedLevel?: string;
        interviewerPersona?: {
          name: string;
          title: string;
          gender: string;
          domainFamily?: string;
        };
        sectionScores?: {
          coreSkillsPct?: number;
          projectRelevancePct?: number;
          foundationsPct?: number;
          skillsCoveragePct?: number;
          projectImpactPct?: number;
          credentialsPct?: number;
        };
        matchedSkills: string[];
        layoutAndPresentationFeedback: string;
        jdMatchEvaluation: string;
        missingKeywordsOrGaps: string[];
      };

      if (cacheFresh && cachedEntry) {
        cvScreeningResult = cachedEntry.cvScreeningResult as typeof cvScreeningResult;
      } else {
        if (!checkAndRecordUncachedScreening(accountId)) {
          res.status(429).json({
            code: 'CV_SCREENING_RATE_LIMIT',
            message:
              'Bạn đã thực hiện rà soát CV-JD quá 10 lần liên tiếp trong 10 phút. Vui lòng chỉnh sửa CV hoàn chỉnh rồi thử lại sau ít phút.',
          });
          return;
        }

        const jdLower = jdRawText.toLowerCase();
        let matchedSkills = allCandidateSkills.filter((sk) => {
          const firstToken = sk.toLowerCase().split(/[\s/&]+/)[0] || '';
          return firstToken.length >= 2 && jdLower.includes(firstToken);
        });

        const jdExpectedTechs = KNOWN_TECH_KEYWORDS.filter((kw) =>
          jdLower.includes(kw.toLowerCase())
        );
        const candidateLowerJoin = allCandidateSkills.join(' ').toLowerCase();
        let missingKeywordsOrGaps = jdExpectedTechs
          .filter((kw) => !candidateLowerJoin.includes(kw.toLowerCase()))
          .map((kw) => `Bổ sung minh chứng dự án thực tế cho kỹ năng yêu cầu trong JD: ${kw}`);

        if (!hasMinimumCvContent) {
          const emptyMsg =
            'Hồ sơ CV hiện chưa có dữ liệu Kỹ năng hoặc Dự án thực tế. Vui lòng sang trang Hồ sơ & CV tải lên bản PDF CV hoàn chỉnh trước khi bắt đầu phỏng vấn.';
          cvScreeningResult = {
            matchPercent: 0,
            matchScore: 0,
            passedGate: false,
            hasMinimumCvContent: false,
            matchedSkills: [],
            layoutAndPresentationFeedback: emptyMsg,
            jdMatchEvaluation: emptyMsg,
            missingKeywordsOrGaps:
              missingKeywordsOrGaps.length > 0
                ? missingKeywordsOrGaps
                : ['Cần tải lên tệp PDF CV có mục Kỹ năng và Dự án cụ thể trước khi đối chiếu JD.'],
          };
        } else {
          let matchPercent =
            jdExpectedTechs.length > 0
              ? Math.min(
                  95,
                  Math.max(
                    18,
                    Math.round(
                      20 +
                        ((jdExpectedTechs.length - missingKeywordsOrGaps.length) /
                          jdExpectedTechs.length) *
                          72
                    )
                  )
                )
              : matchedSkills.length > 0
                ? Math.min(90, 48 + matchedSkills.length * 9)
                : 26;

          let layoutFeedback =
            cvProjects.length > 0
              ? `Hồ sơ có ${cvProjects.length} dự án và ${allCandidateSkills.length} nhóm kỹ năng đã đồng bộ.`
              : 'CV chưa tách rõ mục Dự án / Kinh nghiệm kèm số liệu đo lường; nên bổ sung ở trang Hồ sơ & CV.';
          let jdMatchEvaluation = `Hồ sơ đạt độ phù hợp ${matchPercent}% so với yêu cầu vị trí ${targetRole} (${targetLevel}).`;
          let aiGateStatus: string | undefined;
          let aiCanStretch: boolean | undefined;
          let detectedCompanyName = (targetCompany || '').trim() || undefined;
          let detectedRoleTitle = targetRole;
          let detectedLevel: string | undefined = targetLevel;
          let interviewerPersona:
            | { name: string; title: string; gender: string; domainFamily?: string }
            | undefined;
          let sectionScores:
            | {
                coreSkillsPct?: number;
                projectRelevancePct?: number;
                foundationsPct?: number;
                skillsCoveragePct?: number;
                projectImpactPct?: number;
                credentialsPct?: number;
              }
            | undefined;

          try {
            const aiResult = await aiServiceClient.screenCv(
              {
                cvData: { ...rawCv, skills: allCandidateSkills },
                targetLevel,
                targetRole,
                targetCompany,
                jdRawText,
              },
              req.correlationId
            );
            const aiScore = aiResult.matchScore ?? aiResult.match_score;
            if (typeof aiScore === 'number') {
              matchPercent = aiScore;
            }
            if (typeof aiResult.passedGate === 'boolean') {
              aiCanStretch = aiResult.canProceedStretch ?? aiResult.passedGate;
            }
            if (aiResult.gateStatus) aiGateStatus = aiResult.gateStatus;
            if (aiResult.detectedCompanyName) detectedCompanyName = aiResult.detectedCompanyName;
            if (aiResult.detectedRoleTitle) detectedRoleTitle = aiResult.detectedRoleTitle;
            if (aiResult.detectedLevel) detectedLevel = aiResult.detectedLevel;
            if (aiResult.interviewerPersona) interviewerPersona = aiResult.interviewerPersona;
            if (aiResult.sectionScores) sectionScores = aiResult.sectionScores;
            if (Array.isArray(aiResult.matchedSkills) && aiResult.matchedSkills.length > 0) {
              matchedSkills = aiResult.matchedSkills;
            }
            const aiMissing = aiResult.missingSkills ?? aiResult.missing_skills;
            if (Array.isArray(aiMissing) && aiMissing.length > 0) {
              missingKeywordsOrGaps = aiMissing;
            }
            if (aiResult.layoutAndPresentationFeedback) {
              layoutFeedback = aiResult.layoutAndPresentationFeedback;
            }
            if (aiResult.jdMatchEvaluation || aiResult.feedback) {
              jdMatchEvaluation = String(aiResult.jdMatchEvaluation || aiResult.feedback);
            }
          } catch {
            // Deterministic JD vs CV + 3T Skill Mastery comparison already computed
          }

          if (missingKeywordsOrGaps.length === 0) {
            missingKeywordsOrGaps = [
              'Có thể bổ sung thêm số liệu kết quả thực tế (độ trễ, thông lượng hoặc tỷ lệ chính xác) cho dự án chính trong CV.',
            ];
          }

          const passedGate =
            hasMinimumCvContent &&
            (aiCanStretch !== undefined ? aiCanStretch : matchPercent >= 45);
          const gateStatus =
            aiGateStatus ||
            (!passedGate
              ? 'DOMAIN_MISMATCH_BLOCKED'
              : matchPercent >= 65
                ? 'PASS'
                : 'STRETCH_WARNING');

          cvScreeningResult = {
            matchPercent,
            matchScore: matchPercent,
            passedGate,
            canProceedStretch: passedGate,
            gateStatus,
            hasMinimumCvContent,
            detectedCompanyName,
            detectedRoleTitle,
            detectedLevel,
            interviewerPersona,
            sectionScores,
            matchedSkills,
            layoutAndPresentationFeedback: layoutFeedback,
            jdMatchEvaluation,
            missingKeywordsOrGaps,
          };
        }

        _cvScreeningCache.set(cacheDigest, {
          cachedAtMs: Date.now(),
          cvScreeningResult,
        });
      }

      const persistedRoleTitle = cvScreeningResult.detectedRoleTitle || targetRole;
      const [interview] = await db
        .insert(mockInterviews)
        .values({
          accountId,
          targetLevel,
          targetRole: persistedRoleTitle,
          jdRawText,
          cvScreeningResult,
          transcriptLog: [],
          status: 'CV_SCREENING',
        })
        .returning();

      res.status(201).json({
        interviewId: String(interview!.id),
        status: 'CV_SCREENING',
        matchPercent: cvScreeningResult.matchPercent,
        passedGate: cvScreeningResult.passedGate,
        hasMinimumCvContent: cvScreeningResult.hasMinimumCvContent,
        cacheHit: Boolean(cacheFresh),
        creditDeducted: 0,
        availableCredits: profile?.interviewCredits ?? 0,
        matchedSkills: cvScreeningResult.matchedSkills,
        layoutAndPresentationFeedback: cvScreeningResult.layoutAndPresentationFeedback,
        jdMatchEvaluation: cvScreeningResult.jdMatchEvaluation,
        missingKeywordsOrGaps: cvScreeningResult.missingKeywordsOrGaps,
        cvScreeningResult,
        screeningResult: cvScreeningResult,
      });
    } catch (err) {
      next(err);
    }
  }
);

/** Route `POST /api/v1/interviews/tts` — Đọc câu hỏi phỏng vấn bằng giọng Neural `edge-tts` (`NamMinhNeural` / `HoaiMyNeural`). */
const ttsRequestSchema = z.object({
  text: z.string().min(2).max(1600),
  personaGender: z.enum(['male', 'female']).optional(),
  voiceId: z.string().optional(),
});

profileRouter.post(
  '/interviews/tts',
  requireAuth,
  validate(ttsRequestSchema),
  async (req, res, next) => {
    try {
      const ttsRes = await aiServiceClient.synthesizeInterviewTts(
        {
          text: req.body.text,
          personaGender: req.body.personaGender ?? 'male',
          voiceId: req.body.voiceId,
        },
        req.correlationId
      );
      res.json(ttsRes);
    } catch (err) {
      next(err);
    }
  }
);

/** Route `POST /api/v1/interviews/:interviewId/transcribe` — Gỡ băng câu trả lời thu âm của ứng viên qua `Faster-Whisper GPU` + từ điển CV/JD động. */
const sttRequestSchema = z.object({
  audioBase64: z.string().min(32),
  mimeType: z.string().optional(),
});

profileRouter.post(
  '/interviews/:interviewId/transcribe',
  requireAuth,
  validate(sttRequestSchema),
  async (req, res, next) => {
    try {
      const accountId = req.user!.id;
      const interviewId = Number(req.params.interviewId);

      const [[interview], [profile]] = await Promise.all([
        db.select().from(mockInterviews).where(eq(mockInterviews.id, interviewId)).limit(1),
        db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
      ]);

      if (!interview) {
        res.status(404).json({ code: 'INTERVIEW_NOT_FOUND', message: 'Không tìm thấy phiên phỏng vấn' });
        return;
      }
      if (Number(interview.accountId) !== Number(accountId)) {
        res.status(403).json({
          code: 'FORBIDDEN_INTERVIEW_OWNER',
          message: 'Bạn không có quyền thao tác trên phiên phỏng vấn của người khác',
        });
        return;
      }

      const rawCv = (profile?.cvParsedData ?? {}) as Record<string, unknown>;
      const cvSkills = Array.isArray(rawCv.skills)
        ? (rawCv.skills as string[]).map((s) => String(s))
        : [];
      const cvProjects = Array.isArray(rawCv.projects)
        ? (rawCv.projects as Array<Record<string, unknown>>)
        : [];
      const cvProjectHints = cvProjects
        .map((p) => `${String(p.name || p.title || '')} ${String(p.techStack || '')}`.trim())
        .filter(Boolean)
        .join(', ');
      const currentLog = Array.isArray(interview.transcriptLog)
        ? (interview.transcriptLog as Array<Record<string, unknown>>)
        : [];
      const lastAiPrompt = String(currentLog[currentLog.length - 1]?.text || '');

      const sttRes = await aiServiceClient.transcribeInterviewAudio(
        {
          audioBase64: req.body.audioBase64,
          mimeType: req.body.mimeType || 'audio/webm',
          contextHints: [
            interview.targetRole,
            interview.jdRawText.slice(0, 1200),
            cvSkills.join(', '),
            cvProjectHints,
            lastAiPrompt,
          ].filter(Boolean),
        },
        req.correlationId
      );

      res.json(sttRes);
    } catch (err) {
      next(err);
    }
  }
);

// 5.4 POST /interviews/:interviewId/start (Strict Ownership + Credit Gate + 4-Turn Tech-Lead Plan!)
profileRouter.post('/interviews/:interviewId/start', requireAuth, async (req, res, next) => {
  try {
    const accountId = req.user!.id;
    const interviewId = Number(req.params.interviewId);

    const [[profile], [interview]] = await Promise.all([
      db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
      db.select().from(mockInterviews).where(eq(mockInterviews.id, interviewId)).limit(1),
    ]);

    if (!interview) {
      res.status(404).json({
        success: false,
        status: 404,
        code: 'INTERVIEW_NOT_FOUND',
        message: 'Không tìm thấy phiên phỏng vấn',
      });
      return;
    }

    if (Number(interview.accountId) !== Number(accountId)) {
      res.status(403).json({
        success: false,
        status: 403,
        code: 'FORBIDDEN_INTERVIEW_OWNER',
        message: 'Bạn không có quyền truy cập phiên phỏng vấn của người khác',
      });
      return;
    }

    if (!profile) {
      const message =
        'Bạn hiện có 0 lượt phỏng vấn AI. Hãy đăng ký một đợt học chính thức tại 3T Academy để nhận ngay +4 lượt Luyện phỏng vấn 1-1!';
      res.status(402).json({
        success: false,
        status: 402,
        code: 'NO_INTERVIEW_CREDITS',
        message,
        error: {
          code: 'NO_INTERVIEW_CREDITS',
          message,
        },
      });
      return;
    }

    // Chỉ trừ 1 lượt phỏng vấn khi đây là lần `/start` ĐẦU TIÊN của phiên này (status vẫn là
    // `CV_SCREENING`) — nếu học viên gọi lại `/start` để tiếp tục phiên đã `IN_PROGRESS`
    // (ví dụ reload trang) thì không trừ thêm lượt.
    // Dùng 1 câu UPDATE nguyên tử `WHERE interview_credits > 0` để kiểm tra & trừ lượt cùng lúc,
    // tránh Race Condition khi nhiều request `/start` chạy đồng thời đọc cùng một giá trị cũ.
    let effectiveRemainingCredits = profile.interviewCredits;
    if (interview.status === 'CV_SCREENING') {
      const [deducted] = await db
        .update(userProfiles)
        .set({
          interviewCredits: sql`${userProfiles.interviewCredits} - 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(userProfiles.accountId, accountId), sql`${userProfiles.interviewCredits} > 0`))
        .returning();

      if (!deducted) {
        const message =
          'Bạn hiện có 0 lượt phỏng vấn AI. Hãy đăng ký một đợt học chính thức tại 3T Academy để nhận ngay +4 lượt Luyện phỏng vấn 1-1!';
        res.status(402).json({
          success: false,
          status: 402,
          code: 'NO_INTERVIEW_CREDITS',
          message,
          error: {
            code: 'NO_INTERVIEW_CREDITS',
            message,
          },
        });
        return;
      }
      effectiveRemainingCredits = deducted.interviewCredits;
    }

    const screeningObj = (interview.cvScreeningResult ?? {}) as Record<string, unknown>;
    if (screeningObj.hasMinimumCvContent === false) {
      res.status(400).json({
        success: false,
        status: 400,
        code: 'CV_REQUIRED_BEFORE_INTERVIEW',
        message:
          'Hồ sơ CV chưa có thông tin Kỹ năng/Dự án. Vui lòng cập nhật CV trước khi bước vào Vòng 2.',
      });
      return;
    }

    const rawCv = (profile.cvParsedData ?? {}) as Record<string, unknown>;
    const cvFullName =
      typeof rawCv.fullName === 'string' && rawCv.fullName.trim()
        ? rawCv.fullName.trim()
        : '';
    const effectiveCandidateName = cvFullName || profile.fullName || 'bạn';
    const projects = Array.isArray(rawCv.projects)
      ? (rawCv.projects as Array<Record<string, unknown>>)
      : [];
    const firstProjTitle = projects[0]
      ? String(projects[0].name || projects[0].title || '')
      : undefined;

    // Thu thập các câu hỏi đã đặt ở những phiên luyện tập gần đây để AI không lặp lại câu hỏi cũ
    const recentSessions = await db
      .select({ id: mockInterviews.id, transcriptLog: mockInterviews.transcriptLog })
      .from(mockInterviews)
      .where(eq(mockInterviews.accountId, accountId))
      .orderBy(desc(mockInterviews.createdAt))
      .limit(6);

    const previousQuestions: string[] = [];
    for (const sess of recentSessions) {
      if (Number(sess.id) === interviewId) continue;
      const logArr = Array.isArray(sess.transcriptLog)
        ? (sess.transcriptLog as Array<Record<string, unknown>>)
        : [];
      for (const item of logArr) {
        if (item.speaker === 'SENIOR_AI' && typeof item.text === 'string' && item.text.trim()) {
          previousQuestions.push(item.text.trim());
        }
      }
      if (previousQuestions.length >= 14) break;
    }

    let questionBank: PlannedInterviewQuestion[] = buildRoleAdaptiveInterviewQuestions({
      candidateName: effectiveCandidateName,
      targetRole: interview.targetRole,
      targetLevel: interview.targetLevel,
      jdRawText: interview.jdRawText,
      projectTitle: firstProjTitle,
    });

    let companyName =
      typeof screeningObj.detectedCompanyName === 'string' && screeningObj.detectedCompanyName.trim()
        ? screeningObj.detectedCompanyName.trim()
        : 'Doanh nghiệp tuyển dụng';
    let roleTitle =
      typeof screeningObj.detectedRoleTitle === 'string' && screeningObj.detectedRoleTitle.trim()
        ? screeningObj.detectedRoleTitle.trim()
        : interview.targetRole;
    const savedPersona = (screeningObj.interviewerPersona ?? {}) as Record<string, unknown>;
    let interviewerName =
      typeof savedPersona.name === 'string' && savedPersona.name.trim()
        ? savedPersona.name.trim()
        : 'Anh Lê Minh Khoa';
    let interviewerTitle =
      typeof savedPersona.title === 'string' && savedPersona.title.trim()
        ? savedPersona.title.trim()
        : `Tech Lead · ${roleTitle}`;
    let interviewerGender =
      typeof savedPersona.gender === 'string' && savedPersona.gender.toLowerCase() === 'female'
        ? 'female'
        : 'male';

    try {
      const planned = await aiServiceClient.planInterviewSession(
        {
          candidateName: effectiveCandidateName,
          cvData: rawCv,
          targetLevel: interview.targetLevel,
          targetRole: roleTitle,
          targetCompany: companyName,
          jdRawText: interview.jdRawText,
          previousQuestions: previousQuestions.slice(0, 14),
          sessionSeed: `${interviewId}-${Date.now()}`,
        },
        req.correlationId
      );
      if (planned.companyName) companyName = planned.companyName;
      if (planned.roleTitle) roleTitle = planned.roleTitle;
      if (planned.interviewerPersona?.name) interviewerName = planned.interviewerPersona.name;
      if (planned.interviewerPersona?.title) interviewerTitle = planned.interviewerPersona.title;
      if (planned.interviewerPersona?.gender) {
        interviewerGender =
          planned.interviewerPersona.gender.toLowerCase() === 'female' ? 'female' : 'male';
      }
      if (Array.isArray(planned.plannedQuestions) && planned.plannedQuestions.length >= 4) {
        questionBank = planned.plannedQuestions.slice(0, 6).map((q, idx) => ({
          turnIndex: idx,
          stageTag: (q.stageTag || 'Trao đổi chuyên môn').replace(
            /^(?:lượt|câu|chặng)\s*\d+(?:\/\d+)?\s*[·:\-–]?\s*/i,
            ''
          ),
          focusSkill: q.focusSkill || 'Chuyên môn kỹ thuật',
          text: q.questionText,
          questionText: q.questionText,
          expectedMechanisms: Array.isArray(q.expectedMechanisms) ? q.expectedMechanisms : [],
        }));
      }
    } catch {
      // Fallback to deterministic role-adaptive questions
    }

    const firstQ = questionBank[0]!;
    const cleanFirstStage = firstQ.stageTag.replace(
      /^(?:lượt|câu|chặng)\s*\d+(?:\/\d+)?\s*[·:\-–]?\s*/i,
      ''
    );
    const firstQuestionEntry = {
      speaker: 'SENIOR_AI',
      speakerLabel: `${interviewerName} · ${interviewerTitle}`,
      interviewerName,
      interviewerTitle,
      interviewerGender,
      companyName,
      roleTitle,
      topicCursor: 0,
      probedOnce: false,
      stageTag: cleanFirstStage,
      text: firstQ.text,
      plannedQuestions: questionBank,
      createdAt: new Date().toISOString(),
    };

    const [updated] = await db
      .update(mockInterviews)
      .set({
        status: 'IN_PROGRESS',
        targetRole: roleTitle,
        transcriptLog: [firstQuestionEntry],
      })
      .where(eq(mockInterviews.id, interviewId))
      .returning();

    res.json({
      interviewId: String(updated?.id ?? interviewId),
      status: 'IN_PROGRESS',
      creditDeducted: interview.status === 'CV_SCREENING' ? 1 : 0,
      remainingCredits: effectiveRemainingCredits,
      startedAt: new Date().toISOString(),
      turnIndex: 0,
      totalTurns: questionBank.length,
      stageTag: cleanFirstStage,
      questionText: firstQ.text,
      plannedQuestions: questionBank,
      companyName,
      roleTitle,
      interviewerName,
      interviewerTitle,
      interviewerGender,
    });
  } catch (err) {
    next(err);
  }
});

// 5.5 POST /interviews/:interviewId/turn
const turnSchema = z
  .object({
    turnIndex: z.number().int().min(0).optional(),
    turnAction: z.enum(['ANSWER', 'ASK_CLARIFICATION', 'SKIP_QUESTION']).optional(),
    questionPrompt: z.string().optional(),
    answerTranscript: z.string().optional(),
    transcript: z.string().optional(),
    durationSec: z.number().optional(),
  })
  .refine(
    (d) =>
      d.turnAction === 'ASK_CLARIFICATION' ||
      d.turnAction === 'SKIP_QUESTION' ||
      Boolean(
        (d.answerTranscript && d.answerTranscript.trim().length > 0) ||
          (d.transcript && d.transcript.trim().length > 0)
      ),
    { message: 'Nội dung câu trả lời không được để trống' }
  );

profileRouter.post(
  '/interviews/:interviewId/turn',
  requireAuth,
  validate(turnSchema),
  async (req, res, next) => {
    try {
      const accountId = req.user!.id;
      const interviewId = Number(req.params.interviewId);
      const { turnIndex: reqTurnIdx, turnAction = 'ANSWER', questionPrompt, durationSec } = req.body;
      const rawTranscript = String(
        req.body.answerTranscript || req.body.transcript || ''
      ).trim();
      const answerTranscript =
        rawTranscript ||
        (turnAction === 'ASK_CLARIFICATION'
          ? 'Dạ anh/chị có thể giải thích rõ hơn ý câu hỏi này giúp em một chút được không ạ?'
          : 'Phần kiến thức này hiện tại em chưa từng làm thực tế nên em xin phép chuyển sang câu hỏi tiếp theo ạ.');

      const [[interview], [profile]] = await Promise.all([
        db.select().from(mockInterviews).where(eq(mockInterviews.id, interviewId)).limit(1),
        db.select().from(userProfiles).where(eq(userProfiles.accountId, accountId)).limit(1),
      ]);

      if (!interview) {
        res.status(404).json({
          success: false,
          status: 404,
          code: 'INTERVIEW_NOT_FOUND',
          message: 'Không tìm thấy phiên phỏng vấn',
        });
        return;
      }

      if (Number(interview.accountId) !== Number(accountId)) {
        res.status(403).json({
          success: false,
          status: 403,
          code: 'FORBIDDEN_INTERVIEW_OWNER',
          message: 'Bạn không có quyền thao tác trên phiên phỏng vấn của người khác',
        });
        return;
      }

      const rawCv = (profile?.cvParsedData ?? {}) as Record<string, unknown>;
      const cvSkills = Array.isArray(rawCv.skills)
        ? (rawCv.skills as string[]).map((s) => String(s))
        : [];

      const currentLog = Array.isArray(interview.transcriptLog)
        ? (interview.transcriptLog as Array<Record<string, unknown>>)
        : [];
      const scoredTurnsCount = currentLog.filter(
        (entry) => entry.speaker === 'STUDENT' && !entry.excludeFromScoring
      ).length;

      const rootMeta = currentLog[0] ?? {};
      const storedPlanRaw = rootMeta.plannedQuestions;
      const questionBank: PlannedInterviewQuestion[] =
        Array.isArray(storedPlanRaw) && storedPlanRaw.length >= 3
          ? (storedPlanRaw as PlannedInterviewQuestion[])
          : buildRoleAdaptiveInterviewQuestions({
              candidateName: profile?.fullName || 'bạn',
              targetRole: interview.targetRole,
              targetLevel: interview.targetLevel,
              jdRawText: interview.jdRawText,
            });

      const lastAiEntry = [...currentLog].reverse().find((e) => e.speaker === 'SENIOR_AI');
      const currentTopicCursor =
        typeof lastAiEntry?.topicCursor === 'number'
          ? lastAiEntry.topicCursor
          : Math.min(reqTurnIdx ?? scoredTurnsCount, questionBank.length - 1);
      const alreadyProbedCurrentTopic = Boolean(lastAiEntry?.probedOnce);
      const interviewerGender =
        typeof rootMeta.interviewerGender === 'string' ? rootMeta.interviewerGender : 'male';
      const interviewerSpeakerLabel =
        typeof rootMeta.speakerLabel === 'string'
          ? rootMeta.speakerLabel
          : 'Người phỏng vấn chuyên môn';

      const activePlannedQ = questionBank[currentTopicCursor];
      const currentQuestionText =
        questionPrompt ||
        String(lastAiEntry?.text || '') ||
        activePlannedQ?.text ||
        activePlannedQ?.questionText ||
        '';

      const effectiveDurationSec =
        typeof durationSec === 'number' && durationSec > 0 ? Math.round(durationSec * 10) / 10 : 25;

      const localEval = evaluateCandidateAnswerQuality(
        answerTranscript,
        interview.jdRawText,
        currentQuestionText,
        cvSkills,
        activePlannedQ?.focusSkill || ''
      );

      let turnScore = localEval.score;
      let turnFeedback = localEval.feedback;
      let answerCategory = localEval.answerCategory;
      let cvClaimMismatch = localEval.cvClaimMismatch;
      let nextAction = 'NEXT_TOPIC';
      let nextStageFromAi = '';
      let idealAnswerGuide =
        activePlannedQ?.expectedMechanisms && activePlannedQ.expectedMechanisms.length > 0
          ? `Các ý kỹ thuật trọng tâm nên nêu: ${activePlannedQ.expectedMechanisms.join(', ')}.`
          : 'Cần trình bày rõ luồng dữ liệu, cơ chế xử lý lỗi và kết quả đo kiểm thực tế.';
      let adaptiveNextQuestionOverride = '';
      let rubricDetail:
        | {
            technicalScore: number;
            starStructureScore: number;
            fluencyScore: number;
            speechMetrics: { wordCount: number; wordsPerMinute: number; fillerCount: number };
          }
        | undefined;

      try {
        const aiTurn = await aiServiceClient.evaluateInterviewTurn(
          {
            question: currentQuestionText,
            transcriptAnswer: answerTranscript,
            durationSeconds: effectiveDurationSec,
            expectedKeywords: activePlannedQ?.expectedMechanisms ?? [],
            focusSkill: activePlannedQ?.focusSkill,
            cvSkills,
            turnIndex: currentTopicCursor,
            totalExchangesSoFar: scoredTurnsCount,
            turnAction,
            personaGender: interviewerGender,
            plannedQuestions: questionBank as unknown as Array<Record<string, unknown>>,
            targetRole: interview.targetRole,
            targetLevel: interview.targetLevel,
            jdRawText: interview.jdRawText,
          },
          req.correlationId
        );
        if (aiTurn && typeof aiTurn.overallScore === 'number') {
          rubricDetail = {
            technicalScore: aiTurn.technicalScore,
            starStructureScore: aiTurn.starStructureScore,
            fluencyScore: aiTurn.fluencyScore,
            speechMetrics: aiTurn.speechMetrics,
          };
          turnScore = Math.round(aiTurn.overallScore);
          turnFeedback = aiTurn.feedback || localEval.feedback;
          if (aiTurn.answerCategory) answerCategory = aiTurn.answerCategory;
          if (aiTurn.nextAction) nextAction = aiTurn.nextAction;
          if (aiTurn.nextStageTag) nextStageFromAi = aiTurn.nextStageTag;
          if (typeof aiTurn.cvClaimMismatch === 'boolean') cvClaimMismatch = aiTurn.cvClaimMismatch;
          if (aiTurn.idealAnswerGuide) idealAnswerGuide = aiTurn.idealAnswerGuide;
          if (aiTurn.nextQuestionText && aiTurn.nextQuestionText.trim()) {
            adaptiveNextQuestionOverride = aiTurn.nextQuestionText.trim();
          }
        }
      } catch {
        // AI Service tạm ngắt -> giữ kết quả chấm thực chất cục bộ `localEval`
        if (turnAction === 'ASK_CLARIFICATION') {
          nextAction = 'CLARIFY_SAME_TURN';
          adaptiveNextQuestionOverride = `Để mình nói rõ hơn ý chính nhé: ${currentQuestionText} Bạn cứ liên hệ từ dự án hoặc cách bạn từng triển khai là được.`;
        }
      }

      // Nhánh 1: Ứng viên nhờ giải thích rõ hơn câu hỏi -> giữ nguyên chủ đề hiện tại, không tính điểm lượt này
      if (nextAction === 'CLARIFY_SAME_TURN' || turnAction === 'ASK_CLARIFICATION') {
        const clarifiedText =
          adaptiveNextQuestionOverride ||
          `Ý của câu hỏi này là: ${currentQuestionText} Bạn cứ chia sẻ theo hướng tiếp cận thực tế của bạn nhé.`;
        const updatedClarifyLog = [
          ...currentLog,
          {
            speaker: 'STUDENT',
            speakerLabel: profile?.fullName || 'Ứng viên',
            stageTag: 'Nhờ giải thích rõ hơn câu hỏi',
            questionPrompt: currentQuestionText,
            text: answerTranscript,
            excludeFromScoring: true,
            createdAt: new Date().toISOString(),
          },
          {
            speaker: 'SENIOR_AI',
            speakerLabel: interviewerSpeakerLabel,
            topicCursor: currentTopicCursor,
            probedOnce: alreadyProbedCurrentTopic,
            stageTag: activePlannedQ?.stageTag || 'Giải thích câu hỏi',
            text: clarifiedText,
            createdAt: new Date().toISOString(),
          },
        ];

        await db
          .update(mockInterviews)
          .set({ transcriptLog: updatedClarifyLog })
          .where(eq(mockInterviews.id, interviewId));

        res.json({
          interviewId: String(interviewId),
          recordedTranscript: answerTranscript,
          acknowledged: true,
          isClarification: true,
          turnCount: scoredTurnsCount,
          turnIndex: currentTopicCursor,
          answerCategory: 'CLARIFICATION_REQUESTED',
          nextStageTag: activePlannedQ?.stageTag || 'Trao đổi chuyên môn',
          nextQuestionText: clarifiedText,
          isCompleted: false,
        });
        return;
      }

      // Nhánh 2: Quyết định hỏi đào sâu ngay trên chủ đề hiện tại hay chuyển sang chủ đề kế tiếp (trần an toàn <= 7 lượt chấm)
      const maxScoredExchanges = 7;
      const reachedExchangeCap = scoredTurnsCount + 1 >= maxScoredExchanges;
      const shouldFollowUpSameTopic =
        !reachedExchangeCap &&
        !alreadyProbedCurrentTopic &&
        nextAction === 'FOLLOW_UP' &&
        Boolean(adaptiveNextQuestionOverride) &&
        !answerCategory.startsWith('HONEST_UNFAMILIAR');

      let nextTopicCursor = currentTopicCursor;
      let nextProbedFlag = false;
      let resolvedNextQuestionText: string | null = null;
      let resolvedNextStageTag: string | null = null;
      let isCompleted = false;

      if (shouldFollowUpSameTopic) {
        nextTopicCursor = currentTopicCursor;
        nextProbedFlag = true;
        resolvedNextQuestionText = adaptiveNextQuestionOverride;
        resolvedNextStageTag = nextStageFromAi || 'Đào sâu chi tiết vừa trao đổi';
      } else {
        nextTopicCursor = currentTopicCursor + 1;
        const nextPlanItem = questionBank[nextTopicCursor] || null;
        if (reachedExchangeCap || !nextPlanItem || nextAction === 'WRAP_UP') {
          isCompleted = true;
        } else {
          resolvedNextQuestionText =
            adaptiveNextQuestionOverride &&
            (currentTopicCursor === 0 || answerCategory.startsWith('HONEST_UNFAMILIAR'))
              ? adaptiveNextQuestionOverride
              : nextPlanItem.text || nextPlanItem.questionText;
          resolvedNextStageTag = (nextPlanItem.stageTag || 'Trao đổi chuyên môn').replace(
            /^(?:lượt|câu|chặng)\s*\d+(?:\/\d+)?\s*[·:\-–]?\s*/i,
            ''
          );
        }
      }

      const updatedLog = [
        ...currentLog,
        {
          speaker: 'STUDENT',
          speakerLabel: profile?.fullName || 'Ứng viên',
          stageTag: activePlannedQ?.stageTag || 'Câu trả lời của ứng viên',
          questionPrompt: currentQuestionText,
          focusSkill: activePlannedQ?.focusSkill || '',
          text: answerTranscript,
          score: turnScore,
          answerCategory,
          cvClaimMismatch,
          feedback: turnFeedback,
          idealAnswerGuide,
          durationSec: effectiveDurationSec,
          aiRubric: rubricDetail,
          createdAt: new Date().toISOString(),
        },
        ...(!isCompleted && resolvedNextQuestionText
          ? [
              {
                speaker: 'SENIOR_AI',
                speakerLabel: interviewerSpeakerLabel,
                topicCursor: nextTopicCursor,
                probedOnce: nextProbedFlag,
                stageTag: resolvedNextStageTag || 'Trao đổi chuyên môn',
                text: resolvedNextQuestionText,
                createdAt: new Date().toISOString(),
              },
            ]
          : []),
      ];

      await db
        .update(mockInterviews)
        .set({ transcriptLog: updatedLog })
        .where(eq(mockInterviews.id, interviewId));

      res.json({
        interviewId: String(interviewId),
        recordedTranscript: answerTranscript,
        acknowledged: true,
        turnCount: scoredTurnsCount + 1,
        turnIndex: nextTopicCursor,
        totalTurns: questionBank.length,
        answerCategory,
        cvClaimMismatch,
        turnScore,
        turnEvaluation: turnFeedback,
        evaluationNote: turnFeedback,
        nextStageTag: resolvedNextStageTag,
        nextQuestionText: resolvedNextQuestionText,
        isCompleted,
        ...(rubricDetail ? { aiRubric: rubricDetail } : {}),
      });
    } catch (err) {
      next(err);
    }
  }
);

// 5.6 POST /interviews/:interviewId/complete (Deducts 1 credit ONLY once upon completion!)
profileRouter.post('/interviews/:interviewId/complete', requireAuth, async (req, res, next) => {
  try {
    const accountId = req.user!.id;
    const interviewId = Number(req.params.interviewId);

    const [existingInterview] = await db
      .select()
      .from(mockInterviews)
      .where(eq(mockInterviews.id, interviewId))
      .limit(1);

    if (!existingInterview) {
      res.status(404).json({
        code: 'INTERVIEW_NOT_FOUND',
        message: 'Không tìm thấy phiên phỏng vấn',
      });
      return;
    }

    if (Number(existingInterview.accountId) !== Number(accountId)) {
      res.status(403).json({
        code: 'FORBIDDEN_INTERVIEW_OWNER',
        message: 'Bạn không có quyền hoàn tất phiên phỏng vấn của người khác',
      });
      return;
    }

    if (existingInterview.status === 'COMPLETED' && existingInterview.evaluationReport) {
      const [prof] = await db
        .select({ interviewCredits: userProfiles.interviewCredits })
        .from(userProfiles)
        .where(eq(userProfiles.accountId, accountId))
        .limit(1);
      res.json({
        interviewId: String(interviewId),
        status: 'COMPLETED',
        creditDeducted: 0,
        remainingCredits: prof?.interviewCredits ?? 0,
        completedAt: existingInterview.completedAt?.toISOString() || new Date().toISOString(),
        evaluationReport: existingInterview.evaluationReport,
      });
      return;
    }

    const turns = Array.isArray(existingInterview.transcriptLog)
      ? (existingInterview.transcriptLog as Array<Record<string, unknown>>)
      : [];
    const studentTurns = turns.filter((t) => t.speaker === 'STUDENT' && !t.excludeFromScoring);
    if (studentTurns.length === 0) {
      res.status(400).json({
        success: false,
        status: 400,
        code: 'NO_ANSWERS_SUBMITTED',
        message:
          'Bạn chưa gửi câu trả lời nào trong buổi phỏng vấn này. Hãy trả lời ít nhất 1 câu hỏi để nhận đánh giá chi tiết, hoặc bấm "Rời phòng (Không mất lượt)" để hủy nháp.',
      });
      return;
    }

    const plannedCount = Array.isArray(turns[0]?.plannedQuestions)
      ? (turns[0]!.plannedQuestions as unknown[]).length
      : 4;

    const turnReviews = studentTurns.map((t, idx) => {
      const qPrompt = String(t.questionPrompt || `Câu hỏi chuyên môn ${idx + 1}`);
      const ansText = String(t.text || '');
      const evalRes = evaluateCandidateAnswerQuality(
        ansText,
        existingInterview.jdRawText,
        qPrompt
      );
      const score = typeof t.score === 'number' ? t.score : evalRes.score;
      const feedback = typeof t.feedback === 'string' ? t.feedback : evalRes.feedback;
      const rubric = (t.aiRubric ?? {}) as Record<string, unknown>;
      return {
        turnNumber: idx + 1,
        stageTag: String(t.stageTag || `Câu hỏi ${idx + 1}`),
        focusSkill: String(t.focusSkill || ''),
        question: qPrompt,
        candidateAnswer: ansText,
        score,
        technicalScore:
          typeof rubric.technicalScore === 'number' ? Math.round(rubric.technicalScore) : score,
        fluencyScore:
          typeof rubric.fluencyScore === 'number' ? Math.round(rubric.fluencyScore) : 82,
        answerCategory: String(t.answerCategory || evalRes.answerCategory),
        cvClaimMismatch: Boolean(t.cvClaimMismatch),
        durationSec: typeof t.durationSec === 'number' ? t.durationSec : 30,
        feedback,
        idealAnswerGuide:
          typeof t.idealAnswerGuide === 'string' ? t.idealAnswerGuide : undefined,
      };
    });

    const avgTurnScore = Math.round(
      turnReviews.reduce((acc, r) => acc + r.score, 0) / turnReviews.length
    );

    const targetMinTurns = Math.max(3, Math.min(4, plannedCount));
    const completionFactor = Math.min(1, turnReviews.length / targetMinTurns);
    const overallScore = Math.max(
      18,
      Math.min(96, Math.round(avgTurnScore * (0.88 + 0.12 * completionFactor)))
    );
    const technicalAccuracy = Math.round(
      turnReviews.reduce((acc, r) => acc + r.technicalScore, 0) / turnReviews.length
    );
    const cvDefenseTurns = turnReviews.slice(0, 2);
    const projectDepthScore = Math.round(
      cvDefenseTurns.reduce((acc, r) => acc + r.score, 0) / cvDefenseTurns.length
    );
    const communicationScore = Math.round(
      turnReviews.reduce((acc, r) => acc + r.fluencyScore, 0) / turnReviews.length
    );

    const cvMismatchTurns = turnReviews.filter((r) => r.cvClaimMismatch);
    const honestTurns = turnReviews.filter((r) => r.answerCategory === 'HONEST_UNFAMILIAR');

    let aiSummaryFeedback = '';
    try {
      const geminiSummary = await generateGeminiText({
        systemInstruction:
          'Bạn là Tech Lead Tuyển dụng Kỹ thuật. Viết đúng 2 câu nhận xét thẳng thắn, công tâm bằng tiếng Việt dựa trên thực chất kỹ thuật của ứng viên (không khen xã giao).',
        prompt:
          `Vị trí: ${existingInterview.targetRole} (${existingInterview.targetLevel})\n` +
          turnReviews
            .map(
              (r) =>
                `Câu ${r.turnNumber} (${r.answerCategory}, ${r.score}/100): ${r.question}\nỨng viên trả lời: ${r.candidateAnswer}`
            )
            .join('\n\n'),
        temperature: 0.15,
        timeoutMs: 5000,
      });
      if (geminiSummary) aiSummaryFeedback = geminiSummary;
    } catch {
      // Fallback to deterministic strengths & improvements
    }

    const strengths: string[] = [];
    if (overallScore >= 72) {
      strengths.push(
        `Nắm vững kiến thức kỹ thuật trọng tâm của vị trí ${existingInterview.targetRole} qua ${turnReviews.length} câu trao đổi chuyên môn.`
      );
    }
    if (projectDepthScore >= 72) {
      strengths.push('Trình bày rõ kiến trúc và luồng xử lý thực tế của các dự án nêu trong CV.');
    }
    if (honestTurns.length > 0) {
      strengths.push(
        `Thái độ trung thực kỹ thuật tốt ở ${honestTurns.length} nội dung chưa từng làm thực tế (không đoán mò vòng vo).`
      );
    }
    if (strengths.length === 0) {
      strengths.push(
        `Đã hoàn thành buổi phỏng vấn thực hành cho vị trí ${existingInterview.targetRole}.`
      );
    }

    const improvements: string[] = [];
    if (cvMismatchTurns.length > 0) {
      improvements.push(
        `Cảnh báo nhất quán hồ sơ: Có ${cvMismatchTurns.length} nội dung ứng viên nói chưa nắm rõ nhưng lại đang liệt kê trong CV — cần gỡ hoặc ôn kỹ lại trước khi đi phỏng vấn thật.`
      );
    }
    if (turnReviews.some((r) => r.answerCategory === 'OFF_TOPIC_OR_EVASIVE')) {
      improvements.push(
        'Tránh trả lời chung chung bằng từ khóa sáo rỗng; hãy đi thẳng vào cơ chế khóa, chỉ mục, giao thức hoặc cấu trúc dữ liệu cụ thể.'
      );
    }
    if (overallScore < 85) {
      improvements.push(
        'Bổ sung thông số định lượng thực tế (độ trễ P95, thông lượng RPS, kịch bản chịu lỗi biên) khi bảo vệ đồ án.'
      );
    }

    const evaluationReport = {
      overallScore,
      projectDepthScore,
      communicationScore,
      technicalAccuracy,
      verdict:
        overallScore >= 78 && cvMismatchTurns.length === 0
          ? 'STRONG_FIT'
          : overallScore >= 62
            ? 'POTENTIAL_FIT'
            : 'NEEDS_PRACTICE',
      summaryFeedback: aiSummaryFeedback || undefined,
      cvClaimMismatchCount: cvMismatchTurns.length,
      honestAdmissionCount: honestTurns.length,
      turnReviews,
      strengths,
      improvements,
    };

    // Lượt phỏng vấn đã được trừ nguyên tử (atomic) 1 lần duy nhất ngay tại bước `/start`
    // (xem `if (interview.status === 'CV_SCREENING')` ở route `/start` phía trên) — ở đây
    // chỉ đánh dấu hoàn tất, KHÔNG trừ thêm lần nữa để tránh trừ trùng lượt.
    const now = new Date();
    const result = await db.transaction(async (tx) => {
      const [currentProfile] = await tx
        .select({ interviewCredits: userProfiles.interviewCredits })
        .from(userProfiles)
        .where(eq(userProfiles.accountId, accountId))
        .limit(1);

      const [updatedInterview] = await tx
        .update(mockInterviews)
        .set({
          status: 'COMPLETED',
          evaluationReport,
          completedAt: now,
        })
        .where(eq(mockInterviews.id, interviewId))
        .returning();

      return {
        remainingCredits: currentProfile?.interviewCredits ?? 0,
        interview: updatedInterview,
      };
    });

    res.json({
      interviewId: String(interviewId),
      status: 'COMPLETED',
      creditDeducted: 0,
      remainingCredits: result.remainingCredits,
      completedAt: now.toISOString(),
      evaluationReport,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Route `DELETE /api/v1/interviews/:interviewId` — Hủy bỏ phiên phỏng vấn nháp/chưa hoàn tất mà KHÔNG trừ `interview_credits`.
 * - **Liên kết luồng:** Frontend gọi từ `profileInterviewApi.cancelDraftInterview()`. Xóa bản ghi trong `mock_interviews` (sau khi kiểm tra chủ sở hữu).
 */
// 5.7 DELETE /interviews/:interviewId (Abort incomplete interview without deducting credits)
profileRouter.delete('/interviews/:interviewId', requireAuth, async (req, res, next) => {
  try {
    const accountId = req.user!.id;
    const interviewId = Number(req.params.interviewId);

    const [interview] = await db
      .select()
      .from(mockInterviews)
      .where(eq(mockInterviews.id, interviewId))
      .limit(1);

    if (!interview) {
      res.status(404).json({ code: 'INTERVIEW_NOT_FOUND', message: 'Không tìm thấy phiên phỏng vấn' });
      return;
    }

    if (Number(interview.accountId) !== Number(accountId)) {
      res.status(403).json({
        code: 'FORBIDDEN_INTERVIEW_OWNER',
        message: 'Bạn không có quyền xóa phiên phỏng vấn của người khác',
      });
      return;
    }

    // Nếu phiên đã ở trạng thái `IN_PROGRESS`, lượt phỏng vấn đã được trừ nguyên tử tại bước
    // `/start` — hủy giữa chừng (học viên bỏ ngang Vòng 2) phải HOÀN LẠI đúng 1 lượt đã trừ,
    // tránh mất lượt oan khi học viên chưa hoàn tất buổi phỏng vấn.
    const shouldRefundCredit = interview.status === 'IN_PROGRESS';

    await db.transaction(async (tx) => {
      await tx.delete(mockInterviews).where(eq(mockInterviews.id, interviewId));
      if (shouldRefundCredit) {
        await tx
          .update(userProfiles)
          .set({
            interviewCredits: sql`${userProfiles.interviewCredits} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(userProfiles.accountId, accountId));
      }
    });

    res.json({
      interviewId: String(interviewId),
      deleted: true,
      creditDeducted: 0,
      creditRefunded: shouldRefundCredit ? 1 : 0,
      message: shouldRefundCredit
        ? 'Đã hủy phiên phỏng vấn dở dang và hoàn lại lượt phỏng vấn đã trừ'
        : 'Đã hủy phiên phỏng vấn chưa hoàn tất (không trừ lượt phỏng vấn)',
    });
  } catch (err) {
    next(err);
  }
});
