import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Mic,
  Square,
  Play,
  VolumeX,
  Upload,
  CheckCircle2,
  Lock,
  Award,
  Clock,
  FileText,
  ArrowRight,
  RotateCcw,
  Send,
  AlertTriangle,
  ShieldCheck,
  Loader2,
  Keyboard,
  HelpCircle,
  SkipForward,
  PhoneOff,
  MessageSquare,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { LiveInterviewerPortrait2D } from './LiveInterviewerPortrait2D';
import { profileAndInterviewApi } from '../services/profile-interview.api';
import { CvScreeningResult, InterviewEvaluationReport } from '../types/domain';

type TargetLevel = 'INTERN' | 'FRESHER' | 'JUNIOR' | 'SENIOR';

interface TargetLevelOption {
  id: TargetLevel;
  label: string;
  expectation: string;
}

const TARGET_LEVELS: TargetLevelOption[] = [
  {
    id: 'INTERN',
    label: 'Intern',
    expectation: 'Tập trung vào kiến thức nền tảng và phần việc bạn trực tiếp làm trong đồ án môn học / cá nhân.',
  },
  {
    id: 'FRESHER',
    label: 'Fresher',
    expectation: 'Hỏi kỹ luồng xử lý dữ liệu trong dự án trên CV, cách kết nối API và gỡ lỗi thực tế cơ bản.',
  },
  {
    id: 'JUNIOR',
    label: 'Junior',
    expectation: 'Đào sâu thiết kế hệ thống, tối ưu hiệu năng truy vấn và cách xử lý tình huống lỗi thực tế.',
  },
  {
    id: 'SENIOR',
    label: 'Middle / Senior',
    expectation: 'Trao đổi sâu về kiến trúc chịu tải lớn, độ tin cậy vận hành và đánh đổi kỹ thuật ở quy mô lớn.',
  },
];

interface CompanyJdPreset {
  id: string;
  companyName: string;
  roleTitle: string;
  recommendedLevel: TargetLevel;
  interviewerName: string;
  interviewerTitle: string;
  interviewerGender: 'male' | 'female';
  jdDefaultText: string;
}

const COMPANY_JD_PRESETS: CompanyJdPreset[] = [
  {
    id: 'jd-vng',
    companyName: 'VNG Corporation',
    roleTitle: 'AI Engineer (RAG & LLM Applications)',
    recommendedLevel: 'FRESHER',
    interviewerName: 'Anh Lê Minh Khoa',
    interviewerTitle: 'AI Tech Lead',
    interviewerGender: 'male',
    jdDefaultText:
      'VNG Corporation tuyển dụng AI Engineer:\n1. Yêu cầu bắt buộc: Thành thạo Python, FastAPI, SQL / PostgreSQL (pgvector), nắm vững Machine Learning / Deep Learning (PyTorch) hoặc xây dựng hệ thống tìm kiếm ngữ nghĩa Hybrid RAG, sử dụng Git và Docker.\n2. Điểm cộng ưu tiên: Từng triển khai MLOps, theo dõi độ trễ và chất lượng mô hình trên môi trường thực tế.',
  },
  {
    id: 'jd-fpt',
    companyName: 'FPT Software',
    roleTitle: 'Backend Engineer (Python / TypeScript)',
    recommendedLevel: 'FRESHER',
    interviewerName: 'Anh Phạm Hoàng Nam',
    interviewerTitle: 'Backend Tech Lead',
    interviewerGender: 'male',
    jdDefaultText:
      'FPT Software tuyển dụng Backend Engineer:\n1. Yêu cầu bắt buộc: Nắm vững lập trình Python (FastAPI) hoặc TypeScript (Node.js), thiết kế RESTful API, làm việc tốt với cơ sở dữ liệu quan hệ PostgreSQL (giao dịch ACID, tối ưu truy vấn), Git và Docker.\n2. Điểm cộng ưu tiên: Có kinh nghiệm với Redis Cache, hàng đợi bất đồng bộ và xử lý chống trùng lặp giao dịch.',
  },
  {
    id: 'jd-shopee',
    companyName: 'Shopee Vietnam',
    roleTitle: 'Data Engineer (Python / Spark / SQL)',
    recommendedLevel: 'JUNIOR',
    interviewerName: 'Chị Nguyễn Thu Hà',
    interviewerTitle: 'Engineering Manager · Data Platform',
    interviewerGender: 'female',
    jdDefaultText:
      'Shopee Vietnam tuyển dụng Data Engineer:\n1. Yêu cầu bắt buộc: Thành thạo Python, SQL hiệu năng cao, xử lý dữ liệu lớn với PySpark và luồng sự kiện Apache Kafka, thiết kế quy trình ETL/Data Pipeline ổn định.\n2. Điểm cộng ưu tiên: Kinh nghiệm tối ưu lệch phân vùng (Data Skew), mô hình hóa Data Warehouse và Airflow.',
  },
];

const DEFAULT_WAVE_BARS = [10, 14, 12, 16, 12, 18, 12, 15, 11, 16, 12, 10];
const MAX_SINGLE_RECORDING_SEC = 240;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = res.indexOf(',');
      resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Không thể đọc dữ liệu âm thanh từ trình duyệt'));
    reader.readAsDataURL(blob);
  });
}

/** Nhận diện nhanh Tên công ty, Vị trí & Cấp bậc ngay trên trình duyệt khi người dùng tự dán hoặc sửa văn bản JD */
function inferJdMetaFromText(rawText: string, fileName?: string): {
  companyName: string;
  roleTitle: string;
  detectedLevel?: TargetLevel;
  interviewerName: string;
  interviewerTitle: string;
  interviewerGender: 'male' | 'female';
} {
  const combinedHeader = `${rawText.slice(0, 1200)}\n${fileName || ''}`;
  let companyName = '';
  const enterpriseMap: Array<[RegExp, string]> = [
    [/\bfpt\s+software\b|\bcông\s+ty\s+tnhh\s+phần\s+mềm\s+fpt\b/i, 'FPT Software'],
    [/\bfpt\s+smart\s+cloud\b/i, 'FPT Smart Cloud'],
    [/\bvng\b/i, 'VNG Corporation'],
    [/\bshopee\b/i, 'Shopee Vietnam'],
    [/\bviettel\b/i, 'Viettel Digital'],
    [/\bmomo\b/i, 'MoMo'],
    [/\bzalo\b/i, 'Zalo'],
    [/\bgrab\b/i, 'Grab Vietnam'],
    [/\bkms\b/i, 'KMS Technology'],
    [/\bnab\b/i, 'NAB Innovation Centre'],
    [/\bbosch\b/i, 'Bosch Global Software'],
  ];
  for (const [rx, label] of enterpriseMap) {
    if (rx.test(combinedHeader)) {
      companyName = label;
      break;
    }
  }
  if (!companyName) {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 10);
    for (const ln of lines) {
      if (ln.includes('[') && ln.includes(']')) continue;
      const m = ln.match(/(?:Công\s+ty\s+(?:TNHH|Cổ\s+phần|CP)?\s*[^—\-|()[\]]{3,50}|Tập\s+đoàn\s+[^—\-|()[\]]{3,40})/i);
      if (m && !/tên công ty|đơn vị tuyển dụng/i.test(m[0])) {
        companyName = m[0].trim();
        break;
      }
    }
  }
  if (!companyName) {
    companyName = 'Doanh nghiệp tuyển dụng';
  }

  let roleTitle = '';
  const roleTableMatch = rawText.match(/Chức\s+danh\s*[:\t ]+([^\n]{4,75})/i);
  if (roleTableMatch?.[1] && !/cấp\s+bậc|hình\s+thức/i.test(roleTableMatch[1])) {
    roleTitle = roleTableMatch[1].split(/\s{2,}|\t|Cấp\s+bậc/i)[0]?.trim() || '';
  }
  if (!roleTitle) {
    const topLines = rawText
      .split(/\r?\n/)
      .map((l) =>
        l
          .replace(/^.*?(?:bản\s+mô\s+tả\s+công\s+việc|job\s+description)\s*[()·\-—:]*\s*/i, '')
          .trim()
      )
      .filter(Boolean);
    const cand = topLines.find(
      (l) =>
        l.length >= 4 &&
        l.length <= 85 &&
        !l.includes('[') &&
        !/^(?:thông tin tổng quan|tổng quan vị trí|mô tả công việc|yêu cầu ứng viên|công ty|được thành lập|chúng tôi)/i.test(
          l
        )
    );
    if (cand) roleTitle = cand;
  }
  if (!roleTitle && fileName) {
    roleTitle = fileName
      .replace(/\.[a-z0-9]{2,4}$/i, '')
      .replace(/^(?:mô\s+tả\s+công\s+việc|jd)[_\-\s—]*/i, '')
      .trim();
  }
  if (!roleTitle) {
    roleTitle = 'Kỹ sư Phần mềm / AI';
  }

  let detectedLevel: TargetLevel | undefined;
  const lvlBlob = `${roleTitle}\n${rawText.slice(0, 700)}`;
  if (/\b(intern|thực\s+tập)\b/i.test(lvlBlob)) detectedLevel = 'INTERN';
  else if (/\b(fresher|0\s*[-–]\s*1\s*năm)\b/i.test(lvlBlob)) detectedLevel = 'FRESHER';
  else if (/\bjunior\b/i.test(lvlBlob)) detectedLevel = 'JUNIOR';
  else if (/\b(senior|middle|lead)\b/i.test(lvlBlob)) detectedLevel = 'SENIOR';

  const domainBlob = `${roleTitle} ${rawText.slice(0, 1200)}`.toLowerCase();
  if (/(android|ios|kotlin|swift|mobile|flutter)/.test(domainBlob)) {
    return {
      companyName,
      roleTitle,
      detectedLevel,
      interviewerName: 'Anh Trần Quốc Bảo',
      interviewerTitle: 'Mobile Tech Lead',
      interviewerGender: 'male',
    };
  }
  if (/(kafka|spark|pyspark|data engineer|data pipeline)/.test(domainBlob)) {
    return {
      companyName,
      roleTitle,
      detectedLevel,
      interviewerName: 'Chị Nguyễn Thu Hà',
      interviewerTitle: 'Engineering Manager · Data Platform',
      interviewerGender: 'female',
    };
  }
  if (/(pytorch|tensorflow|machine learning|deep learning|rag|llm|ai engineer|trí tuệ nhân tạo|computer vision)/.test(domainBlob)) {
    return {
      companyName,
      roleTitle,
      detectedLevel,
      interviewerName: 'Anh Lê Minh Khoa',
      interviewerTitle: 'AI Tech Lead',
      interviewerGender: 'male',
    };
  }
  return {
    companyName,
    roleTitle,
    detectedLevel,
    interviewerName: 'Anh Phạm Hoàng Nam',
    interviewerTitle: 'Backend Tech Lead',
    interviewerGender: 'male',
  };
}

function getCategoryBadgeMeta(category?: string, cvMismatch?: boolean) {
  if (cvMismatch || category === 'HONEST_UNFAMILIAR_CV_MISMATCH') {
    return {
      label: 'Chưa khớp với thông tin ghi trên CV',
      className: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/40',
    };
  }
  if (category === 'HONEST_UNFAMILIAR') {
    return {
      label: 'Thẳng thắn nhận chưa làm qua',
      className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/40',
    };
  }
  if (category === 'OFF_TOPIC_OR_EVASIVE') {
    return {
      label: 'Còn chung chung / Chưa vào trọng tâm',
      className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/40',
    };
  }
  if (category === 'STRONG_TECHNICAL') {
    return {
      label: 'Nắm vững bản chất kỹ thuật',
      className: 'bg-brand/15 text-brand-strong dark:text-brand-bright border border-brand/40',
    };
  }
  return {
    label: 'Đúng hướng nhưng cần chi tiết hơn',
    className: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border border-slate-500/30',
  };
}

export const StudentVoiceInterviewWorkspace: React.FC = () => {
  const {
    interviewCredits,
    setInterviewCredits,
    navigate,
    setStudentSidebarTab,
    latestCvFileName,
    latestCvUpdatedAt,
    currentUser,
  } = useAcademy();

  const [cvCandidateName, setCvCandidateName] = useState<string>('');
  const studentFullName =
    cvCandidateName.trim() || currentUser?.fullName || 'Ứng viên';
  const cvDisplayLabel = latestCvFileName || 'Hồ sơ năng lực trực tuyến';
  const cvUpdatedLabel = latestCvUpdatedAt ? ` · Cập nhật ${latestCvUpdatedAt}` : '';

  const [interviewError, setInterviewError] = useState<string | null>(null);
  const [jdUploadNotice, setJdUploadNotice] = useState<string | null>(null);
  const [isExtractingJdPdf, setIsExtractingJdPdf] = useState<boolean>(false);

  const [stage, setStage] = useState<
    'ROUND_1_CV_SCREENING' | 'ROUND_2_VOICE_INTERVIEW' | 'STAGE_3_REPORT'
  >('ROUND_1_CV_SCREENING');

  // Bước 1: Thiết lập vị trí, công ty & JD ứng tuyển (tự động đồng bộ khi tải file hoặc dán JD)
  const [targetLevel, setTargetLevel] = useState<TargetLevel>('FRESHER');
  const [selectedPresetId, setSelectedPresetId] = useState<string>('jd-vng');
  const [targetCompanyName, setTargetCompanyName] = useState<string>(
    COMPANY_JD_PRESETS[0].companyName
  );
  const [targetRoleTitle, setTargetRoleTitle] = useState<string>(
    COMPANY_JD_PRESETS[0].roleTitle
  );
  const [interviewerName, setInterviewerName] = useState<string>(
    COMPANY_JD_PRESETS[0].interviewerName
  );
  const [interviewerTitle, setInterviewerTitle] = useState<string>(
    COMPANY_JD_PRESETS[0].interviewerTitle
  );
  const [interviewerGender, setInterviewerGender] = useState<'male' | 'female'>(
    COMPANY_JD_PRESETS[0].interviewerGender
  );

  const [uploadedJdName, setUploadedJdName] = useState<string | null>(null);
  const [jdText, setJdText] = useState<string>(COMPANY_JD_PRESETS[0].jdDefaultText);
  const [isScreeningCv, setIsScreeningCv] = useState<boolean>(false);
  const [hasScreenedCv, setHasScreenedCv] = useState<boolean>(false);
  const [screeningResult, setScreeningResult] = useState<CvScreeningResult | null>(null);

  // Bước 2: Phòng phỏng vấn trực tiếp (ẩn số câu cố định, nhắc nhở thông minh khi im lặng)
  const [activeInterviewId, setActiveInterviewId] = useState<string>('');
  const [currentTurnIdx, setCurrentTurnIdx] = useState<number>(0);
  const [currentStageTag, setCurrentStageTag] = useState<string>('Trao đổi dự án trong hồ sơ');
  const [isAllTurnsCompleted, setIsAllTurnsCompleted] = useState<boolean>(false);
  const [activeQuestionText, setActiveQuestionText] = useState<string>('');
  const [micNotice, setMicNotice] = useState<string | null>(null);
  const [idleSilenceSec, setIdleSilenceSec] = useState<number>(0);
  const [silenceNudgeStage, setSilenceNudgeStage] = useState<0 | 1 | 2>(0);

  const [isAiSpeaking, setIsAiSpeaking] = useState<boolean>(false);
  const [isSynthesizingTts, setIsSynthesizingTts] = useState<boolean>(false);
  const [isStudentRecording, setIsStudentRecording] = useState<boolean>(false);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState<boolean>(false);
  const [isSubmittingTurn, setIsSubmittingTurn] = useState<boolean>(false);
  const [isCompletingSession, setIsCompletingSession] = useState<boolean>(false);
  const [showKeyboardInput, setShowKeyboardInput] = useState<boolean>(false);

  const [liveSpokenDraft, setLiveSpokenDraft] = useState<string>('');
  const [lastRecordedDurationSec, setLastRecordedDurationSec] = useState<number | null>(null);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState<number>(0);
  const [callSeconds, setCallSeconds] = useState<number>(0);
  const [aiWaveBars, setAiWaveBars] = useState<number[]>(DEFAULT_WAVE_BARS);
  const [micWaveBars, setMicWaveBars] = useState<number[]>(DEFAULT_WAVE_BARS);

  const [creditDeductedForCurrentSession, setCreditDeductedForCurrentSession] =
    useState<boolean>(false);
  const [transcriptHistory, setTranscriptHistory] = useState<
    {
      speaker: 'SENIOR_AI' | 'STUDENT';
      speakerLabel: string;
      stageTag?: string;
      text: string;
    }[]
  >([]);
  const [completedReport, setCompletedReport] =
    useState<InterviewEvaluationReport | null>(null);

  const aiAudioRef = useRef<HTMLAudioElement | null>(null);
  const aiAudioCtxRef = useRef<AudioContext | null>(null);
  const aiAnimFrameRef = useRef<number | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const micAudioCtxRef = useRef<AudioContext | null>(null);
  const micAnimFrameRef = useRef<number | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingStartMsRef = useRef<number>(0);
  const turnAnswerStartedMsRef = useRef<number>(Date.now());
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const activeLevelObj =
    TARGET_LEVELS.find((l) => l.id === targetLevel) ?? TARGET_LEVELS[1];

  useEffect(() => {
    let active = true;
    profileAndInterviewApi
      .getMyProfileAndSkills()
      .then((res) => {
        if (!active) return;
        const parsedName = res?.userProfile?.cvParsedData?.fullName || '';
        if (typeof parsedName === 'string' && parsedName.trim()) {
          setCvCandidateName(parsedName.trim());
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [latestCvFileName, latestCvUpdatedAt]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [transcriptHistory]);

  const stopAiVoicePlayback = useCallback(() => {
    if (aiAnimFrameRef.current) {
      window.cancelAnimationFrame(aiAnimFrameRef.current);
      aiAnimFrameRef.current = null;
    }
    if (aiAudioRef.current) {
      try {
        aiAudioRef.current.pause();
        aiAudioRef.current.src = '';
      } catch {
        // ignore
      }
      aiAudioRef.current = null;
    }
    if (aiAudioCtxRef.current) {
      aiAudioCtxRef.current.close().catch(() => undefined);
      aiAudioCtxRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setAiWaveBars(DEFAULT_WAVE_BARS);
    setIsAiSpeaking(false);
    setIsSynthesizingTts(false);
  }, []);

  const cleanupMicStream = useCallback(() => {
    if (micAnimFrameRef.current) {
      window.cancelAnimationFrame(micAnimFrameRef.current);
      micAnimFrameRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (micAudioCtxRef.current) {
      micAudioCtxRef.current.close().catch(() => undefined);
      micAudioCtxRef.current = null;
    }
    setMicWaveBars(DEFAULT_WAVE_BARS);
  }, []);

  useEffect(() => {
    return () => {
      stopAiVoicePlayback();
      cleanupMicStream();
    };
  }, [stopAiVoicePlayback, cleanupMicStream]);

  // Đồng hồ thời lượng chung của buổi phỏng vấn
  useEffect(() => {
    if (stage !== 'ROUND_2_VOICE_INTERVIEW') return;
    const timer = window.setInterval(() => {
      setCallSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [stage]);

  // Phát giọng nói của Người phỏng vấn (Gemini Native Multilingual TTS / Edge-TTS phiên âm chuẩn) kèm đồng bộ khẩu hình
  const triggerAiVoiceSpeech = useCallback(
    async (textToSpeak: string, genderOverride?: 'male' | 'female') => {
      const cleanText = textToSpeak.trim();
      if (!cleanText) return;

      const voiceGender = genderOverride ?? interviewerGender;
      stopAiVoicePlayback();
      setIsSynthesizingTts(true);

      try {
        const ttsRes = await profileAndInterviewApi.synthesizeInterviewerVoice(
          cleanText,
          voiceGender
        );
        setIsSynthesizingTts(false);

        if (ttsRes?.audioBase64 && typeof Audio !== 'undefined') {
          const audio = new Audio(
            `data:${ttsRes.mimeType || 'audio/wav'};base64,${ttsRes.audioBase64}`
          );
          aiAudioRef.current = audio;
          setIsAiSpeaking(true);

          const AudioContextCtor =
            typeof window !== 'undefined'
              ? window.AudioContext ||
                (window as unknown as { webkitAudioContext?: typeof AudioContext })
                  .webkitAudioContext
              : undefined;

          if (AudioContextCtor) {
            try {
              const ctx = new AudioContextCtor();
              aiAudioCtxRef.current = ctx;
              const srcNode = ctx.createMediaElementSource(audio);
              const analyser = ctx.createAnalyser();
              analyser.fftSize = 64;
              srcNode.connect(analyser);
              analyser.connect(ctx.destination);

              const freqData = new Uint8Array(analyser.frequencyBinCount);
              const renderWave = () => {
                analyser.getByteFrequencyData(freqData);
                const nextBars: number[] = [];
                for (let i = 0; i < 12; i += 1) {
                  const val = freqData[i + 1] || 0;
                  nextBars.push(Math.max(8, Math.min(42, Math.round(8 + (val / 255) * 34))));
                }
                setAiWaveBars(nextBars);
                aiAnimFrameRef.current = window.requestAnimationFrame(renderWave);
              };
              aiAnimFrameRef.current = window.requestAnimationFrame(renderWave);
            } catch {
              // Vẫn phát âm thanh bình thường nếu trình duyệt giới hạn WebAudio
            }
          }

          audio.onended = () => {
            stopAiVoicePlayback();
            turnAnswerStartedMsRef.current = Date.now();
          };
          audio.onerror = () => {
            stopAiVoicePlayback();
            turnAnswerStartedMsRef.current = Date.now();
          };

          await audio.play();
          return;
        }
      } catch {
        setIsSynthesizingTts(false);
      }

      try {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          setIsAiSpeaking(true);
          window.speechSynthesis.cancel();
          const utter = new SpeechSynthesisUtterance(cleanText);
          utter.lang = 'vi-VN';
          utter.rate = 1.0;
          utter.onend = () => {
            setIsAiSpeaking(false);
            turnAnswerStartedMsRef.current = Date.now();
          };
          utter.onerror = () => {
            setIsAiSpeaking(false);
            turnAnswerStartedMsRef.current = Date.now();
          };
          window.speechSynthesis.speak(utter);
        }
      } catch {
        setIsAiSpeaking(false);
      }
    },
    [interviewerGender, stopAiVoicePlayback]
  );

  // Theo dõi thời lượng thu âm của ứng viên (không có thanh đếm ngược 2 phút gây áp lực; chỉ giữ trần bảo vệ ngầm 4 phút)
  useEffect(() => {
    if (!isStudentRecording) {
      setRecordingElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      const elapsed = Math.max(1, Math.round((Date.now() - recordingStartMsRef.current) / 1000));
      setRecordingElapsedSec(elapsed);
      if (elapsed === 210) {
        setMicNotice('Bạn đang trình bày rất chi tiết — có thể tóm lược dần ý kết luận trong khoảng 30 giây tới nhé.');
      } else if (elapsed >= MAX_SINGLE_RECORDING_SEC) {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
          try {
            mediaRecorderRef.current.stop();
          } catch {
            // ignore
          }
        }
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [isStudentRecording]);

  // Bộ phát hiện Im lặng tự nhiên: nếu ứng viên chưa bắt đầu trả lời sau 20s / 48s, người phỏng vấn chủ động hỏi thăm nhẹ nhàng
  useEffect(() => {
    if (
      stage !== 'ROUND_2_VOICE_INTERVIEW' ||
      isAllTurnsCompleted ||
      isAiSpeaking ||
      isSynthesizingTts ||
      isStudentRecording ||
      isTranscribingAudio ||
      isSubmittingTurn ||
      liveSpokenDraft.trim().length > 0
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      setIdleSilenceSec((prev) => {
        const next = prev + 1;
        if (next === 20 && silenceNudgeStage === 0) {
          setSilenceNudgeStage(1);
          const pronoun = interviewerGender === 'female' ? 'chị' : 'anh';
          const gentlePrompt = `Em cứ bình tĩnh suy nghĩ nhé. Nếu câu hỏi có chỗ nào chưa rõ cần ${pronoun} giải thích lại, hoặc phần này em chưa từng làm qua thì cứ chia sẻ thẳng với ${pronoun}.`;
          void triggerAiVoiceSpeech(gentlePrompt);
        } else if (next === 48 && silenceNudgeStage < 2) {
          setSilenceNudgeStage(2);
        }
        return next;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [
    stage,
    isAllTurnsCompleted,
    isAiSpeaking,
    isSynthesizingTts,
    isStudentRecording,
    isTranscribingAudio,
    isSubmittingTurn,
    liveSpokenDraft,
    silenceNudgeStage,
    interviewerGender,
    triggerAiVoiceSpeech,
  ]);

  const resetSilenceWatcher = () => {
    setIdleSilenceSec(0);
    setSilenceNudgeStage(0);
  };

  // Tải tệp JD (.pdf / .txt / .md) -> Tự động cập nhật ngay Công ty, Vị trí, Cấp bậc & Người phỏng vấn!
  const handleUploadJdFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setSelectedPresetId('custom');
    setUploadedJdName(f.name);
    setJdUploadNotice(null);
    setIsExtractingJdPdf(true);
    setHasScreenedCv(false);

    try {
      const extracted = await profileAndInterviewApi.extractJdFile(f);
      const rawBody = (extracted?.jdText || '').trim();

      if (rawBody.length >= 20) {
        setJdText(rawBody.slice(0, 6500));
        const fallbackInferred = inferJdMetaFromText(rawBody, f.name);
        const resolvedCompany = extracted.companyName || fallbackInferred.companyName;
        const resolvedRole = extracted.roleTitle || fallbackInferred.roleTitle;
        const resolvedLvl = (extracted.detectedLevel || fallbackInferred.detectedLevel) as
          | TargetLevel
          | undefined;

        setTargetCompanyName(resolvedCompany);
        setTargetRoleTitle(resolvedRole);
        if (resolvedLvl && ['INTERN', 'FRESHER', 'JUNIOR', 'SENIOR'].includes(resolvedLvl)) {
          setTargetLevel(resolvedLvl);
        }
        if (extracted.interviewerPersona?.name) {
          setInterviewerName(extracted.interviewerPersona.name);
          setInterviewerTitle(extracted.interviewerPersona.title);
          setInterviewerGender(
            extracted.interviewerPersona.gender === 'female' ? 'female' : 'male'
          );
        } else {
          setInterviewerName(fallbackInferred.interviewerName);
          setInterviewerTitle(fallbackInferred.interviewerTitle);
          setInterviewerGender(fallbackInferred.interviewerGender);
        }

        setJdUploadNotice(
          `Đã nhận diện vị trí "${resolvedRole}" (${resolvedCompany}) từ tệp ${f.name}.`
        );
      } else {
        setJdUploadNotice(
          `Tệp ${f.name} có ít văn bản đọc được — bạn vui lòng kiểm tra hoặc dán nội dung JD vào ô bên dưới.`
        );
      }
    } catch {
      // Nếu là tệp văn bản thuần trên máy khách
      try {
        const localTxt = (await f.text()).trim();
        if (localTxt.length >= 20) {
          setJdText(localTxt.slice(0, 6500));
          const inferred = inferJdMetaFromText(localTxt, f.name);
          setTargetCompanyName(inferred.companyName);
          setTargetRoleTitle(inferred.roleTitle);
          if (inferred.detectedLevel) setTargetLevel(inferred.detectedLevel);
          setInterviewerName(inferred.interviewerName);
          setInterviewerTitle(inferred.interviewerTitle);
          setInterviewerGender(inferred.interviewerGender);
          setJdUploadNotice(`Đã nạp nội dung JD vị trí "${inferred.roleTitle}" (${inferred.companyName}).`);
          return;
        }
      } catch {
        // ignore
      }
      setJdUploadNotice(
        'Không thể đọc tự động tệp vừa chọn, vui lòng dán trực tiếp nội dung JD vào ô bên dưới.'
      );
    } finally {
      setIsExtractingJdPdf(false);
      e.target.value = '';
    }
  };

  // Khi người dùng tự dán hoặc gõ JD tùy chỉnh -> gỡ chọn mẫu cũ và tự nhận diện Công ty / Vị trí
  const handleManualJdTextChange = (val: string) => {
    setJdText(val);
    setSelectedPresetId('custom');
    setUploadedJdName(null);
    setHasScreenedCv(false);
    if (val.trim().length >= 30) {
      const inferred = inferJdMetaFromText(val);
      setTargetCompanyName(inferred.companyName);
      setTargetRoleTitle(inferred.roleTitle);
      setInterviewerName(inferred.interviewerName);
      setInterviewerTitle(inferred.interviewerTitle);
      setInterviewerGender(inferred.interviewerGender);
    }
  };

  // Bước 1: Đối chiếu CV với JD mục tiêu (Miễn phí)
  const handleRunRound1Screening = async () => {
    setIsScreeningCv(true);
    setInterviewError(null);
    try {
      const res = await profileAndInterviewApi.screenCvAgainstJd(
        targetLevel,
        targetRoleTitle.trim() || 'Kỹ sư Phần mềm / AI',
        jdText,
        targetCompanyName.trim() || 'Doanh nghiệp tuyển dụng'
      );
      if (res?.interviewId) {
        setActiveInterviewId(res.interviewId);
      }
      if (res?.cvScreeningResult) {
        const sr = res.cvScreeningResult;
        setScreeningResult(sr);
        if (sr.detectedCompanyName) setTargetCompanyName(sr.detectedCompanyName);
        if (sr.detectedRoleTitle) setTargetRoleTitle(sr.detectedRoleTitle);
        if (sr.interviewerPersona?.name) {
          setInterviewerName(sr.interviewerPersona.name);
          setInterviewerTitle(sr.interviewerPersona.title);
          setInterviewerGender(sr.interviewerPersona.gender === 'female' ? 'female' : 'male');
        }
      }
      setHasScreenedCv(true);
    } catch (err) {
      setInterviewError(
        err instanceof Error
          ? err.message
          : 'Không thể rà soát hồ sơ lúc này, bạn vui lòng thử lại sau vài giây.'
      );
    } finally {
      setIsScreeningCv(false);
    }
  };

  // Bước vào Phòng phỏng vấn trực tiếp (Bước 2)
  const handleEnterRound2VoiceRoom = async () => {
    setInterviewError(null);
    try {
      const startRes = await profileAndInterviewApi.startVoiceInterview(activeInterviewId);
      const resolvedInterviewerName = startRes?.interviewerName || interviewerName;
      const resolvedInterviewerTitle = startRes?.interviewerTitle || interviewerTitle;
      const resolvedGender: 'male' | 'female' =
        startRes?.interviewerGender === 'female'
          ? 'female'
          : startRes?.interviewerGender === 'male'
          ? 'male'
          : interviewerGender;

      if (startRes?.companyName) setTargetCompanyName(startRes.companyName);
      if (startRes?.roleTitle) setTargetRoleTitle(startRes.roleTitle);
      setInterviewerName(resolvedInterviewerName);
      setInterviewerTitle(resolvedInterviewerTitle);
      setInterviewerGender(resolvedGender);

      const openingStage = startRes?.stageTag || 'Trao đổi dự án trong hồ sơ';
      const openingQuestion =
        startRes?.questionText ||
        'Chào bạn, mình vừa xem qua hồ sơ của bạn. Bạn chia sẻ ngắn gọn giúp mình dự án tâm đắc nhất gần đây bạn trực tiếp làm nhé?';

      setCurrentTurnIdx(0);
      setCurrentStageTag(openingStage);
      setIsAllTurnsCompleted(false);
      setCallSeconds(0);
      setLiveSpokenDraft('');
      setLastRecordedDurationSec(null);
      setShowKeyboardInput(false);
      setMicNotice(null);
      resetSilenceWatcher();
      setActiveQuestionText(openingQuestion);
      // Backend trừ lượt phỏng vấn nguyên tử (atomic) ngay tại bước `/start` (để tránh Race Condition
      // nếu nhiều phiên được mở đồng thời) — cập nhật UI credit ngay lúc này, không chờ đến `/complete`.
      if (typeof startRes?.remainingCredits === 'number') {
        setInterviewCredits(startRes.remainingCredits);
      }
      setCreditDeductedForCurrentSession(true);
      turnAnswerStartedMsRef.current = Date.now();
      setTranscriptHistory([
        {
          speaker: 'SENIOR_AI',
          speakerLabel: `${resolvedInterviewerName} · ${resolvedInterviewerTitle}`,
          stageTag: openingStage,
          text: openingQuestion,
        },
      ]);
      setStage('ROUND_2_VOICE_INTERVIEW');
      void triggerAiVoiceSpeech(openingQuestion, resolvedGender);
    } catch (err) {
      setInterviewError(
        err instanceof Error
          ? err.message
          : 'Không thể kết nối vào phòng phỏng vấn lúc này, vui lòng thử lại.'
      );
    }
  };

  const handleCancelRound2DraftInterview = async () => {
    stopAiVoicePlayback();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    cleanupMicStream();
    setIsStudentRecording(false);
    setIsTranscribingAudio(false);
    setLiveSpokenDraft('');
    setMicNotice(null);
    resetSilenceWatcher();
    setActiveQuestionText('');
    setTranscriptHistory([]);
    setCurrentTurnIdx(0);
    setCallSeconds(0);
    const cancelRes = await profileAndInterviewApi
      .cancelDraftInterview(activeInterviewId)
      .catch(() => undefined);
    // Nếu backend đã hoàn lại lượt phỏng vấn (phiên Vòng 2 bỏ ngang từng bị trừ lượt lúc `/start`),
    // cập nhật ngay số lượt hiển thị trên UI để khớp với giá trị thật trong DB. Dùng đúng số lượt
    // backend báo hoàn (creditRefunded) thay vì giả định cố định 1 — phòng khi chi phí mỗi phiên khác 1.
    const refunded = Number(cancelRes?.creditRefunded ?? 0);
    if (refunded > 0) {
      setInterviewCredits((prev) => prev + refunded);
    }
    setStage('ROUND_1_CV_SCREENING');
  };

  // Bật / Dừng Micro thu âm câu trả lời
  const handleToggleStudentMic = async () => {
    setMicNotice(null);
    resetSilenceWatcher();

    if (!isStudentRecording) {
      stopAiVoicePlayback();

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function' ||
        typeof MediaRecorder === 'undefined'
      ) {
        setShowKeyboardInput(true);
        setMicNotice(
          'Trình duyệt hiện tại không hỗ trợ Micro. Bạn có thể nhập câu trả lời vào khung văn bản bên dưới.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        mediaStreamRef.current = stream;
        recordedChunksRef.current = [];

        const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';

        const recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);

        mediaRecorderRef.current = recorder;
        recordingStartMsRef.current = Date.now();
        setIsStudentRecording(true);

        const AudioContextCtor =
          typeof window !== 'undefined'
            ? window.AudioContext ||
              (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
            : undefined;
        if (AudioContextCtor) {
          try {
            const micCtx = new AudioContextCtor();
            micAudioCtxRef.current = micCtx;
            const src = micCtx.createMediaStreamSource(stream);
            const analyser = micCtx.createAnalyser();
            analyser.fftSize = 64;
            src.connect(analyser);
            const dataArr = new Uint8Array(analyser.frequencyBinCount);
            const updateMicBars = () => {
              analyser.getByteFrequencyData(dataArr);
              const bars: number[] = [];
              for (let i = 0; i < 12; i += 1) {
                const v = dataArr[i + 1] || 0;
                bars.push(Math.max(8, Math.min(42, Math.round(8 + (v / 255) * 34))));
              }
              setMicWaveBars(bars);
              micAnimFrameRef.current = window.requestAnimationFrame(updateMicBars);
            };
            micAnimFrameRef.current = window.requestAnimationFrame(updateMicBars);
          } catch {
            // ignore
          }
        }

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            recordedChunksRef.current.push(ev.data);
          }
        };

        recorder.onstop = async () => {
          const measuredSec = Math.max(
            1,
            Math.round(((Date.now() - recordingStartMsRef.current) / 1000) * 10) / 10
          );
          cleanupMicStream();
          setIsStudentRecording(false);

          const finalMime = recorder.mimeType || preferredMime || 'audio/webm';
          const audioBlob = new Blob(recordedChunksRef.current, { type: finalMime });
          if (audioBlob.size < 200) {
            setMicNotice('Đoạn thu âm hơi ngắn — bạn nhấn lại Micro để chia sẻ câu trả lời nhé.');
            return;
          }

          setIsTranscribingAudio(true);
          try {
            const b64 = await blobToBase64(audioBlob);
            const sttRes = await profileAndInterviewApi.transcribeCandidateAudio(
              activeInterviewId,
              b64,
              finalMime
            );
            const cleanTranscript = (sttRes?.transcript || '').trim();
            if (cleanTranscript) {
              setLiveSpokenDraft((prev) =>
                prev.trim() ? `${prev.trim()} ${cleanTranscript}` : cleanTranscript
              );
              setLastRecordedDurationSec(sttRes.durationSeconds || measuredSec);
            } else {
              setShowKeyboardInput(true);
              setMicNotice(
                'Chưa nghe rõ tiếng từ Micro — bạn có thể thử nói lại hoặc gõ câu trả lời ở khung bên dưới.'
              );
            }
          } catch {
            setShowKeyboardInput(true);
            setMicNotice(
              'Không thể nhận diện âm thanh vừa thu — bạn vui lòng nhập trực tiếp câu trả lời bên dưới để tiếp tục.'
            );
          } finally {
            setIsTranscribingAudio(false);
          }
        };

        recorder.start(250);
      } catch {
        setShowKeyboardInput(true);
        setMicNotice(
          'Trình duyệt chưa được cấp quyền sử dụng Micro. Bạn có thể bật quyền Micro trên thanh địa chỉ hoặc nhập câu trả lời bằng bàn phím.'
        );
      }
    } else {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          cleanupMicStream();
          setIsStudentRecording(false);
        }
      } else {
        cleanupMicStream();
        setIsStudentRecording(false);
      }
    }
  };

  // Gửi lượt trao đổi (câu trả lời chính thức, nhờ làm rõ câu hỏi, hoặc xin chuyển câu)
  const submitTurnWithAction = async (
    actionType: 'ANSWER' | 'ASK_CLARIFICATION' | 'SKIP_QUESTION'
  ) => {
    const rawDraft = liveSpokenDraft.trim();
    if (actionType === 'ANSWER' && !rawDraft) {
      setMicNotice('Bạn hãy nhấn Micro trình bày câu trả lời trước khi gửi nhé.');
      return;
    }

    const pronoun = interviewerGender === 'female' ? 'chị' : 'anh';
    const effectiveText =
      actionType === 'ASK_CLARIFICATION'
        ? rawDraft || `Dạ ${pronoun} có thể giải thích rõ hơn ý câu hỏi này giúp em một chút được không ạ?`
        : actionType === 'SKIP_QUESTION'
        ? rawDraft || `Dạ phần này hiện tại em chưa từng làm qua thực tế, em xin phép chuyển sang nội dung tiếp theo ạ.`
        : rawDraft;

    stopAiVoicePlayback();
    setIsSubmittingTurn(true);
    setMicNotice(null);
    resetSilenceWatcher();

    const fallbackElapsedSec = Math.max(
      5,
      Math.min(180, Math.round((Date.now() - turnAnswerStartedMsRef.current) / 1000))
    );
    const effectiveDurationSec = lastRecordedDurationSec ?? fallbackElapsedSec;

    try {
      const turnRes = await profileAndInterviewApi.sendVoiceTurn(
        activeInterviewId,
        effectiveText,
        currentTurnIdx,
        effectiveDurationSec,
        activeQuestionText,
        actionType
      );

      const isFinished = Boolean(turnRes?.isCompleted);

      if (!isFinished && turnRes?.nextQuestionText) {
        const nextText = turnRes.nextQuestionText;
        const nextStage = turnRes.nextStageTag || currentStageTag;
        setActiveQuestionText(nextText);
        setCurrentStageTag(nextStage);
        if (typeof turnRes.turnIndex === 'number') {
          setCurrentTurnIdx(turnRes.turnIndex);
        }
        setTranscriptHistory((prev) => [
          ...prev,
          {
            speaker: 'STUDENT',
            speakerLabel: studentFullName,
            text: effectiveText,
          },
          {
            speaker: 'SENIOR_AI',
            speakerLabel: `${interviewerName} · ${interviewerTitle}`,
            stageTag: nextStage,
            text: nextText,
          },
        ]);
        setLiveSpokenDraft('');
        setLastRecordedDurationSec(null);
        turnAnswerStartedMsRef.current = Date.now();
        void triggerAiVoiceSpeech(nextText);
      } else {
        const closingText = `Cảm ơn ${studentFullName.split(' ').pop() || 'em'} rất nhiều vì buổi trao đổi hôm nay. Mình đã nắm được đầy đủ các thông tin chuyên môn cần thiết rồi — em bấm nút xem kết quả để nhận bản đánh giá chi tiết nhé.`;
        setIsAllTurnsCompleted(true);
        setCurrentStageTag('Hoàn tất buổi phỏng vấn');
        setActiveQuestionText(closingText);
        setTranscriptHistory((prev) => [
          ...prev,
          {
            speaker: 'STUDENT',
            speakerLabel: studentFullName,
            text: effectiveText,
          },
          {
            speaker: 'SENIOR_AI',
            speakerLabel: `${interviewerName} · ${interviewerTitle}`,
            stageTag: 'Kết thúc buổi trao đổi',
            text: closingText,
          },
        ]);
        setLiveSpokenDraft('');
        setLastRecordedDurationSec(null);
        void triggerAiVoiceSpeech(closingText);
      }
    } catch (err) {
      setMicNotice(
        err instanceof Error
          ? err.message
          : 'Kết nối tạm gián đoạn, bạn vui lòng bấm gửi lại nhé.'
      );
    } finally {
      setIsSubmittingTurn(false);
    }
  };

  // Kết thúc buổi phỏng vấn -> tự động nộp câu nháp còn dở (nếu có), chặn chốt nhầm 0 câu, trừ 1 lượt và mở Báo cáo đánh giá
  const handleCompleteRound2AndOpenReport = async () => {
    stopAiVoicePlayback();
    setInterviewError(null);

    if (isStudentRecording) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          cleanupMicStream();
          setIsStudentRecording(false);
        }
      }
      setMicNotice(
        'Đã dừng thu âm để chuyển giọng nói thành văn bản — bạn kiểm tra câu trả lời vừa hiện ra rồi nhấn lại "Kết thúc & Xem đánh giá" nhé.'
      );
      return;
    }

    if (isTranscribingAudio) {
      setMicNotice('Hệ thống đang hoàn tất nhận diện câu vừa nói, bạn đợi khoảng 1–2 giây nhé.');
      return;
    }

    const pendingDraft = liveSpokenDraft.trim();
    const answeredCountSoFar = transcriptHistory.filter((t) => t.speaker === 'STUDENT').length;

    if (answeredCountSoFar === 0 && !pendingDraft) {
      setMicNotice(
        'Bạn chưa gửi câu trả lời nào nên chưa thể chấm điểm. Hãy trả lời ít nhất 1 câu hỏi để nhận đánh giá — hoặc bấm "Rời phòng (Không mất lượt)" để thoát và được hoàn lại lượt đã giữ.'
      );
      return;
    }

    cleanupMicStream();
    setIsCompletingSession(true);
    try {
      // Nếu ứng viên đã thu âm / gõ câu trả lời trong khung nháp nhưng bấm thẳng "Kết thúc & Xem đánh giá", tự động nộp lượt đó trước!
      if (pendingDraft && !isAllTurnsCompleted) {
        const fallbackSec = Math.max(
          5,
          Math.min(180, Math.round((Date.now() - turnAnswerStartedMsRef.current) / 1000))
        );
        await profileAndInterviewApi.sendVoiceTurn(
          activeInterviewId,
          pendingDraft,
          currentTurnIdx,
          lastRecordedDurationSec ?? fallbackSec,
          activeQuestionText,
          'ANSWER'
        );
        setLiveSpokenDraft('');
        setLastRecordedDurationSec(null);
      }

      const res = await profileAndInterviewApi.completeInterview(activeInterviewId);
      if (res.evaluationReport) {
        setCompletedReport(res.evaluationReport);
      }
      if (!creditDeductedForCurrentSession) {
        if (typeof res.remainingCredits === 'number') {
          setInterviewCredits(res.remainingCredits);
        } else {
          setInterviewCredits((prev) => Math.max(0, prev - 1));
        }
        setCreditDeductedForCurrentSession(true);
      }
      setStage('STAGE_3_REPORT');
    } catch (err) {
      setMicNotice(
        err instanceof Error
          ? err.message
          : 'Chưa thể tổng hợp kết quả lúc này, bạn vui lòng bấm thử lại.'
      );
    } finally {
      setIsCompletingSession(false);
    }
  };

  const formatCallTimer = (sec: number) => {
    const m = Math.floor(sec / 60)
      .toString()
      .padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const matchPercent = screeningResult?.matchPercent ?? 0;
  const hasMinimumCvContent = screeningResult?.hasMinimumCvContent !== false;
  const gateStatus =
    screeningResult?.gateStatus ||
    (!hasMinimumCvContent
      ? 'EMPTY_CV_BLOCKED'
      : matchPercent >= 65
      ? 'PASS'
      : matchPercent >= 45
      ? 'STRETCH_WARNING'
      : 'DOMAIN_MISMATCH_BLOCKED');

  const canEnterInterview = Boolean(
    hasMinimumCvContent &&
      (screeningResult?.canProceedStretch ?? screeningResult?.passedGate ?? matchPercent >= 45)
  );
  const isStrongMatch = canEnterInterview && gateStatus === 'PASS';
  const isStretchMatch = canEnterInterview && gateStatus === 'STRETCH_WARNING';

  const rawCorePct =
    screeningResult?.sectionScores?.coreSkillsPct ??
    screeningResult?.sectionScores?.skillsCoveragePct;
  const rawProjPct =
    screeningResult?.sectionScores?.projectRelevancePct ??
    screeningResult?.sectionScores?.projectImpactPct;
  const rawFoundPct =
    screeningResult?.sectionScores?.foundationsPct ??
    screeningResult?.sectionScores?.credentialsPct;
  // Chỉ coi là có "chỉ số thành phần" thật khi tối thiểu 2 nhóm được chấm riêng và không trùng khít
  // điểm tổng (tránh hiển thị 3 thanh y hệt nhau = matchPercent khi dịch vụ AI không trả về breakdown).
  const sectionVals = [rawCorePct, rawProjPct, rawFoundPct].filter(
    (v): v is number => typeof v === 'number'
  );
  const hasRealSectionScores =
    sectionVals.length >= 2 && new Set(sectionVals.map((v) => Math.round(v))).size >= 2;
  const corePct = Math.round(rawCorePct ?? matchPercent);
  const projPct = Math.round(rawProjPct ?? matchPercent);
  const foundPct = Math.round(rawFoundPct ?? matchPercent);

  return (
    <div className="space-y-6">
      {/* Thanh tiêu đề gọn + chỉ báo tiến trình 3 bước (ẩn khi đang trong cuộc gọi Bước 2 để phòng họp liền mạch) */}
      {stage !== 'ROUND_2_VOICE_INTERVIEW' && (
        <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-[0_1px_3px_rgba(15,23,42,0.04)] overflow-hidden">
          <div className="p-5 sm:p-6 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-brand/10 text-brand flex items-center justify-center shrink-0">
                <Mic className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-bold text-ink dark:text-ink-dark leading-tight">
                  Luyện phỏng vấn chuyên môn
                </h1>
                <p className="text-xs text-muted dark:text-muted-dark">
                  Soi hồ sơ với JD miễn phí, rồi vào phỏng vấn 1-1 bằng giọng nói.
                </p>
              </div>
            </div>
            <div
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold ${
                interviewCredits > 0
                  ? 'bg-brand/10 text-brand-strong dark:text-brand-bright'
                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-300'
              }`}
            >
              <Award className="w-4 h-4" />
              <span>
                Còn <strong>{interviewCredits}</strong> lượt phỏng vấn
              </span>
            </div>
          </div>

          {interviewCredits > 0 && (
            <nav
              aria-label="Tiến trình luyện phỏng vấn"
              className="px-4 sm:px-6 py-3 border-t border-line dark:border-line-dark bg-canvas/50 dark:bg-canvas-dark/40"
            >
              <ol className="flex items-center gap-1.5 sm:gap-2">
                {[
                  { id: 'ROUND_1_CV_SCREENING' as const, n: 1, t: 'Sàng lọc hồ sơ' },
                  { id: 'ROUND_2_VOICE_INTERVIEW' as const, n: 2, t: 'Phỏng vấn 1-1' },
                  { id: 'STAGE_3_REPORT' as const, n: 3, t: 'Kết quả & Nhận xét' },
                ].map((st, i) => {
                  const order = { ROUND_1_CV_SCREENING: 0, ROUND_2_VOICE_INTERVIEW: 1, STAGE_3_REPORT: 2 } as const;
                  const isActive = stage === st.id;
                  const isCompleted = order[stage] > i;
                  return (
                    <React.Fragment key={st.id}>
                      <li className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-6 h-6 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 transition-colors ${
                            isActive
                              ? 'bg-brand text-white ring-4 ring-brand/15'
                              : isCompleted
                              ? 'bg-brand text-white'
                              : 'bg-slate-200 dark:bg-slate-700 text-muted dark:text-muted-dark'
                          }`}
                        >
                          {isCompleted ? '✓' : st.n}
                        </span>
                        <span
                          className={`text-xs font-semibold truncate ${
                            isActive
                              ? 'text-ink dark:text-ink-dark'
                              : 'text-muted dark:text-muted-dark'
                          } ${i === 1 ? 'hidden sm:inline' : ''}`}
                        >
                          {st.t}
                        </span>
                      </li>
                      {i < 2 && (
                        <li
                          aria-hidden
                          className={`h-px flex-1 min-w-[12px] ${
                            isCompleted ? 'bg-brand/50' : 'bg-line dark:bg-line-dark'
                          }`}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </ol>
            </nav>
          )}
        </div>
      )}

      {interviewError && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 p-3.5 text-xs font-semibold text-rose-600 dark:text-rose-300">
          {interviewError}
        </div>
      )}

      {/* TRƯỜNG HỢP 0 LƯỢT */}
      {interviewCredits === 0 && stage !== 'STAGE_3_REPORT' ? (
        <section className="rounded-2xl bg-white dark:bg-surface-dark border border-amber-500/50 p-8 sm:p-12 text-center space-y-5 max-w-3xl mx-auto">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-warning flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
              Bạn hiện chưa có lượt phỏng vấn khả dụng
            </h2>
            <p className="text-xs sm:text-sm text-muted dark:text-muted-dark max-w-xl mx-auto leading-relaxed">
              Khi đăng ký tham gia một khóa học chính thức tại 3T Academy, tài khoản của bạn sẽ được tặng ngay <strong>4 lượt luyện phỏng vấn 1-1</strong> kèm rà soát hồ sơ CV theo từng vị trí tuyển dụng.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => navigate('/courses')}
              className="px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold cursor-pointer"
            >
              Khám phá các khóa học
            </button>
            <button
              type="button"
              onClick={() => {
                setStudentSidebarTab('PROFILE_CV');
                navigate('/app/profile-cv');
              }}
              className="px-4 py-2.5 rounded-xl border border-line dark:border-line-dark text-xs sm:text-sm font-semibold text-ink dark:text-ink-dark cursor-pointer"
            >
              Cập nhật trước Hồ sơ &amp; CV của tôi
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* ====================================================================
              BƯỚC 1: SÀNG LỌC HỒ SƠ CV & ĐỐI CHIẾU YÊU CẦU TUYỂN DỤNG (JD)
             ==================================================================== */}
          {stage === 'ROUND_1_CV_SCREENING' && (
            <div className="space-y-6">
              <section className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5 shadow-[0_1px_3px_rgba(15,23,42,0.03)]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-line dark:border-line-dark">
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                      Chọn vị trí muốn luyện
                    </h2>
                    <p className="text-xs text-muted dark:text-muted-dark mt-0.5">
                      CV:{' '}
                      <strong className="text-ink dark:text-ink-dark">{cvDisplayLabel}</strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setStudentSidebarTab('PROFILE_CV');
                      navigate('/app/profile-cv');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold text-brand-hover dark:text-brand-bright cursor-pointer shrink-0"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Thay đổi / Cập nhật CV</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Cột chọn cấp bậc */}
                  <div className="lg:col-span-4 space-y-2.5">
                    <label className="block text-xs font-bold text-ink dark:text-ink-dark">
                      Cấp bậc
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {TARGET_LEVELS.map((lvl) => (
                        <button
                          key={lvl.id}
                          type="button"
                          onClick={() => {
                            setTargetLevel(lvl.id);
                            setHasScreenedCv(false);
                          }}
                          className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer text-left flex items-center justify-between ${
                            targetLevel === lvl.id
                              ? 'bg-brand text-white border-brand'
                              : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark text-ink dark:text-ink-dark'
                          }`}
                        >
                          <span>{lvl.label}</span>
                          {targetLevel === lvl.id && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Cột tải hoặc chọn JD */}
                  <div className="lg:col-span-8 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-bold text-ink dark:text-ink-dark">
                        Mô tả công việc (JD)
                      </label>
                      <label className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-ink-dark dark:bg-brand-soft-dark border border-brand text-xs font-semibold text-brand-strong dark:text-brand-bright cursor-pointer hover:bg-brand-soft/70 transition-colors">
                        {isExtractingJdPdf ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {isExtractingJdPdf
                            ? 'Đang đọc tệp JD...'
                            : uploadedJdName
                            ? `Tệp JD đang dùng: ${uploadedJdName}`
                            : 'Tải lên tệp JD (.pdf / .txt)'}
                        </span>
                        <input
                          type="file"
                          accept=".pdf,.txt,.md"
                          onChange={(e) => void handleUploadJdFile(e)}
                          className="hidden"
                        />
                      </label>
                    </div>

                    {jdUploadNotice && (
                      <div className="px-3 py-2 rounded-lg bg-ink-dark dark:bg-brand-soft-dark border border-brand/30 text-xs text-brand-strong dark:text-brand-bright font-medium">
                        {jdUploadNotice}
                      </div>
                    )}

                    {/* Các mẫu JD tham khảo nhanh (Tự động tắt sáng ngay khi người dùng tải file hoặc sửa văn bản JD) */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-faint mr-1">Mẫu tham khảo:</span>
                      {COMPANY_JD_PRESETS.map((comp) => {
                        const isSelected = selectedPresetId === comp.id;
                        return (
                          <button
                            key={comp.id}
                            type="button"
                            onClick={() => {
                              setSelectedPresetId(comp.id);
                              setTargetCompanyName(comp.companyName);
                              setTargetRoleTitle(comp.roleTitle);
                              setTargetLevel(comp.recommendedLevel);
                              setInterviewerName(comp.interviewerName);
                              setInterviewerTitle(comp.interviewerTitle);
                              setInterviewerGender(comp.interviewerGender);
                              setJdText(comp.jdDefaultText);
                              setUploadedJdName(null);
                              setJdUploadNotice(null);
                              setHasScreenedCv(false);
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-brand text-white border-brand'
                                : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark text-muted dark:text-muted-dark hover:border-brand/50'
                            }`}
                          >
                            {comp.companyName} · {comp.roleTitle.split('(')[0].trim()}
                          </button>
                        );
                      })}
                    </div>

                    {/* Hiển thị & cho phép chỉnh trực tiếp Công ty + Vị trí đã nhận diện từ JD */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-0.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-muted dark:text-muted-dark mb-1">
                          Công ty
                        </label>
                        <input
                          type="text"
                          value={targetCompanyName}
                          onChange={(e) => {
                            setTargetCompanyName(e.target.value);
                            setSelectedPresetId('custom');
                            setHasScreenedCv(false);
                          }}
                          placeholder="Ví dụ: FPT Software, Viettel..."
                          className="w-full px-3 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-semibold text-ink dark:text-ink-dark focus:outline-none focus:border-brand"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-muted dark:text-muted-dark mb-1">
                          Vị trí
                        </label>
                        <input
                          type="text"
                          value={targetRoleTitle}
                          onChange={(e) => {
                            setTargetRoleTitle(e.target.value);
                            setSelectedPresetId('custom');
                            setHasScreenedCv(false);
                          }}
                          placeholder="Ví dụ: AI Engineer, Mobile Developer..."
                          className="w-full px-3 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-semibold text-ink dark:text-ink-dark focus:outline-none focus:border-brand"
                        />
                      </div>
                    </div>

                    <textarea
                      rows={4}
                      value={jdText}
                      onChange={(e) => handleManualJdTextChange(e.target.value)}
                      placeholder="Dán nội dung mô tả công việc (JD) của vị trí bạn muốn ứng tuyển vào đây..."
                      className="w-full p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs text-ink dark:text-ink-dark leading-relaxed focus:outline-none focus:border-brand"
                    />

                    <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                      <button
                        type="button"
                        disabled={isScreeningCv || jdText.trim().length < 10}
                        onClick={handleRunRound1Screening}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-60 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
                      >
                        {isScreeningCv ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <FileText className="w-4 h-4" />
                        )}
                        <span>
                          {isScreeningCv
                            ? 'Đang đối chiếu hồ sơ với JD...'
                            : 'Kiểm tra mức độ phù hợp hồ sơ'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              {/* KẾT QUẢ SÀNG LỌC HỒ SƠ 3 MỨC MINH BẠCH */}
              {hasScreenedCv && (
                <section
                  aria-label="Kết quả rà soát hồ sơ ứng tuyển"
                  className={`rounded-2xl bg-white dark:bg-surface-dark border-2 p-6 sm:p-8 space-y-6 shadow-[0_1px_3px_rgba(15,23,42,0.03)] ${
                    isStrongMatch
                      ? 'border-brand'
                      : isStretchMatch
                      ? 'border-amber-400'
                      : 'border-rose-400/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 border-b border-line dark:border-line-dark pb-4">
                    <h2 className="text-lg sm:text-xl font-bold text-ink dark:text-ink-dark">
                      Kết quả sàng lọc hồ sơ
                    </h2>
                    <span
                      className={`inline-block px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 ${
                        isStrongMatch
                          ? 'bg-brand/15 text-brand-strong dark:text-brand-bright'
                          : isStretchMatch
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {isStrongMatch ? 'Hồ sơ phù hợp' : isStretchMatch ? 'Cần lưu ý' : 'Chưa phù hợp'}
                    </span>
                  </div>

                  {/* Khối 1: Vòng tròn độ phù hợp tổng thể + breakdown (chỉ khi có điểm thành phần thật) */}
                  <div className="p-5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-5">
                      {/* Vòng tròn phần trăm */}
                      <div className="relative w-28 h-28 shrink-0 mx-auto sm:mx-0">
                        <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90">
                          <circle
                            cx="60"
                            cy="60"
                            r="52"
                            fill="none"
                            strokeWidth="12"
                            stroke="currentColor"
                            className="text-slate-200 dark:text-slate-700"
                          />
                          <circle
                            cx="60"
                            cy="60"
                            r="52"
                            fill="none"
                            strokeWidth="12"
                            strokeLinecap="round"
                            stroke="currentColor"
                            className={
                              isStrongMatch
                                ? 'text-brand'
                                : isStretchMatch
                                ? 'text-amber-500'
                                : 'text-rose-500'
                            }
                            strokeDasharray={2 * Math.PI * 52}
                            strokeDashoffset={
                              2 * Math.PI * 52 * (1 - Math.max(0, Math.min(100, matchPercent)) / 100)
                            }
                          />
                        </svg>
                        <div className="absolute inset-0 flex flex-col items-center justify-center">
                          <span className="text-2xl font-bold text-ink dark:text-ink-dark leading-none">
                            {matchPercent}%
                          </span>
                          <span className="text-[10px] text-faint mt-0.5">phù hợp JD</span>
                        </div>
                      </div>

                      {/* Vị trí + điểm mạnh đã có trong CV */}
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="text-xs font-bold text-ink dark:text-ink-dark">
                          {targetRoleTitle} · {targetCompanyName}
                        </div>
                        {screeningResult?.matchedSkills && screeningResult.matchedSkills.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {screeningResult.matchedSkills.slice(0, 8).map((sk, idx) => (
                              <span
                                key={idx}
                                className="px-2.5 py-0.5 rounded-md bg-brand/15 text-brand-strong dark:text-brand-bright text-[11px] font-semibold"
                              >
                                ✓ {sk}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-muted dark:text-muted-dark">
                            Chưa khớp được kỹ năng nổi bật nào với JD.
                          </p>
                        )}
                      </div>
                    </div>

                    {/* 3 chỉ số thành phần — chỉ hiện khi dịch vụ chấm điểm trả về breakdown riêng từng nhóm */}
                    {hasRealSectionScores && (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        {[
                          { label: 'Kỹ năng chuyên môn', pct: corePct },
                          { label: 'Liên quan dự án', pct: projPct },
                          { label: 'Nền tảng & Điểm cộng', pct: foundPct },
                        ].map((bar) => (
                          <div key={bar.label} className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs font-semibold text-ink dark:text-ink-dark">
                              <span>{bar.label}</span>
                              <span>{bar.pct}%</span>
                            </div>
                            <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  bar.pct >= 65 ? 'bg-brand' : bar.pct >= 40 ? 'bg-amber-500' : 'bg-rose-500'
                                }`}
                                style={{ width: `${Math.max(4, Math.min(100, bar.pct))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="text-xs">
                      <div className="font-bold text-ink dark:text-ink-dark mb-1.5">Cần chuẩn bị thêm</div>
                      <ul className="list-disc pl-4 space-y-1 text-muted dark:text-muted-dark">
                        {(screeningResult?.missingKeywordsOrGaps ?? []).map((gap, gIdx) => (
                          <li key={gIdx}>{gap}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  {isStretchMatch && (
                    <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                      Hồ sơ còn thiếu vài yêu cầu chính của JD. Nên bổ sung CV để tăng tỷ lệ đậu, hoặc vào phỏng vấn thử sức ngay.
                    </div>
                  )}

                  {!canEnterInterview && (
                    <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-800 dark:text-rose-200 leading-relaxed">
                      Hồ sơ đang lệch chuyên môn so với vị trí <strong>{targetRoleTitle}</strong> (hoặc chưa có dự án). Cập nhật CV đúng hướng trước khi phỏng vấn.
                    </div>
                  )}

                  {/* Nút hành động Bước 1 */}
                  <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setStudentSidebarTab('PROFILE_CV');
                        navigate('/app/profile-cv');
                      }}
                      className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs sm:text-sm font-semibold text-ink dark:text-ink-dark cursor-pointer transition-colors"
                    >
                      <FileText className="w-4 h-4 text-brand" />
                      <span>Chỉnh sửa CV</span>
                    </button>

                    <button
                      type="button"
                      disabled={!canEnterInterview}
                      onClick={handleEnterRound2VoiceRoom}
                      className={`inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-xs sm:text-sm font-bold transition-colors ${
                        isStrongMatch
                          ? 'bg-brand hover:bg-brand-hover text-white cursor-pointer shadow-card'
                          : isStretchMatch
                          ? 'bg-amber-500 hover:bg-amber-600 text-white cursor-pointer shadow-card'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                      }`}
                    >
                      {canEnterInterview ? (
                        <>
                          <span>
                            {isStretchMatch ? 'Vào phỏng vấn thử sức' : 'Bắt đầu phỏng vấn'}
                          </span>
                          <ArrowRight className="w-4 h-4" />
                        </>
                      ) : (
                        <>
                          <Lock className="w-4 h-4" />
                          <span>Cần cập nhật CV</span>
                        </>
                      )}
                    </button>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* ====================================================================
              BƯỚC 2: PHÒNG PHỎNG VẤN TRỰC TUYẾN 1-1 (CHUẨN GOOGLE MEET + NHÂN VẬT 2D ĐỘNG)
             ==================================================================== */}
          {stage === 'ROUND_2_VOICE_INTERVIEW' && (
            <section className="rounded-3xl bg-white dark:bg-surface-dark border border-line-wash dark:border-line-dark p-4 sm:p-6 space-y-5 shadow-raised">
              {/* Thanh tiêu đề cuộc gọi hài hòa với nền sáng chung của ứng dụng */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-line dark:border-line-dark">
                <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-ink-dark dark:bg-brand-soft-dark border border-brand/40 text-brand-strong dark:text-brand-bright text-xs font-semibold">
                    <span className="w-2 h-2 rounded-full bg-brand animate-pulse" />
                    <span>Phỏng vấn trực tiếp</span>
                  </span>
                  <div className="text-xs sm:text-sm font-semibold text-ink dark:text-ink-dark truncate">
                    {targetCompanyName} · <span className="text-brand-hover dark:text-brand-bright">{targetRoleTitle}</span> ({activeLevelObj.label})
                  </div>
                  {currentStageTag && (
                    <span className="hidden xl:inline-block px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] text-muted dark:text-muted-dark">
                      {currentStageTag}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-medium text-prose dark:text-line-strong">
                    <Clock className="w-3.5 h-3.5 text-brand" />
                    <span>{formatCallTimer(callSeconds)}</span>
                  </div>

                  <button
                    type="button"
                    onClick={handleCancelRound2DraftInterview}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-canvas-dark hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-line dark:border-line-dark text-xs font-semibold text-muted hover:text-rose-600 dark:text-muted-dark cursor-pointer transition-colors"
                    title="Rời buổi phỏng vấn ngay bây giờ sẽ hủy nháp và không trừ lượt của bạn"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    <span>Rời phòng (Không mất lượt)</span>
                  </button>

                  <button
                    type="button"
                    disabled={isCompletingSession}
                    onClick={handleCompleteRound2AndOpenReport}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-ink dark:bg-brand hover:opacity-90 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                  >
                    {isCompletingSession && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Kết thúc &amp; Xem đánh giá</span>
                  </button>
                </div>
              </div>

              {/* Không gian 2 cột kiểu Google Meet: Trái (Màn hình Video 1-1 + Điều khiển Mic) | Phải (Nội dung trao đổi) */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
                {/* Cột trái (7/12): Khung hình Người phỏng vấn 2D trực diện + Phụ đề câu hỏi + Thanh công cụ cuộc gọi */}
                <div className="lg:col-span-7 flex flex-col justify-between space-y-4">
                  <LiveInterviewerPortrait2D
                    interviewerName={interviewerName}
                    interviewerTitle={interviewerTitle}
                    companyName={targetCompanyName}
                    gender={interviewerGender}
                    isSpeaking={isAiSpeaking}
                    isListeningToCandidate={isStudentRecording}
                    isThinking={isSubmittingTurn || isTranscribingAudio}
                    aiWaveBars={aiWaveBars}
                    candidateName={studentFullName}
                    micWaveBars={micWaveBars}
                  />

                  {/* Hộp phụ đề câu hỏi hiện tại (Live Caption) */}
                  <div className="p-4 rounded-2xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-brand-hover dark:text-brand-bright">
                        {interviewerName} đang trao đổi:
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isSynthesizingTts || !activeQuestionText}
                          onClick={() => void triggerAiVoiceSpeech(activeQuestionText)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-[11px] font-semibold text-prose dark:text-line-strong cursor-pointer"
                        >
                          <Play className="w-3 h-3 text-brand" />
                          <span>Nghe lại</span>
                        </button>
                        {isAiSpeaking && (
                          <button
                            type="button"
                            onClick={stopAiVoicePlayback}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-[11px] font-medium text-faint cursor-pointer"
                          >
                            <VolumeX className="w-3 h-3" />
                            <span>Trả lời ngay</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs sm:text-sm text-ink dark:text-ink-dark leading-relaxed">
                      “{activeQuestionText}”
                    </p>
                  </div>

                  {/* Hộp nhắc nhở nhẹ nhàng khi ứng viên im lặng quá 20s / 48s chưa trả lời */}
                  {!isAllTurnsCompleted && silenceNudgeStage > 0 && !isStudentRecording && !liveSpokenDraft && (
                    <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200">
                      <div className="leading-relaxed">
                        {silenceNudgeStage >= 2 ? (
                          <span>
                            <strong>{interviewerName}:</strong> Có vẻ câu hỏi này hơi lạ với bạn đúng không? Mình có thể chuyển sang nội dung tiếp theo nhé!
                          </span>
                        ) : (
                          <span>
                            <strong>{interviewerName}:</strong> Bạn cứ bình tĩnh suy nghĩ nhé. Nếu chưa rõ ý câu hỏi hoặc chưa từng làm phần này, bạn chọn nhanh bên phải nhé.
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isSubmittingTurn}
                          onClick={() => void submitTurnWithAction('ASK_CLARIFICATION')}
                          className="px-3 py-1.5 rounded-lg bg-white dark:bg-surface-dark border border-amber-500/40 font-semibold text-amber-900 dark:text-amber-200 cursor-pointer"
                        >
                          Nhờ giải thích lại
                        </button>
                        <button
                          type="button"
                          disabled={isSubmittingTurn}
                          onClick={() => void submitTurnWithAction('SKIP_QUESTION')}
                          className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold cursor-pointer"
                        >
                          Chuyển câu tiếp
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Khu vực Micro & Trả lời của Ứng viên */}
                  {isAllTurnsCompleted ? (
                    <div className="p-5 rounded-2xl bg-ink-dark dark:bg-brand-soft-dark border border-brand space-y-3 text-center">
                      <div className="text-sm font-bold text-brand-strong dark:text-brand-bright">
                        Buổi phỏng vấn đã hoàn tất!
                      </div>
                      <p className="text-xs text-prose dark:text-line-strong leading-relaxed">
                        Người phỏng vấn đã ghi nhận đầy đủ phần trao đổi của bạn. Nhấn nút bên dưới để xem nhận xét chi tiết cho từng câu hỏi.
                      </p>
                      <button
                        type="button"
                        disabled={isCompletingSession}
                        onClick={handleCompleteRound2AndOpenReport}
                        className="w-full sm:w-auto px-6 py-3 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold cursor-pointer inline-flex items-center justify-center gap-2"
                      >
                        {isCompletingSession && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>Xem kết quả &amp; nhận xét chi tiết</span>
                      </button>
                    </div>
                  ) : (
                    <div className="p-4 rounded-2xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-3.5">
                      {micNotice && (
                        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-900 dark:text-amber-200 text-xs leading-relaxed">
                          {micNotice}
                        </div>
                      )}

                      {(liveSpokenDraft || showKeyboardInput) && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <label className="block text-[11px] font-semibold text-muted dark:text-muted-dark">
                              Nội dung câu trả lời của bạn (có thể chỉnh lại thuật ngữ nếu cần trước khi gửi):
                            </label>
                            {liveSpokenDraft.trim().length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setLiveSpokenDraft('');
                                  setLastRecordedDurationSec(null);
                                  resetSilenceWatcher();
                                }}
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 hover:text-rose-700 dark:text-rose-400 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Xóa &amp; thu lại</span>
                              </button>
                            )}
                          </div>
                          <textarea
                            rows={3}
                            value={liveSpokenDraft}
                            onChange={(e) => {
                              setLiveSpokenDraft(e.target.value);
                              resetSilenceWatcher();
                            }}
                            placeholder="Nhập hoặc kiểm tra lại nội dung câu trả lời của bạn tại đây..."
                            className="w-full p-3 rounded-xl bg-white dark:bg-surface-dark border border-line-wash dark:border-line-dark focus:border-brand text-xs sm:text-sm text-ink dark:text-ink-dark leading-relaxed focus:outline-none"
                          />
                        </div>
                      )}

                      {/* Thanh công cụ cuộc gọi chuẩn Google Meet */}
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isTranscribingAudio || isSubmittingTurn}
                            onClick={() => void handleToggleStudentMic()}
                            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer disabled:opacity-50 ${
                              isStudentRecording
                                ? 'bg-rose-600 hover:bg-rose-700 text-white ring-4 ring-rose-500/25'
                                : 'bg-brand hover:bg-brand-hover text-white'
                            }`}
                          >
                            {isTranscribingAudio ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                <span>Đang nhận diện giọng nói...</span>
                              </>
                            ) : isStudentRecording ? (
                              <>
                                <Square className="w-4 h-4 fill-current" />
                                <span>Dừng nói ({formatCallTimer(recordingElapsedSec)})</span>
                              </>
                            ) : (
                              <>
                                <Mic className="w-4 h-4" />
                                <span>{liveSpokenDraft ? 'Nói bổ sung' : 'Nhấn Micro để trả lời'}</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => setShowKeyboardInput((v) => !v)}
                            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-medium text-muted dark:text-muted-dark cursor-pointer"
                            title="Nhập câu trả lời bằng bàn phím"
                          >
                            <Keyboard className="w-3.5 h-3.5" />
                            <span>Gõ phím</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isStudentRecording || isTranscribingAudio || isSubmittingTurn}
                            onClick={() => void submitTurnWithAction('ASK_CLARIFICATION')}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-medium text-muted dark:text-muted-dark cursor-pointer disabled:opacity-50"
                          >
                            <HelpCircle className="w-3.5 h-3.5 text-brand" />
                            <span>Chưa rõ câu hỏi</span>
                          </button>

                          <button
                            type="button"
                            disabled={isStudentRecording || isTranscribingAudio || isSubmittingTurn}
                            onClick={() => void submitTurnWithAction('SKIP_QUESTION')}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-amber-500 text-xs font-medium text-muted dark:text-muted-dark cursor-pointer disabled:opacity-50"
                          >
                            <SkipForward className="w-3.5 h-3.5 text-amber-500" />
                            <span>Xin qua câu này</span>
                          </button>

                          {liveSpokenDraft.trim().length > 0 && (
                            <button
                              type="button"
                              disabled={
                                isStudentRecording || isTranscribingAudio || isSubmittingTurn
                              }
                              onClick={() => void submitTurnWithAction('ANSWER')}
                              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-ink dark:bg-brand hover:opacity-90 disabled:opacity-40 text-white text-xs sm:text-sm font-bold cursor-pointer"
                            >
                              {isSubmittingTurn ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Send className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {isSubmittingTurn ? 'Đang gửi...' : 'Gửi câu trả lời'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Cột phải (5/12): Khung Nội dung cuộc trò chuyện (giống khung hội thoại bên phải của Google Meet) */}
                <div className="lg:col-span-5 rounded-2xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark p-4 sm:p-5 flex flex-col justify-between space-y-4">
                  <div className="space-y-3 flex-1 min-h-0 flex flex-col">
                    <div className="flex items-center justify-between border-b border-line dark:border-line-dark pb-3">
                      <div className="flex items-center gap-2">
                        <MessageSquare className="w-4 h-4 text-brand" />
                        <div className="text-xs sm:text-sm font-bold text-ink dark:text-ink-dark">
                          Nội dung buổi trao đổi
                        </div>
                      </div>
                    </div>

                    <div
                      ref={chatScrollRef}
                      className="space-y-3 max-h-[440px] overflow-y-auto pr-1 flex-1"
                    >
                      {transcriptHistory.map((item, index) => (
                        <div
                          key={index}
                          className={`p-3.5 rounded-2xl text-xs leading-relaxed space-y-1 ${
                            item.speaker === 'SENIOR_AI'
                              ? 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-ink dark:text-ink-dark mr-3'
                              : 'bg-ink-dark dark:bg-brand-soft-dark border border-brand/35 text-brand-forest dark:text-brand-bright ml-5'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[11px] text-brand-hover dark:text-brand-bright">
                              {item.speakerLabel}
                            </span>
                            {item.stageTag && item.speaker === 'SENIOR_AI' && (
                              <span className="text-[10px] text-faint">
                                {item.stageTag}
                              </span>
                            )}
                          </div>
                          <p>{item.text}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* ====================================================================
              BƯỚC 3: BÁO CÁO ĐÁNH GIÁ & NHẬN XÉT SAU PHỎNG VẤN
             ==================================================================== */}
          {stage === 'STAGE_3_REPORT' && (
            <section className="rounded-2xl bg-white dark:bg-surface-dark border-2 border-brand p-6 sm:p-8 space-y-6">
              <div className="flex flex-col md:flex-row md:items-center gap-5 pb-5 border-b border-line dark:border-line-dark">
                {/* Vòng tròn điểm tổng kết buổi phỏng vấn */}
                {(() => {
                  const overall = Math.max(0, Math.min(100, completedReport?.overallScore ?? 0));
                  const ringColor =
                    overall >= 75 ? 'text-brand' : overall >= 50 ? 'text-sky-500' : 'text-amber-500';
                  return (
                    <div className="relative w-24 h-24 shrink-0 mx-auto md:mx-0">
                      <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90">
                        <circle cx="60" cy="60" r="52" fill="none" strokeWidth="12" stroke="currentColor" className="text-slate-200 dark:text-slate-700" />
                        <circle
                          cx="60"
                          cy="60"
                          r="52"
                          fill="none"
                          strokeWidth="12"
                          strokeLinecap="round"
                          stroke="currentColor"
                          className={ringColor}
                          strokeDasharray={2 * Math.PI * 52}
                          strokeDashoffset={2 * Math.PI * 52 * (1 - overall / 100)}
                        />
                      </svg>
                      <div className="absolute inset-0 flex flex-col items-center justify-center">
                        <span className="text-xl font-bold text-ink dark:text-ink-dark leading-none">{overall}</span>
                        <span className="text-[10px] text-faint">/ 100</span>
                      </div>
                    </div>
                  );
                })()}

                <div className="flex-1 space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
                      Kết quả buổi phỏng vấn
                    </span>
                    {completedReport?.verdict && (
                      <span
                        className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold ${
                          completedReport.verdict === 'STRONG_FIT'
                            ? 'bg-brand/15 text-brand-strong dark:text-brand-bright'
                            : completedReport.verdict === 'POTENTIAL_FIT'
                            ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {completedReport.verdict === 'STRONG_FIT'
                          ? 'Đạt yêu cầu tuyển dụng'
                          : completedReport.verdict === 'POTENTIAL_FIT'
                          ? 'Tiềm năng — Cần bổ sung thêm'
                          : 'Cần ôn luyện thêm'}
                      </span>
                    )}
                  </div>
                  <h2 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
                    {targetRoleTitle} — {targetCompanyName} ({activeLevelObj.label})
                  </h2>
                  <p className="text-xs text-muted dark:text-muted-dark">
                    Người phỏng vấn: <strong>{interviewerName}</strong> ({interviewerTitle}) · Hồ sơ:{' '}
                    <strong>{cvDisplayLabel}</strong>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setStage('ROUND_1_CV_SCREENING')}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold text-ink dark:text-ink-dark cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-brand" />
                  <span>Luyện vị trí / JD khác</span>
                </button>
              </div>

              {completedReport?.summaryFeedback && (
                <div className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs sm:text-sm text-ink dark:text-ink-dark leading-relaxed">
                  <strong>Nhận xét tổng quát của {interviewerName}:</strong>{' '}
                  {completedReport.summaryFeedback}
                </div>
              )}

              {(completedReport?.cvClaimMismatchCount ?? 0) > 0 && (
                <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 flex items-start gap-3 text-xs text-rose-800 dark:text-rose-200">
                  <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  <div>
                    <strong>{completedReport?.cvClaimMismatchCount} kỹ năng trên CV chưa vững.</strong> Chỉ nên để lại trên CV công nghệ bạn đã trực tiếp làm và hiểu rõ.
                  </div>
                </div>
              )}

              {(completedReport?.honestAdmissionCount ?? 0) > 0 &&
                (completedReport?.cvClaimMismatchCount ?? 0) === 0 && (
                  <div className="p-4 rounded-xl bg-sky-500/10 border border-sky-500/30 flex items-start gap-3 text-xs text-sky-900 dark:text-sky-200">
                    <ShieldCheck className="w-5 h-5 text-sky-500 shrink-0 mt-0.5" />
                    <div>
                      <strong>Điểm cộng thái độ:</strong> Bạn thẳng thắn nhận phần chưa làm qua thay vì đoán mò — điều Tech Lead đánh giá cao.
                    </div>
                  </div>
                )}

              <div className="grid grid-cols-3 gap-3">
                {[
                  { label: 'Chuyên môn', score: completedReport?.overallScore ?? 0 },
                  { label: 'Hiểu sâu dự án', score: completedReport?.projectDepthScore ?? 0 },
                  { label: 'Diễn đạt', score: completedReport?.communicationScore ?? 0 },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark"
                  >
                    <div className="text-xs text-muted dark:text-muted-dark">{metric.label}</div>
                    <div className="text-2xl font-bold text-brand-hover dark:text-brand-bright">
                      {metric.score}
                      <span className="text-sm text-faint font-semibold"> / 100</span>
                    </div>
                  </div>
                ))}
              </div>

              {(Boolean(completedReport?.strengths?.length) ||
                Boolean(completedReport?.improvements?.length)) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="p-4 rounded-xl bg-brand/5 border border-brand/30 space-y-2">
                    <div className="font-bold text-brand-strong dark:text-brand-bright">
                      Điểm mạnh
                    </div>
                    <ul className="list-disc pl-4 space-y-1 text-ink dark:text-ink-dark">
                      {(completedReport?.strengths || []).map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="p-4 rounded-xl bg-amber-500/5 border border-amber-500/30 space-y-2">
                    <div className="font-bold text-amber-800 dark:text-amber-300">
                      Cần ôn thêm
                    </div>
                    <ul className="list-disc pl-4 space-y-1 text-ink dark:text-ink-dark">
                      {(completedReport?.improvements || []).map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <h3 className="text-sm sm:text-base font-bold text-ink dark:text-ink-dark">
                  Nhận xét từng câu
                </h3>
                {completedReport?.turnReviews && completedReport.turnReviews.length > 0 ? (
                  <div className="space-y-3">
                    {completedReport.turnReviews.map((turn, idx) => {
                      const catBadge = getCategoryBadgeMeta(
                        turn.answerCategory,
                        turn.cvClaimMismatch
                      );
                      return (
                        <div
                          key={`${turn.turnNumber}-${idx}`}
                          className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-brand-hover dark:text-brand-bright">
                                Câu {turn.turnNumber} · {turn.stageTag}
                              </span>
                              <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${catBadge.className}`}>
                                {catBadge.label}
                              </span>
                            </div>
                            <span className="px-2.5 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-bold">
                              {turn.score}/100
                            </span>
                          </div>

                          <div className="font-bold text-sm text-ink dark:text-ink-dark">
                            {turn.question}
                          </div>

                          <p className="text-muted dark:text-muted-dark italic">
                            Bạn: “{turn.candidateAnswer || 'Chưa ghi nhận câu trả lời'}”
                          </p>

                          <div className="pt-2 border-t border-line dark:border-line-dark space-y-1.5 text-ink dark:text-ink-dark leading-relaxed">
                            <div>
                              <strong>Góp ý:</strong> {turn.feedback}
                            </div>
                            {turn.idealAnswerGuide && (
                              <div className="p-2.5 rounded-lg bg-brand/10 border border-brand/25 text-brand-strong dark:text-brand-bright">
                                <strong>Nên trả lời:</strong> {turn.idealAnswerGuide}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-5 rounded-xl bg-canvas dark:bg-canvas-dark border border-dashed border-line dark:border-line-dark text-xs text-muted dark:text-muted-dark text-center">
                    Buổi phỏng vấn kết thúc sớm nên chưa có phân tích từng câu.
                  </div>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
