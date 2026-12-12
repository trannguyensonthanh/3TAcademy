import React, { useState, useEffect, useRef } from 'react';
import {
  Camera,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  Maximize2,
  Clock,
  Send,
  ArrowLeft,
  ArrowRight,
  UserCheck,
  Eye,
  Video,
  Mic,
  RefreshCw,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { AvatarWithFallback } from '../components/BotanicalStickers';
import { FaceEnrollmentModal } from '../components/FaceEnrollmentModal';
import { assessmentApi, StudentSafePromptConfigItem } from '../services/assessment.api';
import { buildApiWebSocketUrl } from '../services/apiClient';
import { useAsyncData } from '../hooks/useAsyncData';
import { stripLeadingQuestionLabel } from '../utils/questionText';
import {
  BrowserFaceLandmarkerHandle,
  BrowserTemporalProctorEngine,
  extractEdgeTelemetryFromFaces,
  loadBrowserFaceLandmarker,
} from '../utils/proctoringTemporalEngine';

type ProctoringState = 'NORMAL' | 'WARNING' | 'ALERT';

const FALLBACK_EXAM_QUESTION: StudentSafePromptConfigItem = {
  number: 1,
  scenarioTag: 'Câu 1 · Đề thi tốt nghiệp',
  prompt: 'Đang tải đề thi tốt nghiệp cuối khóa...',
  options: ['Phương án A', 'Phương án B', 'Phương án C', 'Phương án D'],
  skillCode: 'GENERAL',
  skillName: 'Kiến thức tổng hợp toàn khóa',
  slideLabel: 'Tài liệu ôn tập',
};

function encodePcmFloat32ToWavBase64(samples: Float32Array, sampleRate: number): string {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);
  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

export const ProctoredExamRoomView: React.FC<{ assessmentId: string }> = ({ assessmentId }) => {
  const {
    cohorts,
    currentUser,
    refreshEnrollments,
    refreshCertificates,
    setInterviewCredits,
    navigate,
  } = useAcademy();

  const { data: examPayload, isLoading: isLoadingExam, error: examError } = useAsyncData(
    () => assessmentApi.getAssessmentForStudent(assessmentId),
    [assessmentId]
  );

  const targetCohort = cohorts.find(
    (c) =>
      c.id === examPayload?.cohortId ||
      assessmentId.includes(c.id)
  );

  const examQuestions: StudentSafePromptConfigItem[] =
    examPayload?.promptConfig && examPayload.promptConfig.length > 0
      ? examPayload.promptConfig
      : [FALLBACK_EXAM_QUESTION];

  const [step, setStep] = useState<'CHECKIN' | 'EXAM_ACTIVE'>('CHECKIN');
  const [faceCaptured, setFaceCaptured] = useState<boolean>(false);
  const [proctoringState, setProctoringState] = useState<ProctoringState>('NORMAL');
  const studentDisplayName = currentUser?.fullName || '';
  const studentDisplayEmail = currentUser?.email || '';
  const [proctorLogs, setProctorLogs] = useState<
    { time: string; state: ProctoringState; text: string }[]
  >([]);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Real Webcam state via navigator.mediaDevices.getUserMedia({ video: true })
  const streamRef = useRef<MediaStream | null>(null);
  const checkinVideoRef = useRef<HTMLVideoElement | null>(null);
  const proctorVideoRef = useRef<HTMLVideoElement | null>(null);
  const examStartEpochMsRef = useRef<number>(Date.now());
  const baselinePoseRef = useRef<{ yawDeg: number; pitchDeg: number }>({ yawDeg: 0, pitchDeg: 0 });

  const getElapsedExamOffsetSec = (): number =>
    Math.max(0, Math.round((Date.now() - examStartEpochMsRef.current) / 1000));

  const captureCurrentWebcamBase64 = (): string | undefined => {
    const videoEl = proctorVideoRef.current;
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) return undefined;
    try {
      const snapCanvas = document.createElement('canvas');
      snapCanvas.width = 640;
      snapCanvas.height = 480;
      const ctx = snapCanvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(videoEl, 0, 0, snapCanvas.width, snapCanvas.height);
      return snapCanvas.toDataURL('image/jpeg', 0.78);
    } catch {
      return undefined;
    }
  };
  const [webcamActive, setWebcamActive] = useState<boolean>(false);
  const [micActive, setMicActive] = useState<boolean>(false);
  const [webcamNotice, setWebcamNotice] = useState<string | null>(null);
  const [enrollModalOpen, setEnrollModalOpen] = useState<boolean>(false);
  const [enrolledFaceOverride, setEnrolledFaceOverride] = useState<{
    hasReferenceFace: boolean;
    faceReferenceUrl: string;
  } | null>(null);
  const [checkinVerify, setCheckinVerify] = useState<{
    status: 'IDLE' | 'VERIFYING' | 'VERIFIED' | 'MISMATCH';
    matchPercent?: number;
    message?: string;
  }>({ status: 'IDLE' });
  const [deviceCheckInfo, setDeviceCheckInfo] = useState<{
    resolutionLabel: string;
    edgeEngineReady: boolean;
  } | null>(null);
  const landmarkerRef = useRef<BrowserFaceLandmarkerHandle | null>(null);
  const [cvTelemetry, setCvTelemetry] = useState<{
    transportMode: 'V2B_WS_BINARY' | 'V2A_HYBRID_REST';
    clientFps: number;
    detector: string;
    yoloActive: boolean;
    faceCount: number;
    yawDeg: number;
    pitchDeg: number;
    identityMatchPercent?: number;
    gazeLabel?: string;
    activeTracksCount: number;
    vlmCallsUsed: number;
    latencyMs: number;
  } | null>(null);

  const hasProfileFace =
    enrolledFaceOverride?.hasReferenceFace ??
    Boolean(examPayload?.proctoringIdentity?.hasReferenceFace);
  const profileFaceUrl =
    enrolledFaceOverride?.faceReferenceUrl ||
    examPayload?.proctoringIdentity?.faceReferenceUrl ||
    '';

  // 25 Multiple Choice Questions (A, B, C, D) — starts empty so student selects answers
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<number, number>>({});

  const [examSeconds, setExamSeconds] = useState<number>(45 * 60);

  // Attach active MediaStream whenever step changes or webcam turns on
  useEffect(() => {
    if (webcamActive && streamRef.current) {
      if (checkinVideoRef.current) {
        checkinVideoRef.current.srcObject = streamRef.current;
      }
      if (proctorVideoRef.current) {
        proctorVideoRef.current.srcObject = streamRef.current;
      }
    }
  }, [webcamActive, step]);

  // Clean up camera stream & Edge MediaPipe handle on unmount
  useEffect(() => {
    return () => {
      if (landmarkerRef.current) {
        landmarkerRef.current.close();
        landmarkerRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  useEffect(() => {
    if (step !== 'EXAM_ACTIVE') return;
    const timer = window.setInterval(() => {
      setExamSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [step]);

  useEffect(() => {
    if (examPayload?.timeLimitMinutes && examPayload.timeLimitMinutes > 0) {
      setExamSeconds(examPayload.timeLimitMinutes * 60);
    }
  }, [examPayload?.timeLimitMinutes]);

  // Real browser visibilitychange / debounced window blur / fullscreenchange proctoring telemetry
  useEffect(() => {
    if (step !== 'EXAM_ACTIVE') return;
    let blurTimer: number | null = null;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        void handleTriggerProctorState('ALERT', 'TAB_HIDDEN');
      } else {
        void handleTriggerProctorState('NORMAL', 'CAMERA_NORMAL');
      }
    };
    const handleWindowBlur = () => {
      // Lọc bỏ thông báo hệ điều hành thoáng qua (< 2.5s); tách bạch rõ sự kiện rời tiêu điểm cửa sổ với lỗi Camera
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        if (!document.hasFocus()) {
          void handleTriggerProctorState('WARNING', 'WINDOW_FOCUS_LOST');
        }
      }, 2500);
    };
    const handleWindowFocus = () => {
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
        blurTimer = null;
      }
    };
    const handleFullscreenChange = () => {
      if (!document.fullscreenElement) {
        void handleTriggerProctorState('WARNING', 'FULLSCREEN_EXIT');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      if (blurTimer !== null) window.clearTimeout(blurTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, [step, assessmentId]);

  // V2B Binary WebSocket Stream (4 FPS GPU + Continuous Track-ID + VLM Gray-Zone)
  // Tự động rơi êm về V2A (Edge MediaPipe 10 FPS + REST Snapshot) nếu mạng chặn WebSocket.
  useEffect(() => {
    if (step !== 'EXAM_ACTIVE' || !webcamActive) return;
    let cancelled = false;
    let uploadInFlight = false;
    let wsConnected = false;
    let wsFrameInFlight = false;
    let wsTargetIntervalMs = 800; // Mặc định 1.25 FPS nhẹ nhàng khi ngồi bình thường; tự tăng lên 3.5 FPS khi có nghi vấn
    let lastWsFrameSentMs = 0;
    let lastLogKey = '';
    let lastLogAtMs = 0;
    let activeWs: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const temporalEngine = new BrowserTemporalProctorEngine();
    const startEpochMs = performance.now();
    const captureCanvas = document.createElement('canvas');
    captureCanvas.width = 640;
    captureCanvas.height = 480;

    const pushLogDedup = (
      stateVal: ProctoringState,
      eventKey: string,
      textVal: string,
      forceRecord = false
    ) => {
      const nowMs = Date.now();
      if (!forceRecord && eventKey === lastLogKey && nowMs - lastLogAtMs < 8000) {
        return;
      }
      lastLogKey = eventKey;
      lastLogAtMs = nowMs;
      const stamp = new Date().toTimeString().slice(0, 8);
      setProctorLogs((prev) => [{ time: stamp, state: stateVal, text: textVal }, ...prev]);
    };

    const connectV2bWebSocket = () => {
      if (cancelled || typeof WebSocket === 'undefined') return;
      try {
        const bYaw = baselinePoseRef.current.yawDeg.toFixed(1);
        const bPitch = baselinePoseRef.current.pitchDeg.toFixed(1);
        const wsUrl = buildApiWebSocketUrl(
          `/assessments/${encodeURIComponent(assessmentId)}/proctoring-ws?baseline_yaw=${encodeURIComponent(bYaw)}&baseline_pitch=${encodeURIComponent(bPitch)}`
        );
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        activeWs = ws;

        ws.onopen = () => {
          if (cancelled) {
            ws.close();
            return;
          }
          wsConnected = true;
          wsFrameInFlight = false;
          // Giải phóng MediaPipe WebGL trên trình duyệt ngay khi kênh V2B Server đã thông suốt để tránh ngốn kép GPU/RAM
          if (landmarkerRef.current) {
            landmarkerRef.current.close();
            landmarkerRef.current = null;
          }
        };

        ws.onmessage = (ev) => {
          wsFrameInFlight = false;
          if (cancelled || typeof ev.data !== 'string') return;
          try {
            const msg = JSON.parse(ev.data) as {
              state?: ProctoringState;
              eventType?: string;
              message?: string;
              detectorTier1?: string;
              yoloModel?: string;
              faceCount?: number;
              headPose?: { yawDeg?: number; pitchDeg?: number };
              identityMatchPercent?: number;
              activeTracks?: unknown[];
              vlmCallsUsed?: number;
              latencyMs?: number;
              recommendedClientFps?: number;
              recorded?: boolean;
            };

            const recFps = Number(msg.recommendedClientFps || 4);
            if (recFps > 0) {
              wsTargetIntervalMs = Math.max(220, Math.min(1000, Math.round(1000 / recFps)));
            }

            const uiState: ProctoringState =
              msg.state === 'ALERT' || msg.state === 'WARNING' ? msg.state : 'NORMAL';
            setProctoringState(uiState);
            setCvTelemetry((prev) => ({
              transportMode: 'V2B_WS_BINARY',
              clientFps: recFps > 0 ? recFps : 4,
              detector: msg.detectorTier1 || prev?.detector || 'MP478_GPU_YOLO11',
              yoloActive: Boolean(msg.yoloModel || true),
              faceCount: msg.faceCount ?? prev?.faceCount ?? 1,
              yawDeg: Math.round(Number(msg.headPose?.yawDeg ?? prev?.yawDeg ?? 0)),
              pitchDeg: Math.round(Number(msg.headPose?.pitchDeg ?? prev?.pitchDeg ?? 0)),
              identityMatchPercent:
                typeof msg.identityMatchPercent === 'number'
                  ? msg.identityMatchPercent
                  : prev?.identityMatchPercent,
              gazeLabel: prev?.gazeLabel,
              activeTracksCount: Array.isArray(msg.activeTracks) ? msg.activeTracks.length : 0,
              vlmCallsUsed: Number(msg.vlmCallsUsed ?? prev?.vlmCallsUsed ?? 0),
              latencyMs: Math.round(Number(msg.latencyMs ?? 0)),
            }));

            if (msg.recorded || uiState !== 'NORMAL') {
              pushLogDedup(
                uiState,
                String(msg.eventType || uiState),
                msg.message || 'Cảnh báo từ luồng giám sát thời gian thực V2B.',
                Boolean(msg.recorded)
              );
            }
          } catch {
            // Bỏ qua gói tin phi chuẩn
          }
        };

        ws.onclose = (ev) => {
          wsConnected = false;
          wsFrameInFlight = false;
          activeWs = null;
          if (!cancelled && ev.code !== 4401 && ev.code !== 4403 && ev.code !== 4404) {
            reconnectTimer = window.setTimeout(connectV2bWebSocket, 8000);
          }
        };

        ws.onerror = () => {
          wsConnected = false;
          wsFrameInFlight = false;
        };
      } catch {
        wsConnected = false;
      }
    };

    connectV2bWebSocket();

    // Vòng lặp bơm khung hình JPEG nhị phân (~22KB) sang kênh V2B theo tốc độ điều tiết động của GPU Server
    const wsFramePumpId = window.setInterval(() => {
      if (cancelled || !wsConnected || !activeWs || activeWs.readyState !== WebSocket.OPEN) {
        return;
      }
      const nowMs = performance.now();
      if (wsFrameInFlight || nowMs - lastWsFrameSentMs < wsTargetIntervalMs) {
        return;
      }
      if (activeWs.bufferedAmount > 65536) {
        return;
      }
      const videoEl = proctorVideoRef.current;
      if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) return;
      const ctx = captureCanvas.getContext('2d');
      if (!ctx) return;

      wsFrameInFlight = true;
      lastWsFrameSentMs = nowMs;
      ctx.drawImage(videoEl, 0, 0, captureCanvas.width, captureCanvas.height);
      captureCanvas.toBlob(
        (blob) => {
          if (!blob || cancelled || !activeWs || activeWs.readyState !== WebSocket.OPEN) {
            wsFrameInFlight = false;
            return;
          }
          activeWs.send(blob);
        },
        'image/jpeg',
        0.72
      );
    }, 200);

    const uploadHighResServerSnapshot = async (offsetSec: number) => {
      if (wsConnected || uploadInFlight || cancelled) return;
      const videoEl = proctorVideoRef.current;
      if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) return;

      const ctx = captureCanvas.getContext('2d');
      if (!ctx) return;
      uploadInFlight = true;
      ctx.drawImage(videoEl, 0, 0, captureCanvas.width, captureCanvas.height);
      const imageBase64 = captureCanvas.toDataURL('image/jpeg', 0.82);

      try {
        const res = await assessmentApi.analyzeProctoringSnapshot(
          assessmentId,
          imageBase64,
          Math.max(0, Math.round(offsetSec))
        );
        if (cancelled || wsConnected) return;
        setCvTelemetry((prev) => ({
          transportMode: 'V2A_HYBRID_REST',
          clientFps: 1,
          detector: res.detectorTier1 || prev?.detector || 'HYBRID_EDGE_YOLO',
          yoloActive: Boolean(res.yoloObjectDetectorActive),
          faceCount: res.faceCount ?? prev?.faceCount ?? 1,
          yawDeg: prev?.yawDeg ?? res.headPose?.yawDeg ?? 0,
          pitchDeg: prev?.pitchDeg ?? res.headPose?.pitchDeg ?? 0,
          gazeLabel: prev?.gazeLabel,
          activeTracksCount: 0,
          vlmCallsUsed: prev?.vlmCallsUsed ?? 0,
          latencyMs: res.latencyMs ?? 0,
        }));
        if (res.state !== 'NORMAL') {
          setProctoringState(res.state);
          pushLogDedup(res.state, res.eventType || res.state, res.message, res.recorded);
        }
      } catch {
        // Giữ phiên làm bài liền mạch khi mạng chập chờn tạm thời
      } finally {
        uploadInFlight = false;
      }
    };

    // Tuyến dự phòng V2A (chỉ kích hoạt khi WebSocket V2B chưa kết nối hoặc bị tường lửa chặn)
    const edgeLoopId = window.setInterval(() => {
      if (cancelled || wsConnected) return;
      const videoEl = proctorVideoRef.current;
      if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) return;
      const elapsedSec = (performance.now() - startEpochMs) / 1000;

      const landmarker = landmarkerRef.current;
      if (landmarker) {
        try {
          const detection = landmarker.detectForVideo(videoEl, performance.now());
          const edgeTel = extractEdgeTelemetryFromFaces(detection.faceLandmarks || []);
          const decision = temporalEngine.step(elapsedSec, edgeTel);

          setCvTelemetry((prev) => ({
            transportMode: 'V2A_HYBRID_REST',
            clientFps: 10,
            detector: 'EDGE_MEDIAPIPE_IRIS + YOLO',
            yoloActive: prev?.yoloActive ?? true,
            faceCount: edgeTel.faceCount,
            yawDeg: edgeTel.yawDeg,
            pitchDeg: edgeTel.pitchDeg,
            gazeLabel: edgeTel.gazeLabel,
            activeTracksCount: 0,
            vlmCallsUsed: prev?.vlmCallsUsed ?? 0,
            latencyMs: prev?.latencyMs ?? 0,
          }));
          setProctoringState(decision.uiState);

          if (decision.shouldReportEdgeStrike) {
            pushLogDedup(decision.uiState, decision.eventType, decision.messageVi, true);
            void assessmentApi
              .reportProctoringEvent(assessmentId, decision.eventType, decision.messageVi, {
                videoOffsetSec: Math.max(0, Math.round(elapsedSec)),
                snapshotBase64: captureCurrentWebcamBase64(),
              })
              .catch(() => undefined);
          }

          if (decision.shouldUploadServerSnapshot) {
            void uploadHighResServerSnapshot(elapsedSec);
          }
          return;
        } catch {
          // Tự động rơi xuống nhánh Server snapshot nếu WebGL context gián đoạn
        }
      }
    }, 120);

    const fallbackIntervalId = window.setInterval(() => {
      if (!wsConnected && !landmarkerRef.current) {
        const elapsedSec = (performance.now() - startEpochMs) / 1000;
        void uploadHighResServerSnapshot(elapsedSec);
      }
    }, 15000);

    const initialTimer = window.setTimeout(() => {
      if (!wsConnected) {
        void uploadHighResServerSnapshot(2);
      }
    }, 2800);

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (activeWs) {
        try {
          activeWs.close();
        } catch {
          // ignore
        }
      }
      window.clearTimeout(initialTimer);
      window.clearInterval(wsFramePumpId);
      window.clearInterval(edgeLoopId);
      window.clearInterval(fallbackIntervalId);
    };
  }, [step, webcamActive, assessmentId]);

  // Giám sát âm thanh phòng thi nhẹ nhàng (WebAudio 16kHz -> chỉ gửi Silero VAD khi năng lượng tiếng nói liên tục >= 2s)
  useEffect(() => {
    if (step !== 'EXAM_ACTIVE' || !micActive || !streamRef.current) return;
    const audioTracks = streamRef.current.getAudioTracks();
    if (audioTracks.length === 0 || typeof AudioContext === 'undefined') return;

    let cancelled = false;
    let audioUploadInFlight = false;
    let lastAudioSentAtMs = 0;
    let voicedStreakWindows = 0;
    const targetRate = 16000;
    const ringCapacity = targetRate * 4; // Giữ vòng đệm 4 giây gần nhất (~256KB RAM)
    const ringBuffer = new Float32Array(ringCapacity);
    let writePos = 0;
    let filledSamples = 0;

    let audioCtx: AudioContext | null = null;
    let processor: ScriptProcessorNode | null = null;
    let sourceNode: MediaStreamAudioSourceNode | null = null;

    try {
      audioCtx = new AudioContext({ sampleRate: targetRate });
      const micOnlyStream = new MediaStream(audioTracks);
      sourceNode = audioCtx.createMediaStreamSource(micOnlyStream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);
      const actualRate = audioCtx.sampleRate || targetRate;

      processor.onaudioprocess = (ev) => {
        if (cancelled) return;
        const input = ev.inputBuffer.getChannelData(0);
        let sumSq = 0;
        const stepRatio = Math.max(1, Math.round(actualRate / targetRate));
        for (let i = 0; i < input.length; i += stepRatio) {
          const v = input[i] || 0;
          sumSq += v * v;
          ringBuffer[writePos] = v;
          writePos = (writePos + 1) % ringCapacity;
          if (filledSamples < ringCapacity) filledSamples += 1;
        }
        const count = Math.max(1, Math.floor(input.length / stepRatio));
        const rms = Math.sqrt(sumSq / count);
        const db = 20 * Math.log10(Math.max(1e-6, rms));

        if (db > -37) {
          voicedStreakWindows += 1;
        } else {
          voicedStreakWindows = Math.max(0, voicedStreakWindows - 1);
        }

        const nowMs = Date.now();
        // ~9 cửa sổ 4096 mẫu (~2.3s âm thanh liên tục) + giãn cách 22s giữa 2 lần xác minh
        if (
          voicedStreakWindows >= 9 &&
          filledSamples >= targetRate * 3 &&
          !audioUploadInFlight &&
          nowMs - lastAudioSentAtMs > 22000
        ) {
          voicedStreakWindows = 0;
          audioUploadInFlight = true;
          lastAudioSentAtMs = nowMs;

          const clipLen = Math.min(filledSamples, Math.round(targetRate * 3.5));
          const ordered = new Float32Array(clipLen);
          let readIdx = (writePos - clipLen + ringCapacity) % ringCapacity;
          for (let k = 0; k < clipLen; k += 1) {
            ordered[k] = ringBuffer[readIdx] || 0;
            readIdx = (readIdx + 1) % ringCapacity;
          }

          const wavBase64 = encodePcmFloat32ToWavBase64(ordered, targetRate);
          const audioOffsetSec = getElapsedExamOffsetSec();
          const audioFrameSnap = captureCurrentWebcamBase64();
          void assessmentApi
            .analyzeProctoringAudio(
              assessmentId,
              wavBase64,
              audioOffsetSec,
              '.wav',
              audioFrameSnap
            )
            .then((res) => {
              if (!cancelled && res.speechDetected) {
                setProctoringState('WARNING');
                const stamp = new Date().toTimeString().slice(0, 8);
                setProctorLogs((prev) => [
                  { time: stamp, state: 'WARNING', text: res.messageVi },
                  ...prev,
                ]);
              }
            })
            .catch(() => undefined)
            .finally(() => {
              audioUploadInFlight = false;
            });
        }
      };

      sourceNode.connect(processor);
      processor.connect(audioCtx.destination);
    } catch {
      // Giữ ca thi mượt mà nếu trình duyệt hạn chế AudioContext
    }

    return () => {
      cancelled = true;
      try {
        processor?.disconnect();
        sourceNode?.disconnect();
        void audioCtx?.close();
      } catch {
        // ignore
      }
    };
  }, [step, micActive, assessmentId]);

  const handleEnableRealWebcam = async () => {
    setSubmitError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setWebcamNotice(
        'Trình duyệt hiện tại không có thiết bị Camera vật lý, hệ thống đã bật chế độ kiểm tra dự phòng.'
      );
      if (hasProfileFace) {
        setFaceCaptured(true);
      }
      return;
    }
    try {
      let mediaStream: MediaStream;
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        setMicActive(mediaStream.getAudioTracks().length > 0);
      } catch {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
        });
        setMicActive(false);
      }
      streamRef.current = mediaStream;
      setWebcamActive(true);

      const trackSettings = mediaStream.getVideoTracks()[0]?.getSettings();
      const resLabel =
        trackSettings?.width && trackSettings?.height
          ? `${trackSettings.width}×${trackSettings.height}`
          : '640×480 HD';

      if (!landmarkerRef.current) {
        landmarkerRef.current = await loadBrowserFaceLandmarker();
      }
      setDeviceCheckInfo({
        resolutionLabel: resLabel,
        edgeEngineReady: Boolean(landmarkerRef.current),
      });
      setWebcamNotice(
        hasProfileFace
          ? 'Camera đã sẵn sàng. Hãy nhìn thẳng vào màn hình và bấm "Xác thực khuôn mặt" bên cạnh.'
          : 'Camera đã bật. Bạn cần đăng ký Khuôn mặt mẫu trước khi xác thực vào phòng thi.'
      );
      if (checkinVideoRef.current) {
        checkinVideoRef.current.srcObject = mediaStream;
      }
      if (proctorVideoRef.current) {
        proctorVideoRef.current.srcObject = mediaStream;
      }
    } catch {
      setWebcamNotice(
        'Chưa cấp quyền Camera hoặc thiết bị không có Webcam. Vui lòng kiểm tra quyền trình duyệt.'
      );
    }
  };

  const handleVerifyCheckinIdentity = async () => {
    setSubmitError(null);
    if (!hasProfileFace) {
      setEnrollModalOpen(true);
      return;
    }
    const videoEl = checkinVideoRef.current;
    if (!videoEl || videoEl.videoWidth === 0) {
      setSubmitError('Vui lòng bấm "Bật Camera" trước khi xác thực khuôn mặt.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const snapshotBase64 = canvas.toDataURL('image/jpeg', 0.86);

    setCheckinVerify({ status: 'VERIFYING' });
    try {
      const res = await assessmentApi.verifyCheckinFace(assessmentId, snapshotBase64);
      if (res.headPose) {
        baselinePoseRef.current = {
          yawDeg: res.headPose.yawDeg || 0,
          pitchDeg: res.headPose.pitchDeg || 0,
        };
      }
      if (res.verified) {
        setFaceCaptured(true);
        setCheckinVerify({
          status: 'VERIFIED',
          matchPercent: res.matchPercent,
          message: res.message,
        });
      } else {
        setFaceCaptured(false);
        setCheckinVerify({
          status: 'MISMATCH',
          matchPercent: res.matchPercent,
          message: res.message,
        });
      }
    } catch (err) {
      setFaceCaptured(false);
      setCheckinVerify({
        status: 'MISMATCH',
        message:
          err instanceof Error
            ? err.message
            : 'Không thể xác thực khuôn mặt lúc này, vui lòng thử lại.',
      });
    }
  };

  const formatClock = (sec: number) => {
    const m = Math.floor(sec / 60)
      .toString()
      .padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const handleTriggerProctorState = async (
    nextState: ProctoringState,
    explicitEventType?: string
  ) => {
    setProctoringState(nextState);
    const now = new Date();
    const stamp = now.toTimeString().slice(0, 8);
    const msg =
      nextState === 'NORMAL'
        ? 'Camera ổn định — Chúc bạn làm bài thi thật tốt nhé!'
        : explicitEventType === 'FULLSCREEN_EXIT'
        ? 'Nhắc nhở: Bạn vừa thoát chế độ toàn màn hình phòng thi.'
        : explicitEventType === 'WINDOW_FOCUS_LOST'
        ? 'Nhắc nhở: Cửa sổ bài thi vừa mất tiêu điểm (mở thông báo hoặc cửa sổ phụ), vui lòng click quay lại màn hình đề thi.'
        : nextState === 'WARNING'
        ? 'Hệ thống chưa nhìn rõ khuôn mặt bạn, vui lòng giữ hướng nhìn thẳng vào màn hình làm bài nhé.'
        : 'Cảnh báo: Phát hiện rời khỏi màn hình thi hoặc chuyển tab. Sự kiện đã được ghi nhận để Giảng viên xem xét.';

    setProctorLogs((prev) => [{ time: stamp, state: nextState, text: msg }, ...prev]);
    const eventType =
      explicitEventType ||
      (nextState === 'WARNING'
        ? 'LOOK_AWAY'
        : nextState === 'ALERT'
        ? 'TAB_HIDDEN'
        : 'CAMERA_NORMAL');
    const shouldAttachFrame = nextState !== 'NORMAL' && eventType !== 'CAMERA_NORMAL';
    await assessmentApi
      .reportProctoringEvent(
        assessmentId,
        eventType,
        msg,
        shouldAttachFrame
          ? {
              videoOffsetSec: getElapsedExamOffsetSec(),
              snapshotBase64: captureCurrentWebcamBase64(),
            }
          : undefined
      )
      .catch(() => undefined);
  };

  const handleEnterExamActive = async () => {
    setSubmitError(null);
    if (!hasProfileFace) {
      setSubmitError(
        'Bạn cần đăng ký Khuôn mặt mẫu dự thi trước khi bắt đầu làm bài thi tốt nghiệp.'
      );
      return;
    }
    if (!faceCaptured) {
      setSubmitError(
        'Vui lòng bật Camera và bấm "Xác thực khuôn mặt" trùng khớp với Hồ sơ cá nhân trước khi vào thi.'
      );
      return;
    }
    try {
      await assessmentApi.startAssessmentAttempt(assessmentId);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Bạn chưa đủ điều kiện vào phòng thi cuối khóa.'
      );
      return;
    }
    if (typeof document !== 'undefined' && document.documentElement?.requestFullscreen) {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    }
    setWebcamNotice(null);
    examStartEpochMsRef.current = Date.now();
    setProctorLogs([
      {
        time: new Date().toTimeString().slice(0, 8),
        state: 'NORMAL',
        text: `Đã khởi tạo phiên thi có giám sát cho học viên ${studentDisplayName}.`,
      },
    ]);
    setStep('EXAM_ACTIVE');
  };

  const handleSubmitFinalExam = async () => {
    setSubmitError(null);
    try {
      const result = await assessmentApi.submitAssessmentAttempt(
        assessmentId,
        selectedAnswers
      );
      if (typeof result.updatedInterviewCredits === 'number') {
        setInterviewCredits(result.updatedInterviewCredits);
      }
      await Promise.all([refreshEnrollments(), refreshCertificates()]);
      navigate(`/app/assessments/${assessmentId}/results`);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Không thể nộp bài thi cuối khóa lúc này.'
      );
    }
  };

  const latestAlertMessage =
    proctoringState !== 'NORMAL' && proctorLogs[0]?.state === proctoringState
      ? proctorLogs[0].text
      : null;

  const proctorStatusInfo =
    proctoringState === 'NORMAL'
      ? {
          badgeBg:
            'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright border-brand',
          borderRing: 'border-brand',
          label: 'Trạng thái giám sát: Bình thường',
          message: 'Camera ổn định — Chúc bạn làm bài thi thật tốt nhé!',
          icon: CheckCircle2,
          iconColor: 'text-brand',
        }
      : proctoringState === 'WARNING'
      ? {
          badgeBg: 'bg-amber-500/15 text-warning-strong dark:text-amber-300 border-warning',
          borderRing: 'border-warning',
          label: 'Trạng thái giám sát: Nhắc nhở nhẹ',
          message:
            latestAlertMessage ||
            'Hệ thống phát hiện thay đổi hướng nhìn hoặc tiêu điểm, bạn vui lòng tập trung vào màn hình làm bài nhé.',
          icon: AlertTriangle,
          iconColor: 'text-warning',
        }
      : {
          badgeBg: 'bg-red-500/15 text-danger border-danger',
          borderRing: 'border-danger',
          label: 'Trạng thái giám sát: Cảnh báo vi phạm',
          message:
            latestAlertMessage ||
            'Phát hiện dấu hiệu bất thường trong phòng thi. Sự kiện đã được lưu ảnh để Giảng viên xem xét.',
          icon: ShieldAlert,
          iconColor: 'text-danger',
        };

  const StatusIcon = proctorStatusInfo.icon;
  const currentQuestion = examQuestions[currentIdx] ?? examQuestions[0];

  return (
    <div className="min-h-screen bg-canvas dark:bg-canvas-dark text-ink dark:text-ink-dark pb-28">
      {/* Top Bar */}
      <div className="bg-white dark:bg-surface-dark border-b border-line dark:border-line-dark px-6 py-3.5 sticky top-0 z-30">
        <div className="max-w-[1360px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() =>
                targetCohort
                  ? navigate(`/app/cohorts/${targetCohort.id}`)
                  : navigate('/app')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-brand" />
              <span>Quay lại Lớp học</span>
            </button>
            <div>
              <div className="text-[11px] font-bold text-brand">
                KỲ THI TỐT NGHIỆP CUỐI KHÓA · {examQuestions.length} CÂU TRẮC NGHIỆM (A, B, C, D)
              </div>
              <h1 className="text-sm sm:text-base font-bold">
                {examPayload?.title || 'Bài Thi Cuối Khóa (Có Camera Giám Sát)'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright tabular-nums text-xs font-bold">
              <Clock className="w-3.5 h-3.5 text-brand" />
              <span>Thời gian còn lại: {formatClock(examSeconds)}</span>
            </span>

            {step === 'EXAM_ACTIVE' && (
              <button
                type="button"
                onClick={handleSubmitFinalExam}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-bold shadow-card cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Nộp bài</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="max-w-[1360px] mx-auto px-6 pt-8">
        {/* ====================================================================
            BƯỚC 1: KIỂM TRA THIẾT BỊ & XÁC NHẬN KHUÔN MẶT TRƯỚC GIỜ THI
           ==================================================================== */}
        {step === 'CHECKIN' && (
          <div className="max-w-3xl mx-auto rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 sm:p-8 shadow-[0_1px_3px_rgba(15,23,42,0.03)] space-y-6">
            <div className="space-y-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-bold">
                <ShieldCheck className="w-4 h-4 text-brand" />
                <span>Bước 1/2 · Kiểm tra thiết bị &amp; xác nhận khuôn mặt</span>
              </span>
              <h2 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
                Sẵn sàng bước vào kỳ thi tốt nghiệp cuối khóa ({examQuestions.length} câu trắc nghiệm A, B, C, D)
              </h2>
              <p className="text-xs sm:text-sm text-muted dark:text-muted-dark leading-relaxed">
                Bài thi gồm câu hỏi trắc nghiệm 4 đáp án (A, B, C, D).
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
              {/* Real Webcam Preview Box */}
              <div className="rounded-2xl bg-canvas-dark border-2 border-brand p-5 text-white space-y-4 relative overflow-hidden">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 tabular-nums text-brand-bright font-bold">
                    <span className="w-2 h-2 rounded-full bg-brand animate-pulse" />
                    {webcamActive ? 'Camera đang hoạt động trực tiếp' : 'Camera HD · Sẵn sàng'}
                  </span>
                  <span className="tabular-nums text-[11px] text-slate-400">1080p · 30fps</span>
                </div>

                <div className="rounded-xl overflow-hidden border border-dashed border-brand/40 bg-brand-soft-dark min-h-[190px] flex flex-col items-center justify-center relative">
                  {webcamActive ? (
                    <video
                      ref={checkinVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-[190px] object-cover"
                    />
                  ) : (
                    <div className="py-6 flex flex-col items-center justify-center space-y-3">
                      <AvatarWithFallback
                        name={studentDisplayName}
                        className="w-20 h-20 rounded-full ring-4 ring-brand"
                      />
                      <div className="text-center">
                        <div className="text-sm font-bold">Học viên: {studentDisplayName}</div>
                        <div className="text-[11px] text-brand-bright">
                          {studentDisplayEmail}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleEnableRealWebcam()}
                    className="py-2.5 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Video className="w-3.5 h-3.5 text-brand-bright" />
                    <span>{webcamActive ? 'Làm mới Camera' : '1. Bật Camera & Mic'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={checkinVerify.status === 'VERIFYING'}
                    onClick={() => void handleVerifyCheckinIdentity()}
                    className="py-2.5 px-3 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    {checkinVerify.status === 'VERIFYING' ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Camera className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {!hasProfileFace
                        ? 'Đăng ký mặt mẫu'
                        : checkinVerify.status === 'VERIFYING'
                        ? 'Đang đối chiếu...'
                        : '2. Xác thực khuôn mặt'}
                    </span>
                  </button>
                </div>

                {webcamNotice && (
                  <p className="text-[11px] text-brand-bright leading-relaxed">{webcamNotice}</p>
                )}
              </div>

              {/* Verification Status & Rules */}
              <div className="space-y-4">
                {/* Bước kiểm tra Hồ sơ Khuôn mặt mẫu */}
                {!hasProfileFace ? (
                  <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/40 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                      <div className="space-y-1 text-xs">
                        <div className="font-bold text-amber-800 dark:text-amber-300">
                          Chưa có Khuôn mặt mẫu trong Hồ sơ cá nhân
                        </div>
                        <p className="text-muted dark:text-muted-dark leading-relaxed">
                          Để đảm bảo tính minh bạch của chứng chỉ tốt nghiệp, học viên cần đăng ký ảnh khuôn mặt mẫu một lần trước khi vào phòng thi.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setEnrollModalOpen(true)}
                        className="px-3.5 py-2 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                      >
                        Đăng ký khuôn mặt ngay tại đây
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate('/app/profile-cv')}
                        className="px-3 py-2 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card text-xs font-semibold cursor-pointer"
                      >
                        Mở trang Hồ sơ cá nhân
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {profileFaceUrl ? (
                        <>
                          <img
                            src={profileFaceUrl}
                            alt="Ảnh mẫu hồ sơ"
                            className="w-10 h-10 rounded-lg object-cover ring-1 ring-brand shrink-0"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                              const fallback = e.currentTarget.nextElementSibling as HTMLElement | null;
                              if (fallback) fallback.style.display = 'inline';
                            }}
                          />
                          <span className="hidden shrink-0" title="Ảnh mẫu bị mất đồng bộ">
                            <UserCheck className="w-5 h-5 text-brand" />
                          </span>
                        </>
                      ) : (
                        <UserCheck className="w-5 h-5 text-brand shrink-0" />
                      )}
                      <div className="min-w-0 text-xs">
                        <div className="font-bold text-ink dark:text-ink-dark">
                          Đã có Khuôn mặt mẫu Hồ sơ
                        </div>
                        <div className="text-[11px] text-muted dark:text-muted-dark truncate">
                          Sẵn sàng đối chiếu danh tính chính chủ
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEnrollModalOpen(true)}
                      className="text-[11px] font-semibold text-brand-hover dark:text-brand-bright hover:underline shrink-0 cursor-pointer"
                    >
                      Cập nhật lại
                    </button>
                  </div>
                )}

                {checkinVerify.status === 'VERIFIED' && faceCaptured && (
                  <div className="p-4 rounded-xl bg-brand-soft/70 dark:bg-brand-soft-dark border border-brand space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs font-bold text-brand-strong dark:text-brand-bright">
                      <span className="inline-flex items-center gap-1.5">
                        <UserCheck className="w-4 h-4 text-brand" />
                        <span>Xác thực danh tính chính chủ thành công</span>
                      </span>
                      {typeof checkinVerify.matchPercent === 'number' && (
                        <span className="tabular-nums px-2 py-0.5 rounded bg-white/70 dark:bg-brand-soft-dark">
                          {checkinVerify.matchPercent}% khớp
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-brand-strong/90 dark:text-brand-bright leading-relaxed">
                      Camera và góc ngồi đã sẵn sàng. Bạn có thể bắt đầu làm bài.
                    </p>
                  </div>
                )}

                {checkinVerify.status === 'MISMATCH' && (
                  <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 space-y-1 text-xs">
                    <div className="font-bold text-rose-600 dark:text-rose-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Chưa khớp khuôn mặt mẫu dự thi</span>
                    </div>
                    <p className="text-rose-700/90 dark:text-rose-200/90 leading-relaxed">
                      {checkinVerify.message ||
                        'Vui lòng ngồi chính diện ở nơi đủ ánh sáng, tháo khẩu trang/kính râm và bấm "Xác thực khuôn mặt" lại.'}
                    </p>
                  </div>
                )}

                <div className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-2 text-xs text-muted dark:text-muted-dark">
                  <div className="font-bold text-ink dark:text-ink-dark">
                    Quy chế Bàn thi sạch &amp; Quyền lợi tốt nghiệp:
                  </div>
                  <p>• <strong>Dọn sạch mặt bàn trước giờ thi:</strong> Không đeo tai nghe, không để điện thoại, tài liệu giấy hoặc đồ vật cá nhân dư thừa trong vùng quan sát Camera.</p>
                  <p>• Cấp ngay <strong>Bằng Chứng Nhận Tốt Nghiệp 3T Academy</strong> và đồng bộ Hồ sơ CV khi ca thi hợp lệ.</p>
                </div>

                {(submitError || examError) && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/40 text-xs font-semibold text-rose-600 dark:text-rose-300">
                    {submitError || examError}
                  </div>
                )}

                <button
                  type="button"
                  disabled={isLoadingExam || !hasProfileFace || !faceCaptured}
                  onClick={() => void handleEnterExamActive()}
                  className="w-full py-3.5 px-5 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-bold shadow-card flex items-center justify-center gap-2 cursor-pointer transition-all"
                >
                  <Maximize2 className="w-4 h-4" />
                  <span>Bắt đầu vào phòng thi toàn màn hình</span>
                </button>
              </div>
            </div>

            <FaceEnrollmentModal
              open={enrollModalOpen}
              onClose={() => setEnrollModalOpen(false)}
              currentFaceUrl={profileFaceUrl}
              hasReferenceFace={hasProfileFace}
              onEnrolled={(res) => {
                setEnrolledFaceOverride({
                  hasReferenceFace: true,
                  faceReferenceUrl: res.faceReferenceUrl,
                });
                setCheckinVerify({ status: 'IDLE' });
              }}
            />
          </div>
        )}

        {/* ====================================================================
            BƯỚC 2: KHÔNG GIAN LÀM BÀI THI 25 CÂU A, B, C, D KÈM CAMERA GIÁM SÁT
           ==================================================================== */}
        {step === 'EXAM_ACTIVE' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Cột Trái 8 phần: Đề thi cuối khóa 25 câu Trắc nghiệm A, B, C, D */}
            <div className="lg:col-span-8 space-y-5">
              {/* Banner hiển thị trạng thái Camera giám sát hiện tại */}
              <div
                className={`p-4 rounded-2xl border-2 flex items-start gap-3 transition-all ${proctorStatusInfo.badgeBg}`}
              >
                <StatusIcon className={`w-5 h-5 shrink-0 mt-0.5 ${proctorStatusInfo.iconColor}`} />
                <div className="space-y-1 text-xs">
                  <div className="font-bold">
                    {proctorStatusInfo.label}
                  </div>
                  <div className="text-sm font-bold leading-snug">
                    {proctorStatusInfo.message}
                  </div>
                </div>
              </div>

              {/* Thanh chọn nhanh câu hỏi 1 -> 25 */}
              <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold">
                    Danh sách {examQuestions.length} câu hỏi trắc nghiệm (A, B, C, D):
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="tabular-nums text-brand-hover dark:text-brand-bright font-bold">
                      Đã chọn: {Object.keys(selectedAnswers).length}/{examQuestions.length} câu
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-10 sm:grid-cols-13 gap-1.5">
                  {examQuestions.map((q, idx) => {
                    const chosen = selectedAnswers[q.number] !== undefined;
                    const isCurrent = currentIdx === idx;
                    return (
                      <button
                        key={q.number}
                        type="button"
                        onClick={() => setCurrentIdx(idx)}
                        className={`py-1.5 rounded-lg tabular-nums text-xs font-bold border transition-all cursor-pointer ${
                          isCurrent
                            ? 'bg-ink dark:bg-white text-white dark:text-ink border-brand'
                            : chosen
                            ? 'bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright border-brand'
                            : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark'
                        }`}
                      >
                        {q.number}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Câu hỏi trắc nghiệm hiện tại (4 đáp án A, B, C, D) */}
              <article className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5">
                <div className="flex items-center justify-between text-xs">
                  <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                    {currentQuestion.scenarioTag}
                  </span>
                </div>

                <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark leading-snug">
                  Câu {currentQuestion.number}: {stripLeadingQuestionLabel(currentQuestion.prompt)}
                </h2>

                <div className="space-y-2.5">
                  {currentQuestion.options.map((opt, optIdx) => {
                    const chosen = selectedAnswers[currentQuestion.number] === optIdx;
                    const letter = String.fromCharCode(65 + optIdx);
                    return (
                      <button
                        key={optIdx}
                        type="button"
                        onClick={() =>
                          setSelectedAnswers((prev) => ({
                            ...prev,
                            [currentQuestion.number]: optIdx,
                          }))
                        }
                        className={`w-full text-left p-4 rounded-xl border text-xs sm:text-sm font-medium transition-all flex items-start gap-3 cursor-pointer ${
                          chosen
                            ? 'bg-brand-soft/60 dark:bg-brand-soft-dark border-2 border-brand font-semibold'
                            : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark hover:border-brand'
                        }`}
                      >
                        <span
                          className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs tabular-nums font-bold shrink-0 mt-0.5 ${
                            chosen
                              ? 'bg-brand text-white'
                              : 'bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card'
                          }`}
                        >
                          {letter}
                        </span>
                        <span>{opt}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between pt-4 border-t border-line dark:border-line-dark">
                  <button
                    type="button"
                    disabled={currentIdx === 0}
                    onClick={() => setCurrentIdx((prev) => Math.max(0, prev - 1))}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-line dark:border-line-dark bg-canvas dark:bg-canvas-dark text-xs font-semibold disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Câu trước</span>
                  </button>

                  <div className="flex items-center gap-2.5">
                    {currentIdx < examQuestions.length - 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setCurrentIdx((prev) =>
                            Math.min(examQuestions.length - 1, prev + 1)
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs font-bold cursor-pointer"
                      >
                        <span>Câu tiếp theo</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleSubmitFinalExam}
                      className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs font-bold cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Nộp bài &amp; Chấm điểm tức thì</span>
                    </button>
                  </div>
                </div>
              </article>
            </div>

            {/* Cột Phải 4 phần: Khung Camera Giám sát Thông minh ở góc màn hình */}
            <aside className="lg:col-span-4 space-y-5 lg:sticky lg:top-20">
              <div
                className={`rounded-2xl bg-canvas-dark text-white border-2 ${proctorStatusInfo.borderRing} p-5 space-y-4 shadow-raised`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-bold text-brand-bright">
                    <Eye className="w-4 h-4" />
                    <span>Camera giám sát</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleEnableRealWebcam}
                    className="inline-flex items-center gap-1 tabular-nums text-[11px] px-2.5 py-1 rounded bg-brand hover:bg-brand-hover text-white font-bold cursor-pointer"
                  >
                    <Video className="w-3 h-3" />
                    <span>{webcamActive ? 'Camera: Đang bật' : 'Bật Camera'}</span>
                  </button>
                </div>

                {/* Student Live Camera Widget */}
                <div className="rounded-xl bg-slate-900 border border-slate-800 overflow-hidden">
                  {webcamActive ? (
                    <video
                      ref={proctorVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-36 object-cover"
                    />
                  ) : (
                    <div className="p-4 flex items-center gap-3.5">
                      <AvatarWithFallback
                        name={studentDisplayName}
                        className="w-14 h-14 rounded-full ring-2 ring-brand shrink-0"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="text-xs font-bold text-white truncate">
                          {studentDisplayName}
                        </div>
                        <div className="text-[11px] text-brand-bright">
                          Khuôn mặt trùng khớp với hồ sơ học viên
                        </div>
                        <div className="text-[11px] text-slate-400 tabular-nums">
                          {studentDisplayEmail}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {webcamNotice && (
                  <div className="text-[11px] text-brand-bright">{webcamNotice}</div>
                )}

                {cvTelemetry && (
                  <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 text-[11px] space-y-1.5">
                    <div className="flex items-center justify-between text-brand-bright font-semibold">
                      <span className="inline-flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>
                          Định danh chính chủ
                          {typeof cvTelemetry.identityMatchPercent === 'number'
                            ? ` (${cvTelemetry.identityMatchPercent}%)`
                            : typeof checkinVerify.matchPercent === 'number'
                            ? ` (${checkinVerify.matchPercent}%)`
                            : ''}
                        </span>
                      </span>
                      <span className="tabular-nums text-[10px] text-slate-400">
                        {cvTelemetry.faceCount === 1 ? '1 người' : `${cvTelemetry.faceCount} người`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-300">
                      <span className="inline-flex items-center gap-1.5">
                        <Mic className="w-3 h-3 text-brand-bright" />
                        <span>
                          {micActive
                            ? 'Không gian âm thanh: Đang bảo vệ'
                            : 'Giám sát hình ảnh trực tuyến'}
                        </span>
                      </span>
                      <span className="tabular-nums text-[10px] text-brand-bright">
                        Hoạt động mượt
                      </span>
                    </div>
                  </div>
                )}

                {/* Live Status Message Box inside Corner Camera Widget */}
                <div
                  className={`p-3.5 rounded-xl border text-xs leading-relaxed ${proctorStatusInfo.badgeBg}`}
                >
                  <div className="font-bold mb-1">{proctorStatusInfo.label}</div>
                  <div>{proctorStatusInfo.message}</div>
                </div>

                {/* Activity Log */}
                <div className="space-y-1.5 pt-2 border-t border-slate-800 text-[11px]">
                  <div className="font-semibold text-slate-400">Nhật ký đồng hành phòng thi:</div>
                  {proctorLogs.slice(0, 3).map((log, i) => (
                    <div
                      key={i}
                      className="p-2 rounded bg-slate-900/90 border border-slate-800 text-slate-300"
                    >
                      <span className="tabular-nums text-brand-bright">[{log.time}]</span> {log.text}
                    </div>
                  ))}
                </div>
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
};
