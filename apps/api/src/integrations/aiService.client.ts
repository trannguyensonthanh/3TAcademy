/**
 * ============================================================================
 * TỆP: apps/api/src/integrations/aiService.client.ts
 * VAI TRÒ TRONG KIẾN TRÚC 3 TẦNG:
 *   - Tầng Backend (`apps/api`) — Cầu nối HTTP trung tâm (Internal Service Client)
 *     giao tiếp với cụm dịch vụ Python AI (`apps/ai-service`) theo kiến trúc Chịu lỗi Kép:
 *     1. **Primary Endpoint (`AI_SERVICE_URL`):** Máy chủ GPU chính (ví dụ AWS Tokyo T4 hoặc RTX local).
 *     2. **Standby Fallback Endpoint (`AI_SERVICE_FALLBACK_URL`):** Máy chủ CPU dự phòng (ví dụ Azure CPU / Docker CPU)
 *        tự động tiếp nhận lưu lượng tức thì qua **Circuit Breaker 3 trạng thái (`CLOSED -> OPEN -> HALF_OPEN`)**
 *        khi nút GPU tắt tiết kiệm chi phí, quá tải HTTP 429/5xx hoặc đứt mạng.
 *     3. Nếu cả 2 nút AI đều ngoại tuyến, ngoại lệ được trả nhanh về từng route module để kích hoạt
 *        tuyến dự phòng nội bộ (`ragAi.service.ts`, `FALLBACK_HEARTBEAT`) đảm bảo không bao giờ sập phòng thi/lớp học.
 * ============================================================================
 */
import { env } from '../config/env.js';

// Allow decoding, cloud ASR retries and local Whisper before this request expires.
const INTERVIEW_TRANSCRIPTION_TIMEOUT_MS = 120_000;

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface AiServiceClientOptions {
  primaryUrl?: string;
  fallbackUrl?: string;
  apiKey?: string;
  failureThreshold?: number;
  cooldownMs?: number;
}

class HttpStatusError extends Error {
  status: number;
  constructor(status: number, statusText: string) {
    super(`AI Service request failed with status ${status}: ${statusText}`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

function isServerOrTransientFailure(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    // Chỉ coi HTTP 429 (quá tải quota) và 5xx là lỗi sức khỏe máy chủ cần ngắt cầu dao;
    // các mã 400/401/403/404 là lỗi nghiệp vụ hợp lệ từ phía client, KHÔNG ngắt cầu dao GPU.
    return err.status === 429 || err.status >= 500;
  }
  return true;
}

export class AiServiceClient {
  private primaryUrl: string;
  private fallbackUrl: string | undefined;
  private apiKey: string;
  private failureThreshold: number;
  private cooldownMs: number;

  private circuitState: CircuitBreakerState = 'CLOSED';
  private consecutiveFailures = 0;
  private nextHalfOpenAtMs = 0;

  constructor(opts: AiServiceClientOptions = {}) {
    this.primaryUrl = (opts.primaryUrl ?? env.AI_SERVICE_URL).replace(/\/+$/, '');
    const rawFallback = (opts.fallbackUrl ?? env.AI_SERVICE_FALLBACK_URL ?? '').replace(/\/+$/, '');
    this.fallbackUrl = rawFallback && rawFallback !== this.primaryUrl ? rawFallback : undefined;
    this.apiKey = opts.apiKey ?? env.INTERNAL_API_KEY;
    this.failureThreshold = Math.max(1, opts.failureThreshold ?? env.AI_CIRCUIT_FAILURE_THRESHOLD ?? 2);
    this.cooldownMs = Math.max(500, opts.cooldownMs ?? env.AI_CIRCUIT_OPEN_COOLDOWN_MS ?? 30000);
  }

  getCircuitStatus() {
    const now = Date.now();
    const effectiveState: CircuitBreakerState =
      this.circuitState === 'OPEN' && now >= this.nextHalfOpenAtMs
        ? 'HALF_OPEN'
        : this.circuitState;
    return {
      state: effectiveState,
      consecutiveFailures: this.consecutiveFailures,
      primaryUrl: this.primaryUrl,
      fallbackUrl: this.fallbackUrl ?? null,
      fallbackConfigured: Boolean(this.fallbackUrl),
      activeTarget:
        effectiveState === 'OPEN' && this.fallbackUrl ? this.fallbackUrl : this.primaryUrl,
    };
  }

  private async fetchJsonFromBaseUrl<T>(
    baseUrl: string,
    endpoint: string,
    options: RequestInit,
    correlationId: string,
    timeoutMs: number
  ): Promise<T> {
    const headers = new Headers(options.headers || {});
    headers.set('X-Internal-Key', this.apiKey);
    headers.set('X-Request-ID', correlationId);
    headers.set('Content-Type', 'application/json');

    const res = await fetch(`${baseUrl}${endpoint}`, {
      ...options,
      headers,
      signal: options.signal ?? AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      throw new HttpStatusError(res.status, res.statusText);
    }

    return res.json() as Promise<T>;
  }

  private onPrimarySuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitState = 'CLOSED';
    this.nextHalfOpenAtMs = 0;
  }

  private onPrimaryFailure(): void {
    this.consecutiveFailures += 1;
    if (this.circuitState === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
      this.circuitState = 'OPEN';
      this.nextHalfOpenAtMs = Date.now() + this.cooldownMs;
    }
  }

  /**
   * Thực thi HTTP request có bảo vệ bởi Circuit Breaker 3 trạng thái (`CLOSED -> OPEN -> HALF_OPEN`)
   * và tự động chuyển hướng sang `fallbackUrl` (CPU Standby) ngay khi nút GPU chính gặp sự cố.
   */
  async request<T>(
    endpoint: string,
    options: RequestInit = {},
    correlationId = 'internal',
    timeoutMs = 2500
  ): Promise<T> {
    const now = Date.now();

    // Nếu cầu dao đang OPEN và chưa hết thời gian chờ phục hồi -> đi thẳng sang nút CPU dự phòng (tốn 0ms chờ timeout GPU!)
    if (this.circuitState === 'OPEN') {
      if (now < this.nextHalfOpenAtMs) {
        if (this.fallbackUrl) {
          return this.fetchJsonFromBaseUrl<T>(
            this.fallbackUrl,
            endpoint,
            options,
            correlationId,
            timeoutMs
          );
        }
        // Không cấu hình URL dự phòng thứ 2: vẫn thử gọi primary hoặc để route caller dùng fallback nội bộ
      } else {
        this.circuitState = 'HALF_OPEN';
      }
    }

    try {
      const result = await this.fetchJsonFromBaseUrl<T>(
        this.primaryUrl,
        endpoint,
        options,
        correlationId,
        timeoutMs
      );
      this.onPrimarySuccess();
      return result;
    } catch (primaryErr) {
      if (!isServerOrTransientFailure(primaryErr)) {
        throw primaryErr;
      }

      this.onPrimaryFailure();

      if (this.fallbackUrl) {
        return this.fetchJsonFromBaseUrl<T>(
          this.fallbackUrl,
          endpoint,
          options,
          correlationId,
          timeoutMs
        );
      }

      throw primaryErr;
    }
  }

  async askAdvisor(
    questionOrPayload:
      | string
      | {
          question: string;
          accountId?: number;
          enrolledCourseIds?: number[];
          learnerProfile?: Record<string, unknown>;
          chatHistory?: Array<{ role: string; content: string }>;
        },
    correlationId?: string
  ) {
    const bodyPayload =
      typeof questionOrPayload === 'string'
        ? { question: questionOrPayload }
        : questionOrPayload;
    return this.request<{
      catalogCourseSlug?: string;
      recommendedCourseSlug?: string;
      recommendedCohortId?: string;
      recommendedCohortCodes?: string[];
      answerMd: string;
      citations: Array<{ chunkId: number; sourceType: string; snippet: string }>;
      epistemicMode?: string;
      rerankBackend?: string;
      maxRelevanceScore?: number;
      agentTrace?: Array<Record<string, unknown>>;
    }>(
      '/api/v1/ai/advisor/ask',
      {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      },
      correlationId,
      15000
    );
  }

  async askSessionTutor(
    payload: {
      cohortId: number;
      sessionId: number;
      question: string;
      currentVideoSec: number;
      accountId?: number;
      courseId?: number;
      enrolledCourseIds?: number[];
      learnerProfile?: Record<string, unknown>;
      chatHistory?: Array<{ role: string; content: string }>;
    },
    correlationId?: string
  ) {
    return this.request<{
      answerMd: string;
      detectedTopic?: string;
      epistemicMode?: string;
      citations: Array<{
        sourceType?: string;
        chunkId?: number;
        attachmentId?: number;
        attachmentFileName?: string;
        startSec?: number;
        endSec?: number;
        pageNumber?: number;
        pageNumbers?: number[];
        snippet?: string;
        label?: string;
        jumpSec?: number;
        slideLabel?: string;
      }>;
      rerankBackend?: string;
      maxRelevanceScore?: number;
      agentTrace?: Array<Record<string, unknown>>;
    }>(
      '/api/v1/ai/tutor/ask',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      correlationId,
      15000
    );
  }

  async parseCvPdf(
    rawTextOrPayload:
      | string
      | {
          rawText?: string;
          pdfBase64?: string;
          strictVerbatim?: boolean;
        },
    correlationId?: string
  ) {
    const bodyPayload =
      typeof rawTextOrPayload === 'string'
        ? { raw_text: rawTextOrPayload, rawText: rawTextOrPayload }
        : {
            raw_text: rawTextOrPayload.rawText ?? '',
            rawText: rawTextOrPayload.rawText ?? '',
            pdf_base64: rawTextOrPayload.pdfBase64,
            pdfBase64: rawTextOrPayload.pdfBase64,
            strict_verbatim: rawTextOrPayload.strictVerbatim ?? true,
            strictVerbatim: rawTextOrPayload.strictVerbatim ?? true,
          };

    return this.request<{
      analysisEngine?: string;
      fullName?: string;
      headline?: string;
      careerObjective?: string;
      email?: string;
      phone?: string;
      githubUrl?: string;
      linkedinUrl?: string;
      skills?: string[];
      externalSkills?: Array<{ name: string; note?: string }>;
      projects?: Array<Record<string, unknown>>;
      workExperience?: Array<Record<string, unknown>>;
      education?: Array<Record<string, unknown>>;
      awardsAndCerts?: Array<Record<string, unknown>>;
      layoutMeta?: Record<string, unknown>;
      cacheHit?: boolean;
    }>(
      '/api/v1/ai/cv/parse',
      {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      },
      correlationId,
      18000
    );
  }

  async extractJdPdf(
    payload: {
      pdfBase64?: string;
      rawText?: string;
      fileName?: string;
    },
    correlationId?: string
  ) {
    return this.request<{
      jdText: string;
      companyName?: string;
      roleTitle?: string;
      detectedLevel?: 'INTERN' | 'FRESHER' | 'JUNIOR' | 'SENIOR' | string;
      interviewerPersona?: {
        name: string;
        title: string;
        gender: 'male' | 'female' | string;
        domainFamily?: string;
      };
      extractionEngine: string;
      pageCount: number;
      twoColumnDetected?: boolean;
    }>(
      '/api/v1/ai/jd/extract-pdf',
      {
        method: 'POST',
        body: JSON.stringify({
          pdf_base64: payload.pdfBase64,
          pdfBase64: payload.pdfBase64,
          raw_text: payload.rawText ?? '',
          rawText: payload.rawText ?? '',
          file_name: payload.fileName ?? '',
          fileName: payload.fileName ?? '',
        }),
      },
      correlationId,
      18000
    );
  }

  async screenCv(
    payload: {
      cvData: Record<string, unknown>;
      targetLevel: string;
      targetRole: string;
      targetCompany?: string;
      jdRawText: string;
    },
    correlationId?: string
  ) {
    return this.request<{
      analysisEngine?: string;
      matchScore?: number;
      match_score?: number;
      passedGate?: boolean;
      canProceedStretch?: boolean;
      gateStatus?: string;
      hasMinimumCvContent?: boolean;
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
        skillsCoveragePct?: number;
        projectImpactPct?: number;
        credentialsPct?: number;
        coreSkillsPct?: number;
        projectRelevancePct?: number;
        foundationsPct?: number;
      };
      matchedSkills?: string[];
      missingSkills?: string[];
      missing_skills?: string[];
      layoutAndPresentationFeedback?: string;
      jdMatchEvaluation?: string;
      feedback?: string;
    }>(
      '/api/v1/ai/mock-interviews/round1-cv-defense',
      {
        method: 'POST',
        body: JSON.stringify({
          cv_parsed_data: payload.cvData,
          target_level: payload.targetLevel,
          target_role: payload.targetRole,
          target_company: payload.targetCompany,
          jd_raw_text: payload.jdRawText,
        }),
      },
      correlationId,
      14000
    );
  }

  async planInterviewSession(
    payload: {
      candidateName: string;
      cvData: Record<string, unknown>;
      targetLevel: string;
      targetRole: string;
      targetCompany?: string;
      jdRawText: string;
      previousQuestions?: string[];
      sessionSeed?: string;
    },
    correlationId?: string
  ) {
    return this.request<{
      planEngine: string;
      companyName?: string;
      roleTitle?: string;
      interviewerPersona?: {
        name: string;
        title: string;
        gender: string;
        domainFamily?: string;
      };
      openingQuestion: string;
      plannedQuestions: Array<{
        turnIndex: number;
        stageTag: string;
        focusSkill: string;
        questionText: string;
        expectedMechanisms: string[];
      }>;
    }>(
      '/api/v1/ai/mock-interviews/plan-session',
      {
        method: 'POST',
        body: JSON.stringify({
          candidate_name: payload.candidateName,
          cv_parsed_data: payload.cvData,
          target_level: payload.targetLevel,
          target_role: payload.targetRole,
          target_company: payload.targetCompany,
          jd_raw_text: payload.jdRawText,
          previous_questions: payload.previousQuestions ?? [],
          session_seed: payload.sessionSeed,
        }),
      },
      correlationId,
      14000
    );
  }

  async generateQuizDraft(
    params: {
      sessionId: number;
      sessionTitle: string;
      transcriptText: string;
      skillIds?: number[];
      questionCount?: number;
      difficulty?: 'EASY' | 'MEDIUM' | 'HARD' | 'MIXED';
      instructorPrompt?: string;
    },
    correlationId?: string
  ) {
    return this.request<{
      session_id: number;
      generated_items: Array<{
        prompt: string;
        options: string[];
        correctIndex: number;
        explanationMd: string;
        skillId?: number;
      }>;
    }>(
      '/api/v1/ai/assessments/generate-quiz',
      {
        method: 'POST',
        body: JSON.stringify({
          session_id: params.sessionId,
          session_title: params.sessionTitle,
          transcript_text: params.transcriptText,
          skill_ids: params.skillIds ?? [],
          question_count: params.questionCount ?? 5,
          difficulty: params.difficulty ?? 'MIXED',
          instructor_prompt: params.instructorPrompt ?? '',
        }),
      },
      correlationId,
      25000
    );
  }

  async evaluateInterviewTurn(
    payload: {
      question: string;
      transcriptAnswer: string;
      durationSeconds?: number;
      expectedKeywords?: string[];
      focusSkill?: string;
      cvSkills?: string[];
      turnIndex?: number;
      totalExchangesSoFar?: number;
      turnAction?: 'ANSWER' | 'ASK_CLARIFICATION' | 'SKIP_QUESTION' | string;
      personaGender?: string;
      plannedQuestions?: Array<Record<string, unknown>>;
      targetRole?: string;
      targetLevel?: string;
      jdRawText?: string;
    },
    correlationId?: string
  ) {
    return this.request<{
      analysisEngine?: string;
      answerCategory?: string;
      nextAction?: 'CLARIFY_SAME_TURN' | 'FOLLOW_UP' | 'NEXT_TOPIC' | 'WRAP_UP' | string;
      cvClaimMismatch?: boolean;
      overallScore: number;
      technicalScore: number;
      starStructureScore: number;
      fluencyScore: number;
      feedback?: string;
      idealAnswerGuide?: string;
      nextQuestionText?: string;
      nextStageTag?: string;
      speechMetrics: {
        wordCount: number;
        wordsPerMinute: number;
        fillerCount: number;
        hesitationPenalized?: boolean;
      };
    }>(
      '/api/v1/ai/mock-interviews/evaluate-answer',
      {
        method: 'POST',
        body: JSON.stringify({
          question: payload.question,
          transcriptAnswer: payload.transcriptAnswer,
          durationSeconds: payload.durationSeconds ?? 30,
          expectedKeywords: payload.expectedKeywords ?? [],
          focusSkill: payload.focusSkill,
          cvSkills: payload.cvSkills ?? [],
          turnIndex: payload.turnIndex ?? 0,
          totalExchangesSoFar: payload.totalExchangesSoFar ?? 0,
          turnAction: payload.turnAction ?? 'ANSWER',
          personaGender: payload.personaGender ?? 'male',
          plannedQuestions: payload.plannedQuestions ?? [],
          targetRole: payload.targetRole ?? 'AI / Backend Engineer',
          targetLevel: payload.targetLevel ?? 'JUNIOR',
          jdRawText: payload.jdRawText ?? '',
        }),
      },
      correlationId,
      14000
    );
  }

  async synthesizeInterviewTts(
    payload: {
      text: string;
      personaGender?: string;
      voiceId?: string;
    },
    correlationId?: string
  ) {
    return this.request<{
      audioBase64: string;
      mimeType: string;
      voiceId: string;
      normalizedText: string;
      byteLength: number;
    }>(
      '/api/v1/ai/mock-interviews/tts',
      {
        method: 'POST',
        body: JSON.stringify({
          text: payload.text,
          personaGender: payload.personaGender ?? 'male',
          voiceId: payload.voiceId,
        }),
      },
      correlationId,
      12000
    );
  }

  async transcribeInterviewAudio(
    payload: {
      audioBase64: string;
      mimeType?: string;
      contextHints?: string[];
    },
    correlationId?: string
  ) {
    return this.request<{
      transcript: string;
      durationSeconds: number;
      voicedDurationSeconds: number;
      asrEngine: string;
      glossaryUsed?: string;
    }>(
      '/api/v1/ai/mock-interviews/stt',
      {
        method: 'POST',
        body: JSON.stringify({
          audioBase64: payload.audioBase64,
          mimeType: payload.mimeType ?? 'audio/webm',
          contextHints: payload.contextHints ?? [],
        }),
      },
      correlationId,
      INTERVIEW_TRANSCRIPTION_TIMEOUT_MS
    );
  }

  async analyzeProctoringFrame<T = Record<string, unknown>>(
    payload: {
      imageBase64: string;
      escalateVlm?: boolean;
    },
    correlationId?: string
  ) {
    return this.request<T>(
      '/api/v1/ai/proctoring/analyze-frame',
      {
        method: 'POST',
        body: JSON.stringify({
          imageBase64: payload.imageBase64,
          escalateVlm: payload.escalateVlm ?? true,
        }),
      },
      correlationId,
      6500
    );
  }

  async ingestLectureVideoAsync(
    payload: {
      sessionId: number;
      recordingUrl: string;
      mediaBase64?: string;
      mediaExt?: string;
      transcriptHint?: string;
    },
    correlationId?: string
  ) {
    return this.request<{
      jobId: string;
      jobType: string;
      sessionId: number;
      dispatchMode: string;
      status: string;
    }>(
      '/api/v1/ai/media/ingest-video-async',
      {
        method: 'POST',
        body: JSON.stringify({
          sessionId: payload.sessionId,
          recordingUrl: payload.recordingUrl,
          mediaBase64: payload.mediaBase64,
          mediaExt: payload.mediaExt ?? '.mp4',
          transcriptHint: payload.transcriptHint,
        }),
      },
      correlationId,
      8000
    );
  }

  async ingestLectureMaterialAsync(
    payload: {
      sessionId: number;
      r2Key: string;
      rawMarkdown?: string;
      pdfBase64?: string;
      attachmentId?: number;
    },
    correlationId?: string
  ) {
    return this.request<{
      jobId: string;
      jobType: string;
      sessionId: number;
      dispatchMode: string;
      status: string;
    }>(
      '/api/v1/ai/media/ingest-material-async',
      {
        method: 'POST',
        body: JSON.stringify({
          sessionId: payload.sessionId,
          r2Key: payload.r2Key,
          rawMarkdown: payload.rawMarkdown ?? '',
          pdfBase64: payload.pdfBase64,
        }),
      },
      correlationId,
      8000
    );
  }

  async getMediaIngestJobStatus(jobId: string, correlationId?: string) {
    return this.request<{
      jobId: string;
      jobType?: string;
      sessionId?: number;
      status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
      result?: Record<string, unknown>;
      error?: string;
    }>(`/api/v1/ai/media/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }, correlationId, 5000);
  }

  async embedTextsNeural1024(
    texts: string[],
    isQuery = false,
    correlationId?: string
  ) {
    return this.request<{
      model: string;
      dimensions: number;
      vectors: number[][];
    }>(
      '/api/v1/ai/embeddings',
      {
        method: 'POST',
        body: JSON.stringify({
          texts,
          isQuery,
        }),
      },
      correlationId,
      15000
    );
  }

  async syncDatabaseNeuralEmbeddings(force = true, correlationId?: string) {
    return this.request<{
      synced: boolean;
      model: string;
      dimensions: number;
      updated: {
        chunks: number;
        courses: number;
        assessmentItems: number;
      };
    }>(
      '/api/v1/ai/embeddings/sync-db',
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      },
      correlationId,
      30000
    );
  }

  async enrollReferenceFace(imageBase64: string, strictQuality = true, correlationId?: string) {
    return this.request<{
      ok: boolean;
      reasonCode: string;
      model?: string;
      faceCount: number;
      qualityScore?: number;
      headPose?: { yawDeg: number; pitchDeg: number; rollDeg: number };
      embedding512?: number[];
      messageVi: string;
      latencyMs?: number;
    }>(
      '/api/v1/ai/proctoring/enroll-face',
      {
        method: 'POST',
        body: JSON.stringify({ imageBase64, strictQuality }),
      },
      correlationId,
      12000
    );
  }

  async verifyReferenceFace(
    payload: {
      imageBase64: string;
      referenceEmbedding512: number[];
      threshold?: number;
    },
    correlationId?: string
  ) {
    return this.request<{
      status: 'VERIFIED' | 'MISMATCH' | 'NO_SINGLE_FACE' | 'INVALID_REFERENCE';
      matched: boolean;
      reasonCode?: string;
      faceCount: number;
      headPose: { yawDeg: number; pitchDeg: number; rollDeg: number };
      cosineSimilarity: number;
      matchPercent: number;
      messageVi: string;
      latencyMs?: number;
    }>(
      '/api/v1/ai/proctoring/verify-face',
      {
        method: 'POST',
        body: JSON.stringify({
          imageBase64: payload.imageBase64,
          referenceEmbedding512: payload.referenceEmbedding512,
          threshold: payload.threshold ?? 0.38,
        }),
      },
      correlationId,
      12000
    );
  }

  async analyzeProctoringAudio(
    payload: {
      audioBase64: string;
      extHint?: string;
      speechThresholdSec?: number;
    },
    correlationId?: string
  ) {
    return this.request<{
      status: string;
      engine?: string;
      speechDetected: boolean;
      eventType: string;
      totalDurationSec: number;
      speechDurationSec: number;
      longestContinuousSpeechSec: number;
      maxSpeechProb: number;
      rmsDbfs: number;
      riskDelta: number;
      messageVi: string;
      latencyMs?: number;
    }>(
      '/api/v1/ai/proctoring/analyze-audio',
      {
        method: 'POST',
        body: JSON.stringify({
          audioBase64: payload.audioBase64,
          extHint: payload.extHint ?? '.wav',
          speechThresholdSec: payload.speechThresholdSec ?? 2.2,
        }),
      },
      correlationId,
      12000
    );
  }

  async recommendCourses(
    payload: {
      learner: Record<string, unknown>;
      courses: Array<Record<string, unknown>>;
      topK?: number;
      mode?: 'v0' | 'v1' | 'v2';
      excludeEnrolled?: boolean;
    },
    correlationId?: string
  ) {
    return this.request<{
      mode: string;
      embeddingModel: string;
      recommendations: Array<any>;
    }>(
      '/api/v1/ai/recommendations/courses',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      correlationId,
      10000
    );
  }

  async scoreEnrollmentsDropoutRisk(
    enrollmentsPayload: Array<{
      enrollmentId: string;
      status?: string;
      finalExamPassed?: boolean;
      totalSessionsCount: number;
      replayReadySessionsCount: number;
      completedSessionsCount: number;
      daysSinceLastActivity: number;
      daysSinceEnrolled: number;
      failedQuizAttemptsCount: number;
      totalQuizAttemptsCount: number;
      bestFailedQuizScorePct?: number | null;
      passScorePct?: number;
      uncompletedSessionsWithEarlyPauseCount: number;
      startedUncompletedSessionsCount: number;
      strugglingQuizLabel?: string | null;
      pausedVideoLabel?: string | null;
    }>,
    correlationId?: string
  ) {
    return this.request<{
      count: number;
      model: string;
      predictions: Array<{
        enrollmentId: string;
        dropoutRiskScore: number;
        riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
        featureBreakdown: {
          paceLag: number;
          inactivity: number;
          quizStruggle: number;
          videoDropoff: number;
          synergyBoost: number;
        };
        riskReasonsVi: string[];
        modelVariant: string;
      }>;
    }>(
      '/api/v1/ai/analytics/dropout-risk',
      {
        method: 'POST',
        body: JSON.stringify({ enrollments: enrollmentsPayload }),
      },
      correlationId,
      6000
    );
  }

  /**
   * Trả về danh sách URL WebSocket đích (Ưu tiên GPU Primary -> Dự phòng CPU Standby) kèm `apiKey` nội bộ.
   */
  getWebSocketTargets(wsPath: string): Array<{ wsUrl: string; apiKey: string }> {
    const toWsBase = (httpBase: string) =>
      httpBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');

    const status = this.getCircuitStatus();
    const primaryWs = `${toWsBase(this.primaryUrl)}${wsPath}`;
    const fallbackWs = this.fallbackUrl ? `${toWsBase(this.fallbackUrl)}${wsPath}` : null;

    if (status.state === 'OPEN' && fallbackWs) {
      return [
        { wsUrl: fallbackWs, apiKey: this.apiKey },
        { wsUrl: primaryWs, apiKey: this.apiKey },
      ];
    }
    return [
      { wsUrl: primaryWs, apiKey: this.apiKey },
      ...(fallbackWs ? [{ wsUrl: fallbackWs, apiKey: this.apiKey }] : []),
    ];
  }
}

export const aiServiceClient = new AiServiceClient();
