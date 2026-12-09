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
  Building2,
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
      className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/40',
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
    // cập nhật ngay số lượt hiển thị trên UI để khớp với giá trị thật trong DB.
    if (cancelRes?.creditRefunded === 1) {
      setInterviewCredits((prev) => prev + 1);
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
        'Bạn chưa gửi câu trả lời nào nên chưa thể chấm điểm (không bị trừ lượt). Hãy trả lời ít nhất 1 câu hỏi, hoặc chọn "Rời phòng (Không mất lượt)" nếu muốn thoát nhé.'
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

  const corePct = Math.round(
    screeningResult?.sectionScores?.coreSkillsPct ??
      screeningResult?.sectionScores?.skillsCoveragePct ??
      matchPercent
  );
  const projPct = Math.round(
    screeningResult?.sectionScores?.projectRelevancePct ??
      screeningResult?.sectionScores?.projectImpactPct ??
      matchPercent
  );
  const foundPct = Math.round(
    screeningResult?.sectionScores?.foundationsPct ??
      screeningResult?.sectionScores?.credentialsPct ??
      matchPercent
  );

  return (
    <div className="space-y-6">
      {/* Ẩn phần tiêu đề ngoài khi đang trong cuộc gọi trực tiếp Bước 2 để không gian phòng họp liền mạch, không bị hẫng nền */}
      {stage !== 'ROUND_2_VOICE_INTERVIEW' && (
        <>
          <div className="rounded-2xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-[0_1px_3px_rgba(15,23,42,0.03)]">
            <div className="space-y-1.5 max-w-2xl">
              <h1 className="text-xl sm:text-2xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                Luyện phỏng vấn chuyên môn
              </h1>
              <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                Đối chiếu hồ sơ của bạn với yêu cầu tuyển dụng để nhận góp ý cải thiện CV miễn phí, sau đó bước vào buổi trao đổi trực tiếp 1-1 cùng người phỏng vấn.
              </p>
            </div>

            <div className="flex items-center shrink-0">
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#DCE8E2] dark:border-[#1E2D24] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                <Award className="w-4 h-4 text-[#10B981]" />
                <span>
                  Lượt phỏng vấn khả dụng:{' '}
                  <strong className={interviewCredits > 0 ? 'text-[#059669] dark:text-[#34D399]' : 'text-rose-600'}>
                    {interviewCredits} lượt
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {interviewCredits > 0 && (
            <nav
              aria-label="Quy trình luyện phỏng vấn"
              className="rounded-2xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-4 sm:p-5"
            >
              <ol className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  {
                    id: 'ROUND_1_CV_SCREENING' as const,
                    stepNum: '1',
                    title: 'Bước 1 · Sàng lọc hồ sơ',
                    subtitle: 'Kiểm tra độ phù hợp giữa CV và JD · Miễn phí',
                  },
                  {
                    id: 'ROUND_2_VOICE_INTERVIEW' as const,
                    stepNum: '2',
                    title: 'Bước 2 · Phỏng vấn trực tiếp',
                    subtitle: 'Trao đổi 1-1 qua giọng nói với người phỏng vấn',
                  },
                  {
                    id: 'STAGE_3_REPORT' as const,
                    stepNum: '3',
                    title: 'Bước 3 · Kết quả & Nhận xét',
                    subtitle: 'Xem đánh giá từng câu & hướng cải thiện · Dùng 1 lượt',
                  },
                ].map((st) => {
                  const isActive = stage === st.id;
                  const isCompleted = stage === 'STAGE_3_REPORT' && st.id !== 'STAGE_3_REPORT';
                  return (
                    <li
                      key={st.id}
                      className={`p-3.5 rounded-xl border transition-all flex items-start gap-3 ${
                        isActive
                          ? 'bg-[#ECFDF5] dark:bg-emerald-950/50 border-[#10B981]'
                          : isCompleted
                          ? 'bg-[#F7FBF9] dark:bg-[#090F0C] border-[#10B981]/40'
                          : 'bg-[#F7FBF9]/60 dark:bg-[#090F0C]/60 border-[#E2ECE7] dark:border-[#1E2D24] opacity-80'
                      }`}
                    >
                      <span
                        className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${
                          isActive || isCompleted
                            ? 'bg-[#10B981] text-white'
                            : 'bg-slate-200 dark:bg-slate-800 text-[#475569] dark:text-[#94A3B8]'
                        }`}
                      >
                        {isCompleted ? '✓' : st.stepNum}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                          {st.title}
                        </div>
                        <div className="text-[11px] text-[#475569] dark:text-[#94A3B8] mt-0.5">
                          {st.subtitle}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </nav>
          )}
        </>
      )}

      {interviewError && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 p-3.5 text-xs font-semibold text-rose-600 dark:text-rose-300">
          {interviewError}
        </div>
      )}

      {/* TRƯỜNG HỢP 0 LƯỢT */}
      {interviewCredits === 0 && stage !== 'STAGE_3_REPORT' ? (
        <section className="rounded-2xl bg-white dark:bg-[#111A15] border border-amber-500/50 p-8 sm:p-12 text-center space-y-5 max-w-3xl mx-auto">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-[#F59E0B] flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl sm:text-2xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
              Bạn hiện chưa có lượt phỏng vấn khả dụng
            </h2>
            <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8] max-w-xl mx-auto leading-relaxed">
              Khi đăng ký tham gia một khóa học chính thức tại 3T Academy, tài khoản của bạn sẽ được tặng ngay <strong>4 lượt luyện phỏng vấn 1-1</strong> kèm rà soát hồ sơ CV theo từng vị trí tuyển dụng.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => navigate('/courses')}
              className="px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs sm:text-sm font-bold cursor-pointer"
            >
              Khám phá các khóa học →
            </button>
            <button
              type="button"
              onClick={() => {
                setStudentSidebarTab('PROFILE_CV');
                navigate('/app/profile-cv');
              }}
              className="px-4 py-2.5 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] text-xs sm:text-sm font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer"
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
              <section className="rounded-2xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5 shadow-[0_1px_3px_rgba(15,23,42,0.03)]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E2ECE7] dark:border-[#1E2D24]">
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                      Thông tin vị trí ứng tuyển &amp; Bản mô tả công việc (JD)
                    </h2>
                    <p className="text-xs text-[#475569] dark:text-[#94A3B8] mt-0.5">
                      Hồ sơ đang dùng để đối chiếu:{' '}
                      <strong className="text-[#0F172A] dark:text-[#ECFDF5]">
                        {cvDisplayLabel}
                      </strong>
                      {cvUpdatedLabel}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setStudentSidebarTab('PROFILE_CV');
                      navigate('/app/profile-cv');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-semibold text-[#059669] dark:text-[#34D399] cursor-pointer shrink-0"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Thay đổi / Cập nhật CV</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Cột chọn cấp bậc */}
                  <div className="lg:col-span-4 space-y-3">
                    <label className="block text-xs font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                      1. Cấp bậc ứng tuyển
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
                              ? 'bg-[#10B981] text-white border-[#10B981]'
                              : 'bg-[#F7FBF9] dark:bg-[#090F0C] border-[#E2ECE7] dark:border-[#1E2D24] text-[#0F172A] dark:text-[#ECFDF5]'
                          }`}
                        >
                          <span>{lvl.label}</span>
                          {targetLevel === lvl.id && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      ))}
                    </div>
                    <div className="p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                      <strong className="text-[#0F172A] dark:text-[#ECFDF5]">
                        Trọng tâm cho {activeLevelObj.label}:
                      </strong>{' '}
                      {activeLevelObj.expectation}
                    </div>
                  </div>

                  {/* Cột tải hoặc chọn JD */}
                  <div className="lg:col-span-8 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                        2. Tải tệp JD của bạn lên hoặc chọn nhanh một JD mẫu
                      </label>
                      <label className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#ECFDF5] dark:bg-emerald-950/60 border border-[#10B981] text-xs font-semibold text-[#065F46] dark:text-[#34D399] cursor-pointer hover:bg-[#D1FAE5]/70 transition-colors">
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
                      <div className="px-3 py-2 rounded-lg bg-[#ECFDF5] dark:bg-emerald-950/40 border border-[#10B981]/30 text-xs text-[#065F46] dark:text-[#34D399] font-medium">
                        {jdUploadNotice}
                      </div>
                    )}

                    {/* Các mẫu JD tham khảo nhanh (Tự động tắt sáng ngay khi người dùng tải file hoặc sửa văn bản JD) */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-[#64748B] mr-1">Mẫu tham khảo:</span>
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
                                ? 'bg-[#10B981] text-white border-[#10B981]'
                                : 'bg-[#F7FBF9] dark:bg-[#090F0C] border-[#E2ECE7] dark:border-[#1E2D24] text-[#475569] dark:text-[#94A3B8] hover:border-[#10B981]/50'
                            }`}
                          >
                            {comp.companyName} · {comp.roleTitle}
                          </button>
                        );
                      })}
                    </div>

                    {/* Hiển thị & cho phép chỉnh trực tiếp Công ty + Vị trí đã nhận diện từ JD */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-0.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] mb-1">
                          Đơn vị tuyển dụng (nhận diện từ JD)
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
                          className="w-full px-3 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5] focus:outline-none focus:border-[#10B981]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] mb-1">
                          Chức danh ứng tuyển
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
                          className="w-full px-3 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5] focus:outline-none focus:border-[#10B981]"
                        />
                      </div>
                    </div>

                    <textarea
                      rows={4}
                      value={jdText}
                      onChange={(e) => handleManualJdTextChange(e.target.value)}
                      placeholder="Dán nội dung mô tả công việc (JD) của vị trí bạn muốn ứng tuyển vào đây..."
                      className="w-full p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs text-[#0F172A] dark:text-[#ECFDF5] leading-relaxed focus:outline-none focus:border-[#10B981]"
                    />

                    <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                      <button
                        type="button"
                        disabled={isScreeningCv || jdText.trim().length < 10}
                        onClick={handleRunRound1Screening}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-60 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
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
                  className={`rounded-2xl bg-white dark:bg-[#111A15] border-2 p-6 sm:p-8 space-y-6 shadow-[0_1px_3px_rgba(15,23,42,0.03)] ${
                    isStrongMatch
                      ? 'border-[#10B981]'
                      : isStretchMatch
                      ? 'border-amber-400'
                      : 'border-rose-400/80'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E2ECE7] dark:border-[#1E2D24] pb-4">
                    <div className="space-y-1">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded-md text-[11px] font-semibold ${
                          isStrongMatch
                            ? 'bg-emerald-500/15 text-[#065F46] dark:text-[#34D399]'
                            : isStretchMatch
                            ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {isStrongMatch
                          ? 'Đạt yêu cầu sàng lọc hồ sơ'
                          : isStretchMatch
                          ? 'Cần lưu ý — Có thể vào phỏng vấn thử sức'
                          : 'Chưa phù hợp chuyên môn bắt buộc của vị trí'}
                      </span>
                      <h2 className="text-lg sm:text-xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                        Đánh giá hồ sơ: {targetRoleTitle} — {targetCompanyName} ({activeLevelObj.label})
                      </h2>
                    </div>

                    <div className="inline-flex items-center gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
                      <Building2 className="w-4 h-4 text-[#10B981]" />
                      <span>
                        Người phỏng vấn: <strong>{interviewerName}</strong> ({interviewerTitle})
                      </span>
                    </div>
                  </div>

                  {/* Khối 1: Điểm tổng quan + 3 chỉ số thành phần minh bạch */}
                  <div className="p-5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                        1. Mức độ phù hợp giữa CV và yêu cầu tuyển dụng
                      </h3>
                      <span
                        className={`text-sm font-bold ${
                          isStrongMatch
                            ? 'text-[#059669] dark:text-[#34D399]'
                            : isStretchMatch
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        Độ phù hợp tổng thể: {matchPercent}%
                      </span>
                    </div>

                    {/* 3 Thanh chỉ số thành phần rõ ràng */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {[
                        {
                          label: 'Kỹ năng chuyên môn bắt buộc',
                          pct: corePct,
                          desc: 'Đối chiếu trực tiếp mục yêu cầu cốt lõi của JD',
                        },
                        {
                          label: 'Mức độ liên quan dự án',
                          pct: projPct,
                          desc: 'Độ sát thực tế của các dự án/kinh nghiệm trong CV',
                        },
                        {
                          label: 'Nền tảng chung & Điểm cộng',
                          pct: foundPct,
                          desc: 'Kiến thức CS cơ bản, công cụ & điểm cộng ưu tiên',
                        },
                      ].map((bar) => (
                        <div
                          key={bar.label}
                          className="p-3 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-xs font-semibold text-[#0F172A] dark:text-[#ECFDF5]">
                            <span>{bar.label}</span>
                            <span>{bar.pct}%</span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                bar.pct >= 65
                                  ? 'bg-[#10B981]'
                                  : bar.pct >= 40
                                  ? 'bg-amber-500'
                                  : 'bg-rose-500'
                              }`}
                              style={{ width: `${Math.max(4, Math.min(100, bar.pct))}%` }}
                            />
                          </div>
                          <p className="text-[11px] text-[#64748B]">{bar.desc}</p>
                        </div>
                      ))}
                    </div>

                    <p className="text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
                      {screeningResult?.jdMatchEvaluation}
                    </p>

                    {screeningResult?.matchedSkills && screeningResult.matchedSkills.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[11px] font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                          Điểm mạnh đã có trong CV:
                        </span>
                        {screeningResult.matchedSkills.map((sk, idx) => (
                          <span
                            key={idx}
                            className="px-2.5 py-0.5 rounded-md bg-emerald-500/15 text-[#065F46] dark:text-[#34D399] text-[11px] font-semibold"
                          >
                            ✓ {sk}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="p-3.5 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5 text-xs">
                      <div className="font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                        Các yêu cầu còn thiếu hoặc nên chuẩn bị kỹ trước khi phỏng vấn:
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-[#475569] dark:text-[#94A3B8]">
                        {(screeningResult?.missingKeywordsOrGaps ?? []).map((gap, gIdx) => (
                          <li key={gIdx}>{gap}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  {/* Khối 2: Nhận xét trình bày CV */}
                  <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5">
                    <h3 className="text-xs sm:text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                      2. Góp ý cách trình bày &amp; dẫn chứng trong CV ({cvDisplayLabel})
                    </h3>
                    <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                      {screeningResult?.layoutAndPresentationFeedback}
                    </p>
                  </div>

                  {isStretchMatch && (
                    <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                      <strong>Gợi ý thực tế:</strong> Hồ sơ của bạn đã có nền tảng liên quan nhưng còn thiếu một vài yêu cầu chính của JD. Bạn nên bổ sung thêm dự án/kỹ năng vào CV trước để tăng tỷ lệ đậu vòng hồ sơ thực tế, hoặc vẫn có thể bấm vào phỏng vấn ngay nếu muốn thử sức với vị trí này.
                    </div>
                  )}

                  {!canEnterInterview && (
                    <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-800 dark:text-rose-200 leading-relaxed">
                      <strong>Chưa thể mở buổi phỏng vấn cho JD này:</strong> Hồ sơ hiện tại của bạn đang thuộc hướng chuyên môn khác với nhóm kỹ năng bắt buộc của vị trí <strong>{targetRoleTitle}</strong> (hoặc CV chưa có dữ liệu dự án). Việc vào phỏng vấn ngay sẽ làm bạn mất oan 1 lượt — hãy cập nhật bản CV phù hợp hoặc chọn đúng vị trí chuyên môn của bạn nhé.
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
                      className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs sm:text-sm font-semibold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer transition-colors"
                    >
                      <FileText className="w-4 h-4 text-[#10B981]" />
                      <span>Qua trang Hồ sơ chỉnh sửa lại CV</span>
                    </button>

                    <button
                      type="button"
                      disabled={!canEnterInterview}
                      onClick={handleEnterRound2VoiceRoom}
                      className={`inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-xs sm:text-sm font-bold transition-colors ${
                        isStrongMatch
                          ? 'bg-[#10B981] hover:bg-[#059669] text-white cursor-pointer shadow-xs'
                          : isStretchMatch
                          ? 'bg-amber-500 hover:bg-amber-600 text-white cursor-pointer shadow-xs'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                      }`}
                    >
                      {canEnterInterview ? (
                        <>
                          <span>
                            {isStretchMatch
                              ? 'Vẫn vào phỏng vấn thử sức'
                              : 'Bắt đầu buổi phỏng vấn trực tiếp'}
                          </span>
                          <ArrowRight className="w-4 h-4" />
                        </>
                      ) : (
                        <>
                          <Lock className="w-4 h-4" />
                          <span>Cần cập nhật CV đúng chuyên môn trước khi phỏng vấn</span>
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
            <section className="rounded-3xl bg-white dark:bg-[#111A15] border border-[#DCE8E2] dark:border-[#1E2D24] p-4 sm:p-6 space-y-5 shadow-md">
              {/* Thanh tiêu đề cuộc gọi hài hòa với nền sáng chung của ứng dụng */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-[#E2ECE7] dark:border-[#1E2D24]">
                <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#ECFDF5] dark:bg-emerald-950/70 border border-[#10B981]/40 text-[#065F46] dark:text-[#34D399] text-xs font-semibold">
                    <span className="w-2 h-2 rounded-full bg-[#10B981] animate-pulse" />
                    <span>Phỏng vấn trực tiếp</span>
                  </span>
                  <div className="text-xs sm:text-sm font-semibold text-[#0F172A] dark:text-[#ECFDF5] truncate">
                    {targetCompanyName} · <span className="text-[#059669] dark:text-[#34D399]">{targetRoleTitle}</span> ({activeLevelObj.label})
                  </div>
                  {currentStageTag && (
                    <span className="hidden xl:inline-block px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] text-[#475569] dark:text-[#94A3B8]">
                      {currentStageTag}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
                    <Clock className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>{formatCallTimer(callSeconds)}</span>
                  </div>

                  <button
                    type="button"
                    onClick={handleCancelRound2DraftInterview}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#090F0C] hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-semibold text-[#475569] hover:text-rose-600 dark:text-[#94A3B8] cursor-pointer transition-colors"
                    title="Rời buổi phỏng vấn ngay bây giờ sẽ hủy nháp và không trừ lượt của bạn"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    <span>Rời phòng (Không mất lượt)</span>
                  </button>

                  <button
                    type="button"
                    disabled={isCompletingSession}
                    onClick={handleCompleteRound2AndOpenReport}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#0F172A] dark:bg-[#10B981] hover:opacity-90 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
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
                  <div className="p-4 rounded-2xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#059669] dark:text-[#34D399]">
                        {interviewerName} đang trao đổi:
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isSynthesizingTts || !activeQuestionText}
                          onClick={() => void triggerAiVoiceSpeech(activeQuestionText)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-[11px] font-semibold text-[#334155] dark:text-[#CBD5E1] cursor-pointer"
                        >
                          <Play className="w-3 h-3 text-[#10B981]" />
                          <span>Nghe lại</span>
                        </button>
                        {isAiSpeaking && (
                          <button
                            type="button"
                            onClick={stopAiVoicePlayback}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] text-[11px] font-medium text-[#64748B] cursor-pointer"
                          >
                            <VolumeX className="w-3 h-3" />
                            <span>Trả lời ngay</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs sm:text-sm text-[#0F172A] dark:text-[#ECFDF5] leading-relaxed">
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
                          className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-amber-500/40 font-semibold text-amber-900 dark:text-amber-200 cursor-pointer"
                        >
                          Nhờ giải thích lại
                        </button>
                        <button
                          type="button"
                          disabled={isSubmittingTurn}
                          onClick={() => void submitTurnWithAction('SKIP_QUESTION')}
                          className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold cursor-pointer"
                        >
                          Chuyển câu tiếp →
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Khu vực Micro & Trả lời của Ứng viên */}
                  {isAllTurnsCompleted ? (
                    <div className="p-5 rounded-2xl bg-[#ECFDF5] dark:bg-emerald-950/50 border border-[#10B981] space-y-3 text-center">
                      <div className="text-sm font-bold text-[#065F46] dark:text-[#34D399]">
                        Buổi phỏng vấn đã hoàn tất!
                      </div>
                      <p className="text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
                        Người phỏng vấn đã ghi nhận đầy đủ phần trao đổi của bạn. Nhấn nút bên dưới để xem nhận xét chi tiết cho từng câu hỏi.
                      </p>
                      <button
                        type="button"
                        disabled={isCompletingSession}
                        onClick={handleCompleteRound2AndOpenReport}
                        className="w-full sm:w-auto px-6 py-3 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs sm:text-sm font-bold cursor-pointer inline-flex items-center justify-center gap-2"
                      >
                        {isCompletingSession && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>Xem kết quả &amp; nhận xét chi tiết →</span>
                      </button>
                    </div>
                  ) : (
                    <div className="p-4 rounded-2xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-3.5">
                      {micNotice && (
                        <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-amber-900 dark:text-amber-200 text-xs leading-relaxed">
                          {micNotice}
                        </div>
                      )}

                      {(liveSpokenDraft || showKeyboardInput) && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <label className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]">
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
                            className="w-full p-3 rounded-xl bg-white dark:bg-[#111A15] border border-[#DCE8E2] dark:border-[#1E2D24] focus:border-[#10B981] text-xs sm:text-sm text-[#0F172A] dark:text-[#ECFDF5] leading-relaxed focus:outline-none"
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
                                : 'bg-[#10B981] hover:bg-[#059669] text-white'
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
                            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-medium text-[#475569] dark:text-[#94A3B8] cursor-pointer"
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
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-medium text-[#475569] dark:text-[#94A3B8] cursor-pointer disabled:opacity-50"
                          >
                            <HelpCircle className="w-3.5 h-3.5 text-[#10B981]" />
                            <span>Chưa rõ câu hỏi</span>
                          </button>

                          <button
                            type="button"
                            disabled={isStudentRecording || isTranscribingAudio || isSubmittingTurn}
                            onClick={() => void submitTurnWithAction('SKIP_QUESTION')}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-amber-500 text-xs font-medium text-[#475569] dark:text-[#94A3B8] cursor-pointer disabled:opacity-50"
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
                              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#0F172A] dark:bg-[#10B981] hover:opacity-90 disabled:opacity-40 text-white text-xs sm:text-sm font-bold cursor-pointer"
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
                <div className="lg:col-span-5 rounded-2xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] p-4 sm:p-5 flex flex-col justify-between space-y-4">
                  <div className="space-y-3 flex-1 min-h-0 flex flex-col">
                    <div className="flex items-center justify-between border-b border-[#E2ECE7] dark:border-[#1E2D24] pb-3">
                      <div className="flex items-center gap-2">
                        <MessageSquare className="w-4 h-4 text-[#10B981]" />
                        <div>
                          <div className="text-xs sm:text-sm font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                            Nội dung buổi trao đổi
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            Nhận xét chi tiết sẽ mở sau khi kết thúc cuộc gọi
                          </div>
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
                              ? 'bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] text-[#0F172A] dark:text-[#ECFDF5] mr-3'
                              : 'bg-[#ECFDF5] dark:bg-emerald-950/60 border border-[#10B981]/35 text-[#064E3B] dark:text-emerald-100 ml-5'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[11px] text-[#059669] dark:text-[#34D399]">
                              {item.speakerLabel}
                            </span>
                            {item.stageTag && item.speaker === 'SENIOR_AI' && (
                              <span className="text-[10px] text-[#64748B]">
                                {item.stageTag}
                              </span>
                            )}
                          </div>
                          <p>{item.text}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24] flex items-center justify-between gap-3 text-[11px] text-[#64748B]">
                    <span>Hoàn tất buổi phỏng vấn sẽ dùng 1 lượt khả dụng.</span>
                    <button
                      type="button"
                      disabled={isCompletingSession}
                      onClick={handleCompleteRound2AndOpenReport}
                      className="px-3.5 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 text-white text-xs font-bold shrink-0 cursor-pointer"
                    >
                      Xem đánh giá →
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* ====================================================================
              BƯỚC 3: BÁO CÁO ĐÁNH GIÁ & NHẬN XÉT SAU PHỎNG VẤN
             ==================================================================== */}
          {stage === 'STAGE_3_REPORT' && (
            <section className="rounded-2xl bg-white dark:bg-[#111A15] border-2 border-[#10B981] p-6 sm:p-8 space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-[#E2ECE7] dark:border-[#1E2D24]">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[#059669] dark:text-[#34D399]">
                      Kết quả đánh giá sau phỏng vấn · Còn {interviewCredits} lượt
                    </span>
                    {completedReport?.verdict && (
                      <span
                        className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold ${
                          completedReport.verdict === 'STRONG_FIT'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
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
                  <h2 className="text-xl sm:text-2xl font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                    {targetRoleTitle} — {targetCompanyName} ({activeLevelObj.label})
                  </h2>
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                    Người phỏng vấn: <strong>{interviewerName}</strong> ({interviewerTitle}) · Hồ sơ:{' '}
                    <strong>{cvDisplayLabel}</strong>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setStage('ROUND_1_CV_SCREENING')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] text-xs font-bold text-[#0F172A] dark:text-[#ECFDF5] cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-[#10B981]" />
                  <span>Luyện tập với vị trí / JD khác</span>
                </button>
              </div>

              {completedReport?.summaryFeedback && (
                <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] text-xs sm:text-sm text-[#0F172A] dark:text-[#ECFDF5] leading-relaxed">
                  <strong>Nhận xét tổng quát của {interviewerName}:</strong>{' '}
                  {completedReport.summaryFeedback}
                </div>
              )}

              {(completedReport?.cvClaimMismatchCount ?? 0) > 0 && (
                <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/40 flex items-start gap-3 text-xs text-rose-800 dark:text-rose-200">
                  <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  <div>
                    <strong>Lưu ý về độ nhất quán của CV:</strong> Có{' '}
                    {completedReport?.cvClaimMismatchCount} nội dung kỹ thuật bạn chia sẻ chưa nắm rõ nhưng lại đang liệt kê trong CV. Khi đi phỏng vấn thực tế, bạn nên chỉ giữ lại trên CV những công nghệ mình đã trực tiếp làm và hiểu rõ bản chất.
                  </div>
                </div>
              )}

              {(completedReport?.honestAdmissionCount ?? 0) > 0 &&
                (completedReport?.cvClaimMismatchCount ?? 0) === 0 && (
                  <div className="p-4 rounded-xl bg-sky-500/10 border border-sky-500/30 flex items-start gap-3 text-xs text-sky-900 dark:text-sky-200">
                    <ShieldCheck className="w-5 h-5 text-sky-500 shrink-0 mt-0.5" />
                    <div>
                      <strong>Điểm cộng thái độ chuyên nghiệp:</strong> Bạn đã thẳng thắn chia sẻ những mảng công nghệ chưa từng làm thực tế thay vì trả lời vòng vo đoán mò — đây là thái độ được các Tech Lead đánh giá rất tích cực.
                    </div>
                  </div>
                )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    label: `Năng lực chuyên môn (${activeLevelObj.label})`,
                    score: `${completedReport?.overallScore ?? 0} / 100`,
                    note:
                      completedReport?.strengths?.[0] ??
                      `Mức độ nắm vững kiến thức kỹ thuật của vị trí ${targetRoleTitle}.`,
                  },
                  {
                    label: 'Mức độ hiểu sâu dự án trong CV',
                    score: `${completedReport?.projectDepthScore ?? 0} / 100`,
                    note:
                      'Khả năng giải thích rõ luồng xử lý, kiến trúc và cách gỡ lỗi trên chính đồ án đã làm.',
                  },
                  {
                    label: 'Cách diễn đạt & mạch lập luận',
                    score: `${completedReport?.communicationScore ?? 0} / 100`,
                    note:
                      'Sự rõ ràng khi trình bày vấn đề, giải pháp và kết quả thực tế.',
                  },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5"
                  >
                    <div className="text-xs text-[#475569] dark:text-[#94A3B8]">{metric.label}</div>
                    <div className="text-2xl font-bold text-[#059669] dark:text-[#34D399]">
                      {metric.score}
                    </div>
                    <p className="text-xs text-[#0F172A] dark:text-[#ECFDF5] leading-relaxed">
                      {metric.note}
                    </p>
                  </div>
                ))}
              </div>

              {(Boolean(completedReport?.strengths?.length) ||
                Boolean(completedReport?.improvements?.length)) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div className="p-4 rounded-xl bg-emerald-500/5 border border-[#10B981]/30 space-y-2">
                    <div className="font-bold text-[#065F46] dark:text-[#34D399]">
                      Điểm mạnh ghi nhận trong buổi phỏng vấn
                    </div>
                    <ul className="list-disc pl-4 space-y-1 text-[#0F172A] dark:text-[#ECFDF5]">
                      {(completedReport?.strengths || []).map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="p-4 rounded-xl bg-amber-500/5 border border-amber-500/30 space-y-2">
                    <div className="font-bold text-amber-800 dark:text-amber-300">
                      Những điểm nên ôn kỹ hơn trước khi phỏng vấn thật
                    </div>
                    <ul className="list-disc pl-4 space-y-1 text-[#0F172A] dark:text-[#ECFDF5]">
                      {(completedReport?.improvements || []).map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <h3 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                  Nhận xét chi tiết từng câu trao đổi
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
                          className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-[#059669] dark:text-[#34D399]">
                                Câu {turn.turnNumber} · {turn.stageTag}
                              </span>
                              <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${catBadge.className}`}>
                                {catBadge.label}
                              </span>
                            </div>
                            <span className="px-2.5 py-0.5 rounded bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 font-bold">
                              {turn.score}/100
                            </span>
                          </div>

                          <div className="font-bold text-sm text-[#0F172A] dark:text-[#ECFDF5]">
                            Câu hỏi: {turn.question}
                          </div>

                          <p className="text-[#475569] dark:text-[#94A3B8] italic">
                            Câu trả lời của bạn: “{turn.candidateAnswer || 'Chưa ghi nhận câu trả lời'}”
                          </p>

                          <div className="pt-2 border-t border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5 text-[#0F172A] dark:text-[#ECFDF5] leading-relaxed">
                            <div>
                              <strong>Góp ý chuyên môn:</strong> {turn.feedback}
                            </div>
                            {turn.idealAnswerGuide && (
                              <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[#065F46] dark:text-emerald-200">
                                <strong>Gợi ý hướng trả lời tốt hơn:</strong> {turn.idealAnswerGuide}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-dashed border-[#E2ECE7] dark:border-[#1E2D24] text-xs text-[#475569] dark:text-[#94A3B8] text-center">
                    Buổi phỏng vấn đã kết thúc sớm trước khi có câu trả lời hoàn chỉnh nên chưa có phân tích từng câu.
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
