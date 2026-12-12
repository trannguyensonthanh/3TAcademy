import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Upload,
  Video,
  X,
  RefreshCw,
} from 'lucide-react';
import { profileAndInterviewApi } from '../services/profile-interview.api';

export interface FaceEnrollmentSuccessPayload {
  faceReferenceUrl: string;
  qualityScore: number;
  updatedAt: string;
}

interface FaceEnrollmentModalProps {
  open: boolean;
  onClose: () => void;
  currentFaceUrl?: string;
  hasReferenceFace?: boolean;
  onEnrolled: (result: FaceEnrollmentSuccessPayload) => void;
}

export const FaceEnrollmentModal: React.FC<FaceEnrollmentModalProps> = ({
  open,
  onClose,
  currentFaceUrl,
  hasReferenceFace,
  onEnrolled,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activePhotoFailed, setActivePhotoFailed] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!open) {
      stopCamera();
      setPreviewDataUrl(null);
      setErrorMsg(null);
      setSuccessMsg(null);
    }
    return () => {
      stopCamera();
    };
  }, [open]);

  useEffect(() => {
    if (cameraActive && streamRef.current && videoRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [cameraActive]);

  if (!open) return null;

  const handleStartCamera = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setPreviewDataUrl(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg(
        'Trình duyệt hiện tại không tìm thấy thiết bị Camera. Bạn có thể chọn tải ảnh chân dung rõ nét từ máy tính bên dưới.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      });
      streamRef.current = stream;
      setCameraActive(true);
    } catch {
      setErrorMsg(
        'Chưa cấp quyền truy cập Camera trên trình duyệt. Vui lòng cho phép quyền Camera hoặc chọn ảnh chân dung rõ nét từ máy.'
      );
    }
  };

  const captureFromVideoToDataUrl = (): string | null => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  };

  const submitBase64ToServer = async (dataUrl: string) => {
    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await profileAndInterviewApi.enrollMyFaceReference(dataUrl);
      setPreviewDataUrl(dataUrl);
      stopCamera();
      setSuccessMsg(
        res.message || 'Đã đăng ký khuôn mặt mẫu dự thi thành công.'
      );
      onEnrolled({
        faceReferenceUrl: res.faceReferenceUrl,
        qualityScore: res.qualityScore,
        updatedAt: res.updatedAt,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Ảnh khuôn mặt chưa đạt chuẩn rõ nét. Vui lòng nhìn thẳng vào camera ở nơi đủ sáng và thử lại.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCaptureAndSave = async () => {
    const dataUrl = captureFromVideoToDataUrl();
    if (!dataUrl) {
      setErrorMsg('Camera đang khởi động, vui lòng chờ 1 giây rồi chụp lại.');
      return;
    }
    await submitBase64ToServer(dataUrl);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Vui lòng chọn tệp hình ảnh (.jpg, .png, .webp).');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxW = 640;
        const scale = Math.min(1, maxW / Math.max(1, img.width));
        canvas.width = Math.max(240, Math.round(img.width * scale));
        canvas.height = Math.max(240, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const normalizedJpeg = canvas.toDataURL('image/jpeg', 0.88);
        setPreviewDataUrl(normalizedJpeg);
        void submitBase64ToServer(normalizedJpeg);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const activePhoto = previewDataUrl || currentFaceUrl || '';

  // Reset cờ lỗi ảnh mỗi khi nguồn ảnh thay đổi (ví dụ vừa chụp ảnh mới hoặc mở lại modal)
  useEffect(() => {
    setActivePhotoFailed(false);
  }, [activePhoto]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Đăng ký khuôn mặt mẫu dự thi"
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card rounded-2xl max-w-xl w-full p-6 space-y-5 shadow-overlay">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-line dark:border-line-dark pb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-brand-soft dark:bg-brand-soft-dark text-brand-hover dark:text-brand-bright flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark">
                {hasReferenceFace
                  ? 'Cập nhật Khuôn mặt Mẫu Dự thi'
                  : 'Đăng ký Khuôn mặt Mẫu Dự thi'}
              </h2>
              <p className="text-xs text-muted dark:text-muted-dark">
                Dùng để xác nhận danh tính chính chủ khi vào Kỳ thi tốt nghiệp cuối khóa
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cửa sổ"
            className="p-1.5 rounded-lg text-faint hover:text-ink dark:hover:text-ink-dark hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Camera / Portrait Frame */}
        <div className="rounded-2xl bg-canvas-dark border border-slate-800 p-4 space-y-3.5 text-white">
          <div className="relative rounded-xl overflow-hidden bg-slate-900 aspect-[4/3] flex items-center justify-center border border-brand/30">
            {cameraActive ? (
              <>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
                {/* Vòng hướng dẫn căn giữa khuôn mặt thanh lịch */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-44 h-56 sm:w-48 sm:h-60 rounded-full border-2 border-dashed border-brand/80 shadow-[0_0_0_9999px_rgba(9,15,12,0.38)]" />
                </div>
                <div className="pointer-events-none absolute bottom-2.5 inset-x-0 text-center">
                  <span className="inline-block px-3 py-1 rounded-full bg-slate-950/80 text-[11px] text-brand-bright font-medium">
                    Đặt khuôn mặt nằm gọn trong khung bầu dục &amp; nhìn thẳng
                  </span>
                </div>
              </>
            ) : activePhoto && !activePhotoFailed ? (
              <div className="relative w-full h-full flex items-center justify-center bg-slate-950">
                <img
                  src={activePhoto}
                  alt="Ảnh khuôn mặt mẫu dự thi"
                  className="w-full h-full object-cover"
                  onError={() => setActivePhotoFailed(true)}
                />
                <span className="absolute top-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-brand-soft-dark border border-brand/50 text-[11px] font-semibold text-brand-bright">
                  <CheckCircle2 className="w-3.5 h-3.5 text-brand" />
                  <span>Ảnh mẫu hiện tại</span>
                </span>
              </div>
            ) : (
              <div className="p-6 text-center space-y-2.5 max-w-xs">
                <div className="w-14 h-14 rounded-full bg-brand/15 border border-brand/40 flex items-center justify-center mx-auto text-brand-bright">
                  <Camera className="w-6 h-6" />
                </div>
                <div className="text-sm font-bold text-white">
                  {activePhoto && activePhotoFailed
                    ? 'Ảnh mẫu không tải được (có thể đã bị mất đồng bộ)'
                    : 'Chưa có ảnh khuôn mặt mẫu'}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Bấm <strong>Mở Camera chụp trực tiếp</strong> bên dưới, ngồi nơi đủ ánh sáng và nhìn thẳng vào màn hình.
                </p>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {!cameraActive ? (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleStartCamera()}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-50 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
              >
                <Video className="w-4 h-4" />
                <span>{activePhoto ? 'Mở Camera chụp lại' : 'Mở Camera chụp trực tiếp'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleCaptureAndSave()}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-50 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors"
              >
                {isSubmitting ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Camera className="w-4 h-4" />
                )}
                <span>{isSubmitting ? 'Đang kiểm tra & lưu...' : 'Chụp & Lưu khuôn mặt mẫu'}</span>
              </button>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileUpload}
              className="hidden"
            />
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-50 text-slate-200 text-xs font-semibold cursor-pointer transition-colors"
            >
              <Upload className="w-3.5 h-3.5 text-brand-bright" />
              <span>Chọn ảnh rõ nét từ máy</span>
            </button>
          </div>
        </div>

        {/* Feedback Alerts */}
        {errorMsg && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs font-semibold text-rose-600 dark:text-rose-300 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            className="p-3.5 rounded-xl bg-brand-soft/80 dark:bg-brand-soft-dark border border-brand text-xs font-semibold text-brand-strong dark:text-brand-bright flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-brand shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-bold shrink-0 cursor-pointer"
            >
              Hoàn tất
            </button>
          </div>
        )}

        {/* Concise Guidelines */}
        <div className="rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark p-3.5 text-xs text-muted dark:text-muted-dark grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div>• <strong>Ánh sáng rõ:</strong> Không ngược sáng mạnh phía sau lưng</div>
          <div>• <strong>Chính diện:</strong> Không đeo khẩu trang hoặc kính râm</div>
          <div>• <strong>Độc lập:</strong> Chỉ có 1 khuôn mặt duy nhất trong ảnh</div>
        </div>
      </div>
    </div>
  );
};
