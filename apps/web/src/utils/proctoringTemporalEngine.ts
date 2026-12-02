/**
 * ============================================================================
 * FILE: proctoringTemporalEngine.ts
 * KIẾN TRÚC HYBRID EDGE-SERVER (V2): Bộ Theo Dõi Mặt, Hướng Mắt & Cửa Sổ Thời Gian Trên Trình Duyệt
 * ============================================================================
 * Vai trò:
 *   1. Chạy trực tiếp trên trình duyệt học viên (~10 FPS, tốn 0đ Server) thông qua
 *      `@mediapipe/tasks-vision` (`FaceLandmarker` 478 điểm mốc 3D gồm cả tròng mắt Iris).
 *   2. Tính toán tức thì:
 *      - Độ mở mắt `EAR` (Eye Aspect Ratio) -> phân biệt nhắm/nheo/mỏi mắt (`< 0.19`) với nhìn lệch.
 *      - Tỷ lệ vị trí tâm mống mắt `irisRatioX` (`[0, 1]`, tâm `0.5`) -> bắt liếc mắt kịch biên lặp lại.
 *      - Góc quay đầu 3D `yawDeg`, `pitchDeg`, `rollDeg`.
 *   3. Máy trạng thái Cửa sổ Trượt Thời gian (`BrowserTemporalProctorEngine`):
 *      - Lọc bỏ cử động tự nhiên ngắn `< 2.5 giây` (vô tình quay đầu, chớp mắt).
 *      - Nhắc nhở nhẹ màu vàng khi lệch góc `>= 3.0 giây`.
 *      - Chỉ gửi ảnh nét `640x480` lên Server chạy `YOLO` + `VLM` khi bất thường kéo dài `>= 6.0 giây`
 *        (hoặc mất mặt `>= 3.0s`, nhiều mặt `>= 1.5s`, liếc mắt chu kỳ `>= 4` lần/30s)
 *        kèm nhịp kiểm toán định kỳ có nhiễu ngẫu nhiên (`~28-34s/lần`).
 */

export interface NormalizedLandmark2D {
  x: number;
  y: number;
  z?: number;
}

export interface EdgeFrameTelemetry {
  faceCount: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  irisRatioX: number;
  ear: number;
  gazeLabel: 'CHÍNH DIỆN' | 'LIẾC TRÁI' | 'LIẾC PHẢI' | 'CHỚP MẮT';
}

export interface TemporalStepDecision {
  uiState: 'NORMAL' | 'WARNING' | 'ALERT';
  eventType: string;
  shouldUploadServerSnapshot: boolean;
  shouldReportEdgeStrike: boolean;
  reason: string;
  messageVi: string;
}

function dist2d(a: NormalizedLandmark2D, b: NormalizedLandmark2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Tính chỉ số mở mắt EAR (Eye Aspect Ratio) trung bình 2 mắt từ mốc MediaPipe 468/478.
 * Khi mắt mở bình thường EAR ~ 0.24 - 0.34; khi chớp hoặc nheo đau mắt EAR tụt xuống < 0.19.
 */
export function computeEyeAspectRatio(landmarks: NormalizedLandmark2D[]): number {
  if (landmarks.length < 388) return 0.28;
  // Mắt bên trái ảnh: ngoài 33, trong 133, trên (160, 158), dưới (144, 153)
  const lHoriz = dist2d(landmarks[33]!, landmarks[133]!);
  const lVert = dist2d(landmarks[160]!, landmarks[144]!) + dist2d(landmarks[158]!, landmarks[153]!);
  const earL = lHoriz > 1e-6 ? lVert / (2.0 * lHoriz) : 0.28;

  // Mắt bên phải ảnh: trong 362, ngoài 263, trên (385, 387), dưới (380, 373)
  const rHoriz = dist2d(landmarks[362]!, landmarks[263]!);
  const rVert = dist2d(landmarks[385]!, landmarks[380]!) + dist2d(landmarks[387]!, landmarks[373]!);
  const earR = rHoriz > 1e-6 ? rVert / (2.0 * rHoriz) : 0.28;

  return Number(((earL + earR) * 0.5).toFixed(3));
}

/**
 * Tính vị trí tương đối theo phương ngang của tâm tròng mắt Iris (`468` & `473`) trong khe mắt `[0, 1]`.
 * Nhìn thẳng màn hình -> ~0.50; liếc hẳn sang rìa -> `< 0.30` hoặc `> 0.70`.
 */
export function computeIrisHorizontalRatio(landmarks: NormalizedLandmark2D[]): number {
  if (landmarks.length < 474) return 0.5;

  const projectRatio = (
    cornerLeft: NormalizedLandmark2D,
    cornerRight: NormalizedLandmark2D,
    irisCenter: NormalizedLandmark2D
  ): number => {
    const vx = cornerRight.x - cornerLeft.x;
    const vy = cornerRight.y - cornerLeft.y;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1e-8) return 0.5;
    const t = ((irisCenter.x - cornerLeft.x) * vx + (irisCenter.y - cornerLeft.y) * vy) / lenSq;
    return Math.max(0, Math.min(1, t));
  };

  const ratioL = projectRatio(landmarks[33]!, landmarks[133]!, landmarks[468]!);
  const ratioR = projectRatio(landmarks[362]!, landmarks[263]!, landmarks[473]!);
  return Number(((ratioL + ratioR) * 0.5).toFixed(3));
}

/**
 * Ước lượng nhanh góc quay đầu 3D (`yawDeg`, `pitchDeg`, `rollDeg`) từ tỉ lệ hình học chuẩn hóa của khuôn mặt.
 */
export function estimateHeadPoseFromLandmarks(landmarks: NormalizedLandmark2D[]): {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
} {
  if (landmarks.length < 292) {
    return { yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
  }
  const nose = landmarks[1]!;
  const chin = landmarks[152]!;
  const leftEye = landmarks[33]!;
  const rightEye = landmarks[263]!;

  const eyeMidX = (leftEye.x + rightEye.x) * 0.5;
  const eyeMidY = (leftEye.y + rightEye.y) * 0.5;
  const interOcular = Math.max(1e-4, dist2d(leftEye, rightEye));
  const faceHeight = Math.max(1e-4, dist2d({ x: eyeMidX, y: eyeMidY }, chin));

  // Khi nhìn thẳng: mũi nằm giữa 2 mắt (dx = 0) và tỉ lệ (nose.y - eyeMidY)/faceHeight ~ 0.36
  const normYaw = (nose.x - eyeMidX) / (interOcular * 0.5);
  const yawDeg = Math.max(-75, Math.min(75, Math.asin(Math.max(-1, Math.min(1, normYaw * 0.85))) * (180 / Math.PI)));

  const noseVertRatio = (nose.y - eyeMidY) / faceHeight;
  const pitchDeg = Math.max(-65, Math.min(65, (noseVertRatio - 0.36) * 145));

  const rollDeg = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * (180 / Math.PI);

  return {
    yawDeg: Number(yawDeg.toFixed(1)),
    pitchDeg: Number(pitchDeg.toFixed(1)),
    rollDeg: Number(rollDeg.toFixed(1)),
  };
}

export function extractEdgeTelemetryFromFaces(
  allFaceLandmarks: NormalizedLandmark2D[][]
): EdgeFrameTelemetry {
  const faceCount = allFaceLandmarks.length;
  if (faceCount !== 1) {
    return {
      faceCount,
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
      irisRatioX: 0.5,
      ear: 0.28,
      gazeLabel: 'CHÍNH DIỆN',
    };
  }
  const lm = allFaceLandmarks[0]!;
  const ear = computeEyeAspectRatio(lm);
  const irisRatioX = computeIrisHorizontalRatio(lm);
  const pose = estimateHeadPoseFromLandmarks(lm);

  let gazeLabel: EdgeFrameTelemetry['gazeLabel'] = 'CHÍNH DIỆN';
  if (ear < 0.19) {
    gazeLabel = 'CHỚP MẮT';
  } else if (irisRatioX < 0.30) {
    gazeLabel = 'LIẾC TRÁI';
  } else if (irisRatioX > 0.70) {
    gazeLabel = 'LIẾC PHẢI';
  }

  return {
    faceCount: 1,
    yawDeg: pose.yawDeg,
    pitchDeg: pose.pitchDeg,
    rollDeg: pose.rollDeg,
    irisRatioX,
    ear,
    gazeLabel,
  };
}

export class BrowserTemporalProctorEngine {
  private poseDevSinceSec: number | null = null;
  private noFaceSinceSec: number | null = null;
  private multiFaceSinceSec: number | null = null;
  private inGazeEpisode = false;
  private gazeEpisodeStartSec: number | null = null;
  private recentGazeEpisodesSec: number[] = [];
  private lastStrikeSecByType: Record<string, number> = {};
  private nextAuditDueSec = 3.0;

  private canEmit(type: string, nowSec: number, cooldownSec = 12.0): boolean {
    const prev = this.lastStrikeSecByType[type];
    if (prev !== undefined && nowSec - prev < cooldownSec) {
      return false;
    }
    this.lastStrikeSecByType[type] = nowSec;
    return true;
  }

  private scheduleNextAudit(nowSec: number): void {
    const jitter = (Math.random() - 0.5) * 6.0; // 27s .. 33s
    this.nextAuditDueSec = nowSec + 30.0 + jitter;
  }

  step(nowSec: number, telemetry: EdgeFrameTelemetry): TemporalStepDecision {
    const { faceCount, yawDeg, pitchDeg, irisRatioX, ear } = telemetry;
    const isBlinking = ear < 0.19;

    // 1. Nhiều khuôn mặt (>= 1.5s)
    if (faceCount >= 2) {
      if (this.multiFaceSinceSec === null) this.multiFaceSinceSec = nowSec;
      const held = nowSec - this.multiFaceSinceSec;
      if (held >= 1.5 && this.canEmit('MULTI_FACE', nowSec)) {
        this.scheduleNextAudit(nowSec);
        return {
          uiState: 'ALERT',
          eventType: 'MULTI_FACE',
          shouldUploadServerSnapshot: true,
          shouldReportEdgeStrike: false,
          reason: 'SUSTAINED_MULTI_FACE',
          messageVi: `Phát hiện ${faceCount} khuôn mặt trong khung hình liên tục ${held.toFixed(1)}s — Đang xác minh Server.`,
        };
      }
      return {
        uiState: 'WARNING',
        eventType: 'CAMERA_NORMAL',
        shouldUploadServerSnapshot: false,
        shouldReportEdgeStrike: false,
        reason: 'TRANSIENT_MULTI_FACE',
        messageVi: 'Phát hiện chuyển động phía sau — Vui lòng đảm bảo không gian làm bài độc lập.',
      };
    }
    this.multiFaceSinceSec = null;

    // 2. Mất khuôn mặt (>= 3.0s)
    if (faceCount === 0) {
      this.poseDevSinceSec = null;
      if (this.noFaceSinceSec === null) this.noFaceSinceSec = nowSec;
      const held = nowSec - this.noFaceSinceSec;
      if (held >= 3.0 && this.canEmit('NO_FACE', nowSec)) {
        this.scheduleNextAudit(nowSec);
        return {
          uiState: 'WARNING',
          eventType: 'NO_FACE',
          shouldUploadServerSnapshot: true,
          shouldReportEdgeStrike: false,
          reason: 'SUSTAINED_NO_FACE',
          messageVi: 'Không thấy khuôn mặt trước Camera quá 3 giây — Đang gửi khung hình kiểm tra.',
        };
      }
      return {
        uiState: held >= 1.5 ? 'WARNING' : 'NORMAL',
        eventType: 'CAMERA_NORMAL',
        shouldUploadServerSnapshot: false,
        shouldReportEdgeStrike: false,
        reason: 'BRIEF_NO_FACE_IGNORED',
        messageVi:
          held >= 1.5
            ? 'Hệ thống chưa nhìn rõ khuôn mặt bạn, vui lòng ngồi chính diện màn hình nhé.'
            : 'Camera ổn định — Chúc bạn làm bài thi thật tốt nhé!',
      };
    }
    this.noFaceSinceSec = null;

    // 3. Quay đầu lệch góc: bỏ qua < 2.5s, nhắc vàng >= 3.0s, gửi Server kiểm chứng >= 6.0s
    const poseDeviated = Math.abs(yawDeg) > 32 || Math.abs(pitchDeg) > 28;
    if (poseDeviated) {
      if (this.poseDevSinceSec === null) this.poseDevSinceSec = nowSec;
      const held = nowSec - this.poseDevSinceSec;
      if (held >= 6.0 && this.canEmit('SUSTAINED_LOOK_AWAY', nowSec)) {
        this.scheduleNextAudit(nowSec);
        return {
          uiState: 'WARNING',
          eventType: 'SUSTAINED_LOOK_AWAY',
          shouldUploadServerSnapshot: true,
          shouldReportEdgeStrike: true,
          reason: 'SUSTAINED_HEAD_TURN',
          messageVi: `Hướng đầu rời khỏi màn hình liên tục ${held.toFixed(1)}s — Vui lòng tập trung vào màn hình đề thi.`,
        };
      }
      if (held >= 3.0) {
        return {
          uiState: 'WARNING',
          eventType: 'LOOK_AWAY_WARNING',
          shouldUploadServerSnapshot: false,
          shouldReportEdgeStrike: false,
          reason: 'HEAD_TURN_WARNING',
          messageVi: 'Nhắc nhở nhẹ: Bạn vui lòng giữ hướng nhìn thẳng vào màn hình làm bài nhé.',
        };
      }
      return {
        uiState: 'NORMAL',
        eventType: 'CAMERA_NORMAL',
        shouldUploadServerSnapshot: false,
        shouldReportEdgeStrike: false,
        reason: 'BRIEF_HEAD_TURN_IGNORED',
        messageVi: 'Camera ổn định — Chúc bạn làm bài thi thật tốt nhé!',
      };
    }
    this.poseDevSinceSec = null;

    // 4. Theo dõi liếc mắt có chu kỳ (đầu giữ thẳng nhưng đảo mắt >= 4 nhịp trong 30s, không tính lúc chớp mắt)
    const cleanEpisodes: number[] = [];
    for (let i = 0; i < this.recentGazeEpisodesSec.length; i += 1) {
      const tEp = this.recentGazeEpisodesSec[i]!;
      if (nowSec - tEp <= 30.0) cleanEpisodes.push(tEp);
    }
    this.recentGazeEpisodesSec = cleanEpisodes;

    const gazeOffScreen = !isBlinking && Math.abs(yawDeg) <= 22 && Math.abs(irisRatioX - 0.5) > 0.2;
    if (gazeOffScreen) {
      if (!this.inGazeEpisode) {
        this.inGazeEpisode = true;
        this.gazeEpisodeStartSec = nowSec;
      } else if (this.gazeEpisodeStartSec !== null && nowSec - this.gazeEpisodeStartSec >= 1.0) {
        const lastEp = this.recentGazeEpisodesSec.at(-1);
        if (lastEp === undefined || nowSec - lastEp >= 2.0) {
          this.recentGazeEpisodesSec.push(nowSec);
          this.gazeEpisodeStartSec = nowSec + 999;
        }
      }
    } else {
      this.inGazeEpisode = false;
      this.gazeEpisodeStartSec = null;
    }

    if (this.recentGazeEpisodesSec.length >= 4 && this.canEmit('SUSPICIOUS_GAZE', nowSec)) {
      this.recentGazeEpisodesSec = [];
      this.scheduleNextAudit(nowSec);
      return {
        uiState: 'WARNING',
        eventType: 'SUSPICIOUS_GAZE',
        shouldUploadServerSnapshot: true,
        shouldReportEdgeStrike: true,
        reason: 'PERIODIC_GAZE_PATTERN',
        messageVi: 'Phát hiện mắt nhìn ra ngoài màn hình lặp lại nhiều lần — Vui lòng tập trung trên màn hình thi.',
      };
    }

    // 5. Trạng thái làm bài hợp lệ: kiểm tra nhịp gửi 1 ảnh nét 640x480 định kỳ lên Server quét YOLO
    const dueAudit = nowSec >= this.nextAuditDueSec;
    if (dueAudit) {
      this.scheduleNextAudit(nowSec);
    }

    return {
      uiState: 'NORMAL',
      eventType: 'CAMERA_NORMAL',
      shouldUploadServerSnapshot: dueAudit,
      shouldReportEdgeStrike: false,
      reason: dueAudit ? 'PERIODIC_SERVER_AUDIT' : 'CLEAN_FOCUS',
      messageVi: 'Camera ổn định — Chúc bạn làm bài thi thật tốt nhé!',
    };
  }
}

export interface BrowserFaceLandmarkerHandle {
  detectForVideo: (
    video: HTMLVideoElement,
    timestampMs: number
  ) => { faceLandmarks?: NormalizedLandmark2D[][] };
  close: () => void;
}

/**
 * Tải động MediaPipe Face + Iris Landmarker (WASM/WebGL) trên trình duyệt;
 * trả về `null` mượt mà nếu máy thi không có kết nối CDN để hệ thống tự dùng chế độ chụp định kỳ Server.
 */
export async function loadBrowserFaceLandmarker(): Promise<BrowserFaceLandmarkerHandle | null> {
  if (typeof window === 'undefined') return null;
  try {
    const dynamicImport = new Function('u', 'return import(u)') as (
      url: string
    ) => Promise<Record<string, unknown>>;
    const visionMod = await dynamicImport(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/+esm'
    );
    const FilesetResolver = visionMod.FilesetResolver as {
      forVisionTasks: (wasmRoot: string) => Promise<unknown>;
    };
    const FaceLandmarker = visionMod.FaceLandmarker as {
      createFromOptions: (
        wasmFileset: unknown,
        options: Record<string, unknown>
      ) => Promise<BrowserFaceLandmarkerHandle>;
    };

    const fileset = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm'
    );
    return await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numFaces: 3,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: false,
    });
  } catch {
    return null;
  }
}
