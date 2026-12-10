/**
 * ============================================================================
 * TỆP: apps/api/src/db/mediaCloudPipeline.ts
 * VAI TRÒ:
 *   Công cụ CLI quản trị Học liệu Chuẩn Production (Clean-Slate Reset & Cloud R2 + Whisper + Neural RAG Sync):
 *   1. Tự động quét học liệu từ `docs/tailieukhoahoc/{khoa1..khoa4}` (ưu tiên) và `media-staging/{py-sql..data-pipe}`.
 *   2. Đẩy tệp `.mp4` và `.pdf` lên Cloudflare R2 với đường dẫn ASCII chuẩn hóa sạch (`courses/{code}/s{01..06}/...`).
 *   3. Hỗ trợ chế độ `--demo-matrix` (chuẩn Production Demo đa tình huống):
 *      - `PY-SQL-2026-K01` (`COMPLETED`): Mở đủ `6/6` Replay + PDF (`an` đã tốt nghiệp, `linh` đủ `6/6` sẵn sàng vào Phòng thi cuối kỳ).
 *      - `AI-ENG-2026-K01` & `SWE-ARCH-2026-K01` (`ONGOING`): Mở `4/6` buổi đầu (`s01..s04` có Replay + PDF + Whisper + RAG),
 *        giữ `s05` & `s06` ở `SCHEDULED` để test trực tiếp **Livestream** (Buổi 5) và **Upload Video/PDF tay trên UI** (Buổi 6).
 *      - `AI-ENG-2026-K02` & `DATA-PIPE-2026-K01` (`OPENING`): Giữ `0/6` ở `SCHEDULED` để test khai giảng Livestream từ Buổi 1.
 *   4. Chờ đồng bộ (`await`) toàn bộ tác vụ Faster-Whisper ASR + Auto-Chapters + 2D PDF Layout + Neural 1024-dim Embedding
 *      hoàn tất 100%, đồng bộ lại mốc giây `reviewJumpSec` của câu hỏi Quiz và tiến độ xem đa tài khoản khớp thời lượng thật.
 * ============================================================================
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { db, pool } from './index.js';
import {
  accounts,
  assessmentItems,
  assessments,
  assessmentAttempts,
  certificates,
  classSessions,
  cohorts,
  courses,
  enrollments,
  knowledgeChunks,
  proctoringEvents,
  sessionAttachments,
  sessionProgress,
  sessionSubtitles,
  studentSkillStates,
  submissionAnswers,
} from './schema/index.js';
import {
  getR2PublicObjectUrl,
  isR2Configured,
  uploadBufferToR2,
} from '../integrations/r2.service.js';
import { aiServiceClient } from '../integrations/aiService.client.js';
import { logger } from '../config/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '../../../../');
const DOCS_COURSE_ROOT = path.join(WORKSPACE_ROOT, 'docs', 'tailieukhoahoc');
const STAGING_ROOT = path.join(WORKSPACE_ROOT, 'media-staging');
const LOCAL_UPLOADS_DIR = path.join(WORKSPACE_ROOT, 'apps/web/public/videos/uploads');

interface CourseMediaSourceSpec {
  codeKey: string;
  docsFolder: string;
  courseSlug: string;
}

const COURSE_MEDIA_SPECS: CourseMediaSourceSpec[] = [
  {
    codeKey: 'py-sql',
    docsFolder: 'khoa1',
    courseSlug: 'lap-trinh-python-sql-thuc-chien-cho-ky-su-du-lieu-ai',
  },
  {
    codeKey: 'ai-eng',
    docsFolder: 'khoa2',
    courseSlug: 'ky-su-ai-thuc-chien-rag-agents-llmops',
  },
  {
    codeKey: 'swe-arch',
    docsFolder: 'khoa3',
    courseSlug: 'kien-truc-backend-chuyen-sau-typescript-postgresql-distributed-systems',
  },
  {
    codeKey: 'data-pipe',
    docsFolder: 'khoa4',
    courseSlug: 'ky-su-du-lieu-hien-dai-streaming-kafka-pyspark-lakehouse',
  },
];

function stripVietnameseAccents(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function matchesSessionOrderFileName(fileName: string, sessionOrder: number): boolean {
  const ascii = stripVietnameseAccents(fileName).toLowerCase();
  const rx = new RegExp(
    `(?:^|[^a-z0-9])(?:buoi|session|s)[-_\\.\\s]*0?${sessionOrder}(?:[^0-9]|$)`,
    'i'
  );
  return rx.test(ascii);
}

async function findSessionFilesAcrossRoots(spec: CourseMediaSourceSpec, sessionOrder: number) {
  const pad = String(sessionOrder).padStart(2, '0');
  const candidateDirs = [
    path.join(DOCS_COURSE_ROOT, spec.docsFolder),
    path.join(STAGING_ROOT, spec.codeKey),
  ];

  let videoPath: string | null = null;
  let videoName: string | null = null;
  let pdfPath: string | null = null;
  let pdfName: string | null = null;

  for (const dir of candidateDirs) {
    const entries = await fs.readdir(dir).catch(() => [] as string[]);
    if (!videoPath) {
      const vf = entries.find(
        (f) =>
          matchesSessionOrderFileName(f, sessionOrder) &&
          (f.toLowerCase().endsWith('.mp4') || f.toLowerCase().endsWith('.webm'))
      );
      if (vf) {
        videoPath = path.join(dir, vf);
        videoName = vf;
      }
    }
    if (!pdfPath) {
      const pf = entries.find(
        (f) => matchesSessionOrderFileName(f, sessionOrder) && f.toLowerCase().endsWith('.pdf')
      );
      if (pf) {
        pdfPath = path.join(dir, pf);
        pdfName = pf;
      }
    }
  }

  return { pad, videoPath, videoName, pdfPath, pdfName };
}

async function waitForAiMediaJob(jobId: string, label: string, maxWaitMs = 420_000): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < maxWaitMs) {
    try {
      const st = await aiServiceClient.getMediaIngestJobStatus(jobId);
      if (st.status === 'COMPLETED') {
        logger.info(
          { jobId, label, elapsedSec: Math.round((Date.now() - startedAt) / 1000), result: st.result },
          'AI media/RAG job completed'
        );
        return;
      }
      if (st.status === 'FAILED') {
        logger.warn({ jobId, label, error: st.error }, 'AI media/RAG job reported failure');
        return;
      }
    } catch {
      // Transient polling retry
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  logger.warn({ jobId, label }, 'Timed out waiting for AI media job');
}

async function runResetClean(keepGraduatedSample: boolean) {
  logger.info(
    { keepGraduatedSample },
    'Starting atomic Clean-Slate Reset for videos, RAG chunks, and learning progress...'
  );

  await db.transaction(async (tx) => {
    const allCohorts = await tx.select().from(cohorts);
    const preservedCohortIds = keepGraduatedSample
      ? allCohorts.filter((c) => c.code === 'PY-SQL-2026-K01').map((c) => c.id)
      : [];

    const allSessions = await tx.select().from(classSessions);
    const targetSessionIds = allSessions
      .filter((s) => !preservedCohortIds.includes(s.cohortId))
      .map((s) => s.id);

    if (targetSessionIds.length === 0) {
      logger.warn('No target sessions found to reset.');
      return;
    }

    const deletedChunks = await tx
      .delete(knowledgeChunks)
      .where(
        or(
          inArray(knowledgeChunks.sessionId, targetSessionIds),
          and(
            isNotNull(knowledgeChunks.sessionId),
            preservedCohortIds.length === 0 ? sql`TRUE` : sql`FALSE`
          )
        )
      )
      .returning({ id: knowledgeChunks.id });

    await tx
      .delete(sessionSubtitles)
      .where(inArray(sessionSubtitles.sessionId, targetSessionIds));

    await tx
      .delete(sessionAttachments)
      .where(inArray(sessionAttachments.sessionId, targetSessionIds));

    await tx
      .update(classSessions)
      .set({
        status: 'SCHEDULED',
        videoProvider: null,
        videoR2Key: null,
        durationSeconds: null,
        aiSummaryMd: null,
        updatedAt: new Date(),
      })
      .where(inArray(classSessions.id, targetSessionIds));

    await tx
      .delete(sessionProgress)
      .where(inArray(sessionProgress.sessionId, targetSessionIds));

    const targetCohortIds = allCohorts
      .filter((c) => !preservedCohortIds.includes(c.id))
      .map((c) => c.id);

    if (targetCohortIds.length > 0) {
      const targetAssessments = await tx
        .select({ id: assessments.id })
        .from(assessments)
        .where(inArray(assessments.cohortId, targetCohortIds));
      const targetAssIds = targetAssessments.map((a) => a.id);

      if (targetAssIds.length > 0) {
        const targetAttempts = await tx
          .select({ id: assessmentAttempts.id })
          .from(assessmentAttempts)
          .where(inArray(assessmentAttempts.assessmentId, targetAssIds));
        const attemptIds = targetAttempts.map((at) => at.id);

        if (attemptIds.length > 0) {
          await tx
            .delete(proctoringEvents)
            .where(inArray(proctoringEvents.attemptId, attemptIds));
          await tx
            .delete(submissionAnswers)
            .where(inArray(submissionAnswers.attemptId, attemptIds));
          await tx
            .delete(assessmentAttempts)
            .where(inArray(assessmentAttempts.id, attemptIds));
        }
      }

      const targetEnrs = await tx
        .select({ id: enrollments.id })
        .from(enrollments)
        .where(inArray(enrollments.cohortId, targetCohortIds));
      if (targetEnrs.length > 0) {
        await tx
          .delete(certificates)
          .where(
            inArray(
              certificates.enrollmentId,
              targetEnrs.map((e) => e.id)
            )
          );
      }

      await tx
        .update(enrollments)
        .set({
          status: 'ACTIVE',
          finalExamPassed: false,
          completedAt: null,
          dropoutRiskScore: 0.05,
          riskLevel: 'LOW',
        })
        .where(inArray(enrollments.cohortId, targetCohortIds));

      if (!keepGraduatedSample) {
        await tx.delete(studentSkillStates);
        await tx
          .update(cohorts)
          .set({ status: 'ONGOING', updatedAt: new Date() })
          .where(eq(cohorts.status, 'COMPLETED'));
      }
    }

    logger.info(
      {
        resetSessionsCount: targetSessionIds.length,
        purgedRagChunksCount: deletedChunks.length,
      },
      'Clean-Slate Reset completed successfully!'
    );
  });
}

/**
 * Chuẩn hóa lại mốc tua `reviewJumpSec` của các câu hỏi Quiz và tiến độ đa tài khoản (`an`, `linh`, `mai`, `nam`)
 * khớp 100% với thời lượng video thật (`durationSeconds`) vừa được Faster-Whisper đo.
 */
async function reconcileQuizTimestampsAndDemoAccounts(demoMatrix: boolean) {
  const [allSessions, allQuizzes, allCohorts, allAccounts] = await Promise.all([
    db.select().from(classSessions).orderBy(asc(classSessions.sessionOrder)),
    db.select().from(assessments),
    db.select().from(cohorts),
    db.select().from(accounts),
  ]);

  // 1. Căn chỉnh reviewJumpSec của mọi câu hỏi Quiz không vượt quá thời lượng video thật
  for (const sess of allSessions) {
    const dur = sess.durationSeconds || 420;
    const quiz = allQuizzes.find((q) => q.sessionId === sess.id);
    if (!quiz) continue;
    const items = await db
      .select()
      .from(assessmentItems)
      .where(eq(assessmentItems.assessmentId, quiz.id))
      .orderBy(asc(assessmentItems.itemOrder));
    if (items.length === 0) continue;

    const videoChunks = await db
      .select()
      .from(knowledgeChunks)
      .where(
        and(
          eq(knowledgeChunks.sessionId, sess.id),
          eq(knowledgeChunks.sourceType, 'VIDEO_TRANSCRIPT')
        )
      )
      .orderBy(asc(knowledgeChunks.chunkIndex));

    const maxPlayable = Math.max(30, dur - 20);
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i]!;
      const gCfg = (it.gradingConfig || {}) as Record<string, unknown>;
      const matchedChunk =
        videoChunks.length > 0
          ? videoChunks[Math.min(videoChunks.length - 1, Math.floor((i * videoChunks.length) / items.length))]
          : undefined;
      const safeJump =
        matchedChunk && typeof matchedChunk.startSec === 'number'
          ? Math.min(maxPlayable, Math.max(5, matchedChunk.startSec))
          : Math.min(maxPlayable, Math.max(10, Math.round(((i + 1) / (items.length + 1)) * maxPlayable)));
      const safeEnd = Math.min(dur, safeJump + 48);
      const fmt = (sec: number) =>
        `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

      await db
        .update(assessmentItems)
        .set({
          gradingConfig: {
            ...gCfg,
            reviewJumpSec: safeJump,
            reviewSegmentRangeSec: [safeJump, safeEnd],
            reviewTimestampLabel: `${fmt(safeJump)} — ${fmt(safeEnd)}`,
          },
        })
        .where(eq(assessmentItems.id, it.id));
    }

    await db
      .update(assessments)
      .set({ status: 'PUBLISHED', updatedAt: new Date() })
      .where(eq(assessments.id, quiz.id));
  }

  if (!demoMatrix) return;

  // 2. Thiết lập Ma trận Tiến độ Đa Tài khoản chuẩn Demo Production:
  //    - an.student@3t.edu.vn: PY-SQL K01 tốt nghiệp 6/6 + AI-ENG K01 hoàn thành 4/6 buổi (đang học) + SWE-ARCH K01 hoàn thành 2/6 (đang xem dở Buổi 3)
  //    - linh.student@3t.edu.vn: PY-SQL K01 hoàn thành đủ 6/6 buổi -> Sẵn sàng vào Phòng thi cuối khóa ngay!
  //    - mai.student@3t.edu.vn: AI-ENG K01 hoàn thành 2/6 buổi, đang xem dở Buổi 3 ở phút 02:45 (để test Nhắc học AI & Biểu đồ rủi ro)
  const accByEmail = new Map(allAccounts.map((a) => [a.email, a]));
  const cohortByCode = new Map(allCohorts.map((c) => [c.code, c]));

  const anAcc = accByEmail.get('an.student@3t.edu.vn');
  const linhAcc = accByEmail.get('linh.student@3t.edu.vn');
  const maiAcc = accByEmail.get('mai.student@3t.edu.vn');

  const aiK01 = cohortByCode.get('AI-ENG-2026-K01');
  const sweK01 = cohortByCode.get('SWE-ARCH-2026-K01');
  const pyK01 = cohortByCode.get('PY-SQL-2026-K01');

  const upsertProgress = async (
    accountId: number,
    sess: typeof classSessions.$inferSelect,
    opts: { completed: boolean; ratioWatched: number }
  ) => {
    const dur = Math.max(120, sess.durationSeconds || 420);
    const pos = opts.completed ? dur : Math.max(45, Math.round(dur * opts.ratioWatched));
    await db
      .insert(sessionProgress)
      .values({
        accountId,
        sessionId: sess.id,
        lastPositionSec: opts.completed ? 0 : pos,
        maxWatchedSec: pos,
        attendedLive: opts.completed,
        isCompleted: opts.completed,
        completedAt: opts.completed ? new Date() : null,
        lastActivityAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [sessionProgress.accountId, sessionProgress.sessionId],
        set: {
          lastPositionSec: opts.completed ? 0 : pos,
          maxWatchedSec: pos,
          isCompleted: opts.completed,
          completedAt: opts.completed ? new Date() : null,
          lastActivityAt: new Date(),
        },
      });
  };

  if (pyK01 && anAcc && linhAcc) {
    const pySessions = allSessions.filter((s) => s.cohortId === pyK01.id);
    for (const s of pySessions) {
      await upsertProgress(anAcc.id, s, { completed: true, ratioWatched: 1.0 });
      await upsertProgress(linhAcc.id, s, { completed: true, ratioWatched: 1.0 });
    }
  }

  if (aiK01 && anAcc) {
    const aiSessions = allSessions.filter((s) => s.cohortId === aiK01.id);
    // Xóa tiến độ buổi 5, 6 (đang SCHEDULED) nếu có
    for (const s of aiSessions) {
      if (s.sessionOrder <= 4) {
        await upsertProgress(anAcc.id, s, { completed: true, ratioWatched: 1.0 });
      } else {
        await db
          .delete(sessionProgress)
          .where(
            and(
              eq(sessionProgress.accountId, anAcc.id),
              eq(sessionProgress.sessionId, s.id)
            )
          );
      }
    }
  }

  if (aiK01 && maiAcc) {
    const aiSessions = allSessions.filter((s) => s.cohortId === aiK01.id);
    for (const s of aiSessions) {
      if (s.sessionOrder <= 2) {
        await upsertProgress(maiAcc.id, s, { completed: true, ratioWatched: 1.0 });
      } else if (s.sessionOrder === 3) {
        await upsertProgress(maiAcc.id, s, { completed: false, ratioWatched: 0.42 });
      } else {
        await db
          .delete(sessionProgress)
          .where(
            and(
              eq(sessionProgress.accountId, maiAcc.id),
              eq(sessionProgress.sessionId, s.id)
            )
          );
      }
    }
    await db
      .update(enrollments)
      .set({ dropoutRiskScore: 0.68, riskLevel: 'HIGH', lastRemindedAt: null })
      .where(and(eq(enrollments.accountId, maiAcc.id), eq(enrollments.cohortId, aiK01.id)));
  }

  if (sweK01 && anAcc) {
    const sweSessions = allSessions.filter((s) => s.cohortId === sweK01.id);
    for (const s of sweSessions) {
      if (s.sessionOrder <= 2) {
        await upsertProgress(anAcc.id, s, { completed: true, ratioWatched: 1.0 });
      } else if (s.sessionOrder === 3) {
        await upsertProgress(anAcc.id, s, { completed: false, ratioWatched: 0.55 });
      } else {
        await db
          .delete(sessionProgress)
          .where(
            and(
              eq(sessionProgress.accountId, anAcc.id),
              eq(sessionProgress.sessionId, s.id)
            )
          );
      }
    }
  }
}

async function checkExistingR2ObjectMatch(objectKey: string, expectedBytes: number): Promise<string | null> {
  const pubUrl = getR2PublicObjectUrl(objectKey);
  if (!pubUrl.startsWith('https://')) return null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const headRes = await fetch(pubUrl, {
        method: 'HEAD',
        headers: { Connection: 'close' },
        signal: AbortSignal.timeout(8000),
      });
      if (!headRes.ok) return null;
      const len = Number(headRes.headers.get('content-length') || 0);
      return len === expectedBytes ? pubUrl : null;
    } catch {
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  return null;
}

async function runPushCloudAndRag(options: {
  asDraft: boolean;
  allowLocalFallback: boolean;
  demoMatrix: boolean;
  forceReindex: boolean;
}) {
  const r2Ready = isR2Configured();
  logger.info(
    { docsRoot: DOCS_COURSE_ROOT, stagingRoot: STAGING_ROOT, r2Ready, ...options },
    'Scanning docs/tailieukhoahoc & media-staging to push Lecture Videos + PDFs to Cloud R2, Faster-Whisper & Neural RAG...'
  );

  await pool.query('SELECT 1');
  const allCourses = await db.select().from(courses);
  const allCohorts = await db.select().from(cohorts);
  const allSessions = await db.select().from(classSessions).orderBy(asc(classSessions.sessionOrder));

  let uploadedVideos = 0;
  let uploadedPdfs = 0;
  let syncedSessions = 0;
  const deferredVideoIngests: Array<{
    sessionId: number;
    recordingUrl: string;
    label: string;
  }> = [];

  for (const spec of COURSE_MEDIA_SPECS) {
    const courseRow = allCourses.find((c) => c.slug === spec.courseSlug);
    if (!courseRow) continue;

    const courseCohorts = allCohorts.filter((ch) => ch.courseId === courseRow.id);

    for (let order = 1; order <= 6; order += 1) {
      const found = await findSessionFilesAcrossRoots(spec, order);
      if (!found.videoPath && !found.pdfPath) continue;

      // Trong chế độ --demo-matrix, các buổi giữ trống để giảng viên test Livestream / Upload tay trên Web UI
      // sẽ KHÔNG cần đẩy trước video lên cho những lớp không dùng tới (ví dụ data-pipe chỉ có lớp OPENING giữ 0/6).
      const matchingSessions = allSessions.filter(
        (s) => s.sessionOrder === order && courseCohorts.some((c) => c.id === s.cohortId)
      );

      const anySessionNeedsVideo = matchingSessions.some((sess) => {
        const ch = courseCohorts.find((c) => c.id === sess.cohortId);
        if (!ch) return false;
        if (options.demoMatrix) {
          if (ch.status === 'OPENING') return false;
          if (ch.status === 'ONGOING' && sess.sessionOrder >= 5) return false;
          return true;
        }
        return ch.status !== 'OPENING' || options.asDraft;
      });

      const anySessionNeedsPdf = matchingSessions.some((sess) => {
        const ch = courseCohorts.find((c) => c.id === sess.cohortId);
        if (!ch) return false;
        if (options.demoMatrix) {
          // Giữ riêng Buổi 6 của các lớp ONGOING hoàn toàn trống tài liệu để bạn test nút Chọn tệp PDF trên UI!
          if (ch.status === 'ONGOING' && sess.sessionOrder === 6) return false;
          if (ch.status === 'OPENING' && sess.sessionOrder >= 2) return false;
        }
        return true;
      });

      let resolvedVideoUrl: string | null = null;
      let localWhisperSourcePath: string | null = null;

      if (found.videoPath && found.videoName && anySessionNeedsVideo) {
        localWhisperSourcePath = found.videoPath;
        const videoBuf = await fs.readFile(found.videoPath);
        const ext = found.videoName.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4';
        const objectKey = `courses/${spec.codeKey}/s${found.pad}/lecture-s${found.pad}.${ext}`;

        if (r2Ready) {
          const existingVideoUrl = await checkExistingR2ObjectMatch(objectKey, videoBuf.byteLength);
          if (existingVideoUrl) {
            resolvedVideoUrl = existingVideoUrl;
            uploadedVideos += 1;
            logger.info({ objectKey, publicUrl: existingVideoUrl }, 'Verified existing lecture video on Cloudflare R2');
          } else {
            try {
              const up = await uploadBufferToR2({
                objectKey,
                body: videoBuf,
                contentType: ext === 'webm' ? 'video/webm' : 'video/mp4',
              });
              resolvedVideoUrl = up.publicUrl;
              uploadedVideos += 1;
              logger.info(
                { objectKey, sizeMB: +(videoBuf.byteLength / 1048576).toFixed(2), publicUrl: up.publicUrl },
                'Uploaded lecture video to Cloudflare R2'
              );
            } catch (err) {
              if (!options.allowLocalFallback) {
                throw err;
              }
              logger.warn({ err: String(err), objectKey }, 'R2 video upload fallback to local');
            }
          }
        }

        if (!resolvedVideoUrl && (options.allowLocalFallback || !r2Ready)) {
          await fs.mkdir(LOCAL_UPLOADS_DIR, { recursive: true });
          const localName = `${spec.codeKey}-s${found.pad}.${ext}`;
          const dest = path.join(LOCAL_UPLOADS_DIR, localName);
          await fs.copyFile(found.videoPath, dest);
          resolvedVideoUrl = `/videos/uploads/${localName}`;
          uploadedVideos += 1;
        }
      }

      let resolvedPdfKey: string | null = null;
      let pdfSizeBytes = 0;
      let pdfBase64: string | undefined;

      if (found.pdfPath && found.pdfName && anySessionNeedsPdf) {
        const pdfBuf = await fs.readFile(found.pdfPath);
        pdfSizeBytes = pdfBuf.byteLength;
        pdfBase64 = pdfBuf.toString('base64');
        const pdfObjKey = `courses/${spec.codeKey}/s${found.pad}/slide-s${found.pad}.pdf`;

        if (r2Ready) {
          const existingPdfUrl = await checkExistingR2ObjectMatch(pdfObjKey, pdfBuf.byteLength);
          if (existingPdfUrl) {
            resolvedPdfKey = existingPdfUrl;
            uploadedPdfs += 1;
            logger.info({ pdfObjKey, publicUrl: existingPdfUrl }, 'Verified existing lecture PDF on Cloudflare R2');
          } else {
            try {
              const upPdf = await uploadBufferToR2({
                objectKey: pdfObjKey,
                body: pdfBuf,
                contentType: 'application/pdf',
              });
              resolvedPdfKey = upPdf.publicUrl;
              uploadedPdfs += 1;
              logger.info({ pdfObjKey, publicUrl: upPdf.publicUrl }, 'Uploaded lecture PDF to Cloudflare R2');
            } catch (err) {
              if (!options.allowLocalFallback) {
                throw err;
              }
              resolvedPdfKey = pdfObjKey;
              uploadedPdfs += 1;
            }
          }
        } else {
          resolvedPdfKey = pdfObjKey;
          uploadedPdfs += 1;
        }
      }

      for (const sess of matchingSessions) {
        const cohortRow = courseCohorts.find((c) => c.id === sess.cohortId);
        if (!cohortRow) continue;

        const skipVideo =
          options.demoMatrix &&
          (cohortRow.status === 'OPENING' ||
            (cohortRow.status === 'ONGOING' && sess.sessionOrder >= 5));

        const skipPdf =
          options.demoMatrix &&
          ((cohortRow.status === 'ONGOING' && sess.sessionOrder === 6) ||
            (cohortRow.status === 'OPENING' && sess.sessionOrder >= 2));

        const shouldAttachVideo =
          Boolean(resolvedVideoUrl) &&
          !skipVideo &&
          (cohortRow.status !== 'OPENING' || options.asDraft);
        const shouldAttachPdf = Boolean(resolvedPdfKey && found.pdfName) && !skipPdf;

        // Kiểm tra dữ liệu RAG hiện có để có thể resume mượt mà mà không phải xóa làm lại các buổi đã xong
        const [existingAttachments, existingChunks] = await Promise.all([
          db
            .select()
            .from(sessionAttachments)
            .where(eq(sessionAttachments.sessionId, sess.id)),
          db
            .select({ sourceType: knowledgeChunks.sourceType })
            .from(knowledgeChunks)
            .where(eq(knowledgeChunks.sessionId, sess.id)),
        ]);

        const existingPdfChunkCount = existingChunks.filter((c) => c.sourceType === 'ATTACHMENT_DOC').length;
        const existingVideoChunkCount = existingChunks.filter((c) => c.sourceType === 'VIDEO_TRANSCRIPT').length;

        const pdfAlreadyIndexed =
          !options.forceReindex &&
          shouldAttachPdf &&
          existingAttachments.some((a) => a.r2ObjectKey === resolvedPdfKey) &&
          existingPdfChunkCount >= 3;

        const expectedStatus = options.asDraft ? 'SCHEDULED' : 'REPLAY_READY';
        const videoAlreadyTranscribed =
          !options.forceReindex &&
          shouldAttachVideo &&
          sess.videoR2Key === resolvedVideoUrl &&
          sess.status === expectedStatus &&
          (sess.durationSeconds ?? 0) > 60 &&
          (sess.aiSummaryMd || '').includes('Mục lục bài giảng tự động') &&
          existingVideoChunkCount >= 3;

        await db.transaction(async (tx) => {
          if (skipVideo) {
            // Đảm bảo các buổi chừa lại test Livestream / Upload tay sạch sẽ ở trạng thái SCHEDULED
            await tx
              .delete(knowledgeChunks)
              .where(
                and(
                  eq(knowledgeChunks.sessionId, sess.id),
                  inArray(knowledgeChunks.sourceType, ['VIDEO_TRANSCRIPT', 'VIDEO_CHAPTER'])
                )
              );
            await tx
              .update(classSessions)
              .set({
                status: 'SCHEDULED',
                videoR2Key: null,
                videoProvider: null,
                durationSeconds: null,
                aiSummaryMd: null,
                updatedAt: new Date(),
              })
              .where(eq(classSessions.id, sess.id));
          } else if (shouldAttachVideo && !videoAlreadyTranscribed) {
            await tx
              .delete(knowledgeChunks)
              .where(
                and(
                  eq(knowledgeChunks.sessionId, sess.id),
                  inArray(knowledgeChunks.sourceType, ['VIDEO_TRANSCRIPT', 'VIDEO_CHAPTER'])
                )
              );
            await tx
              .update(classSessions)
              .set({
                videoR2Key: resolvedVideoUrl,
                videoProvider: 'R2_MP4',
                status: expectedStatus,
                updatedAt: new Date(),
              })
              .where(eq(classSessions.id, sess.id));
          }

          if (skipPdf) {
            await tx
              .delete(knowledgeChunks)
              .where(
                and(
                  eq(knowledgeChunks.sessionId, sess.id),
                  eq(knowledgeChunks.sourceType, 'ATTACHMENT_DOC')
                )
              );
            await tx
              .delete(sessionAttachments)
              .where(eq(sessionAttachments.sessionId, sess.id));
          } else if (shouldAttachPdf && resolvedPdfKey && found.pdfName && !pdfAlreadyIndexed) {
            await tx
              .delete(knowledgeChunks)
              .where(
                and(
                  eq(knowledgeChunks.sessionId, sess.id),
                  eq(knowledgeChunks.sourceType, 'ATTACHMENT_DOC')
                )
              );
            await tx
              .delete(sessionAttachments)
              .where(eq(sessionAttachments.sessionId, sess.id));

            await tx.insert(sessionAttachments).values({
              sessionId: sess.id,
              fileName: found.pdfName,
              r2ObjectKey: resolvedPdfKey,
              mimeType: 'application/pdf',
              fileSizeBytes: pdfSizeBytes,
              uploadedBy: sess.instructorId,
            });
          }
        });

        // 1. Nạp PDF vào pgvector trước để Faster-Whisper rút trích Dynamic Glossary chuyên ngành từ chính file PDF đó!
        if (shouldAttachPdf && resolvedPdfKey && pdfBase64) {
          if (pdfAlreadyIndexed) {
            logger.info(
              { sessionId: sess.id, cohort: cohortRow.code, order: sess.sessionOrder, chunks: existingPdfChunkCount },
              'Verified existing PDF RAG chunks in PostgreSQL'
            );
          } else {
            try {
              const pdfJob = await aiServiceClient.ingestLectureMaterialAsync({
                sessionId: sess.id,
                r2Key: resolvedPdfKey,
                rawMarkdown: '',
                pdfBase64,
              });
              if (pdfJob?.jobId) {
                await waitForAiMediaJob(
                  pdfJob.jobId,
                  `PDF RAG [${cohortRow.code} Buổi ${sess.sessionOrder}]`,
                  90_000
                );
              }
            } catch (err) {
              logger.warn({ sessionId: sess.id, err: String(err) }, 'AI PDF RAG ingest warning');
            }
          }
        }

        // 2. Gom danh sách Video cần chạy Faster-Whisper để xử lý tuần tự ngay sau khi toàn bộ Upload R2 + PDF RAG hoàn tất!
        if (shouldAttachVideo && resolvedVideoUrl && !options.asDraft) {
          if (videoAlreadyTranscribed) {
            logger.info(
              { sessionId: sess.id, cohort: cohortRow.code, order: sess.sessionOrder, chunks: existingVideoChunkCount },
              'Verified existing Faster-Whisper transcript & Auto-Chapters in PostgreSQL'
            );
          } else {
            deferredVideoIngests.push({
              sessionId: sess.id,
              recordingUrl: localWhisperSourcePath || resolvedVideoUrl,
              label: `Whisper+Chapters [${cohortRow.code} Buổi ${sess.sessionOrder}]`,
            });
          }
        }

        syncedSessions += 1;
      }
    }
  }

  logger.info(
    { totalVideosToTranscribe: deferredVideoIngests.length },
    'All R2 uploads & PDF RAG indexes finished! Starting sequential Faster-Whisper CUDA + Auto-Chapters...'
  );
  for (let i = 0; i < deferredVideoIngests.length; i += 1) {
    const item = deferredVideoIngests[i]!;
    try {
      logger.info(
        { step: `${i + 1}/${deferredVideoIngests.length}`, sessionId: item.sessionId, label: item.label },
        'Dispatching Faster-Whisper CUDA transcription...'
      );
      const vidJob = await aiServiceClient.ingestLectureVideoAsync({
        sessionId: item.sessionId,
        recordingUrl: item.recordingUrl,
        mediaExt: '.mp4',
      });
      if (vidJob?.jobId) {
        await waitForAiMediaJob(vidJob.jobId, item.label, 300_000);
      }
    } catch (err) {
      logger.warn({ sessionId: item.sessionId, err: String(err) }, 'AI Video ASR+RAG ingest warning');
    }
  }

  await reconcileQuizTimestampsAndDemoAccounts(options.demoMatrix);

  await aiServiceClient
    .syncDatabaseNeuralEmbeddings(true)
    .then((syncRes) =>
      logger.info(syncRes, 'Synchronized all PostgreSQL vector(1024) columns to Neural ONNX space')
    )
    .catch((err) =>
      logger.warn({ err: String(err) }, 'Neural vector sync warning')
    );

  logger.info(
    { uploadedVideos, uploadedPdfs, syncedSessions },
    'All Cloudflare R2 uploads, Faster-Whisper chapters, 2D PDF chunks, and Neural RAG indexes completed!'
  );
}

async function main() {
  const mode = (process.argv[2] || '').trim();
  const flags = new Set(process.argv.slice(3));

  if (mode === 'reset-clean') {
    await runResetClean(flags.has('--keep-py-k01'));
  } else if (mode === 'push-cloud') {
    await runPushCloudAndRag({
      asDraft: flags.has('--draft'),
      allowLocalFallback: flags.has('--local-fallback'),
      demoMatrix: !flags.has('--all-sessions'),
      forceReindex: flags.has('--force-reindex'),
    });
  } else if (mode === 'sync-vectors') {
    const res = await aiServiceClient.syncDatabaseNeuralEmbeddings(true);
    logger.info(res, 'Database Neural 1024-dim vector sync completed!');
  } else {
    console.log(
      [
        'Usage:',
        '  npm run media:reset-clean                    # Đưa toàn bộ buổi học về SCHEDULED, xóa video cũ + xóa sạch chỉ mục RAG',
        '  npm run media:push-cloud                     # Đẩy học liệu từ docs/tailieukhoahoc lên Cloudflare R2 + Whisper + RAG (theo ma trận Demo chuẩn)',
        '  npm run media:push-cloud -- --all-sessions   # Đẩy phủ kín toàn bộ 100% các buổi của mọi lớp',
        '  npm run media:push-cloud -- --local-fallback # Tự lưu cục bộ nếu mạng R2 gián đoạn',
      ].join('\n')
    );
  }
}

main()
  .catch((err) => {
    logger.error({ err }, 'Media Cloud Pipeline failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
